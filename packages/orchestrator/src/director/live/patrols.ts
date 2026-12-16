import { WorkStopped, WorkYielded } from "./work.ts";
import {
  pointKey,
  PatrolAreaMode,
  PeepPickupType,
  TILE_SIZE,
  describeEngineError,
  tileToWorld,
  worldToTile,
  type EngineActionCall,
  type StaffSummary,
  type TileXY,
} from "@neuro-coaster/protocol";
import { cleaningGraph, extendPatrols, patrolBoxes, planHandymen, type PathPoint } from "../../world/handyman.ts";
import { computeStaffPatrolAssignments, type StaffPatrolBox } from "../../world/zones.ts";
import type { LiveContext } from "./context.ts";

export function rectangle(box: StaffPatrolBox) {
  const points: TileXY[] = [];
  for (let y = box.y1; y <= box.y2; y += TILE_SIZE)
    for (let x = box.x1; x <= box.x2; x += TILE_SIZE) {
      points.push({ x: worldToTile(x), y: worldToTile(y) });
    }
  return points;
}

async function run(ctx: LiveContext, calls: EngineActionCall[]) {
  if (!calls.length) return;
  const { results } = await ctx.scenes.act(calls, true, ctx.work?.checkpoint);
  if (results.length !== calls.length || results.some((r) => !r.ok)) throw new Error(describeEngineError(results));
}

const inside = (s: StaffSummary, area: Set<string>) => area.has(pointKey({ x: worldToTile(s.x), y: worldToTile(s.y) }));

/** Keep the pickup and drop together so the motor can use the staff window. */
export async function moveStaff(ctx: LiveContext, member: StaffSummary, dest: TileXY & {z: number}) {
  const id = member.id;
  const pickup = { id, x: member.x, y: 0, z: 0, playerId: 0 };
  const calls: EngineActionCall[] = [
    { action: "peeppickup", args: { ...pickup, type: PeepPickupType.PICKUP } },
    {
      action: "peeppickup",
      args: {
        id,
        x: tileToWorld(dest.x),
        y: tileToWorld(dest.y),
        z: dest.z,
        playerId: 0,
        type: PeepPickupType.PLACE,
      },
    },
  ];
  let { results } = await ctx.scenes.act(calls);
  // A recently hired or dropped worker briefly enters PeepState::one.
  // Only retry a disallowed pickup when the game confirms it became valid.
  // Never repeat a successful pickup or cancel somebody else's tool.
  if (results[0]?.error === 2 && !results[0].ok && ctx.client.queryBatch) {
    for (let i = 0; i < 5; i++) {
      await new Promise(resolve => setTimeout(resolve, 75));
      const ready = await ctx.client.queryBatch([calls[0]]);
      if (!ready.results[0]?.ok) continue;
      const same = (await ctx.client.getStaff()).find(s => s.id === id && s.staffType === member.staffType);
      if (!same || same.x < 0) break;
      pickup.x = same.x;
      calls[0].args.x = same.x;
      ({ results } = await ctx.scenes.act(calls));
      break;
    }
  }
  // CANCEL releases whoever the player holds, regardless of the supplied
  // id. Only undo a confirmed pickup whose matching drop failed.
  if (!results[0]?.ok) throw new Error(describeEngineError(results));
  if (!results[1]?.ok) {
    const cancel = await ctx.client.executeBatch(
      [{ action: "peeppickup", args: { ...pickup, type: PeepPickupType.CANCEL } }],
      true,
    );
    if (!cancel.results[0]?.ok) throw new Error(describeEngineError(cancel.results));
  }
  return !!results[1]?.ok;
}

export async function paint(
  ctx: LiveContext,
  member: StaffSummary,
  points: TileXY[],
  mode?: StaffSummary["patrolMode"],
): Promise<void> {
  if (ctx.work && !ctx.work.status && mode === "manual") {
    return ctx.work.run(ctx.client, "Assigning manual patrol #" + member.id,
      () => paint(ctx, member, points, mode), member.staffType === "handyman" ? "cleaningPatrol" : "general");
  }
  const id = member.id;
  const prev = member.patrol ?? [];
  const old = new Set(prev.map(pointKey));
  const next = new Set(points.map(pointKey));
  const calls: EngineActionCall[] = [];
  function add(box: StaffPatrolBox, mode: number) {
    calls.push({ action: "staffsetpatrolarea", args: { id, ...box, mode } });
  }
  if (!next.size && old.size) add({ x1: 32, y1: 32, x2: 32, y2: 32 }, PatrolAreaMode.CLEAR_ALL);
  else {
    for (const box of patrolBoxes(points.filter((p) => !old.has(pointKey(p))))) add(box, PatrolAreaMode.SET);
    for (const box of patrolBoxes(prev.filter((p) => !next.has(pointKey(p))))) add(box, PatrolAreaMode.UNSET);
  }
  // Bound each IPC round trip even for large parks on slow game ticks.
  for (let i = 0; i < calls.length; i += 128) {
    ctx.work?.checkpoint(`Patrol #${id}, ${i}/${calls.length} rectangles complete.`);
    await run(ctx, calls.slice(i, i + 128));
  }
  if (calls.length) {
    const actual = (await ctx.client.getStaff()).find((s) => s.id === id);
    if (!actual?.patrol || actual.patrol.length !== next.size || actual.patrol.some((p) => !next.has(pointKey(p)))) {
      throw new Error("Game patrol differs from requested tiles for #" + id);
    }
    member = actual;
  }
  if (mode) {
    await ctx.client.setStaffPatrolMode(id, mode);
  }
  if (member.staffType !== "handyman" || !points.length || inside(member, next)) return;
  const paths = points.filter((p): p is PathPoint => "adjacent" in p);
  if (!paths.length) throw new Error("No drop site for handyman #" + id);
  const candidates = [...paths].sort(
    (a, b) =>
      Number(b.easyDrop) - Number(a.easyDrop) ||
      Number(a.queue) - Number(b.queue) ||
      b.adjacent.length - a.adjacent.length ||
      b.weight - a.weight,
  );
  for (const dest of candidates.slice(0, 5)) {
    await moveStaff(ctx, member, dest);
    const moved = (await ctx.client.getStaff()).find((s) => s.id === id);
    if (!moved) throw new Error("Handyman #" + id + " disappeared during placement.");
    if (inside(moved, next)) return;
    member = moved;
  }
  throw new Error("Handyman #" + id + " is outside patrol after placement.");
}

/** SDK builds release the writer before upkeep. Standalone callers without
 * a director have no scheduler and retain synchronous maintenance. */
export async function requestPatrols(ctx: LiveContext): Promise<string> {
  if (!ctx.work?.deferPatrols) return rebalanceStaffPatrolZones(ctx);
  ctx.work.deferPatrols();
  return "";
}

// A failed follow-up must never cause a successful build or hire to be repeated.
export async function rebalanceStaffPatrolZones(ctx: LiveContext, role?: StaffSummary["staffType"]): Promise<string> {
  const apply = () => applyPatrols(ctx, role);
  try {
    if (!ctx.work) return await apply();
    return await ctx.work.run(ctx.client, "Updating patrols", apply,
      role === "handyman" ? "cleaningPatrol" : "general");
  } catch (err) {
    if (err instanceof WorkYielded) throw err;
    return " Patrol update incomplete. " + (err instanceof Error ? err.message : String(err)) + " Rebalance again to finish.";
  }
}

async function applyPatrols(ctx: LiveContext, role?: StaffSummary["staffType"]) {
  const staff = (await ctx.client.getStaff()).filter((s) => !role || s.staffType === role);
  if (!staff.length) return "";
  const grid = await ctx.world.getGrid();
  const rides = await ctx.client.getRides();
  const warnings: string[] = [];
  if (staff.some((s) => s.staffType === "handyman")) {
    const graph = cleaningGraph(grid, rides, await ctx.client.getGuestsSummary());
    const plans = (ctx.work?.yieldRequested && extendPatrols(graph, staff)) ?? planHandymen(graph, staff);
    let covered = new Set(
      staff
        .filter((s) => s.staffType === "handyman" && s.patrolMode === "manual")
        .flatMap((s) => s.patrol?.map(pointKey) ?? []),
    );
    let completed = 0;
    for (const [id, paths] of plans) {
      ctx.work?.checkpoint(`Handyman patrols ${completed++}/${plans.size} processed, now #${id}.`);
      try {
        await paint(ctx, staff.find((s) => s.id === id)!, paths);
        for (const p of paths) covered.add(pointKey(p));
        if (!paths.length) warnings.push("No separate paths left for #" + id + " (roaming).");
      } catch (err) {
        if (err instanceof WorkStopped) throw err;
        warnings.push("#" + id + " " + String(err));
      }
    }
    // Placement can fail after the mask was already saved.
    if (warnings.length) {
      const actual = await ctx.client.getStaff();
      covered = new Set(actual.filter((s) => s.staffType === "handyman").flatMap((s) => s.patrol?.map(pointKey) ?? []));
    }
    const missing = [...graph.keys()].filter((k) => !covered.has(k)).length;
    if (plans.size && missing) warnings.push(missing + " path tiles have no assigned handyman.");
  }
  const mechanics = staff.filter((s) => s.staffType === "mechanic" && (!s.patrolMode || s.patrolMode === "auto"));
  for (const a of computeStaffPatrolAssignments(grid, rides, mechanics)) {
    ctx.work?.checkpoint("Mechanic patrol #" + a.staffId);
    await paint(ctx, mechanics.find((s) => s.id === a.staffId)!, a.boxes.flatMap(rectangle));
  }
  return warnings.length ? " Patrol warning. " + warnings.join(" ") : "";
}
