import {
  describeEngineError,
  PATH_OCCUPIED,
  FOOTPATH_DIRECTION_AUTO,
  worldToTile,
  tileToWorld,
  type EngineActionCall,
  type SceneryFeature,
} from "@neuro-coaster/protocol";
import { pathEdgesMeet } from "../../world/tile-grid.ts";
import { planRemoval } from "../../solver/path-removal.ts";
import { rideAccess } from "../../solver/ride-operations.ts";
import type { Reconnection } from "../../solver/path-reconnect.ts";
import type { LiveContext } from "./context.ts";

const fail = (message: string) => ({ ok: false, message });

// Present the target on stage, but route the edit through the plugin so the
// last-moment checks cannot be bypassed by a native toolbar click.
export async function guarded(
  ctx: LiveContext,
  call: EngineActionCall,
  index: number,
  total: number,
  retries = { left: 0 },
) {
  const tile = { x: worldToTile(Number(call.args.x)), y: worldToTile(Number(call.args.y)) };
  try {
    await ctx.stage.presentBuildStep(
      { kind: "path", tile, z: Number(call.args.z), call, usesRide: false },
      { index, total },
    );
    // Only retry a confirmed occupancy refusal, never an ambiguous timeout.
    // Every attempt runs all the geometry, sign and reservation checks again.
    while (true) {
      const result = await ctx.client.executeBatch([call], true);
      if (result.completedCount === 1) return result.results[0]!.cost;
      const reason = describeEngineError(result.results);
      if (reason !== PATH_OCCUPIED || retries.left <= 0) throw new Error(reason);
      retries.left--;
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  } finally {
    ctx.world.markDirty({ full: true, rects: [] });
    await ctx.stage.setHighlight([]).catch(() => {});
  }
}

export async function removeSection(ctx: LiveContext, id: string, signs: SceneryFeature[]) {
  const grid = await ctx.world.getGrid();
  const order = planRemoval(grid, await ctx.client.getRides(), id, signs);
  if (!order) return fail("Changed, furnished or protected area. Keep the signs or reopen.");
  const area = order.map((t) => {
    const path = grid.get(t.x, t.y)!;
    return { ...t, edges: path.pathEdges, slope: path.pathSlopeDir };
  });
  const calls = area.map(({ x, y, z }) => ({
    action: "footpathremove",
    args: { x: tileToWorld(x), y: tileToWorld(y), z },
    pathRemoval: { area, signs },
  }));
  // The first query validates the full area. Sending that list N times
  // in a single request would make the preview quadratic in section size.
  const dry = await ctx.client.queryBatch(
    calls.map((call, i) => (i === 0 ? call : { action: call.action, args: call.args })),
  );
  if (dry.results.length !== calls.length || dry.results.some((r) => !r.ok))
    return fail(describeEngineError(dry.results));
  const retries = { left: 10 }; // Four seconds shared across the entire job.
  let removed = 0;
  try {
    for (const call of calls) {
      await guarded(ctx, call, removed, calls.length, retries);
      removed++;
    }
    const refreshed = await ctx.world.getGrid();
    if (area.some((t) => refreshed.get(t.x, t.y)?.hasPath)) throw new Error("Unexpected path remains.");
    return { ok: true, message: "Permanently removed " + removed + " path tiles." };
  } catch (error) {
    return fail(
      "Stopped after " + removed + "/" + calls.length + " permanent removals. Signs retained. " + String(error),
    );
  }
}

export async function reconnect(ctx: LiveContext, link: Reconnection) {
  const { target: t, fence: f } = link;
  const reserved = (await ctx.client.listReservations()).reservations;
  if (reserved.some((r) => r.tiles.some((p) => [t, f].some((q) => q.x === p.x && q.y === p.y))))
    return fail("Reserved build site.");
  const { x, y, ...wall } = f;
  const cut = {
    action: "wallremove",
    args: { x: tileToWorld(x), y: tileToWorld(y), z: f.z, direction: f.direction },
    openFence: wall,
  };
  const relay = {
    action: "footpathplace",
    relayEdges: t.pathEdges,
    args: {
      x: tileToWorld(t.x),
      y: tileToWorld(t.y),
      z: t.pathZ,
      direction: FOOTPATH_DIRECTION_AUTO,
      slopeType: 0,
      slopeDirection: 0,
    },
  };
  const dry = await ctx.client.queryBatch([cut, relay]);
  if (dry.results.length !== 2 || dry.results.some((r) => !r.ok)) return fail(describeEngineError(dry.results));
  if (dry.results.some((r) => r.cost > 0)) return fail("Unexpected charge. Check access again.");
  await guarded(ctx, cut, 0, 2);
  try {
    await guarded(ctx, relay, 1, 2);
    if ("other" in link) {
      const grid = await ctx.world.getGrid();
      const a = grid.get(t.x, t.y),
        b = grid.get(link.other.x, link.other.y);
      if (
        !a ||
        !b ||
        !pathEdgesMeet(a, b, link.direction) ||
        a.pathEdges !== (t.pathEdges | (1 << link.direction)) ||
        b.pathEdges !== (link.other.pathEdges | (1 << (link.direction ^ 2)))
      )
        return fail("Fence removed. Check unexpected path edges.");
      return {
        ok: true,
        message: "Connected two dead ends. No new tiles or junctions. Inspect paths and retention.",
      };
    }
    const ride = (await ctx.client.getRides()).find((r) => r.id === link.ride);
    const station = ride?.stations.find((s) => (s.stationIndex ?? 0) === link.station);
    if (!station) return fail("Fence removed but station changed. Inspect operations.");
    const after = rideAccess(await ctx.world.getGrid())(link.ride, station);
    return {
      ok: (!station.entrance || after.entranceOK) && (!station.exit || after.exitOK),
      message:
        "Opened mesh fence for #" +
        link.ride +
        ". Entrance " +
        (!station.entrance ? "absent" : after.entranceOK ? "connected" : "unreachable") +
        ", exit " +
        (!station.exit ? "absent" : after.exitOK ? "connected" : "unreachable") +
        ". No new path tiles.",
    };
  } catch (error) {
    return fail("Fence removed. Recheck the connection. " + String(error));
  }
}
