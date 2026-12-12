import type { CampaignRow } from "@neuro-coaster/protocol";
import { AttendanceHistory } from "./attendance-history.ts";

let history = new AttendanceHistory();
export function resetAttendance() { history = new AttendanceHistory(); }

function campaigns() {
  return (park as Park & { activeMarketingCampaigns?: CampaignRow[] }).activeMarketingCampaigns;
}

export function sampleAttendance() {
  history.observe({
    tick: date.ticksElapsed, admissions: park.totalAdmissions, guests: park.guests, rating: park.rating,
    weather: climate.current.weather, open: park.getFlag("open"), fee: park.entranceFee,
    rides: map.rides.length, campaigns: campaigns(),
  }, () => map.rides.filter(r => r.classification === "ride").map(r => ({
    id: r.id, type: r.type, name: r.name, totalCustomers: r.totalCustomers, price: r.price[0],
  })));
}

export function readAttendance() {
  const [current, previous] = park.getMonthlyExpenditure("marketing");
  return {
    admissions: park.totalAdmissions, weeks: history.weeks, campaigns: campaigns(),
    marketingSpend: -(current ?? 0),
    previousMarketingSpend: previous === undefined ? undefined : -previous,
    noMoney: park.getFlag("noMoney"), marketingForbidden: park.getFlag("forbidMarketingCampaigns"),
  };
}
