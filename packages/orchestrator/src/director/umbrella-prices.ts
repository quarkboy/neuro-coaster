import { RideType, type RideSummary } from "@neuro-coaster/protocol";

export const RAIN_UMBRELLA_PRICE = 200; // tenths of a dollar

export function isRaining(weather: string): boolean {
  return weather === "rain" || weather === "heavyRain" || weather === "thunder";
}

// Ride IDs can be reused after demolition. Include the site when available.
export function kioskKey(ride: RideSummary): string {
  const site = ride.stations[0];
  return site ? `${ride.id}:${site.x},${site.y},${site.z}` : String(ride.id);
}

export function kioskPrices(rides: readonly RideSummary[]): Map<string, number> {
  const prices = new Map<string, number>();
  for (const ride of rides) {
    const price = ride.price[1];
    if (ride.type === RideType.INFORMATION_KIOSK && price !== undefined) {
      prices.set(kioskKey(ride), price);
    }
  }
  return prices;
}
