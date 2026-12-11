import {
  RctColour,
  RideSetAppearanceType,
  type EngineActionCall,
} from "@neuro-coaster/protocol";
import type { BuildStep } from "./build-plan.ts";

export const COLOR_THEMES = ["classic", "neon", "pastel", "goth", "wood", "random"] as const;
export type ColorTheme = (typeof COLOR_THEMES)[number];

export interface RideColorPalette {
  trackMain: number;
  trackAdditional: number;
  trackSupports: number;
  vehicleBody: number;
  vehicleTrim: number;
  vehicleTertiary: number;
}

export const COLOR_THEME_PALETTES: Record<Exclude<ColorTheme, "random">, RideColorPalette> = {
  classic: {
    trackMain: RctColour.BRIGHT_RED,
    trackAdditional: RctColour.WHITE,
    trackSupports: RctColour.GREY,
    vehicleBody: RctColour.BRIGHT_YELLOW,
    vehicleTrim: RctColour.BRIGHT_RED,
    vehicleTertiary: RctColour.WHITE,
  },
  neon: {
    trackMain: RctColour.BRIGHT_PURPLE,
    trackAdditional: RctColour.BRIGHT_PINK,
    trackSupports: RctColour.BLACK,
    vehicleBody: RctColour.BRIGHT_GREEN,
    vehicleTrim: RctColour.BRIGHT_YELLOW,
    vehicleTertiary: RctColour.ICY_BLUE,
  },
  pastel: {
    trackMain: RctColour.LIGHT_PINK,
    trackAdditional: RctColour.ICY_BLUE,
    trackSupports: RctColour.WHITE,
    vehicleBody: RctColour.LIGHT_PURPLE,
    vehicleTrim: RctColour.LIGHT_WATER,
    vehicleTertiary: RctColour.YELLOW,
  },
  goth: {
    trackMain: RctColour.BLACK,
    trackAdditional: RctColour.BORDEAUX_RED,
    trackSupports: RctColour.DARK_PURPLE,
    vehicleBody: RctColour.BLACK,
    vehicleTrim: RctColour.SATURATED_RED,
    vehicleTertiary: RctColour.GREY,
  },
  wood: {
    trackMain: RctColour.SATURATED_BROWN,
    trackAdditional: RctColour.LIGHT_BROWN,
    trackSupports: RctColour.DARK_BROWN,
    vehicleBody: RctColour.DARK_GREEN,
    vehicleTrim: RctColour.DARK_YELLOW,
    vehicleTertiary: RctColour.WHITE,
  },
};

const RANDOM_VIBRANT_POOL: readonly number[] = [
  RctColour.BRIGHT_RED,
  RctColour.LIGHT_ORANGE,
  RctColour.DARK_ORANGE,
  RctColour.BRIGHT_YELLOW,
  RctColour.BRIGHT_GREEN,
  RctColour.SATURATED_GREEN,
  RctColour.LIGHT_WATER,
  RctColour.LIGHT_BLUE,
  RctColour.ICY_BLUE,
  RctColour.BRIGHT_PURPLE,
  RctColour.BRIGHT_PINK,
  RctColour.BORDEAUX_RED,
];

const RANDOM_SUPPORT_POOL: readonly number[] = [
  RctColour.BLACK,
  RctColour.GREY,
  RctColour.WHITE,
  RctColour.DARK_BROWN,
  RctColour.DARK_BLUE,
];

function pickDistinct(pool: readonly number[], used: Set<number>, rng: () => number): number {
  const candidates = pool.filter((c) => !used.has(c));
  const source = candidates.length > 0 ? candidates : pool;
  const idx = Math.min(source.length - 1, Math.max(0, Math.floor(rng() * source.length)));
  const chosen = source[idx] ?? RctColour.WHITE;
  used.add(chosen);
  return chosen;
}

/** Resolves a named color theme (or generates a cohesive random 0..31 palette). */
export function resolveColorTheme(theme: ColorTheme, rng: () => number = Math.random): RideColorPalette {
  if (theme !== "random") {
    return COLOR_THEME_PALETTES[theme];
  }
  const used = new Set<number>();
  const trackMain = pickDistinct(RANDOM_VIBRANT_POOL, used, rng);
  const trackAdditional = pickDistinct(RANDOM_VIBRANT_POOL, used, rng);
  const trackSupports = pickDistinct(RANDOM_SUPPORT_POOL, new Set<number>(), rng);
  const vehicleBody = pickDistinct(RANDOM_VIBRANT_POOL, used, rng);
  const vehicleTrim = pickDistinct(RANDOM_VIBRANT_POOL, used, rng);
  const vehicleTertiary = pickDistinct(RANDOM_SUPPORT_POOL, new Set<number>(), rng);
  return { trackMain, trackAdditional, trackSupports, vehicleBody, vehicleTrim, vehicleTertiary };
}

function appearanceEntries(theme: ColorTheme, rng?: () => number): Array<[number, number]> {
  const p = resolveColorTheme(theme, rng);
  return [
    [RideSetAppearanceType.TRACK_COLOUR_MAIN, p.trackMain],
    [RideSetAppearanceType.TRACK_COLOUR_ADDITIONAL, p.trackAdditional],
    [RideSetAppearanceType.TRACK_COLOUR_SUPPORTS, p.trackSupports],
    [RideSetAppearanceType.VEHICLE_COLOUR_BODY, p.vehicleBody],
    [RideSetAppearanceType.VEHICLE_COLOUR_TRIM, p.vehicleTrim],
    [RideSetAppearanceType.VEHICLE_COLOUR_TERTIARY, p.vehicleTertiary],
  ];
}

/** Emits `ridesetappearance` game actions applying all 6 palette channels on scheme index 0. */
export function buildRideAppearanceCalls(
  rideId: number,
  theme: ColorTheme,
  rng?: () => number,
): EngineActionCall[] {
  return appearanceEntries(theme, rng).map(([type, value]) => ({
    action: "ridesetappearance",
    args: { ride: rideId, type, value, index: 0 },
  }));
}

/** Emits `BuildStep` entries applying `theme` before opening a ride in a `BuildPlan`. */
export function buildRideAppearanceSteps(theme: ColorTheme, rng?: () => number): BuildStep[] {
  return appearanceEntries(theme, rng).map(([type, value]) => ({
    kind: "configure",
    call: { action: "ridesetappearance", args: { type, value, index: 0 } },
    usesRide: true,
  }));
}
