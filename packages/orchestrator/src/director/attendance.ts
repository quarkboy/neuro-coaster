import type { AttendanceSummary, AttendanceWeek, CampaignRow, ParkSnapshot } from "@neuro-coaster/protocol";
import type { DirectorWorldView } from "../world/world-view.ts";
import { formatDollars } from "./currency.ts";

const campaignNames = ["free entry", "ride voucher", "half-price entry", "food voucher", "park ads", "ride ads"];
const campaignName = (c: CampaignRow) =>
  (campaignNames[c.type] ?? "campaign") + (c.rideId === undefined ? "" : " #" + c.rideId);
const signed = (n: number) => n > 0 ? "+" + n : String(n);
const removals = (w: AttendanceWeek) => w.entries - w.net;

export function marketingSummary(a: AttendanceSummary) {
  const active = a.campaigns?.map(c =>
    `${campaignName(c)} (${c.weeksLeft} wk left, ${formatDollars(c.weeklyCost)}/wk)`).join(", ");
  return [
    `Marketing spent this month ${formatDollars(a.marketingSpend)}.`,
    a.previousMarketingSpend === undefined ? "" : `Previous month ${formatDollars(a.previousMarketingSpend)}.`,
    a.marketingForbidden ? "New campaigns forbidden." : "",
    a.campaigns === undefined ? "Active campaigns unavailable on this build." : `Active: ${active || "none"}.`,
  ].filter(Boolean).join(" ");
}

function flow(w: AttendanceWeek) {
  const out = removals(w);
  return `${w.entries} entries, ${out < 0 ? "exits unknown" : "~" + out + " exits"}, net ${signed(w.net)}`;
}

// Flat headcount alone is weak evidence for expansion when other conditions are shifting.
function plateau(weeks: AttendanceWeek[]) {
  const recent = weeks.slice(-3);
  if (recent.length < 3 || recent.some(w => w.guests < 100 || w.entries === 0 || removals(w) < 0 ||
      w.changes.includes("park closed") || Math.abs(w.net) > w.guests * 0.02)) return false;
  if (recent.some(w => !w.campaigns || w.changes.some(change => change !== "weather")) ||
      recent[0].rating - recent[2].rating >= 30 || recent.every(w => w.net < 0)) return false;
  const counts = [recent[0].guests - recent[0].net, ...recent.map(w => w.guests)];
  return Math.max(...counts) - Math.min(...counts) <= recent[0].guests * 0.03;
}

export function attendanceBrief(snapshot: ParkSnapshot) {
  const weeks = snapshot.attendance?.weeks;
  const last = weeks?.at(-1);
  if (!weeks || !last) return "";
  const hint = last.net < 0 && (weeks.at(-2)?.net ?? 0) < 0 ? "Two weekly declines." :
    plateau(weeks) ? "Possible plateau." : "";
  return `Last full week: ${flow(last)}. ${hint ? hint + " " : ""}Inspect attendance or retention.`;
}

function comparison(weeks: AttendanceWeek[]) {
  const usable = weeks.filter(w => w.campaigns && !w.changes.includes("ads") && !w.changes.includes("park closed"));
  const ads = usable.filter(w => w.campaigns!.length > 0);
  const baseline = usable.filter(w => !w.campaigns!.length);
  if (!ads.length || !baseline.length) return "Need full open weeks both with and without advertising to compare.";
  const mean = (rows: AttendanceWeek[]) => (rows.reduce((sum,w) => sum + w.entries, 0) / rows.length).toFixed(1);
  return `Mean entries/week with ads ${mean(ads)} (${ads.length} wk), without ${mean(baseline)} (${baseline.length} wk). Other changes can affect arrivals.`;
}

export function attendanceReport(snapshot: ParkSnapshot) {
  const a = snapshot.attendance;
  if (!a) return "Attendance history unavailable.";
  const lines = [`Attendance now ${snapshot.guests}, cumulative admissions ${a.admissions}.`, marketingSummary(a)];
  if (!a.weeks.length) return [...lines, "Collecting the first full week. Inspect retention for current guest feedback."].join("\n");
  lines.push("Full weeks since observation began, newest first. Estimated exits include other removals. Changes in brackets.");
  for (const [i, w] of [...a.weeks].reverse().entries()) {
    const campaigns = w.changes.includes("ads") ? "ad transition" :
      w.campaigns === undefined ? "ads unknown" : w.campaigns.map(campaignName).join(", ") || "no ads";
    const changes = w.changes.filter(c => c !== "ads");
    lines.push(`${i + 1} wk back: ${flow(w)}, ended ${w.guests}, rating ${w.rating}, ${campaigns}` +
      (changes.length ? " [" + changes.join(", ") + "]" : ""));
  }
  lines.push(comparison(a.weeks));
  const recent = a.weeks.slice(-3);
  const ratingDrop = recent[0].rating - recent.at(-1)!.rating;
  if (ratingDrop >= 30) lines.push(`Rating down ${ratingDrop} across recent weekly readings. Check retention and staff before expanding or advertising.`);
  else if (plateau(a.weeks)) lines.push("Possible attendance plateau over three weeks. Check retention and queues. If guests seem satisfied, try a different attraction and compare arrivals. Capacity is unknown.");
  else if (a.weeks.at(-1)!.net < 0) lines.push("Attendance fell. Inspect retention and compare entries with prior weeks before buying more ads.");
  return lines.join("\n");
}

export function retentionReport(world: DirectorWorldView, page: number) {
  const { guests, rides, snapshot } = world;
  const f = guests.retention;
  if (!f) return "Guest feedback unavailable.";
  if (!guests.totalInPark) return "No guests in the park to survey.";
  const money = !snapshot.attendance?.noMoney;
  const lines = [
    `Surveyed all ${guests.totalInPark} guests in the park. Happiness bar high (75%+) ${f.happy}, low (25% or less) ${f.unhappy}.`,
    `Thinking of going home ${f.wantHome}, long waits ${f.longWait}, navigation trouble ${guests.lostCount}. Counts can overlap.`,
    `Needs: hungry ${guests.hungryCount}, thirsty ${guests.thirstyCount}, toilet ${guests.toiletCount}, low energy ${guests.tiredCount}, nauseous ${guests.nauseousCount}.`,
  ];
  const n = f.navigation;
  const targets = n.targets.flatMap(t => {
    const ride = rides.find(r => r.id === t.id);
    return ride ? [`#${ride.id} ${ride.name} (${t.count})`] : [];
  });
  lines.push(`Navigation complaints by thought: lost ${n.lost}, cannot find exit ${n.exit}, cannot find destination ${n.destination}.`);
  if (targets.length) lines.push("Hard to find: " + targets.slice(0,4).join(", "));
  if (guests.lostCount) lines.push(`Of those reporting navigation trouble, ${n.unhappy} have low happiness, ${n.hungry} are hungry, ${n.thirsty} are thirsty and ${n.wantHome} want to go home.`);
  if (f.unhappy) lines.push(`Of ${f.unhappy} guests with low happiness, ${n.unhappyHungry} are hungry and ${n.unhappyHome} want to go home.`);
  if (money) {
    lines.push(`Cash: none ${f.noCash}, under $5 but positive ${f.lowCash}, $5+ ${guests.totalInPark-f.noCash-f.lowCash}.`,
      `Price objections ${f.priceObjections}, unable to afford ${f.cannotAfford}. Thoughts cannot establish why guests left.`);
    if (f.products.length) lines.push("Item price objections: " + f.products.map(p => p.product.replaceAll("_", " ") + " " + p.count).join(", "));
  }
  const popular = snapshot.attendance?.weeks.at(-1)?.popular;
  if (popular?.length) lines.push("Most visits last full week: " + popular.map(r => `#${r.id} ${r.name} (${r.visits})`).join(", "));
  const rows = f.rideFeedback.flatMap(r => {
    const ride = rides.find(x => x.id === r.id);
    if (!ride || (!money && !r.waits)) return [];
    const price = money ? ` ${formatDollars(ride.price[0] ?? 0)} — expensive ${r.expensive}, can't afford ${r.unaffordable}, good value ${r.goodValue},` : "";
    return [{ count: r.waits + (money ? r.expensive + r.unaffordable : 0),
      text: `#${ride.id} ${ride.name}${price} long waits ${r.waits}` }];
  }).sort((a,b) => b.count - a.count);
  const pages = Math.ceil(rows.length / 5);
  const current = Math.max(1, Math.min(page, pages));
  lines.push(...rows.slice((current-1)*5, current*5).map(r => r.text));
  if (pages > 1) lines.push(`Ride feedback page ${current}/${pages}. Use inspect_park topic retention with page.`);
  return lines.join("\n");
}
