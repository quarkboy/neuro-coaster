import type { LoadedObjectSummary, RideSummary } from "@neuro-coaster/protocol";

// OpenRCT2 ShopItem.cpp flags IS_FOOD / IS_DRINK. Excludes packaging, vouchers and souvenirs.
const foodAndDrink = new Set([
  5, 6, 7, 8, 9, 13, 15, 16, 17, 19, 21, 22, 24, 25,
  35, 36, 37, 38, 40, 41, 42, 43, 44, 45, 46, 47, 48, 52,
]);

/** NewCampaign::GetShopItems lists distinct products in ShopItem order, independent of language. */
export function foodVouchers(rides: RideSummary[], objects: LoadedObjectSummary[]) {
  const entries = new Map(objects.map(o => [o.index, o]));
  const stalls = new Map<number, number>();
  const items = new Set<number>();
  for (const ride of rides) {
    if (ride.status !== "open" || !ride.operation) continue;
    const entry = entries.get(ride.operation.objectIndex);
    for (const item of [entry?.shopItem, entry?.shopItemSecondary]) {
      if (item === undefined || !foodAndDrink.has(item)) continue;
      items.add(item);
      if (!stalls.has(ride.id)) stalls.set(ride.id, item);
    }
  }
  return { stalls, menu: [...items].sort((a, b) => a - b) };
}
