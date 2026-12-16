import { isLaunchShuttle, shuttleSettings, usesSpecialLayout } from "./special-layouts.ts";
import { isStationLaunchMode } from "../solver/ride-operations.ts";
import { availableRideName } from "../solver/ride-names.ts";
import {
  modeToRideModeCode, rideModeCodeToName,
  type CoasterModeName, type CoasterTuneOptions,
} from "./operating-modes.ts";
export type { CoasterModeName, CoasterTuneOptions } from "./operating-modes.ts";
import fs from "node:fs";
import path from "node:path";
import {
  RideDepartFlag,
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
  type InventedRideInfo,
  type RideRatingTuple,
  type TrackSegmentInfo,
} from "@neuro-coaster/protocol";
import type { IpcClient } from "../bridge/ipc-client.ts";
import type { BuildPlan, BuildStep } from "../solver/build-plan.ts";
import { buildRideAppearanceCalls, siteColorSeed, type ColorTheme } from "../solver/color-themes.ts";
import type { FootpathStyleConfig } from "../solver/pathfinder.ts";
import { hutStep, pathSteps, removalOrigin, trackPlaceCall, trackPlaceStep, trackRemoveCall, trackRemoveStep } from "../solver/track-steps.ts";
import { draftMessages, optionMessages, tuneChanges } from "./messages.ts";
import { executeStagedSteps } from "../stage/run-steps.ts";
import { advanceHead, walkTrack, type PieceTile, type TrackHead } from "../solver/track-walker.ts";
import type { Stage } from "../stage/stage.ts";
import type { TileGrid } from "../world/tile-grid.ts";
import {
  buildOccupiedSpans,
  withTrackVariant,
  isTrackFootprintClear,
  maxTrackHeightZ,
  walkMacroElement,
  type OccupiedTrackSpans,
  type TrackClearanceOptions,
} from "./catalog.ts";
import {
  analyzeCoasterSimulation,
  applyCoasterFix,
  type CoasterDraftSnapshot,
  type CoasterFix,
} from "./diagnostics.ts";
import {
  CUSTOM_STATION_TYPES,
  hutClearanceSpans,
  plannedPathTilesToSpans,
  routeStationPaths,
  stationPiecesAt,
  stationStarters,
  stationStillFits,
  type CustomCoasterStationSite,
} from "./station-sites.ts";

import { appendSection, headsMatch, planUndo, replayHistory, stationHistory, toMacroSpecs, type DraftHistory } from "./draft-history.ts";
import { DraftOptions, shuttleReturned, zToFeet, type CoasterElementOption, type SyncPartnerInfo, type CoasterSurroundings } from "./draft-options.ts";
export type { CoasterElementOption, SyncPartnerInfo, CoasterSurroundings } from "./draft-options.ts";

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
    Pick<CoasterElementOption, "choice" | "kind" | "macroId" | "label" | "category" | "preview" | "warning" | "projected">
  >;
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

export interface CoasterDraftDeps {
  onRideCreated?: (rideId: number) => void;
  /** The live director can place the initial station through its normal build executor. */
  buildStation?: (plan: BuildPlan) => Promise<{ ok: boolean; rideId?: number; error?: string; cost: number }>;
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

async function changeRideSettings({ stage, client }: CoasterDraftDeps, calls: EngineActionCall[], stop: boolean) {
  if (stage.instant || !stage.performActions) return client.executeBatch(calls, stop);
  try {
    return await stage.performActions(calls.map(call =>
      call.action === "ridesetsetting" || call.action === "ridesetappearance" || call.action === "ridesetvehicle"
        ? { ...call, rideService: true }
        : call
    ), stop);
  } finally {
    await stage.settle?.();
  }
}

/** The `random` theme's seed for a coaster whose station starts at `origin`. */
function originColorSeed(origin: TrackHead): string {
  return siteColorSeed({ x: worldToTile(origin.x), y: worldToTile(origin.y) });
}

/** Default launch speed value applied to station-launched coasters (matches ~50 mph on LIM Launched). */
const DEFAULT_LAUNCH_OPTION = 22;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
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
  private history: DraftHistory;
  private occupiedSpans: OccupiedTrackSpans = new Map();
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
    head: TrackHead,
  ) {
    this.deps = deps;
    this.rideId = rideId;
    this.rideName = rideName;
    this.rideItem = site.rideItem;
    this.spec = site.spec;
    this.site = site;
    this.origin = { ...site.origin };
    this.history = stationHistory(stationPieces, head);
    const launch = shuttleSettings(site.spec);
    this.modeCode = launch?.mode ?? site.spec.defaultMode;
    this.launchSpeedMph = isStationLaunchMode(this.modeCode) ? (launch?.speed ?? DEFAULT_LAUNCH_OPTION) : 30;
    this.liftSpeedMph = Math.max(site.spec.liftSpeedMin, site.spec.liftSpeedDefault);
    this.numCarsPerTrain = clamp(4, site.spec.minCarsPerTrain, site.spec.maxCarsPerTrain);
    this.clearanceOpts = { clearanceHeight: site.spec.clearanceHeight, maxHeightAboveGroundZ: maxTrackHeightZ(site.spec) };
  }

  /** Probe without allocating a ride or excluding any existing track. */
  static async canStart(deps: CoasterDraftDeps, site: CustomCoasterStationSite, pendingTrackClearance = false) {
    const grid = await deps.getGrid();
    const walked = walkTrack(CUSTOM_STATION_TYPES, deps.segmentsByType, site.origin);
    const stationPieces = stationPiecesAt(site.origin, deps.segmentsByType);
    if (!walked || !stationPieces || !stationStillFits(grid, site)) return false;
    const probe = new CoasterDraftSession(deps, -1, "", site, stationPieces, walked.end);
    probe.rebuildOccupiedSpans();
    const special = usesSpecialLayout(site.spec);
    for (const macro of stationStarters(site.spec, deps.segmentsByType)) {
      const walk = walkMacroElement(probe.history.head, macro, deps.segmentsByType);
      if (!walk || !(special
        ? isTrackFootprintClear(grid, walk.tiles, probe.occupiedSpans, probe.clearanceOpts)
        : probe.planner().fitsAndCanStillClose(grid, walk))) continue;
      // Scratch simulation still sees plants until the priced clearing runs.
      // start() always repeats this check against the cleared live park.
      if (pendingTrackClearance) return true;
      const sim = await probe.simulatePieces([...stationPieces, ...walk.pieces]);
      if (special ? shuttleReturned(sim) : sim.ok && !sim.placementError && !sim.crashed && !sim.stalled) return true;
    }
    return false;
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

    if (!await CoasterDraftSession.canStart(deps, site)) {
      return { ok: false, error: "Station or departure blocked. Choose another site." };
    }

    const stationPieces = stationPiecesAt(site.origin, deps.segmentsByType)!;
    const { rideType, objectIndex: rideObject } = site.rideItem;
    let rideId: number;
    let totalCost: number;
    if (deps.buildStation) {
      const result = await deps.buildStation({
        kind: "custom_ride", ride: { rideType, rideObject }, label: site.rideItem.name,
        site: site.stationTiles[0]!, rotation: site.origin.direction, baseZ: site.origin.z,
        footprint: site.stationTiles, queueTiles: 0, exitTiles: 0,
        steps: stationPieces.map(p => trackPlaceStep(withTrackVariant(site.spec, p), rideType)),
      });
      if (!result.ok || result.rideId === undefined) return { ok: false, error: result.error ?? "Station placement failed." };
      rideId = result.rideId;
      totalCost = result.cost;
    } else {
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
      const id = rideRes?.data?.ride;
      if (!rideRes?.ok || typeof id !== "number") {
        return { ok: false, error: describeEngineError(created.results) };
      }

      rideId = id;
      deps.onRideCreated?.(id);
      totalCost = rideRes.cost;
    }
    const demolishDraft = async (): Promise<void> => {
      await deps.client.executeBatch(
        [{ action: "ridedemolish", args: { ride: rideId, modifyType: RideModifyType.DEMOLISH } }],
        false,
      );
    };

    let rideName = await availableRideName(deps.client, opts.name?.trim() || optionMessages.defaultRideName(site.rideItem.name), rideId);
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
    const shuttle = shuttleSettings(site.spec);
    const firstLaunchSetting = configCalls.length;
    if (shuttle && shuttle.mode !== site.spec.defaultMode) {
      configCalls.push({
        action: "ridesetsetting",
        args: { ride: rideId, setting: RideSetSetting.MODE, value: shuttle.mode },
      });
    }
    if (shuttle ? shuttle.min !== shuttle.max : isStationLaunchMode(site.spec.defaultMode)) {
      configCalls.push({
        action: "ridesetsetting",
        args: { ride: rideId, setting: RideSetSetting.OPERATION, value: shuttle?.speed ?? DEFAULT_LAUNCH_OPTION },
      });
    }
    const configured = await changeRideSettings(deps, configCalls, false).catch(async (err) => {
      await demolishDraft();
      throw err;
    });
    if (!configured.results[0]?.ok) rideName = (await deps.client.getRides()).find(r => r.id === rideId)?.name ?? rideName;
    if (shuttle && configCalls.some((_, i) => i >= firstLaunchSetting && !configured.results[i]?.ok)) {
      await demolishDraft();
      return { ok: false, error: describeEngineError(configured.results) };
    }

    if (!deps.buildStation) {
      const placeSteps = stationPieces.map((p) => trackPlaceStep(withTrackVariant(site.spec, p), site.rideItem.rideType, rideId));
      const placed = await executeStagedSteps(deps.client, deps.stage, placeSteps, true);
      if (placed.completedCount !== placeSteps.length) {
        await demolishDraft();
        return { ok: false, error: describeEngineError(placed.results) };
      }
      for (const r of placed.results) totalCost += r.cost;
    }

    const session = new CoasterDraftSession(
      deps,
      rideId,
      rideName,
      site,
      stationPieces,
      walkedStation.end,
    );

    await session.focusOnHead();
    const view = await session.refreshState();
    if (!view.options.length) {
      await demolishDraft();
      return { ok: false, error: !shuttle ? "No usable departure remains. Station removed." : "No launch spike could safely return the train to this station." };
    }
    return { ok: true, session, view, cost: totalCost };
  }

  getView(): CoasterBuilderView {
    return this.toView();
  }

  private async focusOnHead(): Promise<void> {
    await this.deps.stage.focus({ x: this.history.head.x, y: this.history.head.y, z: this.history.head.z });
    await this.deps.stage.setHighlight([
      { x: worldToTile(this.history.head.x), y: worldToTile(this.history.head.y) },
      { x: worldToTile(this.origin.x), y: worldToTile(this.origin.y) },
    ]);
  }

  private rebuildOccupiedSpans(): void {
    const walked = walkTrack(
      this.history.pieces.map((p) => p.type),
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

  private async simulatePieces(pieces: readonly CoasterSimPieceInput[], liftSpeed = this.liftSpeedMph): Promise<CoasterSimResult> {
    return this.deps.client.coasterSimulate({
      rideType: this.rideItem.rideType,
      rideObject: this.rideItem.objectIndex,
      pieces: pieces.map((p) => withTrackVariant(this.spec, p)),
      mode: this.modeCode,
      liftSpeed,
      launchSpeed: this.launchSpeedMph,
      numTrains: this.numTrains,
      numCarsPerTrain: this.numCarsPerTrain,
      // The native default cuts off after 120 seconds. Slow lifts and long
      // circuits need time to return before the game can calculate ratings.
      maxTicks: 20_000,
      includeParkTerrain: true,
      ...(this.rideId >= 0 ? { excludeRideId: this.rideId } : {}),
      ignoreClearance: false,
    });
  }

  /**
   * Changes the ride's operating settings. A stage that can show it done (the
   * motor, in the ride's window) gets the calls; otherwise they go straight
   * to the game.
   */
  private changeSettings(calls: EngineActionCall[], stopOnError = true): Promise<ExecuteBatchResult> {
    return changeRideSettings(this.deps, calls, stopOnError);
  }

  /** Sections added after the station. */
  private get userSections(): number {
    return Math.max(0, this.history.sections.length - 1);
  }

  private planner(): DraftOptions {
    return new DraftOptions({
      site: this.site,
      rideId: this.rideId,
      history: this.history,
      occupiedSpans: this.occupiedSpans,
      clearanceOpts: this.clearanceOpts,
      segmentsByType: this.deps.segmentsByType,
      syncPartner: this.deps.syncPartner,
      simulate: pieces => this.simulatePieces(pieces),
      surroundings: () => this.readSurroundings(),
    });
  }

  private snapshot(): CoasterDraftSnapshot {
    return {
      origin: this.origin,
      sections: this.history.sections,
      pieces: this.history.pieces,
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
    this.lastSim = await this.simulatePieces(this.history.pieces);

    const planner = this.planner();
    const closeRoute = this.history.isClosed || this.userSections < 1 || isLaunchShuttle(this.spec)
      ? null : await planner.validatedReturn(grid, "menu");
    this.canCloseNow = !!closeRoute;

    const returnRouteFound = this.history.isClosed || this.userSections === 0 || this.canCloseNow;
    const snapshot = this.snapshot();
    let analysis = analyzeCoasterSimulation(snapshot, this.lastSim, { returnRouteFound });
    const viable: CoasterFix[] = [];
    for (const fix of analysis.fixes) {
      if (await this.previewFix(grid, fix)) viable.push(fix);
    }
    // Regenerate prose hints and contiguous menu IDs from the same set.
    if (viable.length !== analysis.fixes.length) {
      analysis = analyzeCoasterSimulation(snapshot, this.lastSim, {
        returnRouteFound,
        allowFix: (kind, section) => viable.some(f => f.kind === kind && f.sectionIndex === section),
      });
    }
    this.diagnostics = analysis.diagnostics;
    this.fixes = analysis.fixes;

    this.candidateOptions = await planner.menu(grid, this.lastSim, closeRoute);
    return this.toView();
  }

  /** The park around the draft as it is now; as last seen if it cannot be read. */
  private async readSurroundings(): Promise<CoasterSurroundings> {
    if (this.deps.readSurroundings) {
      this.surroundings = await this.deps.readSurroundings().catch(() => this.surroundings);
    }
    return this.surroundings;
  }

  private toView(): CoasterBuilderView {
    const headTx = worldToTile(this.history.head.x);
    const headTy = worldToTile(this.history.head.y);
    const originTx = worldToTile(this.origin.x);
    const originTy = worldToTile(this.origin.y);

    return {
      stepId: this.stepId,
      rideId: this.rideId,
      rideName: this.rideName,
      rideTypeName: this.rideItem.name,
      sectionCount: this.userSections,
      pieceCount: this.history.pieces.length,
      isClosed: this.history.isClosed,
      isShuttle: isLaunchShuttle(this.spec),
      canCloseNow: this.canCloseNow,
      head: { ...this.history.head },
      headSpeedMph: Math.round(this.lastSim.headSpeedMph),
      headHeightFt: zToFeet(this.history.head.z - this.origin.z),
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
        rideLengthMeters: Math.floor(this.lastSim.rideLengthMeters),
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
        ...(o.projected ? { projected: o.projected } : {}),
        ...(o.warning ? { warning: o.warning } : {}),
      })),
    };
  }

  /** Additions, fix replacements and automatic closure all roll back the placed prefix on failure. */
  private async placeTrack(pieces: readonly CoasterSimPieceInput[]): Promise<string | undefined> {
    const steps = pieces.map(p => trackPlaceStep(withTrackVariant(this.spec, p), this.rideItem.rideType, this.rideId));
    const exec = await executeStagedSteps(this.deps.client, this.deps.stage, steps, true);
    if (exec.completedCount === steps.length) return;
    if (exec.completedCount > 0) {
      const rollback = pieces.slice(0, exec.completedCount).reverse()
        .map(p => trackRemoveCall(removalOrigin(p, this.deps.segmentsByType.get(p.type)!)));
      const removed = await this.deps.client.executeBatch(rollback, false);
      if (removed.completedCount !== rollback.length) {
        return describeEngineError(exec.results) + ". Track rollback failed. Scrap this draft.";
      }
    }
    return describeEngineError(exec.results);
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

    const failure = await this.placeTrack(option.pieces);
    if (failure !== undefined) {
      const view = await this.refreshState();
      return {
        ok: false,
        message: draftMessages.placeFailed(option.label, failure),
        draft: view,
      };
    }

    const closed = isLaunchShuttle(this.spec) || option.kind === "close_circuit" || headsMatch(option.nextHead, this.origin);
    this.history = appendSection(this.history, {
      id: option.macroId ?? option.kind,
      label: option.label,
      category: option.category === "close" ? "closure" : option.category,
      pieces: option.macroSpecs,
    }, option.pieces, option.nextHead, closed);

    await this.focusOnHead();
    const view = await this.refreshState();
    return {
      ok: true,
      message: isLaunchShuttle(this.spec) ? "Shuttle track complete." : draftMessages.added(option.label, this.history.isClosed),
      draft: view,
    };
  }

  private async removeSuffix(pieces: CoasterSimPieceInput[]): Promise<string | undefined> {
    const steps = [...pieces].reverse().map(p => {
      const segment = this.deps.segmentsByType.get(p.type)!;
      const { next } = advanceHead({ ...p, z: p.z + segment.beginZ }, segment);
      return { ...trackRemoveStep(removalOrigin(p, segment)), undoHead: { ...next, rideId: this.rideId } };
    });
    const removed = await executeStagedSteps(this.deps.client, this.deps.stage, steps, true);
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
    const userSections = this.userSections;
    if (userSections <= 0) {
      return {
        ok: false,
        message: draftMessages.nothingToUndo(),
        draft: this.toView(),
      };
    }

    const n = clamp(Math.floor(count), 1, userSections);
    const { sections, pieces, removed: toRemove } = planUndo(this.history, n);

    const failure = await this.removeSuffix(toRemove);
    if (failure) {
      return { ok: false, message: "Undo failed: " + failure, draft: await this.refreshState() };
    }

    this.history = replayHistory(pieces, sections, this.deps.segmentsByType, this.origin, isLaunchShuttle(this.spec));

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

    const limits = shuttleSettings(this.spec);
    const fixedLaunch = limits && limits.min === limits.max;
    if (opts.launchSpeedMph !== undefined && !fixedLaunch) {
      const speed = Math.round(opts.launchSpeedMph);
      const clamped = clamp(speed, limits?.min ?? 5, limits?.max ?? 100);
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
      const clamped = clamp(Math.round(opts.trains), 1, isLaunchShuttle(this.spec) ? 1 : 8);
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
      if (fixedLaunch && opts.launchSpeedMph !== undefined) {
        return { ok: true, message: "Fixed launch. Choose a different length of straight to change acceleration.", draft: this.toView() };
      }
      return { ok: false, message: draftMessages.nothingToTune(), draft: this.toView() };
    }

    const res = await this.changeSettings(calls, false);
    const applied: string[] = [];
    const failed: string[] = [];
    for (const [i, change] of changes.entries()) {
      if (res.results[i]?.ok) {
        applyState[i]!();
        applied.push(change);
      } else {
        failed.push(change);
      }
    }

    const view = await this.refreshState();
    if (!applied.length) {
      return {
        ok: false,
        message: draftMessages.tuneFailed(describeEngineError(res.results)),
        draft: view,
      };
    }

    return {
      ok: true,
      message: draftMessages.tuned(applied, failed),
      draft: view,
    };
  }

  private async previewFix(grid: TileGrid, fix: CoasterFix) {
    const applied = applyCoasterFix(this.snapshot(), fix, this.deps.segmentsByType);
    if (!applied) return null;
    const walk = walkTrack(applied.pieces.map(p => p.type), this.deps.segmentsByType, this.origin);
    if (!walk || (this.history.isClosed && !isLaunchShuttle(this.spec) && !headsMatch(walk.end, this.origin))) return null;

    // Only the scratch park can exclude the existing draft. Check the
    // unbuilt access structures separately, then replay the entire circuit.
    const reserved = buildOccupiedSpans([
      ...hutClearanceSpans(this.site.entrance, this.site.exit),
      ...plannedPathTilesToSpans(this.site),
    ]);
    if (!isTrackFootprintClear(grid, walk.pieces.flatMap(p => p.tiles), reserved,
      { ...this.clearanceOpts, ignoreTerrain: true })) return null;
    const sim = await this.simulatePieces(applied.pieces, applied.liftSpeed);
    if (!sim.ok || sim.placementError || sim.crashed || (sim.stalled && !this.lastSim.stalled)) return null;
    if (this.history.isClosed && this.lastSim.completedCircuit && !sim.completedCircuit) return null;
    return applied;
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

    // A park edit since the menu was shown must never cost the old suffix.
    const applied = await this.previewFix(await this.deps.getGrid(), fix);
    if (!applied) {
      return {
        ok: false,
        message: draftMessages.fixDoesNotFit(fix.summary),
        draft: await this.refreshState(),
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
    const minLen = Math.min(this.history.pieces.length, applied.pieces.length);
    let firstDiff = 0;
    while (firstDiff < minLen) {
      const a = this.history.pieces[firstDiff]!;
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

    if (firstDiff < this.history.pieces.length || applied.pieces.length !== this.history.pieces.length) {
      const oldSuffix = this.history.pieces.slice(firstDiff);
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

      const failure = await this.placeTrack(newSuffix);
      if (failure !== undefined) {
        let reason = failure;
        if (oldSuffix.length > 0) {
          const restored = await this.deps.client.executeBatch(
            oldSuffix.map(p => trackPlaceCall(withTrackVariant(this.spec, p), this.rideItem.rideType, this.rideId)),
            false,
          );
          if (restored.completedCount !== oldSuffix.length) reason += ". Track restoration failed. Scrap this draft.";
        }
        return {
          ok: false,
          message: draftMessages.fixCollided(fix.summary, reason),
          draft: await this.refreshState(),
        };
      }

      this.history = replayHistory(
        applied.pieces, applied.sections, this.deps.segmentsByType, this.origin, isLaunchShuttle(this.spec),
      );
    }

    await this.focusOnHead();
    const view = await this.refreshState();
    return { ok: true, message: draftMessages.fixApplied(fix.summary), draft: view };
  }

  private async closeForFinish(grid: TileGrid): Promise<DraftResult | undefined> {
    if (this.userSections === 0) {
      return {
        ok: false,
        message: draftMessages.stationOnly(),
        draft: this.toView(),
      };
    }
    const route = (await this.planner().validatedReturn(grid, "finish"))?.route;
    if (!route) {
      const view = await this.refreshState();
      return {
        ok: false,
        message:
          "Circuit is still open and no collision-free return path to the station could be routed. Undo recent elements or steer back toward the station.",
        draft: view,
      };
    }

    const failure = await this.placeTrack(route.pieces);
    if (failure !== undefined) {
      const view = await this.refreshState();
      return {
        ok: false,
        message: draftMessages.autoCloseFailed(failure),
        draft: view,
      };
    }

    this.history = appendSection(this.history, {
      id: "closure",
      label: optionMessages.returnSection(),
      category: "closure",
      pieces: toMacroSpecs(route.pieces),
    }, route.pieces, this.origin, true);
  }

  private async checkSafety(finalSim: CoasterSimResult, chaosEnabled: boolean): Promise<DraftResult | undefined> {
    if (isLaunchShuttle(this.spec) && !shuttleReturned(finalSim)) {
      return { ok: false, message: "Shuttle did not safely return. Adjust launch speed or undo the spike.", draft: await this.refreshState() };
    }
    this.lastSim = finalSim;
    const analysis = analyzeCoasterSimulation(
      this.snapshot(),
      finalSim,
      { returnRouteFound: true },
    );
    const hasFatal = analysis.diagnostics.some((d) => d.severity === "fatal");

    if (!chaosEnabled && !finalSim.completedCircuit && !finalSim.stalled && !finalSim.crashed && !hasFatal) {
      return {
        ok: false,
        message: "No complete test run. Check the return path and train settings, then retry or undo.",
        draft: await this.refreshState(),
      };
    }

    if (!chaosEnabled && (finalSim.stalled || finalSim.crashed || hasFatal)) {
      const view = await this.refreshState();
      const firstFatal = view.diagnostics.find((d) => d.severity === "fatal")?.message ?? "safety check failed";
      return {
        ok: false,
        message: draftMessages.unsafe(firstFatal),
        draft: view,
      };
    }
  }

  // A successful click is not proof that the door survived tool cleanup.
  // Check the actual station after the path tool has closed. Never replay
  // the whole batch (doing so could replace a queue or charge twice).
  private async verifyDoors(huts: BuildStep[]): Promise<string | undefined> {
    const { client } = this.deps;
    for (let attempt = 0; attempt < 2; attempt++) {
      const ride = (await client.getRides()).find(r => r.id === this.rideId);
      const station = ride?.stations.find(s => (s.stationIndex ?? 0) === 0);
      if (!station) return "Station 0 is missing.";
      const missing: EngineActionCall[] = [];
      for (const { call, z, kind } of huts) {
        const door = kind === "exit" ? station.exit : station.entrance;
        if (!door) {
          if (attempt) return `Station 0 still has no ${kind} after retry.`;
          missing.push(call);
        } else if (door.x !== call.args.x || door.y !== call.args.y || door.z !== z ||
                   door.direction !== call.args.direction) {
          return `Station 0 ${kind} is off its planned position.`;
        }
      }
      if (!missing.length) return;
      const retry = await client.executeBatch(missing, true);
      if (retry.completedCount !== missing.length) return describeEngineError(retry.results);
    }
  }

  private async placeAccess(grid: TileGrid): Promise<DraftResult | undefined> {
    const paths =
      routeStationPaths(
        grid,
        this.origin,
        this.history.pieces,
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
    // During drafting another builder can change a crossing or raise the
    // water. Validate the final paths before committing either doorway.
    if ([...paths.exitPath, ...paths.queue].some(p => {
      const tile = grid.get(p.x, p.y);
      return !tile || tile.waterHeight > 0 || p.baseZ < tile.surfaceZ;
    })) {
      const calls = [...exitSteps, ...queueSteps].map(step => step.call);
      const dry = await this.deps.client.queryBatch(calls);
      if (dry.results.length !== calls.length || dry.results.some(r => !r.ok)) {
        return {
          ok: false,
          message: draftMessages.hutsFailed(describeEngineError(dry.results)),
          draft: await this.refreshState(),
        };
      }
    }
    const allPlaceSteps = [...hutSteps, ...exitSteps, ...queueSteps];
    const placeRes = await executeStagedSteps(this.deps.client, this.deps.stage, allPlaceSteps, true);
    const failure = placeRes.completedCount !== allPlaceSteps.length
      ? describeEngineError(placeRes.results)
      : await this.verifyDoors(hutSteps);
    if (failure !== undefined) {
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
        message: draftMessages.hutsFailed(failure),
        draft: view,
      };
    }
  }

  private openingCalls(opts: FinishCoasterOptions, finishName: string): EngineActionCall[] {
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
    // Opening otherwise uses the vehicle object's defaults, even when
    // the draft was simulated with a different train configuration.
    return [
      { action: "ridesetvehicle", args: { ride: this.rideId, type: RideSetVehicleType.NUM_CARS_PER_TRAIN, value: this.numCarsPerTrain, colour: 0 } },
      { action: "ridesetvehicle", args: { ride: this.rideId, type: RideSetVehicleType.NUM_TRAINS, value: this.numTrains, colour: 0 } },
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
  }

  async finish(opts: FinishCoasterOptions): Promise<DraftResult> {
    this.rebuildOccupiedSpans();
    let grid = await this.deps.getGrid();
    if (!this.history.isClosed) {
      const failure = await this.closeForFinish(grid);
      if (failure) return failure;
      grid = await this.deps.getGrid();
    }

    const finalSim = await this.simulatePieces(this.history.pieces);
    const unsafe = await this.checkSafety(finalSim, !!opts.chaosEnabled);
    if (unsafe) return unsafe;

    // A door action can succeed beside missing track, only to be cleared
    // when OpenRCT2 next recalculates the station. Check the live platform.
    const { pieces } = await this.deps.client.getRideTracks(this.rideId);
    const intact = this.site.stationTiles.every(t => pieces.some(p =>
      p.rideId === this.rideId && CUSTOM_STATION_TYPES.includes(p.type) &&
      worldToTile(p.x) === t.x && worldToTile(p.y) === t.y && p.z === this.origin.z &&
      p.direction === this.origin.direction && (p.station ?? 0) === 0));
    if (!intact) {
      return {
        ok: false,
        message: "Station track is missing or changed. Restore the platform before finishing or scrap this draft.",
        draft: await this.refreshState(),
      };
    }

    const inaccessible = await this.placeAccess(grid);
    if (inaccessible) return inaccessible;

    let finishName = await availableRideName(this.deps.client, opts.name.trim() || this.rideName, this.rideId);
    const postCalls = this.openingCalls(opts, finishName);
    const post = await this.changeSettings(postCalls, false);
    if (!post.results[postCalls.findIndex(c => c.action === "ridesetname")]?.ok) {
      finishName = (await this.deps.client.getRides()).find(r => r.id === this.rideId)?.name ?? this.rideName;
    }
    this.rideName = finishName;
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
      }) + (post.results[0]?.ok && post.results[1]?.ok ? "" :
        " Train settings were not fully applied. Inspect the actual trains before relying on predictions."),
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
