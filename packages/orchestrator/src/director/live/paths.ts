import { pendingRepair, repairPaths } from "./diversions.ts";
import type { TileGrid } from "../../world/tile-grid.ts";
import { reconnect, removeSection } from "./path-edits.ts";
import { exitLinks, reconnections } from "../../solver/path-reconnect.ts";
import { planRemoval } from "../../solver/path-removal.ts";
import {
  RctColour,
  TICKS_PER_WEEK,
  describeEngineError,
  tileToWorld,
  type GuestsSummary,
  type EngineActionCall,
  type SceneryFeature,
  type TileXY,
} from "@neuro-coaster/protocol";
import { pathAccess, type Gate } from "../../world/path-access.ts";
import { executeStagedSteps } from "../../stage/run-steps.ts";
import type { LiveContext } from "./context.ts";
import type { PathAction } from "../engine.ts";

/** `BannerSetStyleType::NoEntry` in the game's banner style action. */
const BANNER_STYLE_NO_ENTRY = 2;
/** The game stores a banner one path step above the path it stands on. */
const BANNER_ABOVE_PATH = 16;

const place = (g: Gate, object: number): EngineActionCall => ({
  action: "bannerplace",
  args: { x: tileToWorld(g.x), y: tileToWorld(g.y), z: g.z, direction: g.direction, object, primaryColour: RctColour.BRIGHT_RED },
});

async function edit(ctx: LiveContext, tile: TileXY, z: number, call: EngineActionCall) {
  const result = await executeStagedSteps(
    ctx.client,
    ctx.stage,
    [{ kind: "scenery", tile, z, call, usesRide: false }],
    true,
  );
  if (!result.results[0]?.ok) throw new Error(describeEngineError(result.results));
}

async function read(ctx: LiveContext, p: TileXY, direction: number) {
  return (await ctx.world.getGrid())
    .get(p.x, p.y)
    ?.features?.find(
      (f) => f.type === "banner" && f.direction === direction && f.owned && f.bannerId !== undefined,
    );
}

async function toggle(ctx: LiveContext, f: SceneryFeature) {
  await edit(ctx, f, f.z, {
    action: "bannersetstyle",
    expectedFeature: f,
    args: { id: f.bannerId, type: BANNER_STYLE_NO_ENTRY, parameter: f.noEntry ? 0 : 1 },
  });
  const current = await read(ctx, f, f.direction);
  if (!current || current.bannerId !== f.bannerId || current.noEntry === f.noEntry)
    throw new Error("Sign toggle unverified.");
  return current;
}

async function remove(ctx: LiveContext, old: SceneryFeature) {
  const current = await read(ctx, old, old.direction);
  if (!current || current.bannerId !== old.bannerId || old.object !== current.object)
    throw new Error("Sign changed.");
  const f = current.noEntry ? await toggle(ctx, current) : current;
  await edit(ctx, f, f.z, {
    action: "bannerremove",
    expectedFeature: f,
    args: { x: tileToWorld(f.x), y: tileToWorld(f.y), z: f.z, direction: f.direction },
  });
}

type Observation = { lost: number; total: number; nearby: number };
type Closure = {
  signs: SceneryFeature[];
  park: string;
  tick: number;
  cells: string[];
  before: Observation;
};
export type PathHistory = Map<string, Closure>;

export function observePaths(guests: GuestsSummary, cells: string[]): Observation {
  const area = new Set(cells);
  return {
    lost: guests.lostCount,
    total: guests.totalInPark,
    nearby: guests.heatCells.reduce((n, c) => n + (area.has(c.cellX + "," + c.cellY) ? (c.navigation ?? 0) : 0), 0),
  };
}

// A local improvement can simply move the crowd. Compare park-wide rates
// as well as the nearby count, allowing for small fluctuations.
export function worsened(before: Observation, now: Observation) {
  return (
    now.nearby > before.nearby + 3 ||
    now.lost / Math.max(1, now.total) > before.lost / Math.max(1, before.total) + 0.02
  );
}

function matches(f: SceneryFeature, saved: SceneryFeature) {
  return (
    f.bannerId === saved.bannerId &&
    f.x === saved.x &&
    f.y === saved.y &&
    f.z === saved.z &&
    f.direction === saved.direction &&
    f.object === saved.object
  );
}


/** Recheck only the affected cells and signs on routine park refreshes. */
export function pathWarning(
  history: PathHistory,
  grid: TileGrid,
  park: string,
  tick: number,
  guests: GuestsSummary,
) {
  for (const [id, closure] of history) {
    if (
      closure.park !== park ||
      tick < closure.tick ||
      !closure.signs.every((s) =>
        grid.get(s.x, s.y)?.features?.some((f) => f.type === "banner" && f.owned && f.noEntry && matches(f, s)),
      )
    ) {
      history.delete(id);
      continue;
    }
    if (tick - closure.tick >= TICKS_PER_WEEK && worsened(closure.before, observePaths(guests, closure.cells)))
      return "Navigation complaints increased since closure " + id + ". Inspect paths and consider reopening.";
  }
}

// Only group signs placed by this engine. After a reload, individual sign IDs
// remain available even when the comparison baseline is no longer known.
export async function listPaths(ctx: LiveContext, history: PathHistory) {
  const [grid, rides, walls] = await Promise.all([
    ctx.world.getGrid(),
    ctx.client.getRides(),
    ctx.client.getObjects("wall"),
  ]);
  const mesh = walls.objects.find((o) => o.identifier === "rct2.scenery_wall.wmfg" && !o.isSign && o.height === 16);
  const pending = pendingRepair(ctx);
  const repairs: string[] = pending ? [pending] : [];
  const links = reconnections(grid, rides, mesh?.index ?? -1, repairs);
  const survey = pathAccess(grid, rides);
  if(mesh) links.push(...exitLinks(grid,survey.exitSteps,mesh.index));
  if (!history.size) return { ...survey, links, repairs, closures: [] };
  const snap = await ctx.client.getSnapshot();
  const closures = [];
  for (const [id, record] of history) {
    if (
      record.park !== snap.parkName ||
      record.tick > snap.date.ticksElapsed ||
      !record.signs.every((s) => survey.signed.some((f) => matches(f, s)))
    ) {
      history.delete(id);
      continue;
    }
    const weeks = Math.floor((snap.date.ticksElapsed - record.tick) / TICKS_PER_WEEK);
    const removable = weeks ? (planRemoval(grid, rides, id, record.signs)?.length ?? 0) : 0;
    closures.push({ id, ...record, weeks, removable });
  }
  return { ...survey, links, repairs, closures };
}

export type PathSurvey = Awaited<ReturnType<typeof listPaths>>;

export async function managePaths(
  ctx: LiveContext,
  action: PathAction,
  id: string,
  history: PathHistory,
) {
  if (action === "reconnect" && id.startsWith("repair-")) return repairPaths(ctx,id);
  const survey = async () => pathAccess(await ctx.world.getGrid(), await ctx.client.getRides());
  const before = await listPaths(ctx, history);
  const fail = (message: string) => ({ ok: false, message });
  if (action === "reconnect") {
    const link = before.links.find((l) => l.id === id);
    if (!link) return fail("No matching missing connection. Inspect paths.");
    return reconnect(ctx, link).catch((e) => fail(String(e)));
  }
  if (action === "remove") {
    const group = before.closures.find((c) => c.id === id);
    if (!group?.removable) return fail("Use a current bare closure after at least one game week. Inspect paths.");
    const now = observePaths(await ctx.client.getGuestsSummary(), group.cells);
    if (worsened(group.before, now)) return fail("Navigation worsened. Reopen this closure instead.");
    const result = await removeSection(ctx, id, group.signs).catch((e) => fail(String(e)));
    if (!result.ok) return result;
    history.delete(id);
    const left = [];
    for (const f of group.signs) {
      try {
        await remove(ctx, f);
      } catch {
        left.push(f.bannerId);
      }
    }
    const after = await survey();
    return {
      ok: after.active === before.active && !left.length,
      message:
        result.message +
        (left.length ? " Check remaining signs " + left.join(", ") + "." : " Removed closure signs.") +
        " Guest paths " +
        before.active +
        " to " +
        after.active +
        ". Recheck staff coverage.",
    };
  }
  const added: SceneryFeature[] = [];
  let after: ReturnType<typeof pathAccess>;
  try {
    if (action === "reopen") {
      const f = before.signed.find((f) => String(f.bannerId) === id);
      const group = before.closures.find((c) => c.id === id);
      if (!group && !f) return fail("Inspect paths for a current closure or owned sign ID.");
      for (const sign of group?.signs ?? [f!]) await remove(ctx, sign);
      history.delete(id);
      after = await survey();
    } else {
      const route = before.detours.find((d) => d.id === id);
      if (!route) return fail("Detour changed or unavailable. Inspect paths again.");
      const banner = (await ctx.client.getObjects("banner")).objects
        .filter((o) => o.availableToBuild)
        .sort((a, b) => (a.price ?? 0) - (b.price ?? 0))[0];
      if (!banner) return fail("No researched path banners available.");
      const reservations = await ctx.client.listReservations();
      const reserved = new Set(reservations.reservations.flatMap((r) => r.tiles.map((t) => t.x + "," + t.y)));
      if (route.gates.some((g) => reserved.has(g.x + "," + g.y)))
        return fail("A proposed sign overlaps a reserved build site.");
      const calls = route.gates.map((g) => place(g, banner.index));
      const dry = await ctx.client.queryBatch(calls);
      if (dry.results.length !== calls.length || dry.results.some((r) => !r.ok))
        return fail(describeEngineError(dry.results));
      const snap = await ctx.client.getSnapshot();
      if (dry.results.reduce((n, r) => n + r.cost, 0) > snap.cash) return fail("Insufficient cash for all signs.");
      const baseline = observePaths(await ctx.client.getGuestsSummary(), route.cells);
      // Place every sign before allowing the first one to restrict traffic.
      for (const [i, g] of route.gates.entries()) {
        await edit(ctx, g, g.z, calls[i]);
        const f = await read(ctx, g, g.direction);
        if (!f || f.noEntry || f.z !== g.z + BANNER_ABOVE_PATH || f.object !== banner.index)
          throw new Error("Cannot verify new banner.");
        added.push(f);
      }
      // Other agents may have built a ride during the graphical placement.
      const fresh = pathAccess(await ctx.world.getGrid(), await ctx.client.getRides(), added);
      if (!fresh.detours.some((d) => d.id === route.id)) throw new Error("Detour changed during placement.");
      for (const f of added) await toggle(ctx, f);
      after = await survey();
      if (after.active !== before.active - route.count) throw new Error("Guest access differs from preview.");
      history.set(id, {
        signs: added,
        cells: route.cells,
        before: baseline,
        park: snap.parkName,
        tick: (await ctx.client.getSnapshot()).date.ticksElapsed,
      });
    }
    const summary =
      action === "close"
        ? "Placed no-entry signs " + added.map((f) => f.bannerId).join(", ") + ". Reopen together with id " + id
        : "Reopened " + id;
    return {
      ok: true,
      message: `${summary}. Guest paths ${before.active} to ${after.active}. Use rebalance_cleaners to update patrols.`,
    };
  } catch (error) {
    if (action === "reopen") return fail(String(error) + " Inspect paths for remaining signs.");
    history.delete(id);
    const left: number[] = [];
    for (const f of added.reverse()) {
      try {
        await remove(ctx, f);
      } catch {
        left.push(f.bannerId!);
      }
    }
    return fail(String(error) + (left.length ? " Check remaining banners " + left.join(", ") : ""));
  }
}
