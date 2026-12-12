import {
  StaffOrders, StaffType, describeEngineError,
  type LitterSummary, type StaffSummary, type ZoneSummary,
} from "@neuro-coaster/protocol";
import { cleaningGraph, key, sameSector } from "../../world/handyman.ts";
import type { ActionExecutionFeedback } from "../engine.ts";
import type { LiveContext } from "./context.ts";
import { moveHandyman } from "./patrols.ts";

const identity = (p: LitterSummary) => p.observationId!;
const sweeper = (s: StaffSummary) => s.staffType === "handyman" && (s.orders & 1) !== 0;
const allowed = (s: StaffSummary, p: LitterSummary) =>
  !s.patrol?.length || s.patrol.some(tile => key(tile) === key(p));

// Snapshot targets once. New litter appearing during a job belongs to the next pass.
export async function cleanLitter(ctx: LiveContext, staff: StaffSummary[], hire: boolean,
  staffId?: number, zone?: ZoneSummary): Promise<ActionExecutionFeedback> {
  const fail = (message: string) => ({ ok: false, message });
  if (hire && staffId !== undefined) return fail("Use clean_litter to reuse a handyman.");
  const workers = staff.filter(s => sweeper(s) && (staffId === undefined || s.id === staffId));
  if (!hire && !workers.length) return fail("Choose a sweeping handyman or use hire_cleanup.");
  if ((await ctx.client.getSnapshot()).paused) return fail("Resume the game before cleaning. Sweeping needs game time.");

  const grid = await ctx.world.getGrid();
  // Staff may cross one-way signs to reach visible litter.
  const graph = cleaningGraph(grid, [], undefined, true);
  const read = async () => (await ctx.client.getGuestsSummary()).litter ?? [];
  const targets = (await read()).flatMap(p => {
    if (p.observationId === undefined ||
      p.z === undefined || (zone && !sameSector(p, zone)) || !graph.has(key(p))) return [];
    const t = grid.get(p.x, p.y)!;
    // Peep placement needs the path's base Z, even on slopes and elevated paths.
    const z = p.z;
    const path = [t, ...(t.upperPaths ?? [])].find(l => z >= l.pathZ && z < l.pathZ + (l.pathSlopeDir === null ? 8 : 16));
    return path ? [{ ...p, z: path.pathZ }] : [];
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
  if (!worker) return fail("No litter inside that patrol. Choose another handyman or hire_cleanup.");
  const id = worker.id;
  const initial = worker.litterSwept ?? 0;
  let drops = 0, attempts = 0, sweeps = 0;
  const cleared = new Set<number>();
  let note = "";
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
      attempts++;
      if (!(await moveHandyman(ctx, member, target))) { note = "Some drops were blocked."; continue; }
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
  return { ok: hire || drops > 0, message: [
    (hire ? "Hired roaming handyman #" : "Handyman #") + id + ".",
    `${drops} drops, ${cleared.size} targeted items gone, ${sweeps} sweeps recorded.`,
    note, `Repeat clean_litter with staff_id ${id} if needed.`,
  ].filter(Boolean).join(" ") };
}
