import {
  RctColour,
  RideSetAppearanceType,
  type EngineActionCall,
  type TileXY,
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

/**
 * A repeatable source of numbers in [0, 1) for `seed`: the same seed always
 * gives the same sequence (FNV-1a to start, mulberry32 to continue).
 */
function seededRng(seed: string): () => number {
  let state = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    state = Math.imul(state ^ seed.charCodeAt(i), 16777619);
  }
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The seed for the `random` theme of a ride built at `site`. */
export function siteColorSeed(site: TileXY): string {
  return `${site.x},${site.y}`;
}

/**
 * Resolves a named color theme. `random` makes up a cohesive palette from
 * `seed`, so the same ride at the same place gets the same colours however
 * often its build is retried, and a benchmark run can be repeated.
 */
export function resolveColorTheme(theme: ColorTheme, seed: string): RideColorPalette {
  if (theme !== "random") {
    return COLOR_THEME_PALETTES[theme];
  }
  const rng = seededRng(seed);
  const used = new Set<number>();
  const trackMain = pickDistinct(RANDOM_VIBRANT_POOL, used, rng);
  const trackAdditional = pickDistinct(RANDOM_VIBRANT_POOL, used, rng);
  const trackSupports = pickDistinct(RANDOM_SUPPORT_POOL, new Set<number>(), rng);
  const vehicleBody = pickDistinct(RANDOM_VIBRANT_POOL, used, rng);
  const vehicleTrim = pickDistinct(RANDOM_VIBRANT_POOL, used, rng);
  const vehicleTertiary = pickDistinct(RANDOM_SUPPORT_POOL, new Set<number>(), rng);
  return { trackMain, trackAdditional, trackSupports, vehicleBody, vehicleTrim, vehicleTertiary };
}

function appearanceEntries(theme: ColorTheme, seed: string): Array<[number, number]> {
  const p = resolveColorTheme(theme, seed);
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
export function buildRideAppearanceCalls(rideId: number, theme: ColorTheme, seed: string): EngineActionCall[] {
  return appearanceEntries(theme, seed).map(([type, value]) => ({
    action: "ridesetappearance",
    args: { ride: rideId, type, value, index: 0 },
  }));
}

/** Emits `BuildStep` entries applying `theme` before opening a ride in a `BuildPlan`. */
export function buildRideAppearanceSteps(theme: ColorTheme, seed: string): BuildStep[] {
  return appearanceEntries(theme, seed).map(([type, value]) => ({
    kind: "configure",
    call: { action: "ridesetappearance", args: { type, value, index: 0 } },
    usesRide: true,
  }));
}
