import fs from "node:fs";
import path from "node:path";
import {
  CLEARANCE_Z,
  LAND_STEP_Z,
  RideDepartFlag,
  RideMode,
  RideModifyType,
  RideSetSetting,
  RideSetVehicleType,
  RideStatus,
  TrackPlaceFlag,
  describeEngineError,
  dirDelta,
  manhattan,
  tileKey,
  tileToWorld,
  worldToTile,
  type CoasterDiagnostic,
  type CoasterRideSpec,
  type CoasterSimPieceInput,
  type CoasterSimResult,
  type EngineActionCall,
  type EngineActionResult,
  type ExecuteBatchResult,
  type GuestHeatCell,
  type InventedRideInfo,
  type RideRatingTuple,
  type RideTrackPieceInfo,
  type TrackSegmentInfo,
} from "@neuro-coaster/protocol";
import type { IpcClient } from "../bridge/ipc-client.ts";
import type { BuildStep } from "../solver/build-plan.ts";
import { buildRideAppearanceCalls, type ColorTheme } from "../solver/color-themes.ts";
import { pathTileToActionCall, type FootpathStyleConfig } from "../solver/pathfinder.ts";
import { walkTrack, type PieceTile, type TrackHead } from "../solver/track-walker.ts";
import type { Stage } from "../stage/stage.ts";
import type { TileGrid } from "../world/tile-grid.ts";
import { evaluateMacroAttractors, scanSpatialAttractors } from "./attractors.ts";
import {
  addOccupiedSpans,
  buildOccupiedSpans,
  getSupportedMacroElements,
  isTrackFootprintClear,
  maxTrackHeightZ,
  walkMacroElement,
  walkMacroSpecs,
  type DraftSection,
  type MacroCategory,
  type MacroElementDef,
  type MacroPieceSpec,
  type OccupiedTrackSpans,
  type TrackClearanceOptions,
} from "./catalog.ts";
import {
  analyzeCoasterSimulation,
  applyCoasterFix,
  type CoasterFix,
} from "./diagnostics.ts";
import { computePieceTimeline, findDuelingNearMisses, type TrackTimedPoint } from "./dueling.ts";
import { canCloseCircuit, findReturnToStationPath } from "./router.ts";
import {
  CUSTOM_STATION_TYPES,
  plannedPathTilesToSpans,
  routeStationPaths,
  type CustomCoasterStationSite,
} from "./station-sites.ts";

export type CoasterModeName = "continuous_circuit" | "powered_launch" | "reverse_incline";

export interface CoasterElementOption {
  choice: number;
  kind: "macro" | "close_circuit";
  macroId?: string;
  label: string;
  category: MacroCategory | "close";
  preview: string;
  warning?: string;
  pieces: CoasterSimPieceInput[];
  macroSpecs: MacroPieceSpec[];
  nextHead: TrackHead;
}

export interface CoasterBuilderView {
  stepId: number;
  rideId: number;
  rideName: string;
  rideTypeName: string;
  sectionCount: number;
  pieceCount: number;
  isClosed: boolean;
  canCloseNow: boolean;
  head: TrackHead;
  headSpeedMph: number;
  headHeightFt: number;
  distanceToStationTiles: number;
  liftSpeedMph: number;
  launchSpeedMph: number;
  numTrains: number;
  numCarsPerTrain: number;
  mode: CoasterModeName;
  sim: {
    completedCircuit: boolean;
    reachedEnd: boolean;
    stalled: boolean;
    crashed: boolean;
    stationOverspeed: boolean;
    maxSpeedMph: number;
    maxPositiveG: number;
    minVerticalG: number;
    maxLateralG: number;
    ratings?: RideRatingTuple;
    rideLengthMeters: number;
    drops: number;
    inversions: number;
  };
  diagnostics: CoasterDiagnostic[];
  fixes: CoasterFix[];
  options: Array<
    Pick<CoasterElementOption, "choice" | "kind" | "macroId" | "label" | "category" | "preview" | "warning">
  >;
}

export interface CoasterTuneOptions {
  liftSpeedMph?: number;
  launchSpeedMph?: number;
  trains?: number;
  carsPerTrain?: number;
  mode?: CoasterModeName;
}

export interface FinishCoasterOptions {
  name: string;
  priceTenths?: number;
  colorTheme?: ColorTheme;
  openImmediately: boolean;
  saveTd6?: boolean;
  savedTracksDir?: string;
  chaosEnabled?: boolean;
}

export interface SyncPartnerInfo {
  rideId: number;
  name: string;
  timeline: TrackTimedPoint[];
}

export interface CoasterDraftDeps {
  client: IpcClient;
  getGrid: () => Promise<TileGrid>;
  stage: Stage;
  segmentsByType: Map<number, TrackSegmentInfo>;
  pathStyle: FootpathStyleConfig;
  existingTracks?: RideTrackPieceInfo[];
  heatCells?: GuestHeatCell[];
  syncPartner?: SyncPartnerInfo;
}

const MAX_MACRO_OPTIONS = 8;
const RESERVED_HUT_CLEARANCE_Z = 56; // Matches OpenRCT2 kRideEntranceHeight (7 * kCoordsZStep)

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function headsMatch(a: TrackHead, b: TrackHead): boolean {
  return a.x === b.x && a.y === b.y && a.z === b.z && (a.direction & 3) === (b.direction & 3);
}

function toMacroSpecs(pieces: readonly CoasterSimPieceInput[]): MacroPieceSpec[] {
  return pieces.map((p) => ({
    type: p.type,
    ...(p.hasChain ? { hasChain: true } : {}),
    ...(p.brakeSpeed !== undefined ? { brakeSpeed: p.brakeSpeed } : {}),
    ...(p.seatRotation !== undefined ? { seatRotation: p.seatRotation } : {}),
  }));
}

function simPieceToTrackPlaceCall(
  rideId: number,
  rideType: number,
  piece: CoasterSimPieceInput,
): EngineActionCall {
  return {
    action: "trackplace",
    args: {
      x: piece.x,
      y: piece.y,
      z: piece.z,
      direction: piece.direction,
      ride: rideId,
      trackType: piece.type,
      rideType,
      brakeSpeed: piece.brakeSpeed ?? 0,
      colour: 0,
      seatRotation: piece.seatRotation ?? 0,
      trackPlaceFlags: piece.hasChain ? TrackPlaceFlag.CHAIN_LIFT : 0,
      isFromTrackDesign: false,
    },
  };
}

function simPieceToTrackRemoveCall(piece: CoasterSimPieceInput): EngineActionCall {
  return {
    action: "trackremove",
    args: {
      x: piece.x,
      y: piece.y,
      z: piece.z,
      direction: piece.direction,
      trackType: piece.type,
      sequence: 0,
    },
  };
}

function simPieceToTrackPlaceStep(rideId: number, rideType: number, piece: CoasterSimPieceInput): BuildStep {
  return {
    kind: "track",
    tile: { x: worldToTile(piece.x), y: worldToTile(piece.y) },
    z: piece.z,
    call: simPieceToTrackPlaceCall(rideId, rideType, piece),
    usesRide: true,
  };
}

function simPieceToTrackRemoveStep(piece: CoasterSimPieceInput): BuildStep {
  return {
    kind: "demolish",
    tile: { x: worldToTile(piece.x), y: worldToTile(piece.y) },
    z: piece.z,
    call: simPieceToTrackRemoveCall(piece),
    usesRide: true,
  };
}

async function executeStagedSteps(
  client: IpcClient,
  stage: Stage,
  steps: readonly BuildStep[],
  stopOnError: boolean,
): Promise<ExecuteBatchResult> {
  if (steps.length === 0) return { results: [], completedCount: 0 };
  if (stage.instant) {
    return client.executeBatch(steps.map((s) => s.call), stopOnError);
  }
  const results: EngineActionResult[] = [];
  let completedCount = 0;
  try {
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i]!;
      await stage.presentBuildStep(step, { index: i, total: steps.length });
      const res = (await client.executeBatch([step.call], true)).results[0] ?? {
        ok: false,
        error: 1,
        cost: 0,
      };
      results.push(res);
      if (res.ok) {
        completedCount++;
      } else if (stopOnError) {
        break;
      }
    }
  } finally {
    await stage.setHighlight([]).catch(() => {});
  }
  return { results, completedCount };
}

function modeToRideModeCode(mode: CoasterModeName, spec: CoasterRideSpec): number | null {
  const supported = new Set(spec.modes);
  if (mode === "continuous_circuit") {
    if (supported.has(RideMode.CONTINUOUS_CIRCUIT)) return RideMode.CONTINUOUS_CIRCUIT;
    if (supported.has(RideMode.CONTINUOUS_CIRCUIT_BLOCK_SECTIONED)) {
      return RideMode.CONTINUOUS_CIRCUIT_BLOCK_SECTIONED;
    }
    return spec.defaultMode;
  }
  if (mode === "reverse_incline") {
    return supported.has(RideMode.REVERSE_INCLINE_LAUNCHED_SHUTTLE)
      ? RideMode.REVERSE_INCLINE_LAUNCHED_SHUTTLE
      : null;
  }
  for (const cand of [
    RideMode.POWERED_LAUNCH_PASSTHROUGH,
    RideMode.POWERED_LAUNCH,
    RideMode.LIM_POWERED_LAUNCH,
    RideMode.POWERED_LAUNCH_BLOCK_SECTIONED,
  ]) {
    if (supported.has(cand)) return cand;
  }
  return null;
}

function rideModeCodeToName(code: number): CoasterModeName {
  if (code === RideMode.REVERSE_INCLINE_LAUNCHED_SHUTTLE) return "reverse_incline";
  if (
    code === RideMode.POWERED_LAUNCH_PASSTHROUGH ||
    code === RideMode.POWERED_LAUNCH ||
    code === RideMode.LIM_POWERED_LAUNCH ||
    code === RideMode.POWERED_LAUNCH_BLOCK_SECTIONED
  ) {
    return "powered_launch";
  }
  return "continuous_circuit";
}

function formatRatingsShort(r: RideRatingTuple | undefined): string {
  if (!r) return "";
  return `E=${(r.excitement / 100).toFixed(2)} I=${(r.intensity / 100).toFixed(2)} N=${(r.nausea / 100).toFixed(2)}`;
}

function simWarningLabel(sim: CoasterSimResult): string | undefined {
  if (sim.stalled) return "stalls";
  if (sim.crashed) return "crashes";
  if (sim.stationOverspeed) return "station overspeed";
  if (sim.maxLateralG > 2.8) return `fatal lat-G (${sim.maxLateralG.toFixed(1)}G)`;
  if (sim.maxLateralG > 2.4) return `high lat-G (${sim.maxLateralG.toFixed(1)}G)`;
  return undefined;
}

function slugifyFilename(name: string): string {
  const cleaned = name
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned.length > 0 ? cleaned.slice(0, 40) : "NeuroCustomCoaster";
}

/**
 * Manages one live custom coaster draft on the active park map: places the
 * 4-tile station, validates reachability, pre-simulates candidate next
 * elements, executes live `trackplace`/`trackremove` edits, applies fixes,
 * and finishes with huts, paths, status, and optional `.td6` export.
 */
export class CoasterDraftSession {
  readonly rideId: number;
  readonly rideItem: InventedRideInfo;
  readonly spec: CoasterRideSpec;
  readonly site: CustomCoasterStationSite;
  readonly origin: TrackHead;

  private readonly deps: CoasterDraftDeps;
  private readonly clearanceOpts: TrackClearanceOptions;
  private rideName: string;
  private stepId = 0;
  private sections: DraftSection[] = [];
  private pieces: CoasterSimPieceInput[] = [];
  private occupiedSpans: OccupiedTrackSpans = new Map();
  private head: TrackHead;
  private isClosed = false;
  private canCloseNow = false;

  private modeCode: number;
  private liftSpeedMph: number;
  private launchSpeedMph = 30;
  private numTrains = 1;
  private numCarsPerTrain: number;

  private lastSim!: CoasterSimResult;
  private diagnostics: CoasterDiagnostic[] = [];
  private fixes: CoasterFix[] = [];
  private candidateOptions: CoasterElementOption[] = [];

  private constructor(
    deps: CoasterDraftDeps,
    rideId: number,
    rideName: string,
    site: CustomCoasterStationSite,
    stationPieces: CoasterSimPieceInput[],
    stationSection: DraftSection,
    head: TrackHead,
  ) {
    this.deps = deps;
    this.rideId = rideId;
    this.rideName = rideName;
    this.rideItem = site.rideItem;
    this.spec = site.spec;
    this.site = site;
    this.origin = { ...site.origin };
    this.pieces = stationPieces;
    this.sections = [stationSection];
    this.head = head;
    this.modeCode = site.spec.defaultMode;
    this.liftSpeedMph = Math.max(site.spec.liftSpeedMin, site.spec.liftSpeedDefault);
    this.numCarsPerTrain = clamp(4, site.spec.minCarsPerTrain, site.spec.maxCarsPerTrain);
    this.clearanceOpts = { maxHeightAboveGroundZ: maxTrackHeightZ(site.spec) };
  }

  /** Creates the live ride, places the 4-tile station, and enters `COASTER_BUILDER`. */
  static async start(
    deps: CoasterDraftDeps,
    site: CustomCoasterStationSite,
    opts: { name?: string; priceTenths?: number; colorTheme?: ColorTheme } = {},
  ): Promise<
    | { ok: true; session: CoasterDraftSession; view: CoasterBuilderView; cost: number }
    | { ok: false; error: string }
  > {
    const caps = await deps.client.coasterCapabilities();
    if (!caps.available) {
      return {
        ok: false,
        error: "Custom coaster builder requires the patched OpenRCT2 build (`scripts/build-openrct2.sh`).",
      };
    }

    const walkedStation = walkTrack(CUSTOM_STATION_TYPES, deps.segmentsByType, site.origin);
    if (!walkedStation) {
      return { ok: false, error: "Station track segment geometry unavailable for this coaster type." };
    }

    const created = await deps.client.executeBatch([
      {
        action: "ridecreate",
        args: {
          rideType: site.rideItem.rideType,
          rideObject: site.rideItem.objectIndex,
          entranceObject: 0,
          colour1: 0,
          colour2: 0,
          inspectionInterval: 2,
        },
      },
    ]);
    const rideRes = created.results[0];
    const rideId = rideRes?.data?.ride;
    if (!rideRes?.ok || typeof rideId !== "number") {
      return { ok: false, error: describeEngineError(created.results) };
    }

    let totalCost = rideRes.cost;
    const demolishDraft = async (): Promise<void> => {
      await deps.client.executeBatch(
        [{ action: "ridedemolish", args: { ride: rideId, modifyType: RideModifyType.DEMOLISH } }],
        false,
      );
    };

    const rideName = opts.name?.trim() || `Custom ${site.rideItem.name}`.slice(0, 32);
    const configCalls: EngineActionCall[] = [
      { action: "ridesetname", args: { ride: rideId, name: rideName } },
    ];
    if (opts.priceTenths !== undefined) {
      configCalls.push({
        action: "ridesetprice",
        args: { ride: rideId, price: opts.priceTenths, isPrimaryPrice: true },
      });
    }
    if (opts.colorTheme !== undefined) {
      configCalls.push(...buildRideAppearanceCalls(rideId, opts.colorTheme));
    }
    await deps.client.executeBatch(configCalls, false);

    const stationPieces: CoasterSimPieceInput[] = walkedStation.pieces.map((wp, i) => ({
      type: CUSTOM_STATION_TYPES[i]!,
      x: wp.x,
      y: wp.y,
      z: wp.z,
      direction: wp.direction,
    }));

    const placeSteps = stationPieces.map((p) => simPieceToTrackPlaceStep(rideId, site.rideItem.rideType, p));
    const placed = await executeStagedSteps(deps.client, deps.stage, placeSteps, true);
    if (placed.completedCount !== placeSteps.length) {
      await demolishDraft();
      return { ok: false, error: describeEngineError(placed.results) };
    }
    for (const r of placed.results) totalCost += r.cost;

    const stationSection: DraftSection = {
      id: "station",
      label: "Station (4 tiles)",
      category: "station",
      pieces: toMacroSpecs(stationPieces),
      startIndex: 0,
      endIndex: stationPieces.length,
    };

    const session = new CoasterDraftSession(
      deps,
      rideId,
      rideName,
      site,
      stationPieces,
      stationSection,
      walkedStation.end,
    );

    await session.focusOnHead();
    const view = await session.refreshState();
    return { ok: true, session, view, cost: totalCost };
  }

  getView(): CoasterBuilderView {
    return this.toView();
  }

  private async focusOnHead(): Promise<void> {
    await this.deps.stage.focus({ x: this.head.x, y: this.head.y, z: this.head.z });
    await this.deps.stage.setHighlight([
      { x: worldToTile(this.head.x), y: worldToTile(this.head.y) },
      { x: worldToTile(this.origin.x), y: worldToTile(this.origin.y) },
    ]);
  }

  private rebuildOccupiedSpans(): void {
    const walked = walkTrack(
      this.pieces.map((p) => p.type),
      this.deps.segmentsByType,
      this.origin,
    );
    const allTiles: PieceTile[] = walked ? walked.pieces.flatMap((wp) => wp.tiles) : [];
    // Reserve the entrance/exit hut tiles and planned queue/exit path clearance so drafted track never blocks future huts or paths.
    allTiles.push(
      {
        x: this.site.entrance.x,
        y: this.site.entrance.y,
        lowZ: this.origin.z,
        highZ: this.origin.z + RESERVED_HUT_CLEARANCE_Z,
      },
      {
        x: this.site.exit.x,
        y: this.site.exit.y,
        lowZ: this.origin.z,
        highZ: this.origin.z + RESERVED_HUT_CLEARANCE_Z,
      },
      ...plannedPathTilesToSpans(this.site),
    );
    this.occupiedSpans = buildOccupiedSpans(allTiles);
  }

  private async simulatePieces(pieces: readonly CoasterSimPieceInput[]): Promise<CoasterSimResult> {
    return this.deps.client.coasterSimulate({
      rideType: this.rideItem.rideType,
      rideObject: this.rideItem.objectIndex,
      pieces: [...pieces],
      mode: this.modeCode,
      liftSpeed: this.liftSpeedMph,
      launchSpeed: this.launchSpeedMph,
      numTrains: this.numTrains,
      numCarsPerTrain: this.numCarsPerTrain,
      includeParkTerrain: true,
      excludeRideId: this.rideId,
      ignoreClearance: false,
    });
  }

  private rankMacroCandidates(allMacros: MacroElementDef[]): MacroElementDef[] {
    const userSections = Math.max(0, this.sections.length - 1);
    const speed = this.lastSim.headSpeedMph;
    const heightRelZ = this.head.z - this.origin.z;

    const scoreMacro = (m: MacroElementDef): number => {
      if (userSections === 0) {
        if (m.category === "lift") return m.id === "lift_medium" ? 120 : m.id === "lift_short" ? 115 : 105;
        if (m.id === "booster_run") return 95;
        if (m.category === "straight") return 80;
        if (m.category === "turn") return 70;
        return 10;
      }

      if (speed < 14 && heightRelZ > 8) {
        if (m.id === "drop_steep_medium") return 120;
        if (m.id === "drop_gentle_medium") return 115;
        if (m.id === "drop_gentle_short") return 110;
        if (m.id === "drop_steep_tall") return 105;
        if (m.category === "turn") return 85;
        if (m.category === "lift") return 75;
        if (m.category === "straight") return 65;
        return 20;
      }

      if (speed >= 20) {
        if (m.category === "inversion") return 112;
        if (m.id.startsWith("banked_")) return 108;
        if (m.category === "hill") return 104;
        if (m.category === "helix") return 95;
        if (m.category === "turn") return 88;
        if (m.id === "s_bend_left" || m.id === "s_bend_right") return 82;
        if (m.id === "on_ride_photo") return 78;
        if (m.category === "brakes") return 72;
        if (m.category === "drop") return 68;
        if (m.category === "straight") return 60;
        return 45;
      }

      if (m.category === "lift") return 95;
      if (m.category === "turn") return 90;
      if (m.category === "drop") return 85;
      if (m.category === "hill") return 80;
      if (m.category === "straight") return 70;
      return 50;
    };

    return [...allMacros].sort((a, b) => scoreMacro(b) - scoreMacro(a));
  }

  async refreshState(): Promise<CoasterBuilderView> {
    const grid = await this.deps.getGrid();
    this.stepId++;
    this.rebuildOccupiedSpans();
    this.lastSim = await this.simulatePieces(this.pieces);

    const userSections = Math.max(0, this.sections.length - 1);
    const closeRoute =
      !this.isClosed && userSections >= 1
        ? findReturnToStationPath(
            grid,
            this.head,
            this.origin,
            this.spec,
            this.deps.segmentsByType,
            this.occupiedSpans,
            {
              maxNodes: 6000,
              allowChainClimb: true,
              brakeRunTiles: 2,
              maxHeightAboveGroundZ: this.clearanceOpts.maxHeightAboveGroundZ,
            },
          )
        : null;

    this.canCloseNow = Boolean(closeRoute?.found);

    const analysis = analyzeCoasterSimulation(
      {
        origin: this.origin,
        sections: this.sections,
        pieces: this.pieces,
        liftSpeed: this.liftSpeedMph,
        spec: this.spec,
      },
      this.lastSim,
      { returnRouteFound: this.isClosed ? true : userSections === 0 ? true : this.canCloseNow },
    );
    this.diagnostics = analysis.diagnostics;
    this.fixes = analysis.fixes;

    const options: CoasterElementOption[] = [];
    if (!this.isClosed) {
      const attractors = scanSpatialAttractors(
        grid,
        this.deps.existingTracks ?? [],
        this.deps.heatCells ?? [],
        this.rideId,
      );
      const supportedMacros = getSupportedMacroElements(this.spec, this.deps.segmentsByType);
      const rankedMacros = this.rankMacroCandidates(supportedMacros);
      const rawOptions: Array<{ opt: CoasterElementOption; starScore: number }> = [];

      for (const macro of rankedMacros) {
        if (rawOptions.length >= MAX_MACRO_OPTIONS) break;
        if (macro.minEntrySpeedMph && this.lastSim.headSpeedMph < macro.minEntrySpeedMph) {
          continue;
        }

        const walked = walkMacroElement(this.head, macro, this.deps.segmentsByType);
        if (!walked) continue;
        if (!isTrackFootprintClear(grid, walked.tiles, this.occupiedSpans, this.clearanceOpts)) {
          continue;
        }

        const extendedSpans: OccupiedTrackSpans = new Map();
        for (const [k, list] of this.occupiedSpans) {
          extendedSpans.set(k, list.map((s) => ({ ...s })));
        }
        addOccupiedSpans(extendedSpans, walked.tiles);

        if (
          !canCloseCircuit(grid, walked.next, this.origin, this.spec, this.deps.segmentsByType, extendedSpans, {
            maxNodes: 2500,
            allowChainClimb: true,
            maxHeightAboveGroundZ: this.clearanceOpts.maxHeightAboveGroundZ,
          })
        ) {
          continue;
        }

        const candPieces = [...this.pieces, ...walked.pieces];
        const preSim = await this.simulatePieces(candPieces);
        if (!preSim.ok || preSim.placementError) continue;

        const exitMph = Math.round(preSim.headSpeedMph);
        const relHeightFt = Math.round(((walked.next.z - this.origin.z) / 8) * 5);
        const sign = relHeightFt >= 0 ? "+" : "";
        const warning = simWarningLabel(preSim);

        let starBadge = "";
        let starScore = 0;
        const attractorHit = evaluateMacroAttractors(walked.tiles, attractors);
        if (attractorHit) {
          starBadge = attractorHit.badge;
          starScore = attractorHit.score;
        }
        if (this.deps.syncPartner && userSections >= 1) {
          const tl = computePieceTimeline(candPieces, preSim, this.deps.segmentsByType);
          const duelHit = findDuelingNearMisses(
            tl,
            this.deps.syncPartner.timeline,
            this.deps.syncPartner.name,
            this.pieces.length,
          );
          if (duelHit) {
            starBadge = duelHit.badge;
            starScore = 80;
          }
        }

        const label = starBadge ? `${starBadge} — ${macro.label}` : macro.label;
        rawOptions.push({
          starScore,
          opt: {
            choice: 0,
            kind: "macro",
            macroId: macro.id,
            label,
            category: macro.category,
            preview: `exit ${exitMph} mph, ${sign}${relHeightFt}ft, ${walked.pieces.length} pcs`,
            ...(warning ? { warning } : {}),
            pieces: walked.pieces,
            macroSpecs: macro.pieces,
            nextHead: walked.next,
          },
        });
      }

      // Surface starred attractor / dueling options near the top while keeping station exit (section 0) lift-first
      if (userSections >= 1) {
        rawOptions.sort((a, b) => b.starScore - a.starScore);
      }
      for (const entry of rawOptions) {
        options.push({ ...entry.opt, choice: options.length + 1 });
      }

      if (closeRoute?.found && userSections >= 2) {
        const closeSim = await this.simulatePieces([...this.pieces, ...closeRoute.pieces]);
        if (closeSim.ok && !closeSim.placementError) {
          const ratingStr = formatRatingsShort(closeSim.ratings);
          const warning = closeSim.stalled
            ? "stalls"
            : closeSim.crashed
              ? "crashes"
              : closeSim.stationOverspeed
                ? "station overspeed"
                : simWarningLabel(closeSim);
          options.push({
            choice: options.length + 1,
            kind: "close_circuit",
            label: `Close circuit back to station (+${closeRoute.pieces.length} pcs${closeRoute.hasBrakeRun ? ", w/ brakes" : ""})`,
            category: "close",
            preview: ratingStr || (closeSim.completedCircuit ? "circuit complete" : `exit ${Math.round(closeSim.headSpeedMph)} mph`),
            ...(warning ? { warning } : {}),
            pieces: closeRoute.pieces,
            macroSpecs: toMacroSpecs(closeRoute.pieces),
            nextHead: { ...this.origin },
          });
        }
      }
    }

    this.candidateOptions = options;
    return this.toView();
  }

  private toView(): CoasterBuilderView {
    const headTx = worldToTile(this.head.x);
    const headTy = worldToTile(this.head.y);
    const originTx = worldToTile(this.origin.x);
    const originTy = worldToTile(this.origin.y);

    return {
      stepId: this.stepId,
      rideId: this.rideId,
      rideName: this.rideName,
      rideTypeName: this.rideItem.name,
      sectionCount: Math.max(0, this.sections.length - 1),
      pieceCount: this.pieces.length,
      isClosed: this.isClosed,
      canCloseNow: this.canCloseNow,
      head: { ...this.head },
      headSpeedMph: Math.round(this.lastSim.headSpeedMph),
      headHeightFt: Math.round(((this.head.z - this.origin.z) / 8) * 5),
      distanceToStationTiles: manhattan({ x: headTx, y: headTy }, { x: originTx, y: originTy }),
      liftSpeedMph: this.liftSpeedMph,
      launchSpeedMph: this.launchSpeedMph,
      numTrains: this.numTrains,
      numCarsPerTrain: this.numCarsPerTrain,
      mode: rideModeCodeToName(this.modeCode),
      sim: {
        completedCircuit: this.lastSim.completedCircuit,
        reachedEnd: this.lastSim.reachedEnd,
        stalled: this.lastSim.stalled,
        crashed: this.lastSim.crashed,
        stationOverspeed: this.lastSim.stationOverspeed,
        maxSpeedMph: Math.round(this.lastSim.maxSpeedMph),
        maxPositiveG: this.lastSim.maxPositiveVerticalG,
        minVerticalG: this.lastSim.maxNegativeVerticalG,
        maxLateralG: this.lastSim.maxLateralG,
        ratings: this.lastSim.ratings,
        rideLengthMeters: Math.round(this.lastSim.rideLengthMeters),
        drops: this.lastSim.drops,
        inversions: this.lastSim.inversions,
      },
      diagnostics: [...this.diagnostics],
      fixes: [...this.fixes],
      options: this.candidateOptions.map((o) => ({
        choice: o.choice,
        kind: o.kind,
        macroId: o.macroId,
        label: o.label,
        category: o.category,
        preview: o.preview,
        ...(o.warning ? { warning: o.warning } : {}),
      })),
    };
  }

  async addElement(
    choice: number,
  ): Promise<{ ok: boolean; message: string; view: CoasterBuilderView }> {
    const option = this.candidateOptions.find((o) => o.choice === choice);
    if (!option) {
      return {
        ok: false,
        message: `Invalid choice #${choice}; pick 1..${this.candidateOptions.length}.`,
        view: this.toView(),
      };
    }

    const steps = option.pieces.map((p) => simPieceToTrackPlaceStep(this.rideId, this.rideItem.rideType, p));
    const exec = await executeStagedSteps(this.deps.client, this.deps.stage, steps, true);
    if (exec.completedCount !== steps.length) {
      if (exec.completedCount > 0) {
        const rollbackCalls = option.pieces
          .slice(0, exec.completedCount)
          .reverse()
          .map(simPieceToTrackRemoveCall);
        await this.deps.client.executeBatch(rollbackCalls, false);
      }
      const view = await this.refreshState();
      return {
        ok: false,
        message: `Could not place "${option.label}": ${describeEngineError(exec.results)}`,
        view,
      };
    }

    const startIndex = this.pieces.length;
    this.pieces.push(...option.pieces);
    this.sections.push({
      id: option.macroId ?? option.kind,
      label: option.label,
      category: option.category === "close" ? "closure" : option.category,
      pieces: option.macroSpecs,
      startIndex,
      endIndex: this.pieces.length,
    });
    this.head = { ...option.nextHead };
    this.isClosed = option.kind === "close_circuit" || headsMatch(this.head, this.origin);

    await this.focusOnHead();
    const view = await this.refreshState();
    return {
      ok: true,
      message: `Added ${option.label}${this.isClosed ? " — circuit is now closed!" : "."}`,
      view,
    };
  }

  async undoElements(
    count: number,
  ): Promise<{ ok: boolean; message: string; view: CoasterBuilderView }> {
    const userSections = this.sections.length - 1;
    if (userSections <= 0) {
      return {
        ok: false,
        message: "Nothing to undo (only the station is placed).",
        view: this.toView(),
      };
    }

    const n = clamp(Math.floor(count), 1, userSections);
    const keepCount = this.sections.length - n;
    const removedSections = this.sections.slice(keepCount);
    const firstRemovedIndex = removedSections[0]!.startIndex;
    const toRemove = this.pieces.slice(firstRemovedIndex);

    const removeSteps = [...toRemove].reverse().map(simPieceToTrackRemoveStep);
    if (removeSteps.length > 0) {
      await executeStagedSteps(this.deps.client, this.deps.stage, removeSteps, false);
    }

    this.sections.length = keepCount;
    this.pieces.length = firstRemovedIndex;
    this.isClosed = false;

    const walked = walkTrack(
      this.pieces.map((p) => p.type),
      this.deps.segmentsByType,
      this.origin,
    );
    this.head = walked ? walked.end : { ...this.origin };

    await this.focusOnHead();
    const view = await this.refreshState();
    return {
      ok: true,
      message: `Undid ${n} section${n === 1 ? "" : "s"} (${toRemove.length} pieces removed).`,
      view,
    };
  }

  async tune(
    opts: CoasterTuneOptions,
  ): Promise<{ ok: boolean; message: string; view: CoasterBuilderView }> {
    const calls: EngineActionCall[] = [];
    const changes: string[] = [];
    const applyState: Array<() => void> = [];

    if (opts.mode !== undefined) {
      const code = modeToRideModeCode(opts.mode, this.spec);
      if (code === null) {
        return {
          ok: false,
          message: `Mode "${opts.mode}" is not supported by ${this.rideItem.name}.`,
          view: this.toView(),
        };
      }
      calls.push({
        action: "ridesetsetting",
        args: { ride: this.rideId, setting: RideSetSetting.MODE, value: code },
      });
      changes.push(`mode=${opts.mode}`);
      applyState.push(() => {
        this.modeCode = code;
      });
    }

    if (opts.liftSpeedMph !== undefined) {
      const clamped = clamp(Math.round(opts.liftSpeedMph), this.spec.liftSpeedMin, this.spec.liftSpeedMax);
      calls.push({
        action: "ridesetsetting",
        args: { ride: this.rideId, setting: RideSetSetting.LIFT_HILL_SPEED, value: clamped },
      });
      changes.push(`lift=${clamped}mph`);
      applyState.push(() => {
        this.liftSpeedMph = clamped;
      });
    }

    if (opts.launchSpeedMph !== undefined) {
      const clamped = clamp(Math.round(opts.launchSpeedMph), 5, 100);
      calls.push({
        action: "ridesetsetting",
        args: { ride: this.rideId, setting: RideSetSetting.OPERATION, value: clamped },
      });
      changes.push(`launch=${clamped}mph`);
      applyState.push(() => {
        this.launchSpeedMph = clamped;
      });
    }

    if (opts.trains !== undefined) {
      const clamped = clamp(Math.round(opts.trains), 1, 8);
      calls.push({
        action: "ridesetvehicle",
        args: { ride: this.rideId, type: RideSetVehicleType.NUM_TRAINS, value: clamped, colour: 0 },
      });
      changes.push(`trains=${clamped}`);
      applyState.push(() => {
        this.numTrains = clamped;
      });
    }

    if (opts.carsPerTrain !== undefined) {
      const clamped = clamp(Math.round(opts.carsPerTrain), this.spec.minCarsPerTrain, this.spec.maxCarsPerTrain);
      calls.push({
        action: "ridesetvehicle",
        args: { ride: this.rideId, type: RideSetVehicleType.NUM_CARS_PER_TRAIN, value: clamped, colour: 0 },
      });
      changes.push(`cars=${clamped}`);
      applyState.push(() => {
        this.numCarsPerTrain = clamped;
      });
    }

    if (calls.length === 0) {
      return { ok: false, message: "No tuning parameters specified.", view: this.toView() };
    }

    const res = await this.deps.client.executeBatch(calls, false);
    let anyOk = false;
    for (let i = 0; i < res.results.length; i++) {
      if (res.results[i]?.ok) {
        anyOk = true;
        applyState[i]?.();
      }
    }

    const view = await this.refreshState();
    if (!anyOk) {
      return {
        ok: false,
        message: `Tuning failed: ${describeEngineError(res.results)}`,
        view,
      };
    }

    return {
      ok: true,
      message: `Tuned coaster settings (${changes.join(", ")}).`,
      view,
    };
  }

  async applyFix(
    fixId: number,
  ): Promise<{ ok: boolean; message: string; view: CoasterBuilderView }> {
    const fix = this.fixes.find((f) => f.fixId === fixId);
    if (!fix) {
      return {
        ok: false,
        message: `Invalid fix_id #${fixId}; pick from currently offered fixes.`,
        view: this.toView(),
      };
    }

    const applied = applyCoasterFix(
      {
        origin: this.origin,
        sections: this.sections,
        pieces: this.pieces,
        liftSpeed: this.liftSpeedMph,
        spec: this.spec,
      },
      fix,
      this.deps.segmentsByType,
    );
    if (!applied) {
      return {
        ok: false,
        message: `Could not apply fix "${fix.summary}" cleanly to the current track.`,
        view: this.toView(),
      };
    }

    // Apply lift speed update if needed
    if (applied.liftSpeed !== this.liftSpeedMph) {
      const liftRes = await this.deps.client.executeBatch([
        {
          action: "ridesetsetting",
          args: { ride: this.rideId, setting: RideSetSetting.LIFT_HILL_SPEED, value: applied.liftSpeed },
        },
      ]);
      if (!liftRes.results[0]?.ok) {
        return {
          ok: false,
          message: `Failed updating lift speed: ${describeEngineError(liftRes.results)}`,
          view: this.toView(),
        };
      }
      this.liftSpeedMph = applied.liftSpeed;
    }

    // Find first piece that differs
    const minLen = Math.min(this.pieces.length, applied.pieces.length);
    let firstDiff = 0;
    while (firstDiff < minLen) {
      const a = this.pieces[firstDiff]!;
      const b = applied.pieces[firstDiff]!;
      if (
        a.type !== b.type ||
        a.x !== b.x ||
        a.y !== b.y ||
        a.z !== b.z ||
        a.direction !== b.direction ||
        Boolean(a.hasChain) !== Boolean(b.hasChain) ||
        (a.brakeSpeed ?? 0) !== (b.brakeSpeed ?? 0)
      ) {
        break;
      }
      firstDiff++;
    }

    if (firstDiff < this.pieces.length || applied.pieces.length !== this.pieces.length) {
      const oldSuffix = this.pieces.slice(firstDiff);
      const newSuffix = applied.pieces.slice(firstDiff);

      if (oldSuffix.length > 0) {
        const remRes = await this.deps.client.executeBatch(
          [...oldSuffix].reverse().map(simPieceToTrackRemoveCall),
          false,
        );
        if (!remRes.results.every((r) => r.ok)) {
          // Best-effort refresh if engine had partial mismatch
          const view = await this.refreshState();
          return {
            ok: false,
            message: `Failed removing old track for fix "${fix.summary}": ${describeEngineError(remRes.results)}`,
            view,
          };
        }
      }

      if (newSuffix.length > 0) {
        const placeCalls = newSuffix.map((p) => simPieceToTrackPlaceCall(this.rideId, this.rideItem.rideType, p));
        const placeRes = await this.deps.client.executeBatch(placeCalls, true);
        if (placeRes.completedCount !== placeCalls.length) {
          // Roll back newSuffix and restore oldSuffix
          if (placeRes.completedCount > 0) {
            await this.deps.client.executeBatch(
              newSuffix.slice(0, placeRes.completedCount).reverse().map(simPieceToTrackRemoveCall),
              false,
            );
          }
          if (oldSuffix.length > 0) {
            await this.deps.client.executeBatch(
              oldSuffix.map((p) => simPieceToTrackPlaceCall(this.rideId, this.rideItem.rideType, p)),
              false,
            );
          }
          const view = await this.refreshState();
          return {
            ok: false,
            message: `Fix "${fix.summary}" collided on map: ${describeEngineError(placeRes.results)}`,
            view,
          };
        }
      }

      this.pieces = applied.pieces;
      this.sections = applied.sections;
      const walked = walkTrack(
        this.pieces.map((p) => p.type),
        this.deps.segmentsByType,
        this.origin,
      );
      this.head = walked ? walked.end : { ...this.origin };
      this.isClosed = headsMatch(this.head, this.origin) && this.sections.length > 1;
    }

    await this.focusOnHead();
    const view = await this.refreshState();
    return { ok: true, message: `Applied fix: ${fix.summary}.`, view };
  }

  async finish(
    opts: FinishCoasterOptions,
  ): Promise<
    | { ok: true; message: string; rideId: number; td6Path?: string }
    | { ok: false; message: string; view: CoasterBuilderView }
  > {
    this.rebuildOccupiedSpans();
    let grid = await this.deps.getGrid();

    if (!this.isClosed) {
      const userSections = Math.max(0, this.sections.length - 1);
      if (userSections === 0) {
        return {
          ok: false,
          message: "Cannot finish a coaster with only a station — add track elements first.",
          view: this.toView(),
        };
      }
      const route = findReturnToStationPath(
        grid,
        this.head,
        this.origin,
        this.spec,
        this.deps.segmentsByType,
        this.occupiedSpans,
        {
          maxNodes: 8000,
          allowChainClimb: true,
          brakeRunTiles: 2,
          maxHeightAboveGroundZ: this.clearanceOpts.maxHeightAboveGroundZ,
        },
      );
      if (!route.found) {
        const view = await this.refreshState();
        return {
          ok: false,
          message:
            "Circuit is still open and no collision-free return path to the station could be routed. Undo recent elements or steer back toward the station.",
          view,
        };
      }

      const closeSteps = route.pieces.map((p) => simPieceToTrackPlaceStep(this.rideId, this.rideItem.rideType, p));
      const exec = await executeStagedSteps(this.deps.client, this.deps.stage, closeSteps, true);
      if (exec.completedCount !== closeSteps.length) {
        if (exec.completedCount > 0) {
          await this.deps.client.executeBatch(
            route.pieces.slice(0, exec.completedCount).reverse().map(simPieceToTrackRemoveCall),
            false,
          );
        }
        const view = await this.refreshState();
        return {
          ok: false,
          message: `Could not auto-close circuit: ${describeEngineError(exec.results)}`,
          view,
        };
      }

      const startIndex = this.pieces.length;
      this.pieces.push(...route.pieces);
      this.sections.push({
        id: "closure",
        label: "Return to station",
        category: "closure",
        pieces: toMacroSpecs(route.pieces),
        startIndex,
        endIndex: this.pieces.length,
      });
      this.head = { ...this.origin };
      this.isClosed = true;
      grid = await this.deps.getGrid();
    }

    const finalSim = await this.simulatePieces(this.pieces);
    this.lastSim = finalSim;
    const analysis = analyzeCoasterSimulation(
      {
        origin: this.origin,
        sections: this.sections,
        pieces: this.pieces,
        liftSpeed: this.liftSpeedMph,
        spec: this.spec,
      },
      finalSim,
      { returnRouteFound: true },
    );
    const hasFatal = analysis.diagnostics.some((d) => d.severity === "fatal");

    if (!opts.chaosEnabled && (finalSim.stalled || finalSim.crashed || hasFatal)) {
      const view = await this.refreshState();
      const firstFatal = analysis.diagnostics.find((d) => d.severity === "fatal")?.message ?? "safety check failed";
      return {
        ok: false,
        message: `Coaster failed safety check before opening: ${firstFatal}`,
        view,
      };
    }

    const paths =
      routeStationPaths(
        grid,
        this.origin,
        this.pieces,
        this.deps.segmentsByType,
        this.site.entrance,
        this.site.exit,
        undefined,
        { allowDirectQueueConnection: this.site.queue.length === 0 },
      ) ?? { exitPath: this.site.exitPath, queue: this.site.queue };

    const hutSteps: BuildStep[] = [
      {
        kind: "entrance",
        tile: { x: this.site.entrance.x, y: this.site.entrance.y },
        z: this.origin.z,
        call: {
          action: "rideentranceexitplace",
          args: {
            x: tileToWorld(this.site.entrance.x),
            y: tileToWorld(this.site.entrance.y),
            direction: this.site.entrance.direction,
            station: 0,
            isExit: false,
            ride: this.rideId,
          },
        },
        usesRide: true,
      },
      {
        kind: "exit",
        tile: { x: this.site.exit.x, y: this.site.exit.y },
        z: this.origin.z,
        call: {
          action: "rideentranceexitplace",
          args: {
            x: tileToWorld(this.site.exit.x),
            y: tileToWorld(this.site.exit.y),
            direction: this.site.exit.direction,
            station: 0,
            isExit: true,
            ride: this.rideId,
          },
        },
        usesRide: true,
      },
    ];

    const exitSteps: BuildStep[] = [...paths.exitPath].reverse().map((p) => ({
      kind: "path",
      tile: { x: p.x, y: p.y },
      z: p.baseZ,
      call: pathTileToActionCall(p, this.deps.pathStyle),
      usesRide: false,
    }));
    const queueSteps: BuildStep[] = [...paths.queue].reverse().map((p) => ({
      kind: "queue",
      tile: { x: p.x, y: p.y },
      z: p.baseZ,
      call: pathTileToActionCall(p, this.deps.pathStyle),
      usesRide: false,
    }));
    const finishName = opts.name.trim().slice(0, 32) || this.rideName;
    this.rideName = finishName;

    const statusCode = opts.openImmediately ? RideStatus.OPEN : RideStatus.TESTING;
    const appearanceCalls = opts.colorTheme ? buildRideAppearanceCalls(this.rideId, opts.colorTheme) : [];
    const syncCalls: EngineActionCall[] = this.deps.syncPartner
      ? [
          {
            action: "ridesetsetting",
            args: { ride: this.rideId, setting: RideSetSetting.DEPARTURE, value: RideDepartFlag.DEFAULT_SYNC },
          },
          {
            action: "ridesetsetting",
            args: {
              ride: this.deps.syncPartner.rideId,
              setting: RideSetSetting.DEPARTURE,
              value: RideDepartFlag.DEFAULT_SYNC,
            },
          },
        ]
      : [];
    const postCalls: EngineActionCall[] = [
      { action: "ridesetname", args: { ride: this.rideId, name: finishName } },
      ...(opts.priceTenths !== undefined
        ? [
            {
              action: "ridesetprice",
              args: { ride: this.rideId, price: opts.priceTenths, isPrimaryPrice: true },
            } satisfies EngineActionCall,
          ]
        : []),
      ...appearanceCalls,
      ...syncCalls,
      { action: "ridesetstatus", args: { ride: this.rideId, status: statusCode } },
    ];

    const allPlaceSteps = [...hutSteps, ...exitSteps, ...queueSteps];
    const placeRes = await executeStagedSteps(this.deps.client, this.deps.stage, allPlaceSteps, true);
    if (placeRes.completedCount !== allPlaceSteps.length) {
      // Clean up any footpaths that succeeded
      const undoPaths: EngineActionCall[] = [];
      for (let i = placeRes.completedCount - 1; i >= hutSteps.length; i--) {
        const call = allPlaceSteps[i]?.call;
        if (call?.action === "footpathplace" && placeRes.results[i]?.ok) {
          undoPaths.push({
            action: "footpathremove",
            args: { x: call.args.x, y: call.args.y, z: call.args.z },
          });
        }
      }
      if (undoPaths.length > 0) {
        await this.deps.client.executeBatch(undoPaths, false);
      }
      const view = await this.refreshState();
      return {
        ok: false,
        message: `Failed placing entrance/exit or paths: ${describeEngineError(placeRes.results)}`,
        view,
      };
    }

    if (!this.deps.stage.instant && this.deps.stage.performActions) {
      await this.deps.stage.performActions(postCalls, false);
    } else {
      await this.deps.client.executeBatch(postCalls, false);
    }

    let td6Path: string | undefined;
    let td6Note = "";
    if (opts.saveTd6 && opts.savedTracksDir) {
      fs.mkdirSync(opts.savedTracksDir, { recursive: true });
      const target = path.join(opts.savedTracksDir, `${slugifyFilename(finishName)}.td6`);
      const exp = await this.deps.client.coasterExportTd6({ rideId: this.rideId, filePath: target });
      if (exp.ok) {
        td6Path = target;
        td6Note = ` Saved design to ${path.basename(target)}.`;
      } else {
        td6Note = ` (.td6 export skipped: ${exp.error ?? "unknown error"})`;
      }
    }

    await this.deps.stage.setHighlight([]);
    await this.deps.stage.focus({ x: this.origin.x, y: this.origin.y, z: this.origin.z });
    if (!this.deps.stage.instant) {
      await this.deps.stage.inspectRide?.(this.rideId, "measurements");
      await this.deps.stage.settle?.();
    }

    const ratingStr = formatRatingsShort(finalSim.ratings);
    const statusWord = opts.openImmediately ? "opened" : "placed in test mode";
    const themeNote = opts.colorTheme ? ` [${opts.colorTheme} theme]` : "";
    const syncNote = this.deps.syncPartner ? ` Synchronized with "${this.deps.syncPartner.name}".` : "";
    const summary = `Finished & ${statusWord} custom coaster "${finishName}" (#${this.rideId})${ratingStr ? ` [${ratingStr}]` : ""}${themeNote}.${syncNote}${td6Note}`;
    return { ok: true, message: summary, rideId: this.rideId, td6Path };
  }

  async scrap(): Promise<{ ok: boolean; message: string }> {
    await this.deps.stage.setHighlight([]).catch(() => {});
    const res = await this.deps.client.executeBatch([
      { action: "ridedemolish", args: { ride: this.rideId, modifyType: RideModifyType.DEMOLISH } },
    ]);
    return res.results[0]?.ok
      ? { ok: true, message: `Scrapped custom coaster draft "${this.rideName}" (#${this.rideId}).` }
      : { ok: false, message: `Failed to scrap draft #${this.rideId}: ${describeEngineError(res.results)}` };
  }
}

/**
 * Convenience helper turning a draft's station exit direction into the forward
 * world anchor used to summarize a station site proposal.
 */
export function describeStationSite(site: CustomCoasterStationSite): string {
  const tx = worldToTile(site.origin.x);
  const ty = worldToTile(site.origin.y);
  const d = dirDelta(site.origin.direction);
  const compass = d.dx > 0 ? "East" : d.dx < 0 ? "West" : d.dy > 0 ? "South" : "North";
  return `Station at (${tx},${ty}) facing ${compass}, ${site.nearestPathDist} tiles from path, ${site.openBuildTiles} clear build tiles, Z=${site.origin.z}`;
}
