import { specialLayouts, usesSpecialLayout } from "./special-layouts.ts";
import {
  CLEARANCE_Z,
  LAND_STEP_Z,
  dirDelta,
  worldToTile,
  type CoasterSimPieceInput,
  type CoasterSimResult,
  type RideTrackPieceInfo,
  type GuestHeatCell,
  type TrackSegmentInfo,
} from "@neuro-coaster/protocol";
import { formatRatingsShort, optionMessages, returnAdvice, simWarningLabel } from "./messages.ts";
import type { PieceTile, TrackHead } from "../solver/track-walker.ts";
import type { TileGrid } from "../world/tile-grid.ts";
import {
  evaluateMacroAttractors,
  planAttractorApproaches,
  scanSpatialAttractors,
  type SpatialAttractor,
} from "./attractors.ts";
import {
  addOccupiedSpans,
  getSupportedMacroElements,
  isTrackFootprintClear,
  walkMacroElement,
  type MacroCategory,
  type MacroPieceSpec,
  type OccupiedTrackSpans,
  type TrackClearanceOptions,
  type WalkedMacro,
} from "./catalog.ts";
import { computePieceTimeline, findDuelingNearMisses, planTwinCoasterTrack, type TrackTimedPoint } from "./dueling.ts";
import { tunnelCandidates, tunnelDescription } from "./tunnels.ts";
import { rankMacroCandidates, returnScore } from "./ranking.ts";
import { canCloseCircuit, findReturnToStationPath, type ReturnRouteResult } from "./router.ts";
import type { CustomCoasterStationSite } from "./station-sites.ts";
import { toMacroSpecs, type DraftHistory } from "./draft-history.ts";

export interface SyncPartnerInfo {
  rideId: number;
  name: string;
  timeline: TrackTimedPoint[];
  /** Ordered track pieces of the partner ride, used for mirrored/offset twin offers. */
  pieces?: CoasterSimPieceInput[];
}

/** What stands around a draft that its track can play off. */
export interface CoasterSurroundings {
  /** Track of every ride in the park; the draft's own is left out when scanning. */
  tracks: RideTrackPieceInfo[];
  /** Where guests gather. */
  heatCells: GuestHeatCell[];
}

export interface CoasterElementOption {
  choice: number;
  kind: "macro" | "close_circuit";
  macroId?: string;
  label: string;
  category: MacroCategory | "close";
  preview: string;
  warning?: string;
  projected?: { metres: number; excitement?: number };
  pieces: CoasterSimPieceInput[];
  macroSpecs: MacroPieceSpec[];
  nextHead: TrackHead;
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
/** World Z units to feet, as the game displays heights. */
export function zToFeet(z: number): number {
  return Math.round((z / 8) * 0.75 / 0.3048);
}

function projection(sim: CoasterSimResult) {
  if (!sim.completedCircuit) return undefined;
  return { metres: Math.floor(sim.rideLengthMeters), excitement: sim.ratings?.excitement };
}

export function shuttleReturned(sim: CoasterSimResult): boolean {
  return sim.ok && !sim.placementError && sim.completedCircuit && !sim.reachedEnd &&
    !sim.stalled && !sim.crashed && !sim.stationOverspeed;
}


interface ValidatedReturn {
  route: ReturnRouteResult;
  sim: CoasterSimResult;
  tunnel: ReturnType<typeof tunnelDescription>;
}

interface PlanningContext {
  site: CustomCoasterStationSite;
  rideId: number;
  history: DraftHistory;
  occupiedSpans: OccupiedTrackSpans;
  clearanceOpts: TrackClearanceOptions;
  segmentsByType: Map<number, TrackSegmentInfo>;
  syncPartner?: SyncPartnerInfo;
  simulate: (pieces: readonly CoasterSimPieceInput[]) => Promise<CoasterSimResult>;
  surroundings: () => Promise<CoasterSurroundings>;
}

/** Plans against a single revision. No live editing or access to the game client. */
export class DraftOptions {
  private readonly ctx: PlanningContext;

  constructor(context: PlanningContext) {
    this.ctx = context;
  }

  private get spec() { return this.ctx.site.spec; }
  private get origin() { return this.ctx.site.origin; }
  private get head() { return this.ctx.history.head; }
  private get pieces() { return this.ctx.history.pieces; }
  private get userSections() { return this.ctx.history.sections.length - 1; }

  async menu(grid: TileGrid, current: CoasterSimResult, closeRoute: ValidatedReturn | null) {
    if (this.ctx.history.isClosed) return [];
    const options = usesSpecialLayout(this.spec)
      ? await this.buildSpecialOptions(grid)
      : await this.buildMacroOptions(grid, current);
    const close = closeRoute && this.buildCloseOption(closeRoute.route, closeRoute.sim, closeRoute.tunnel);
    if (close) options.push(close);
    return options.map((option, i) => ({ ...option, choice: i + 1 }));
  }

  private get routeLimits(): { allowChainClimb: true; maxHeightAboveGroundZ: number | undefined } {
    return { allowChainClimb: true, maxHeightAboveGroundZ: this.ctx.clearanceOpts.maxHeightAboveGroundZ };
  }

  private async buildSpecialOptions(grid: TileGrid): Promise<CoasterElementOption[]> {
    const options: CoasterElementOption[] = [];
    for (const macro of specialLayouts(this.spec)) {
      const walk = walkMacroElement(this.head, macro, this.ctx.segmentsByType);
      if (!walk || !isTrackFootprintClear(grid, walk.tiles, this.ctx.occupiedSpans, this.ctx.clearanceOpts)) continue;
      const sim = await this.ctx.simulate([...this.pieces, ...walk.pieces]);
      // Reaching the open end means a launch over the top, not a successful test.
      if (!shuttleReturned(sim)) continue;
      options.push({
        choice: 0, kind: "macro", category: macro.category, macroId: macro.id, label: macro.label,
        projected: projection(sim),
        preview: formatRatingsShort(sim.ratings) || "Returned to station",
        pieces: walk.pieces, macroSpecs: macro.pieces, nextHead: walk.next,
      });
    }
    return options;
  }

  /** A route from the track head back to the station, once there is something to close. */
  // Share the same terrain-aware placement check between the menu and
  // implicit finish. A rejected tunnel should not suppress a viable detour.
  async validatedReturn(grid: TileGrid, purpose: "menu" | "finish"): Promise<ValidatedReturn | null> {
    for (const surfaceOnly of [false, true]) {
      const route = this.returnRoute(grid, purpose === "finish" ? FINISH_ROUTE_MAX_NODES : CLOSE_ROUTE_MAX_NODES, surfaceOnly);
      if (!route.found) return null;
      const tunnel = tunnelDescription(grid, route.tiles, false);
      const sim = await this.ctx.simulate([...this.pieces, ...route.pieces]);
      if (sim.ok && !sim.placementError) return { route, sim, tunnel };
      if (!tunnel) break;
    }
    return null;
  }

  private returnRoute(grid: TileGrid, maxNodes: number, surfaceOnly: boolean): ReturnRouteResult {
    const route = (spans: OccupiedTrackSpans) =>
      findReturnToStationPath(grid, this.head, this.origin, this.spec, this.ctx.segmentsByType, spans, {
        ...this.routeLimits, maxNodes, surfaceOnly, brakeRunTiles: CLOSE_BRAKE_RUN_TILES,
      });
    // Long queues take up one flank of the station. Where possible keep
    // the other usable for a parallel station, its huts and queue access.
    const { entrance, exit, stationTiles } = this.ctx.site;
    if (!this.ctx.syncPartner && entrance.direction === exit.direction) {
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
      const spans = new Map([...this.ctx.occupiedSpans].map(([key, values]) => [key, [...values]]));
      addOccupiedSpans(spans, reserve);
      const spaced = route(spans);
      if (spaced.found) return spaced;
    }
    return route(this.ctx.occupiedSpans);
  }

  /**
   * The next macro elements to offer, best first: each fits the map, leaves a
   * way back to the station, and has been simulated on the end of the track.
   * Starred ones lead, except straight out of the station, where a lift does.
   */
  private async buildMacroOptions(grid: TileGrid, current: CoasterSimResult): Promise<CoasterElementOption[]> {
    const { headSpeedMph } = current;
    const around = await this.ctx.surroundings();
    const draftAsTrack: RideTrackPieceInfo[] = this.pieces.map((p, idx) => ({
      rideId: this.ctx.rideId,
      rideType: this.ctx.site.rideItem.rideType,
      type: p.type,
      x: p.x,
      y: p.y,
      z: p.z,
      direction: p.direction,
      station: idx < 4 ? 0 : null,
      hasChain: Boolean(p.hasChain),
      brakeSpeed: p.brakeSpeed ?? 0,
    }));
    const tracksForAttractors = [...around.tracks.filter((t) => t.rideId !== this.ctx.rideId), ...draftAsTrack];
    const attractors = scanSpatialAttractors(
      grid,
      tracksForAttractors,
      around.heatCells,
      this.ctx.segmentsByType,
      this.ctx.rideId,
    );
    const ranked = rankMacroCandidates(getSupportedMacroElements(this.spec, this.ctx.segmentsByType), {
      userSections: this.userSections,
      headSpeedMph,
      headHeightRelZ: this.head.z - this.origin.z,
    });

    const found: Array<{ option: CoasterElementOption; starScore: number; homeward?: boolean; longDrop?: boolean; badge?: string }> = [];
    const seenSigs = new Set<string>();
    const last = this.pieces.at(-1)!;
    const inside = last.z < (grid.get(worldToTile(last.x), worldToTile(last.y))?.surfaceZ ?? 0);
    const eligible = ranked.filter(m => {
      // Avoid spending three extra route searches near ground level.
      if (m.id.startsWith("drop_gentle_long_") && this.head.z - this.origin.z < (m.pieces.length - 1) * LAND_STEP_Z) return false;
      return this.spec.flags.poweredTrains || !m.minEntrySpeedMph || headSpeedMph >= m.minEntrySpeedMph;
    });
    const tunnels = this.userSections ? tunnelCandidates(
      grid, this.head, inside, eligible, this.ctx.segmentsByType, this.ctx.occupiedSpans, this.ctx.clearanceOpts,
    ) : [];
    // Keep the station preview actionable, even on a coaster with more
    // than eight starter options. Every choice still goes through simulation.
    const hint = this.ctx.site.tunnel;
    if (hint && this.userSections === 0) {
      eligible.sort((a, b) => Number(b.id === hint.starterId) - Number(a.id === hint.starterId));
    } else if (hint && this.userSections === 1 && this.ctx.history.sections[1]?.id === hint.starterId) {
      tunnels.sort((a, b) => Number(b.macro.id === hint.crossingId) - Number(a.macro.id === hint.crossingId));
    }
    let featuredSignature: string | undefined;
    // Try homeward elements before the simulator budget fills. Only one
    // gets a reserved slot, and the normal menu remains available on failure.
    const homeward = current.requirementsMet && current.reachedEnd && this.userSections > 0
      ? eligible.flatMap(macro => {
          const walk = walkMacroElement(this.head, macro, this.ctx.segmentsByType);
          if (!walk) return [];
          const score = returnScore(this.head, this.origin, walk);
          return score > 0 ? [{ macro, walk, score }] : [];
        }).sort((a, b) => b.score - a.score)
      : [];
    let offeredLongDrop = false;
    let homeSignature: string | undefined;
    const checkedHome = new Set<string>();
    const candidates = [
      ...homeward.map(({ macro, walk }) => ({ macro, suggestion: null, homeWalk: walk })),
      ...tunnels.map(walk => ({ macro: walk.macro, suggestion: walk, homeWalk: null })),
      ...eligible.map(macro => ({ macro, suggestion: null, homeWalk: null })),
    ];
    for (const { macro, suggestion, homeWalk } of candidates) {
      if (found.length >= MAX_MACRO_OPTIONS) break;
      const longDrop = macro.id.startsWith("drop_gentle_long_");
      if (longDrop && offeredLongDrop) continue;
      if (homeWalk && homeSignature) continue;
      if (checkedHome.has(macro.id)) continue;
      if (homeWalk) checkedHome.add(macro.id);
      if (suggestion && featuredSignature) continue;
      const sig = macro.pieces.map(p => p.type).join(",");
      if (sig === featuredSignature || sig === homeSignature) continue;
      const walked = homeWalk ?? suggestion ?? walkMacroElement(this.head, macro, this.ctx.segmentsByType);
      if (!walked || !this.fitsAndCanStillClose(grid, walked)) continue;

      const pieces = [...this.pieces, ...walked.pieces];
      const sim = await this.ctx.simulate(pieces);
      if (!sim.ok || sim.placementError) continue;

      const star = sim.reachedEnd && !sim.stalled && !sim.crashed ? this.starFor(walked, pieces, sim, attractors) : null;
      const relHeightFt = zToFeet(walked.next.z - this.origin.z);
      const warning = simWarningLabel(sim);
      if (suggestion && warning) continue;
      if (longDrop && (warning || !sim.reachedEnd)) continue;
      if (homeWalk && (sim.stalled || sim.crashed || sim.stationOverspeed || sim.maxLateralG > 2.8 ||
        (!sim.reachedEnd && !sim.completedCircuit))) continue;
      const tunnel = tunnelDescription(grid, walked.tiles, inside);
      const leadsToTunnel = !this.userSections && hint?.starterId === macro.id && !warning;
      const delta = zToFeet(walked.dZ);
      const name = delta ? `${macro.label} (${delta > 0 ? "+" : ""}${delta}ft)` : macro.label;
      const label = leadsToTunnel ? `${name} · toward tunnel`
        : tunnel ? `${tunnel.label}${tunnel.crossing ? " " + tunnel.crossing : ""} — ${name}` : name;
      if (longDrop) offeredLongDrop = true;
      if (suggestion) featuredSignature = sig;
      seenSigs.add(sig);
      found.push({
        homeward: !!homeWalk,
        longDrop,
        badge: homeWalk ? undefined : star?.badge,
        starScore: Math.max(star?.score ?? 0, suggestion ? 60 : 0),
        option: {
          choice: 0,
          kind: "macro",
          macroId: macro.id,
          label: homeWalk ? `Back toward station — ${label}` : suggestion && !star ? `★ ${label}` : label,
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
      if (homeWalk) homeSignature = sig;
    }

    if (this.userSections >= 1) {
      const approaches = planAttractorApproaches(
        grid,
        this.head,
        this.origin,
        this.spec,
        this.ctx.segmentsByType,
        this.ctx.occupiedSpans,
        attractors,
        this.ctx.clearanceOpts,
      );
      for (const approach of approaches) {
        const sig = approach.pieces.map((p) => p.type).join(",");
        if (seenSigs.has(sig)) continue;
        const sim = await this.ctx.simulate([...this.pieces, ...approach.pieces]);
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
      // Keep a viable long descent available even in scenery-rich parks.
      found.sort((a, b) => Number(!!b.homeward) - Number(!!a.homeward) ||
        Number(!!b.longDrop) - Number(!!a.longDrop) || b.starScore - a.starScore);
    }

    const selected = found.slice(0, MAX_MACRO_OPTIONS);
    // Repeated scenery bonuses carry no decision information.
    const comparable = selected.filter(f => !f.option.warning && !f.homeward);
    const common = comparable.length > 1 && comparable.every(f => f.badge === comparable[0].badge)
      ? comparable[0].badge : undefined;
    const macroOpts = selected.map(({ option, badge }) => badge && badge !== common
      ? { ...option, label: optionMessages.starred(badge, option.label) } : option);

    const partner = this.ctx.syncPartner;
    if (this.userSections === 0 && partner?.pieces) {
      const twinOpts: CoasterElementOption[] = [];
      for (const mode of ["mirrored", "offset"] as const) {
        const twin = planTwinCoasterTrack(
          grid,
          partner.pieces,
          this.head,
          this.origin,
          this.spec,
          this.ctx.segmentsByType,
          this.ctx.occupiedSpans,
          mode,
          this.ctx.clearanceOpts,
        );
        if (!twin) continue;
        const sim = await this.ctx.simulate([...this.pieces, ...twin.pieces]);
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
          projected: projection(sim),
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
  fitsAndCanStillClose(grid: TileGrid, walked: WalkedMacro): boolean {
    if (!isTrackFootprintClear(grid, walked.tiles, this.ctx.occupiedSpans, this.ctx.clearanceOpts)) return false;

    const withMacro: OccupiedTrackSpans = new Map();
    for (const [key, spans] of this.ctx.occupiedSpans) {
      withMacro.set(key, spans.map((s) => ({ ...s })));
    }
    addOccupiedSpans(withMacro, walked.tiles);
    return canCloseCircuit(grid, walked.next, this.origin, this.spec, this.ctx.segmentsByType, withMacro, {
      ...this.routeLimits,
      // A parallel station has an entire partner circuit on one side.
      // Give its initial lift the full routing budget before ruling it out.
      maxNodes: this.ctx.syncPartner && this.userSections === 0 && walked.macro.category === "lift"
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
    const partner = this.ctx.syncPartner;
    if (partner && this.userSections >= 1) {
      const timeline = computePieceTimeline(pieces, sim, this.ctx.segmentsByType);
      const duel = findDuelingNearMisses(timeline, partner.timeline, partner.name, this.pieces.length);
      if (duel) return { badge: duel.badge, score: DUEL_STAR_SCORE };
    }
    return evaluateMacroAttractors(walked.tiles, attractors);
  }

  /** The "close circuit" option for a found return route, once the layout is long enough to be worth closing. */
  private buildCloseOption(route: ReturnRouteResult, sim: CoasterSimResult, tunnel: ReturnType<typeof tunnelDescription>): CoasterElementOption | null {
    if (this.userSections < MIN_SECTIONS_TO_CLOSE) return null;

    const warning = simWarningLabel(sim);
    return {
      choice: 0,
      kind: "close_circuit",
      label: optionMessages.closeCircuit(route.pieces.length, route.hasBrakeRun) + (tunnel ? " · tunnel" + (tunnel.crossing ? " " + tunnel.crossing : "") : "")
        + returnAdvice(route.pieces, this.pieces.length),
      category: "close",
      preview:
        formatRatingsShort(sim.ratings) ||
        optionMessages.closePreviewFallback(sim.completedCircuit, sim.headSpeedMph),
      ...(warning ? { warning } : {}),
      projected: projection(sim),
      pieces: route.pieces,
      macroSpecs: toMacroSpecs(route.pieces),
      nextHead: { ...this.origin },
    };
  }
}
