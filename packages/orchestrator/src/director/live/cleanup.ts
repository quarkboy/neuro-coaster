import {
  pointKey,
  PERSISTENT_LITTER_TICKS, StaffOrders, StaffType, describeEngineError, worldToTile,
  type LitterSummary, type StaffSummary, type ZoneSummary,
} from "@neuro-coaster/protocol";
import { cleaningGraph, litterLayer } from "../../world/handyman.ts";
import { inZone } from "../../world/sectors.ts";
import type { ActionExecutionFeedback } from "../engine.ts";
import type { LiveContext } from "./context.ts";
import { composition } from "../sanitation.ts";
import { moveStaff } from "./patrols.ts";

const identity = (p: LitterSummary) => p.observationId!;
const sweeper = (s: StaffSummary) => s.staffType === "handyman" && (s.orders & StaffOrders.HANDYMAN_SWEEPING) !== 0;
const allowed = (s: StaffSummary, p: LitterSummary) =>
  !s.patrol?.length || s.patrol.some(tile => pointKey(tile) === pointKey(p));

// Snapshot targets once. New litter appearing during a job belongs to the next pass.
export async function cleanLitter(ctx: LiveContext, staff: StaffSummary[], hire: boolean,
  staffId?: number, zone?: ZoneSummary): Promise<ActionExecutionFeedback> {
  const fail = (message: string) => ({ ok: false, message });
  if (hire && staffId !== undefined) return fail("Use clean_litter to reuse a handyman.");
  const workers = staff.filter(s => sweeper(s) && (staffId === undefined || s.id === staffId));
  if (!hire && !workers.length) return fail("No sweeping handyman matches this request.");
  if ((await ctx.client.getSnapshot()).paused) return fail("Resume the game before cleaning. Sweeping needs game time.");

  const grid = await ctx.world.getGrid();
  // Staff may cross one-way signs to reach visible litter.
  const graph = cleaningGraph(grid, [], undefined, true);
  const returns = [...graph.values()].filter(p => p.easyDrop && !p.queue);
  const read = async () => (await ctx.client.getGuestsSummary()).litter ?? [];
  const targets = (await read()).flatMap(p => {
    if (p.observationId === undefined ||
      p.z === undefined || (zone && !inZone(p, zone))) return [];
    const t = grid.get(p.x, p.y);
    if (!t?.hasPath || (!t.owned && !t.hasRights)) return [];
    // Peep placement needs the path's base Z, even on slopes and elevated paths.
    const path = litterLayer(grid, p);
    if (!path) return [];
    const isolated = !graph.get(pointKey(p))?.layers?.has(path);
    if (isolated && (!t.owned || !returns.length)) return [];
    return [{ ...p, z: path.pathZ, isolated }];
  });
  // On a new save all sightings tie. Prefer a busy patch over an isolated item.
  const counts = new Map<string, number>();
  const patch = (p: LitterSummary) => Math.floor(p.x / 8) + "," + Math.floor(p.y / 8);
  for (const p of targets) counts.set(patch(p), (counts.get(patch(p)) ?? 0) + 1);
  targets.sort((a,b) => (b.observedTicks ?? 0) - (a.observedTicks ?? 0) ||
    counts.get(patch(b))! - counts.get(patch(a))!);
  if (!targets.length) return fail("No accessible litter in this area. No staff changes.");
  let worker = workers.find(s => !s.patrol?.length) ??
    targets.map(t => workers.find(s => allowed(s, t))).find(Boolean);
  if (hire) {
    const result = await ctx.scenes.act([{ action: "staffhire", args: {
      autoPosition: true, staffType: StaffType.HANDYMAN, costumeIndex: 0, staffOrders: StaffOrders.HANDYMAN_NO_MOWING,
    } }]);
    if (!result.results[0]?.ok) return fail(describeEngineError(result.results));
    const id = result.results[0].data?.peep;
    const added = (await ctx.client.getStaff()).filter(s => sweeper(s) && !staff.some(old => old.id === s.id));
    worker = added.find(s => s.id === id) ?? (added.length === 1 ? added[0] : undefined);
    if (!worker) return { ok: true, message: "Hired a handyman but could not identify them. Inspect staff before retrying." };
  }
  if (!worker) return fail("No eligible litter within the selected patrols.");
  const id = worker.id;
  const initial = worker.litterSwept ?? 0;
  let drops = 0, attempts = 0, sweeps = 0;
  const cleared = new Set<number>();
  let note = "";
  let returnTo: typeof returns[number] | undefined;
  try {
    // A rapid response hire must not repaint every other worker's patrol.
    if (hire) await ctx.client.setStaffPatrolMode(id, "roam");
    const end = Date.now() + 25000;
    const eligible = targets.filter(p => allowed(worker!, p));
    for (const target of eligible) {
      if (attempts >= 6 || Date.now() >= end) break;
      const member = (await ctx.client.getStaff()).find(s => s.id === id && sweeper(s));
      if (!member) { note = "Worker unavailable."; break; }
      if (!allowed(member, target)) continue;
      const exists = (p: LitterSummary) => identity(p) === identity(target);
      if (!(await read()).some(exists)) continue;
      if ((await ctx.client.getSnapshot()).paused) { note = "Game paused."; break; }
      // Do not strand a worker behind a missing section of path. Plan the
      // return before pickup and keep it until a connected drop succeeds.
      const home = target.isolated ? returnTo ?? returns.filter(p => allowed(member,p)).sort((a,b) => {
        const distance = (p: typeof a) => Math.abs(p.x-worldToTile(member.x)) + Math.abs(p.y-worldToTile(member.y));
        return distance(a)-distance(b);
      })[0] : undefined;
      if (target.isolated && !home) continue;
      attempts++;
      if (!(await moveStaff(ctx, member, target))) { note = "Some drops were blocked."; continue; }
      returnTo = home;
      drops++;
      // Wait for a real sweep. A successful drop alone proves nothing.
      const until = Math.min(end, Date.now() + 3500);
      do {
        await new Promise(resolve => setTimeout(resolve, 120));
        const live = await read();
        if (!live.some(exists)) {
          cleared.add(identity(target));
          break;
        }
      } while (Date.now() < until);
    }
    const after = (await ctx.client.getStaff()).find(s => s.id === id && sweeper(s));
    sweeps = Math.max(0, (after?.litterSwept ?? initial) - initial);
  } catch (err) {
    note = "Cleanup interrupted. " + String(err);
  }
  if (returnTo) {
    try {
      const member = (await ctx.client.getStaff()).find(s => s.id === id && sweeper(s));
      const returned = member && allowed(member,returnTo) && await moveStaff(ctx,member,returnTo);
      note += returned ? " Returned to connected paths." : " Check worker location. Return drop blocked.";
    } catch (err) {
      note += " Return interrupted. Check worker location. " + String(err);
    }
  }
  const vomit = targets.filter(t => cleared.has(identity(t)) && t.vomit).length;
  return { ok: hire || drops > 0, message: [
    (hire ? "Hired roaming handyman #" : "Handyman #") + id + ".",
    `${drops} drops, ${cleared.size} targeted items gone, ${sweeps} sweeps recorded.`,
    cleared.size ? "Cleared targets: " + composition(cleared.size, vomit) + "." : "",
    note,
  ].filter(Boolean).join(" ") };
}

/** One connected drop. No new hires, patrol changes, or persistent reservation
 * of the roaming worker. Recheck the backlog after waiting for the motor. */
export async function assistHotspot(ctx: LiveContext, workerId: number, zone: ZoneSummary): Promise<string> {
  const grid = await ctx.world.getGrid();
  const graph = cleaningGraph(grid, []);
  const [snapshot, staff, guests] = await Promise.all([
    ctx.client.getSnapshot(), ctx.client.getStaff(), ctx.client.getGuestsSummary(),
  ]);
  if (snapshot.paused || snapshot.scenario.status !== "inProgress") return "";
  const member = staff.find(s => s.id === workerId && sweeper(s) && s.patrolMode === "roam" &&
    !s.patrol?.length && s.x >= 0);
  if (!member || inZone({ x: worldToTile(member.x), y: worldToTile(member.y) }, zone)) return "";
  const old = (guests.litter ?? []).filter(p => inZone(p, zone) &&
    (p.observedTicks ?? 0) >= PERSISTENT_LITTER_TICKS);
  if (old.length < 6) return "";
  for (const p of old.sort((a,b) => b.observedTicks! - a.observedTicks!)) {
    const layer = litterLayer(grid, p);
    if (!layer || !graph.get(pointKey(p))?.layers?.has(layer)) continue;
    if (await moveStaff(ctx, member, { x: p.x, y: p.y, z: layer.pathZ })) {
      return "Roaming handyman #" + member.id + " dropped at old litter in zone #" + zone.id + ".";
    }
    break;
  }
  return "";
}
