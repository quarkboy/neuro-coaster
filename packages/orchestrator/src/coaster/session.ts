import fs from "node:fs";
import path from "node:path";
import {
  CLEARANCE_Z,
  dirDelta,
  RideDepartFlag,
  RideMode,
  RideModifyType,
  RideSetSetting,
  RideSetVehicleType,
  RideStatus,
  describeEngineError,
  manhattan,
  worldToTile,
  type CoasterDiagnostic,
  type CoasterRideSpec,
  type CoasterSimPieceInput,
  type CoasterSimResult,
  type EngineActionCall,
  type ExecuteBatchResult,
  type GuestHeatCell,
  type InventedRideInfo,
  type RideRatingTuple,
  type RideTrackPieceInfo,
  type TrackSegmentInfo,
} from "@neuro-coaster/protocol";
import type { IpcClient } from "../bridge/ipc-client.ts";
import type { BuildStep } from "../solver/build-plan.ts";
import { buildRideAppearanceCalls, siteColorSeed, type ColorTheme } from "../solver/color-themes.ts";
import type { FootpathStyleConfig } from "../solver/pathfinder.ts";
import { hutStep, pathSteps, trackPlaceCall, trackPlaceStep, trackRemoveCall, trackRemoveStep } from "../solver/track-steps.ts";
import {
  draftMessages,
  formatRatingsShort,
  optionMessages,
  simWarningLabel,
  tuneChanges,
} from "./messages.ts";
import { executeStagedSteps } from "../stage/run-steps.ts";
import { walkTrack, type PieceTile, type TrackHead } from "../solver/track-walker.ts";
import type { Stage } from "../stage/stage.ts";
import type { TileGrid } from "../world/tile-grid.ts";
import {
  evaluateMacroAttractors,
  planAttractorApproaches,
  scanSpatialAttractors,
  type SpatialAttractor,
} from "./attractors.ts";
import {
  addOccupiedSpans,
  buildOccupiedSpans,
  getSupportedMacroElements,
  IMPULSE_SPIKES,
  isImpulseShuttle,
  withTrackVariant,
  isTrackFootprintClear,
  maxTrackHeightZ,
  walkMacroElement,
  type DraftSection,
  type MacroCategory,
  type MacroPieceSpec,
  type OccupiedTrackSpans,
  type TrackClearanceOptions,
  type WalkedMacro,
} from "./catalog.ts";
import {
  analyzeCoasterSimulation,
  applyCoasterFix,
  type CoasterDraftSnapshot,
  type CoasterFix,
} from "./diagnostics.ts";
import {
  computePieceTimeline,
  findDuelingNearMisses,
  planTwinCoasterTrack,
  type TrackTimedPoint,
} from "./dueling.ts";
import { rankMacroCandidates } from "./ranking.ts";
import { canCloseCircuit, findReturnToStationPath, type ReturnRouteResult } from "./router.ts";
import {
  CUSTOM_STATION_TYPES,
  hutClearanceSpans,
  plannedPathTilesToSpans,
  routeStationPaths,
  stationPiecesAt,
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
  isShuttle?: boolean;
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
  /** Ordered track pieces of the partner ride, used for mirrored/offset twin offers. */
  pieces?: CoasterSimPieceInput[];
}

/**
 * What every action on a draft reports: how it went, in words for Neuro, and
 * the draft as it now stands. `draft` is absent once the draft is over (a
 * successful finish, or a scrap).
 */
export interface DraftResult {
  ok: boolean;
  message: string;
  rideId?: number;
  draft?: CoasterBuilderView;
}

/** What stands around a draft that its track can play off. */
export interface CoasterSurroundings {
  /** Track of every ride in the park; the draft's own is left out when scanning. */
  tracks: RideTrackPieceInfo[];
  /** Where guests gather. */
  heatCells: GuestHeatCell[];
}

export interface CoasterDraftDeps {
  client: IpcClient;
  getGrid: () => Promise<TileGrid>;
  stage: Stage;
  segmentsByType: Map<number, TrackSegmentInfo>;
  pathStyle: FootpathStyleConfig;
  /**
   * Reads the park around the draft. Called each time the options are worked
   * out, so a ride built or demolished while drafting is taken into account.
   */
  readSurroundings?: () => Promise<CoasterSurroundings>;
  syncPartner?: SyncPartnerInfo;
}

/** The `random` theme's seed for a coaster whose station starts at `origin`. */
function originColorSeed(origin: TrackHead): string {
  return siteColorSeed({ x: worldToTile(origin.x), y: worldToTile(origin.y) });
}

/** Macro elements offered per step. Each one costs a simulator round trip. */
const MAX_MACRO_OPTIONS = 8;
/** Search budget for the route shown as "close circuit" and used by `finish`. */
const CLOSE_ROUTE_MAX_NODES = 6000;
const FINISH_ROUTE_MAX_NODES = 8000;
/** Search budget for "can this candidate still get home"; run once per candidate. */
const CANDIDATE_ROUTE_MAX_NODES = 2500;
/** Brake tiles the closing route puts before the station. */
const CLOSE_BRAKE_RUN_TILES = 2;
/** Sections a layout needs before closing it is offered. */
const MIN_SECTIONS_TO_CLOSE = 2;
/** A dueling near-miss outranks every spatial attractor. */
const DUEL_STAR_SCORE = 80;
/** Default launch speed value applied to station-launched coasters (matches ~50 mph on LIM Launched). */
const DEFAULT_LAUNCH_OPTION = 22;

function isStationLaunchMode(code: number): boolean {
  return (
    code === RideMode.POWERED_LAUNCH ||
    code === RideMode.POWERED_LAUNCH_PASSTHROUGH ||
    code === RideMode.POWERED_LAUNCH_BLOCK_SECTIONED ||
    code === RideMode.LIM_POWERED_LAUNCH
  );
}

/** World Z units to feet, as the game displays heights. */
function zToFeet(z: number): number {
  return Math.round((z / 8) * 5);
}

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

function shuttleReturned(sim: CoasterSimResult): boolean {
  return sim.ok && !sim.placementError && sim.completedCircuit && !sim.reachedEnd &&
    !sim.stalled && !sim.crashed && !sim.stationOverspeed;
}

function modeToRideModeCode(mode: CoasterModeName, spec: CoasterRideSpec): number | null {
  if (isImpulseShuttle(spec)) return mode === "powered_launch" ? RideMode.POWERED_LAUNCH : null;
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
  private surroundings: CoasterSurroundings = { tracks: [], heatCells: [] };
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
    this.modeCode = isImpulseShuttle(site.spec) ? RideMode.POWERED_LAUNCH : site.spec.defaultMode;
    this.launchSpeedMph = isStationLaunchMode(this.modeCode) ? DEFAULT_LAUNCH_OPTION : 30;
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
        error: draftMessages.needsPatchedBuild(),
      };
    }

    const walkedStation = walkTrack(CUSTOM_STATION_TYPES, deps.segmentsByType, site.origin);
    if (!walkedStation) {
      return { ok: false, error: draftMessages.noStationGeometry() };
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

    const rideName = opts.name?.trim() || optionMessages.defaultRideName(site.rideItem.name);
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
      configCalls.push(...buildRideAppearanceCalls(rideId, opts.colorTheme, originColorSeed(site.origin)));
    }
    const shuttle = isImpulseShuttle(site.spec);
    if (shuttle) {
      configCalls.push({
        action: "ridesetsetting",
        args: { ride: rideId, setting: RideSetSetting.MODE, value: RideMode.POWERED_LAUNCH },
      });
    }
    if (shuttle || isStationLaunchMode(site.spec.defaultMode)) {
      configCalls.push({
        action: "ridesetsetting",
        args: { ride: rideId, setting: RideSetSetting.OPERATION, value: DEFAULT_LAUNCH_OPTION },
      });
    }
    const configured = await deps.client.executeBatch(configCalls, false);
    if (shuttle && (!configured.results[configCalls.length - 2]?.ok || !configured.results[configCalls.length - 1]?.ok)) {
      await demolishDraft();
      return { ok: false, error: describeEngineError(configured.results) };
    }

    const stationPieces = stationPiecesAt(site.origin, deps.segmentsByType)!;

    const placeSteps = stationPieces.map((p) => trackPlaceStep(withTrackVariant(site.spec, p), site.rideItem.rideType, rideId));
    const placed = await executeStagedSteps(deps.client, deps.stage, placeSteps, true);
    if (placed.completedCount !== placeSteps.length) {
      await demolishDraft();
      return { ok: false, error: describeEngineError(placed.results) };
    }
    for (const r of placed.results) totalCost += r.cost;

    const stationSection: DraftSection = {
      id: "station",
      label: optionMessages.stationSection(),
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
    if (isImpulseShuttle(site.spec) && !view.options.length) {
      await demolishDraft();
      return { ok: false, error: "No launch spike could safely return the train to this station." };
    }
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
      ...hutClearanceSpans(this.site.entrance, this.site.exit),
      ...plannedPathTilesToSpans(this.site),
    );
    this.occupiedSpans = buildOccupiedSpans(allTiles);
  }

  private async simulatePieces(pieces: readonly CoasterSimPieceInput[]): Promise<CoasterSimResult> {
    return this.deps.client.coasterSimulate({
      rideType: this.rideItem.rideType,
      rideObject: this.rideItem.objectIndex,
      pieces: pieces.map((p) => withTrackVariant(this.spec, p)),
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

  /**
   * Changes the ride's operating settings. A stage that can show it done (the
   * motor, in the ride's window) gets the calls; otherwise they go straight
   * to the game.
   */
  private changeSettings(calls: EngineActionCall[], stopOnError = true): Promise<ExecuteBatchResult> {
    const { stage, client } = this.deps;
    return !stage.instant && stage.performActions
      ? stage.performActions(calls, stopOnError)
      : client.executeBatch(calls, stopOnError);
  }

  /** Sections added after the station. */
  private get userSections(): number {
    return Math.max(0, this.sections.length - 1);
  }

  private get routeLimits(): { allowChainClimb: true; maxHeightAboveGroundZ: number | undefined } {
    return { allowChainClimb: true, maxHeightAboveGroundZ: this.clearanceOpts.maxHeightAboveGroundZ };
  }

  private snapshot(): CoasterDraftSnapshot {
    return {
      origin: this.origin,
      sections: this.sections,
      pieces: this.pieces,
      liftSpeed: this.liftSpeedMph,
      spec: this.spec,
    };
  }

  /**
   * Brings everything Neuro is shown up to date with the track as it now
   * stands: the simulation, whether the circuit can be closed, diagnostics
   * and fixes, and the next elements on offer. Bumps `stepId`.
   */
  async refreshState(): Promise<CoasterBuilderView> {
    const grid = await this.deps.getGrid();
    this.stepId++;
    this.rebuildOccupiedSpans();
    this.lastSim = await this.simulatePieces(this.pieces);

    const closeRoute = this.findCloseRoute(grid);
    this.canCloseNow = Boolean(closeRoute?.found);

    const returnRouteFound = this.isClosed || this.userSections === 0 || this.canCloseNow;
    const analysis = analyzeCoasterSimulation(this.snapshot(), this.lastSim, { returnRouteFound });
    this.diagnostics = analysis.diagnostics;
    this.fixes = analysis.fixes;

    const options: CoasterElementOption[] = [];
    if (!this.isClosed) {
      options.push(...(isImpulseShuttle(this.spec) ? await this.buildShuttleOptions(grid) : await this.buildMacroOptions(grid)));
      const close = closeRoute?.found ? await this.buildCloseOption(closeRoute) : null;
      if (close) options.push(close);
    }
    this.candidateOptions = options.map((o, i) => ({ ...o, choice: i + 1 }));
    return this.toView();
  }

  private async buildShuttleOptions(grid: TileGrid): Promise<CoasterElementOption[]> {
    const options: CoasterElementOption[] = [];
    for (const macro of IMPULSE_SPIKES) {
      const walk = walkMacroElement(this.head, macro, this.deps.segmentsByType);
      if (!walk || !isTrackFootprintClear(grid, walk.tiles, this.occupiedSpans, this.clearanceOpts)) continue;
      const sim = await this.simulatePieces([...this.pieces, ...walk.pieces]);
      // Reaching the open end means a launch over the top, not a successful test.
      if (!shuttleReturned(sim)) continue;
      options.push({
        choice: 0, kind: "macro", category: "lift", macroId: macro.id, label: macro.label,
        preview: formatRatingsShort(sim.ratings) || "Returned to station",
        pieces: walk.pieces, macroSpecs: macro.pieces, nextHead: walk.next,
      });
    }
    return options;
  }

  /** A route from the track head back to the station, once there is something to close. */
  private findCloseRoute(grid: TileGrid): ReturnRouteResult | null {
    if (this.isClosed || this.userSections < 1) return null;
    return this.returnRoute(grid, CLOSE_ROUTE_MAX_NODES);
  }

  private returnRoute(grid: TileGrid, maxNodes: number): ReturnRouteResult {
    const route = (spans: OccupiedTrackSpans) =>
      findReturnToStationPath(grid, this.head, this.origin, this.spec, this.deps.segmentsByType, spans, {
        ...this.routeLimits, maxNodes, brakeRunTiles: CLOSE_BRAKE_RUN_TILES,
      });
    // Long queues take up one flank of the station. Where possible keep
    // the other usable for a parallel station, its huts and queue access.
    const { entrance, exit, stationTiles } = this.site;
    if (!this.deps.syncPartner && entrance.direction === exit.direction) {
      const side = dirDelta(entrance.direction);
      const forward = dirDelta(this.origin.direction);
      const reserve: PieceTile[] = [];
      for (let i = -2; i < stationTiles.length + 3; i++) {
        for (let j = 1; j <= 4; j++) {
          const x = stationTiles[0]!.x + forward.dx * i + side.dx * j;
          const y = stationTiles[0]!.y + forward.dy * i + side.dy * j;
          reserve.push({ x, y, lowZ: this.origin.z, highZ: this.origin.z + CLEARANCE_Z });
        }
      }
      const spans = new Map([...this.occupiedSpans].map(([key, values]) => [key, [...values]]));
      addOccupiedSpans(spans, reserve);
      const spaced = route(spans);
      if (spaced.found) return spaced;
    }
    return route(this.occupiedSpans);
  }

  /** The park around the draft as it is now; as last seen if it cannot be read. */
  private async readSurroundings(): Promise<CoasterSurroundings> {
    if (this.deps.readSurroundings) {
      this.surroundings = await this.deps.readSurroundings().catch(() => this.surroundings);
    }
    return this.surroundings;
  }

  /**
   * The next macro elements to offer, best first: each fits the map, leaves a
   * way back to the station, and has been simulated on the end of the track.
   * Starred ones lead, except straight out of the station, where a lift does.
   */
  private async buildMacroOptions(grid: TileGrid): Promise<CoasterElementOption[]> {
    const around = await this.readSurroundings();
    const draftAsTrack: RideTrackPieceInfo[] = this.pieces.map((p, idx) => ({
      rideId: this.rideId,
      rideType: this.rideItem.rideType,
      type: p.type,
      x: p.x,
      y: p.y,
      z: p.z,
      direction: p.direction,
      station: idx < 4 ? 0 : null,
      hasChain: Boolean(p.hasChain),
      brakeSpeed: p.brakeSpeed ?? 0,
    }));
    const tracksForAttractors = [...around.tracks.filter((t) => t.rideId !== this.rideId), ...draftAsTrack];
    const attractors = scanSpatialAttractors(
      grid,
      tracksForAttractors,
      around.heatCells,
      this.deps.segmentsByType,
      this.rideId,
    );
    const ranked = rankMacroCandidates(getSupportedMacroElements(this.spec, this.deps.segmentsByType), {
      userSections: this.userSections,
      headSpeedMph: this.lastSim.headSpeedMph,
      headHeightRelZ: this.head.z - this.origin.z,
    });

    const found: Array<{ option: CoasterElementOption; starScore: number }> = [];
    const seenSigs = new Set<string>();
    for (const macro of ranked) {
      if (found.length >= MAX_MACRO_OPTIONS) break;
      if (!this.spec.flags.poweredTrains && macro.minEntrySpeedMph && this.lastSim.headSpeedMph < macro.minEntrySpeedMph) {
        continue;
      }

      const walked = walkMacroElement(this.head, macro, this.deps.segmentsByType);
      if (!walked || !this.fitsAndCanStillClose(grid, walked)) continue;

      const pieces = [...this.pieces, ...walked.pieces];
      const sim = await this.simulatePieces(pieces);
      if (!sim.ok || sim.placementError) continue;

      const star = this.starFor(walked, pieces, sim, attractors);
      const relHeightFt = zToFeet(walked.next.z - this.origin.z);
      const warning = simWarningLabel(sim);
      seenSigs.add(walked.pieces.map((p) => p.type).join(","));
      found.push({
        starScore: star?.score ?? 0,
        option: {
          choice: 0,
          kind: "macro",
          macroId: macro.id,
          label: star ? optionMessages.starred(star.badge, macro.label) : macro.label,
          category: macro.category,
          preview: optionMessages.macroPreview({
            exitSpeedMph: sim.headSpeedMph,
            relHeightFt,
            pieces: walked.pieces.length,
          }),
          ...(warning ? { warning } : {}),
          pieces: walked.pieces,
          macroSpecs: macro.pieces,
          nextHead: walked.next,
        },
      });
    }

    if (this.userSections >= 1) {
      const approaches = planAttractorApproaches(
        grid,
        this.head,
        this.origin,
        this.spec,
        this.deps.segmentsByType,
        this.occupiedSpans,
        attractors,
        this.clearanceOpts,
      );
      for (const approach of approaches) {
        const sig = approach.pieces.map((p) => p.type).join(",");
        if (seenSigs.has(sig)) continue;
        const sim = await this.simulatePieces([...this.pieces, ...approach.pieces]);
        if (!sim.ok || sim.placementError || sim.stalled || sim.crashed || sim.maxLateralG > 2.8) continue;
        seenSigs.add(sig);
        const relHeightFt = zToFeet(approach.next.z - this.origin.z);
        const warning = simWarningLabel(sim);
        found.push({
          starScore: approach.score,
          option: {
            choice: 0,
            kind: "macro",
            macroId: `approach_${approach.kind}`,
            label: approach.label,
            category: approach.kind === "interlocking_loop" ? "inversion" : "turn",
            preview: optionMessages.macroPreview({
              exitSpeedMph: sim.headSpeedMph,
              relHeightFt,
              pieces: approach.pieces.length,
            }),
            ...(warning ? { warning } : {}),
            pieces: approach.pieces,
            macroSpecs: toMacroSpecs(approach.pieces),
            nextHead: approach.next,
          },
        });
      }
      found.sort((a, b) => b.starScore - a.starScore);
    }

    const macroOpts = found.slice(0, MAX_MACRO_OPTIONS).map((f) => f.option);

    const partner = this.deps.syncPartner;
    if (this.userSections === 0 && partner?.pieces) {
      const twinOpts: CoasterElementOption[] = [];
      for (const mode of ["mirrored", "offset"] as const) {
        const twin = planTwinCoasterTrack(
          grid,
          partner.pieces,
          this.head,
          this.origin,
          this.spec,
          this.deps.segmentsByType,
          this.occupiedSpans,
          mode,
          this.clearanceOpts,
        );
        if (!twin) continue;
        const sim = await this.simulatePieces([...this.pieces, ...twin.pieces]);
        if (!sim.ok || sim.placementError || !sim.completedCircuit || sim.stalled || sim.crashed) continue;
        const warning = simWarningLabel(sim);
        twinOpts.push({
          choice: 0,
          kind: "close_circuit",
          macroId: `${mode}_twin`,
          label: optionMessages.twinCircuit(mode, partner.name, twin.pieces.length),
          category: "close",
          preview:
            formatRatingsShort(sim.ratings) ||
            optionMessages.closePreviewFallback(sim.completedCircuit, sim.headSpeedMph),
          ...(warning ? { warning } : {}),
          pieces: twin.pieces,
          macroSpecs: toMacroSpecs(twin.pieces),
          nextHead: { ...this.origin },
        });
      }
      if (twinOpts.length > 0) {
        return [...twinOpts, ...macroOpts.slice(0, Math.max(1, MAX_MACRO_OPTIONS - twinOpts.length))];
      }
    }

    return macroOpts;
  }

  /** Whether a walked macro is clear of everything and still leaves a route back to the station. */
  private fitsAndCanStillClose(grid: TileGrid, walked: WalkedMacro): boolean {
    if (!isTrackFootprintClear(grid, walked.tiles, this.occupiedSpans, this.clearanceOpts)) return false;

    const withMacro: OccupiedTrackSpans = new Map();
    for (const [key, spans] of this.occupiedSpans) {
      withMacro.set(key, spans.map((s) => ({ ...s })));
    }
    addOccupiedSpans(withMacro, walked.tiles);
    return canCloseCircuit(grid, walked.next, this.origin, this.spec, this.deps.segmentsByType, withMacro, {
      ...this.routeLimits,
      // A parallel station has an entire partner circuit on one side.
      // Give its initial lift the full routing budget before ruling it out.
      maxNodes: this.deps.syncPartner && this.userSections === 0 && walked.macro.category === "lift"
        ? FINISH_ROUTE_MAX_NODES
        : CANDIDATE_ROUTE_MAX_NODES,
    });
  }

  /**
   * The ★ a candidate earns, if any: a near-miss with the synchronised partner
   * train when there is one, otherwise the best spatial attractor it passes.
   */
  private starFor(
    walked: WalkedMacro,
    pieces: readonly CoasterSimPieceInput[],
    sim: CoasterSimResult,
    attractors: readonly SpatialAttractor[],
  ): { badge: string; score: number } | null {
    const partner = this.deps.syncPartner;
    if (partner && this.userSections >= 1) {
      const timeline = computePieceTimeline(pieces, sim, this.deps.segmentsByType);
      const duel = findDuelingNearMisses(timeline, partner.timeline, partner.name, this.pieces.length);
      if (duel) return { badge: duel.badge, score: DUEL_STAR_SCORE };
    }
    return evaluateMacroAttractors(walked.tiles, attractors);
  }

  /** The "close circuit" option for a found return route, once the layout is long enough to be worth closing. */
  private async buildCloseOption(route: ReturnRouteResult): Promise<CoasterElementOption | null> {
    if (this.userSections < MIN_SECTIONS_TO_CLOSE) return null;
    const sim = await this.simulatePieces([...this.pieces, ...route.pieces]);
    if (!sim.ok || sim.placementError) return null;

    const warning = simWarningLabel(sim);
    return {
      choice: 0,
      kind: "close_circuit",
      label: optionMessages.closeCircuit(route.pieces.length, route.hasBrakeRun),
      category: "close",
      preview:
        formatRatingsShort(sim.ratings) ||
        optionMessages.closePreviewFallback(sim.completedCircuit, sim.headSpeedMph),
      ...(warning ? { warning } : {}),
      pieces: route.pieces,
      macroSpecs: toMacroSpecs(route.pieces),
      nextHead: { ...this.origin },
    };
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
      sectionCount: this.userSections,
      pieceCount: this.pieces.length,
      isClosed: this.isClosed,
      isShuttle: isImpulseShuttle(this.spec),
      canCloseNow: this.canCloseNow,
      head: { ...this.head },
      headSpeedMph: Math.round(this.lastSim.headSpeedMph),
      headHeightFt: zToFeet(this.head.z - this.origin.z),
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
  ): Promise<DraftResult> {
    const option = this.candidateOptions.find((o) => o.choice === choice);
    if (!option) {
      return {
        ok: false,
        message: draftMessages.invalidChoice(choice, this.candidateOptions.length),
        draft: this.toView(),
      };
    }

    const steps = option.pieces.map((p) => trackPlaceStep(withTrackVariant(this.spec, p), this.rideItem.rideType, this.rideId));
    const exec = await executeStagedSteps(this.deps.client, this.deps.stage, steps, true);
    if (exec.completedCount !== steps.length) {
      if (exec.completedCount > 0) {
        const rollbackCalls = option.pieces
          .slice(0, exec.completedCount)
          .reverse()
          .map(trackRemoveCall);
        await this.deps.client.executeBatch(rollbackCalls, false);
      }
      const view = await this.refreshState();
      return {
        ok: false,
        message: draftMessages.placeFailed(option.label, describeEngineError(exec.results)),
        draft: view,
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
    this.isClosed = isImpulseShuttle(this.spec) || option.kind === "close_circuit" || headsMatch(this.head, this.origin);

    await this.focusOnHead();
    const view = await this.refreshState();
    return {
      ok: true,
      message: isImpulseShuttle(this.spec) ? "Shuttle track complete." : draftMessages.added(option.label, this.isClosed),
      draft: view,
    };
  }

  private async removeSuffix(pieces: CoasterSimPieceInput[]): Promise<string | undefined> {
    const removed = await executeStagedSteps(
      this.deps.client, this.deps.stage, [...pieces].reverse().map(trackRemoveStep), true,
    );
    if (removed.completedCount === pieces.length) return;
    const reason = describeEngineError(removed.results);
    // Stop at the first failure so we only need to rebuild a contiguous suffix.
    if (removed.completedCount) {
      const restore = pieces.slice(-removed.completedCount).map((p) =>
        trackPlaceStep(withTrackVariant(this.spec, p), this.rideItem.rideType, this.rideId),
      );
      const rollback = await executeStagedSteps(this.deps.client, this.deps.stage, restore, true);
      if (rollback.completedCount !== restore.length) {
        return reason + ". Track restoration failed. Scrap this draft.";
      }
    }
    return reason;
  }

  async undoElements(
    count: number,
  ): Promise<DraftResult> {
    const userSections = this.sections.length - 1;
    if (userSections <= 0) {
      return {
        ok: false,
        message: draftMessages.nothingToUndo(),
        draft: this.toView(),
      };
    }

    const n = clamp(Math.floor(count), 1, userSections);
    const keepCount = this.sections.length - n;
    const removedSections = this.sections.slice(keepCount);
    const firstRemovedIndex = removedSections[0]!.startIndex;
    const toRemove = this.pieces.slice(firstRemovedIndex);

    const failure = await this.removeSuffix(toRemove);
    if (failure) {
      return { ok: false, message: "Undo failed: " + failure, draft: await this.refreshState() };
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
      message: draftMessages.undone(n, toRemove.length),
      draft: view,
    };
  }

  async tune(
    opts: CoasterTuneOptions,
  ): Promise<DraftResult> {
    const calls: EngineActionCall[] = [];
    const changes: string[] = [];
    const applyState: Array<() => void> = [];

    if (opts.mode !== undefined) {
      const code = modeToRideModeCode(opts.mode, this.spec);
      if (code === null) {
        return {
          ok: false,
          message: draftMessages.modeUnsupported(opts.mode, this.rideItem.name),
          draft: this.toView(),
        };
      }
      calls.push({
        action: "ridesetsetting",
        args: { ride: this.rideId, setting: RideSetSetting.MODE, value: code },
      });
      changes.push(tuneChanges.mode(opts.mode));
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
      changes.push(tuneChanges.lift(clamped));
      applyState.push(() => {
        this.liftSpeedMph = clamped;
      });
    }

    if (opts.launchSpeedMph !== undefined) {
      const speed = Math.round(opts.launchSpeedMph);
      // InvertedImpulseCoasterRTD.OperatingSettings limits the raw launch setting.
      const clamped = isImpulseShuttle(this.spec) ? clamp(speed, 10, 33) : clamp(speed, 5, 100);
      calls.push({
        action: "ridesetsetting",
        args: { ride: this.rideId, setting: RideSetSetting.OPERATION, value: clamped },
      });
      changes.push(tuneChanges.launch(clamped));
      applyState.push(() => {
        this.launchSpeedMph = clamped;
      });
    }

    if (opts.trains !== undefined) {
      const clamped = clamp(Math.round(opts.trains), 1, isImpulseShuttle(this.spec) ? 1 : 8);
      calls.push({
        action: "ridesetvehicle",
        args: { ride: this.rideId, type: RideSetVehicleType.NUM_TRAINS, value: clamped, colour: 0 },
      });
      changes.push(tuneChanges.trains(clamped));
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
      changes.push(tuneChanges.cars(clamped));
      applyState.push(() => {
        this.numCarsPerTrain = clamped;
      });
    }

    if (calls.length === 0) {
      return { ok: false, message: draftMessages.nothingToTune(), draft: this.toView() };
    }

    const res = await this.changeSettings(calls, false);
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
        message: draftMessages.tuneFailed(describeEngineError(res.results)),
        draft: view,
      };
    }

    return {
      ok: true,
      message: draftMessages.tuned(changes),
      draft: view,
    };
  }

  async applyFix(
    fixId: number,
  ): Promise<DraftResult> {
    const fix = this.fixes.find((f) => f.fixId === fixId);
    if (!fix) {
      return {
        ok: false,
        message: draftMessages.invalidFix(fixId),
        draft: this.toView(),
      };
    }

    const applied = applyCoasterFix(
      this.snapshot(),
      fix,
      this.deps.segmentsByType,
    );
    if (!applied) {
      return {
        ok: false,
        message: draftMessages.fixDoesNotFit(fix.summary),
        draft: this.toView(),
      };
    }

    // Apply lift speed update if needed
    if (applied.liftSpeed !== this.liftSpeedMph) {
      const liftRes = await this.changeSettings([
        {
          action: "ridesetsetting",
          args: { ride: this.rideId, setting: RideSetSetting.LIFT_HILL_SPEED, value: applied.liftSpeed },
        },
      ]);
      if (!liftRes.results[0]?.ok) {
        return {
          ok: false,
          message: draftMessages.fixLiftFailed(describeEngineError(liftRes.results)),
          draft: this.toView(),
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
        // Shown like any other edit: the old track comes up piece by piece, then the new goes down.
        const failure = await this.removeSuffix(oldSuffix);
        if (failure) {
          const view = await this.refreshState();
          return {
            ok: false,
            message: draftMessages.fixRemoveFailed(fix.summary, failure),
            draft: view,
          };
        }
      }

      if (newSuffix.length > 0) {
        const placeSteps = newSuffix.map((p) => trackPlaceStep(withTrackVariant(this.spec, p), this.rideItem.rideType, this.rideId));
        const placeRes = await executeStagedSteps(this.deps.client, this.deps.stage, placeSteps, true);
        if (placeRes.completedCount !== placeSteps.length) {
          // Roll back newSuffix and restore oldSuffix
          if (placeRes.completedCount > 0) {
            await this.deps.client.executeBatch(
              newSuffix.slice(0, placeRes.completedCount).reverse().map(trackRemoveCall),
              false,
            );
          }
          if (oldSuffix.length > 0) {
            await this.deps.client.executeBatch(
              oldSuffix.map((p) => trackPlaceCall(withTrackVariant(this.spec, p), this.rideItem.rideType, this.rideId)),
              false,
            );
          }
          const view = await this.refreshState();
          return {
            ok: false,
            message: draftMessages.fixCollided(fix.summary, describeEngineError(placeRes.results)),
            draft: view,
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
      this.isClosed = (isImpulseShuttle(this.spec) || headsMatch(this.head, this.origin)) && this.sections.length > 1;
    }

    await this.focusOnHead();
    const view = await this.refreshState();
    return { ok: true, message: draftMessages.fixApplied(fix.summary), draft: view };
  }

  async finish(
    opts: FinishCoasterOptions,
  ): Promise<DraftResult> {
    this.rebuildOccupiedSpans();
    let grid = await this.deps.getGrid();

    if (!this.isClosed) {
      if (this.userSections === 0) {
        return {
          ok: false,
          message: draftMessages.stationOnly(),
          draft: this.toView(),
        };
      }
      const route = this.returnRoute(grid, FINISH_ROUTE_MAX_NODES);
      if (!route.found) {
        const view = await this.refreshState();
        return {
          ok: false,
          message:
            "Circuit is still open and no collision-free return path to the station could be routed. Undo recent elements or steer back toward the station.",
          draft: view,
        };
      }

      const closeSteps = route.pieces.map((p) => trackPlaceStep(withTrackVariant(this.spec, p), this.rideItem.rideType, this.rideId));
      const exec = await executeStagedSteps(this.deps.client, this.deps.stage, closeSteps, true);
      if (exec.completedCount !== closeSteps.length) {
        if (exec.completedCount > 0) {
          await this.deps.client.executeBatch(
            route.pieces.slice(0, exec.completedCount).reverse().map(trackRemoveCall),
            false,
          );
        }
        const view = await this.refreshState();
        return {
          ok: false,
          message: draftMessages.autoCloseFailed(describeEngineError(exec.results)),
          draft: view,
        };
      }

      const startIndex = this.pieces.length;
      this.pieces.push(...route.pieces);
      this.sections.push({
        id: "closure",
        label: optionMessages.returnSection(),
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
    if (isImpulseShuttle(this.spec) && !shuttleReturned(finalSim)) {
      return { ok: false, message: "Shuttle did not safely return. Adjust launch speed or undo the spike.", draft: await this.refreshState() };
    }
    this.lastSim = finalSim;
    const analysis = analyzeCoasterSimulation(
      this.snapshot(),
      finalSim,
      { returnRouteFound: true },
    );
    const hasFatal = analysis.diagnostics.some((d) => d.severity === "fatal");

    if (!opts.chaosEnabled && (finalSim.stalled || finalSim.crashed || hasFatal)) {
      const view = await this.refreshState();
      const firstFatal = analysis.diagnostics.find((d) => d.severity === "fatal")?.message ?? "safety check failed";
      return {
        ok: false,
        message: draftMessages.unsafe(firstFatal),
        draft: view,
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
      hutStep(this.site.entrance, 0, false, this.rideId),
      hutStep(this.site.exit, 0, true, this.rideId),
    ];
    const exitSteps = pathSteps(paths.exitPath, this.deps.pathStyle);
    const queueSteps = pathSteps(paths.queue, this.deps.pathStyle);
    const finishName = opts.name.trim().slice(0, 32) || this.rideName;
    this.rideName = finishName;

    const statusCode = opts.openImmediately
      ? RideStatus.OPEN
      : this.spec.flags.noTestMode
        ? RideStatus.CLOSED
        : RideStatus.TESTING;
    const appearanceCalls = opts.colorTheme ? buildRideAppearanceCalls(this.rideId, opts.colorTheme, originColorSeed(this.origin)) : [];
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
      // Undo paths before doors so a retry cannot collide with its own entrance.
      const undoAccess: EngineActionCall[] = [];
      for (let i = placeRes.completedCount - 1; i >= 0; i--) {
        const call = allPlaceSteps[i]?.call;
        if (!placeRes.results[i]?.ok) continue;
        if (call?.action === "rideentranceexitplace") {
          const { x, y, ride, station, isExit } = call.args;
          undoAccess.push({ action: "rideentranceexitremove", args: { x, y, ride, station, isExit } });
        } else if (call?.action === "footpathplace") {
          undoAccess.push({
            action: "footpathremove",
            args: { x: call.args.x, y: call.args.y, z: call.args.z },
          });
        }
      }
      if (undoAccess.length > 0) {
        await this.deps.client.executeBatch(undoAccess, false);
      }
      const view = await this.refreshState();
      return {
        ok: false,
        message: draftMessages.hutsFailed(describeEngineError(placeRes.results)),
        draft: view,
      };
    }

    const post = await this.changeSettings(postCalls, false);
    const status = post.results[postCalls.length - 1];
    if (!status?.ok) {
      // Access paths and huts are committed. Retire the draft without exporting a broken design.
      await this.deps.stage.setHighlight([]);
      const reason = status ? describeEngineError([status]) : "missing status result";
      return {
        ok: true,
        rideId: this.rideId,
        message: `Finished construction of "${finishName}" (#${this.rideId}), but status change failed: ${reason}. Check rides before using update_ride or demolish_ride.`,
      };
    }

    let td6: { savedAs: string } | { skipped: string } | undefined;
    if (opts.saveTd6 && opts.savedTracksDir) {
      fs.mkdirSync(opts.savedTracksDir, { recursive: true });
      const target = path.join(opts.savedTracksDir, `${slugifyFilename(finishName)}.td6`);
      const exp = await this.deps.client.coasterExportTd6({ rideId: this.rideId, filePath: target });
      td6 = exp.ok ? { savedAs: path.basename(target) } : { skipped: exp.error ?? "unknown error" };
    }

    await this.deps.stage.setHighlight([]);
    await this.deps.stage.focus({ x: this.origin.x, y: this.origin.y, z: this.origin.z });
    if (!this.deps.stage.instant) {
      await this.deps.stage.inspectRide?.(this.rideId, "measurements");
      await this.deps.stage.settle?.();
    }

    return {
      ok: true,
      rideId: this.rideId,
      message: draftMessages.finished({
        name: finishName,
        rideId: this.rideId,
        opened: opts.openImmediately,
        ratings: finalSim.ratings,
        colorTheme: opts.colorTheme,
        syncedWith: this.deps.syncPartner?.name,
        td6,
      }),
    };
  }

  async scrap(): Promise<DraftResult> {
    await this.deps.stage.setHighlight([]).catch(() => {});
    const res = await this.deps.client.executeBatch([
      { action: "ridedemolish", args: { ride: this.rideId, modifyType: RideModifyType.DEMOLISH } },
    ]);
    return res.results[0]?.ok
      ? { ok: true, message: draftMessages.scrapped(this.rideName, this.rideId) }
      : { ok: false, message: draftMessages.scrapFailed(this.rideId, describeEngineError(res.results)) };
  }
}
