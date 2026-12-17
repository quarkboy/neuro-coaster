import { markAction } from "../action-timing.ts";
import { divertPaths } from "./diversions.ts";
import { boundsOfTiles, type TileRect, type TileXY } from "@neuro-coaster/protocol";
import { replanCustomCoasterStationSite, type CustomCoasterStationSite } from "../../coaster/station-sites.ts";
import { planBounds, withRideOptions, type BuildPlan, type BuildPlanKind } from "../../solver/build-plan.ts";
import { executeBuildPlan, type BuildResult } from "../build-executor.ts";
import type { CommitSiteFeedback, CommitSiteOptions, PlacementMenu, SiteProposal } from "../engine.ts";
import { buildMessages, type BuiltKind } from "../messages.ts";
import type { LiveContext } from "./context.ts";
import { requestPatrols } from "./patrols.ts";
import type { BuildPlanPayload, CoasterStationPayload } from "./proposals.ts";

/**
 * Committing a chosen site. The rule for every category: build exactly what
 * was proposed, where it was proposed. If the map changed since the menu was
 * shown, plan the same build at the same site again; if that is no longer
 * possible, fail and say so. Nothing is ever built somewhere else.
 */

const BUILT_KINDS: Partial<Record<BuildPlanKind, BuiltKind>> = {
  td6_coaster: "coaster",
  transport_ride: "transport ride",
};

function describeExternalActors(ctx: LiveContext, revision: number, rect: TileRect): string | undefined {
  if (typeof ctx.world.actorsSince !== "function") return undefined;
  const actors = ctx.world.actorsSince(revision, rect, ctx.agentId);
  return actors.length > 0 ? actors.map((a) => a.name).join(", ") : undefined;
}

/** Builds the plan of a proposal, replanning in place when the site changed. */
export async function commitBuildPlan(
  ctx: LiveContext,
  menu: PlacementMenu,
  proposal: SiteProposal,
  payload: BuildPlanPayload,
  opts: CommitSiteOptions,
): Promise<CommitSiteFeedback> {
  const release = ctx.stage.hold("build");
  const buildReservationId = `build:${ctx.agentId ?? "default"}`;
  let reservedBuild = false;
  try {
    if (typeof ctx.client.reserveSite === "function" && proposal.tiles.length > 0) {
      reservedBuild = true;
      await ctx.client
        .reserveSite({
          reservationId: buildReservationId,
          tiles: proposal.tiles,
          label: `building ${menu.itemName}`,
          ttlMs: 90_000,
        })
        .catch(() => {});
    }
    await ctx.stage.setHighlight([]);
    await ctx.stage.focus(proposal.focus);

    // Another player or a human may have built here since the menu was shown.
    let plan = payload.plan;
    const bounds = planBounds(plan);
    if (ctx.world.changedSince(payload.revision, bounds)) {
      const current = payload.replan(await ctx.world.getGrid());
      if (!current) {
        const editedBy = describeExternalActors(ctx, payload.revision, bounds);
        return { ok: false, message: buildMessages.siteGone("build", menu.itemName, proposal.choice, editedBy) };
      }
      plan = current;
    }

    const build = async (p: BuildPlan): Promise<BuildResult> => {
      const { cash, attendance, rules } = await ctx.client.getSnapshot();
      const configured = withRideOptions(p, opts);
      // Plans include a default ticket price even when the income controls are locked.
      const free = attendance?.noMoney || (rules?.ridePrices === false && p.kind !== "stall");
      const priced = free
        ? { ...configured, steps: configured.steps.filter(s => s.call.action !== "ridesetprice") }
        : configured;
      return executeBuildPlan(ctx.client, priced, ctx.stage, {
        availableCash: attendance?.noMoney ? undefined : cash,
        signal: opts.signal,
        onRideCreated: opts.onRideCreated,
      });
    };

    if (JSON.stringify(plan.diversion) !== JSON.stringify(payload.plan.diversion))
      return {ok:false,message:"Path diversion changed. Choose a fresh site."};
    const diversion = plan.diversion ? await divertPaths(ctx, plan.diversion, opts.signal) : undefined;
    let result: BuildResult;
    try {
      result = await build(plan);
    } catch (error) {
      if (!diversion) throw error;
      const issue = await diversion.verify();
      return {ok:false,message:String(error) + " " + (issue ??
        "Detour retained, access verified." + await requestPatrols(ctx))};
    }
    if (diversion) {
      result.cost += diversion.cost;
      const issue = await diversion.verify(result.ok ? result.rideId : undefined);
      if (issue) return {ok:result.ok, rideId:result.rideId, message:
        (result.ok ? "Built " + menu.itemName + ". " : "Build failed. ") + issue};
    }
    if (!diversion && !result.ok && result.failure === "stale") {
      // The engine disagreed with the plan: re-read the map and try this same site once more.
      const current = payload.replan(await ctx.world.getGrid());
      if (current && !samePlan(current, plan)) {
        result = await build(current);
      }
    }

    if (!result.ok) {
      const retained = diversion ? " Detour retained, access verified." + await requestPatrols(ctx) : "";
      return {
        ok: false,
        message:
          result.failure === "cancelled"
            ? buildMessages.cancelled(menu.itemName) + retained
            : buildMessages.failed(menu.itemName, proposal.choice, result.error) + retained,
      };
    }

    markAction("confirmed");
    let warning = await requestPatrols(ctx);
    try { await ctx.stage.focus(proposal.focus); }
    catch { warning += " Camera refocus failed."; }
    if (plan.kind === "path") {
      return { ok: true, message: buildMessages.pathExtended(plan.steps.length) + warning };
    }
    return {
      ok: true,
      ...(result.rideId !== undefined ? { rideId: result.rideId } : {}),
      message: buildMessages.built({
        kind: BUILT_KINDS[plan.kind] ?? "attraction",
        name: plan.kind === "custom_ride"
          ? (await ctx.client.getRides().catch(() => [])).find(r => r.id === result.rideId)?.name ?? result.name
          : result.name,
        rideId: result.rideId,
        costTenths: result.cost,
        colorTheme: plan.ride ? opts.colorTheme : undefined,
      }) + (diversion ? " Detour access verified." : "") + warning,
    };
  } catch (e) {
    if (!payload.plan.diversion) throw e;
    return {ok:false,message:String(e)};
  } finally {
    if (reservedBuild && typeof ctx.client.releaseSite === "function") {
      await ctx.client.releaseSite(buildReservationId).catch(() => {});
    }
    release();
  }
}

/**
 * The station site of a proposal as it can be built now: unchanged, replanned
 * in place (same station and huts, paths routed again), or gone.
 */
export async function currentStationSite(
  ctx: LiveContext,
  menu: PlacementMenu,
  proposal: SiteProposal,
  payload: CoasterStationPayload,
): Promise<{ ok: true; site: CustomCoasterStationSite } | { ok: false; message: string }> {
  const site = payload.stationSite;
  const bounds = stationSiteBounds(site);
  if (!ctx.world.changedSince(payload.revision, bounds)) return { ok: true, site };
  const current = await replanStationSite(ctx, site);
  if (current) return { ok: true, site: current };
  const editedBy = describeExternalActors(ctx, payload.revision, bounds);
  return {
    ok: false,
    message: buildMessages.siteGone("place custom coaster station for", menu.itemName, proposal.choice, editedBy),
  };
}

/**
 * Why placing a station failed, after the fact. A fresh read of the map tells
 * "someone built here" apart from an engine refusal. The station cannot
 * move, so there is nothing different to retry.
 */
export async function stationPlacementFailure(
  ctx: LiveContext,
  menu: PlacementMenu,
  proposal: SiteProposal,
  payload: CoasterStationPayload,
  site: CustomCoasterStationSite,
  engineError: string,
): Promise<string> {
  if (await replanStationSite(ctx, site)) {
    return buildMessages.stationFailed(menu.itemName, engineError);
  }
  const editedBy = describeExternalActors(ctx, payload.revision, stationSiteBounds(site));
  return buildMessages.siteGone("place custom coaster station for", menu.itemName, proposal.choice, editedBy);
}

async function replanStationSite(ctx: LiveContext, site: CustomCoasterStationSite): Promise<CustomCoasterStationSite | null> {
  const [catalog, grid] = await Promise.all([ctx.catalog.load(), ctx.world.getGrid()]);
  return replanCustomCoasterStationSite(grid, site, catalog.segmentsByType);
}

/** Tile rectangle a station site depends on: station, huts and planned paths, padded by one tile. */
function stationSiteBounds(site: CustomCoasterStationSite): TileRect {
  const tiles: TileXY[] = [...site.stationTiles, site.entrance, site.exit, ...site.queue, ...site.exitPath, ...(site.tunnel?.footprint ?? [])];
  return boundsOfTiles(tiles, 1)!;
}

function samePlan(a: BuildPlan, b: BuildPlan): boolean {
  return JSON.stringify(a.steps) === JSON.stringify(b.steps);
}
