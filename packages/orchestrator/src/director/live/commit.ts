import { boundsOfTiles, type TileRect, type TileXY } from "@neuro-coaster/protocol";
import { replanCustomCoasterStationSite, type CustomCoasterStationSite } from "../../coaster/index.ts";
import { planBounds, withRideOptions, type BuildPlan, type BuildPlanKind } from "../../solver/build-plan.ts";
import { executeBuildPlan, type BuildResult } from "../build-executor.ts";
import type { CommitSiteFeedback, CommitSiteOptions, PlacementMenu, SiteProposal } from "../engine.ts";
import { buildMessages, type BuiltKind } from "../messages.ts";
import type { LiveContext } from "./context.ts";
import { rebalanceStaffPatrolZones } from "./management.ts";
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

/** Builds the plan of a proposal, replanning in place when the site changed. */
export async function commitBuildPlan(
  ctx: LiveContext,
  menu: PlacementMenu,
  proposal: SiteProposal,
  payload: BuildPlanPayload,
  opts: CommitSiteOptions,
): Promise<CommitSiteFeedback> {
  const release = ctx.stage.hold("build");
  try {
    await ctx.stage.setHighlight([]);
    await ctx.stage.focus(proposal.focus);

    // Another player or a human may have built here since the menu was shown.
    let plan = payload.plan;
    if (ctx.world.changedSince(payload.revision, planBounds(plan))) {
      const current = payload.replan(await ctx.world.getGrid());
      if (!current) {
        return { ok: false, message: buildMessages.siteGone("build", menu.itemName, proposal.choice) };
      }
      plan = current;
    }

    const build = async (p: BuildPlan): Promise<BuildResult> => {
      const { cash } = await ctx.client.getSnapshot();
      return executeBuildPlan(ctx.client, withRideOptions(p, opts), ctx.stage, {
        availableCash: cash,
        signal: opts.signal,
      });
    };

    let result = await build(plan);
    if (!result.ok && result.failure === "stale") {
      // The engine disagreed with the plan: re-read the map and try this same site once more.
      const current = payload.replan(await ctx.world.getGrid());
      if (current && !samePlan(current, plan)) {
        result = await build(current);
      }
    }

    if (!result.ok) {
      return {
        ok: false,
        message:
          result.failure === "cancelled"
            ? buildMessages.cancelled(menu.itemName)
            : buildMessages.failed(menu.itemName, proposal.choice, result.error),
      };
    }

    // Its own scene, so the staff list it may show the new zones in is closed again before the view moves on.
    await ctx.scenes.scene("patrol zones", () => rebalanceStaffPatrolZones(ctx));
    await ctx.stage.focus(proposal.focus);
    if (plan.kind === "path") {
      return { ok: true, message: buildMessages.pathExtended(plan.steps.length) };
    }
    return {
      ok: true,
      message: buildMessages.built({
        kind: BUILT_KINDS[plan.kind] ?? "attraction",
        name: result.name,
        rideId: result.rideId,
        costTenths: result.cost,
        colorTheme: plan.ride ? opts.colorTheme : undefined,
      }),
    };
  } finally {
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
  if (!ctx.world.changedSince(payload.revision, stationSiteBounds(site))) return { ok: true, site };
  const current = await replanStationSite(ctx, site);
  return current
    ? { ok: true, site: current }
    : { ok: false, message: buildMessages.siteGone("place custom coaster station for", menu.itemName, proposal.choice) };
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
  site: CustomCoasterStationSite,
  engineError: string,
): Promise<string> {
  return (await replanStationSite(ctx, site))
    ? buildMessages.stationFailed(menu.itemName, engineError)
    : buildMessages.siteGone("place custom coaster station for", menu.itemName, proposal.choice);
}

async function replanStationSite(ctx: LiveContext, site: CustomCoasterStationSite): Promise<CustomCoasterStationSite | null> {
  const [catalog, grid] = await Promise.all([ctx.catalog.load(), ctx.world.getGrid()]);
  return replanCustomCoasterStationSite(grid, site, catalog.segmentsByType);
}

/** Tile rectangle a station site depends on: station, huts and planned paths, padded by one tile. */
function stationSiteBounds(site: CustomCoasterStationSite): TileRect {
  const tiles: TileXY[] = [...site.stationTiles, site.entrance, site.exit, ...site.queue, ...site.exitPath];
  return boundsOfTiles(tiles, 1)!;
}

function samePlan(a: BuildPlan, b: BuildPlan): boolean {
  return JSON.stringify(a.steps) === JSON.stringify(b.steps);
}
