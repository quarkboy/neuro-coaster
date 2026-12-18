import { StaffOrders, pointKey } from "@neuro-coaster/protocol";
import type { StaffSummary } from "@neuro-coaster/protocol";
import type { DirectorWorldView } from "../world/world-view.ts";

export const LITTER_WARNING = 40;

export function composition(total: number, vomit: number) {
  if (!total) return "";
  if (!vomit) return "rubbish only";
  return vomit === total ? "all vomit" : vomit + " vomit, " + (total - vomit) + " rubbish";
}

export function litterBrief(world: DirectorWorldView) {
  const items = world.guests.litter;
  if (!items) return "";
  const old = world.sanitation?.persistent;
  const details = [composition(items.length, items.filter(p => p.vomit).length),
    old && old + " observed for at least a week"].filter(Boolean);
  return "Litter: " + items.length + (details.length ? " (" + details.join(", ") + ")" : "") + ".";
}

function roaming(staff: StaffSummary[]) {
  return staff.filter(s => s.staffType === "handyman" && s.patrolMode === "roam" && (s.orders & StaffOrders.HANDYMAN_SWEEPING) && s.x >= 0);
}

export function workload(world: DirectorWorldView) {
  const report = world.sanitation;
  if (!report || report.previousPersistent === undefined) return [];
  const { persistent, previousPersistent: before } = report;
  const lines: string[] = [];
  if (persistent !== before) lines.push("Persistent litter over ~1 week: " + before + " → " + persistent + ".");
  const spare = roaming(world.staff)[0];
  if (spare && persistent >= 10 && before >= 10 && persistent >= before) {
    lines.push("Roaming #" + spare.id + " can join automatic routes with auto_patrol staff_id=" + spare.id + ".");
  }
  return lines;
}

export function rebalanceSummary(before: StaffSummary[], after: StaffSummary[]) {
  const cleaners = before.filter(s => s.staffType === "handyman");
  const automatic = cleaners.filter(s => !s.patrolMode || s.patrolMode === "auto");
  const changes: string[] = [];
  for (const s of automatic) {
    const current = after.find(a => a.id === s.id);
    if (!current) { changes.push("#" + s.id + " unavailable"); continue; }
    const old = new Set(s.patrol?.map(pointKey));
    const tiles = current.patrol ?? [];
    if (old.size !== tiles.length || tiles.some(p => !old.has(pointKey(p)))) {
      changes.push("#" + s.id + " " + (old.size === tiles.length ? "rerouted" : old.size + " → " + tiles.length + " tiles"));
    }
  }
  const excluded = (["roam", "manual"] as const).flatMap(mode => {
    const count = cleaners.filter(s => s.patrolMode === mode).length;
    return count ? [count + (mode === "roam" ? " roaming" : " manual")] : [];
  });
  return (changes.length ? "Changed routes: " + changes.slice(0, 4).join(", ") +
    (changes.length > 4 ? " and " + (changes.length - 4) + " more" : "") : "No routes changed") +
    ". " + automatic.length + " automatic " + (automatic.length === 1 ? "worker" : "workers") +
    (excluded.length ? ", " + excluded.join(" and ") + " excluded" : "") + ".";
}
