import {
  TrackElemType,
  type CoasterDiagnostic,
  type CoasterPieceTelemetry,
  type CoasterRideSpec,
  type CoasterSimPieceInput,
  type CoasterSimResult,
  type TrackSegmentInfo,
} from "@neuro-coaster/protocol";
import type { TrackHead } from "../solver/track-walker.ts";
import { walkMacroSpecs, type DraftSection, type MacroPieceSpec } from "./catalog.ts";

export interface CoasterDraftSnapshot {
  origin: TrackHead;
  sections: DraftSection[];
  pieces: CoasterSimPieceInput[];
  liftSpeed: number;
  spec: CoasterRideSpec;
}

type CoasterFixKind =
  | "bank_turn"
  | "widen_turn"
  | "add_trim_brakes"
  | "add_station_brakes"
  | "add_chain_lift"
  | "lower_hill"
  | "boost_lift_speed"
  | "add_booster";

export interface CoasterFix {
  /** 1-based menu ID for `apply_fix(step_id, fix_id)`. */
  fixId: number;
  kind: CoasterFixKind;
  sectionIndex: number;
  summary: string;
}

interface CoasterAnalysisResult {
  diagnostics: CoasterDiagnostic[];
  fixes: CoasterFix[];
}

interface AppliedCoasterFix {
  sections: DraftSection[];
  pieces: CoasterSimPieceInput[];
  liftSpeed: number;
}

const E = TrackElemType;

export const LATERAL_G_WARN = 2.4;
export const LATERAL_G_FATAL = 2.8;
const POS_VERT_G_WARN = 4.8;
const NEG_VERT_G_WARN = -1.8;
const STATION_OVERSPEED_WARN_MPH = 24;

/** Level turns, with the pieces that bank them. */
const BANKED_TURNS = new Map<number, { entry: number; turn: number; exit: number }>([
  [E.LEFT_QUARTER_TURN_3_TILES, { entry: E.FLAT_TO_LEFT_BANK, turn: E.LEFT_BANKED_QUARTER_TURN_3_TILES, exit: E.LEFT_BANK_TO_FLAT }],
  [E.RIGHT_QUARTER_TURN_3_TILES, { entry: E.FLAT_TO_RIGHT_BANK, turn: E.RIGHT_BANKED_QUARTER_TURN_3_TILES, exit: E.RIGHT_BANK_TO_FLAT }],
  [E.LEFT_QUARTER_TURN_5_TILES, { entry: E.FLAT_TO_LEFT_BANK, turn: E.BANKED_LEFT_QUARTER_TURN_5_TILES, exit: E.LEFT_BANK_TO_FLAT }],
  [E.RIGHT_QUARTER_TURN_5_TILES, { entry: E.FLAT_TO_RIGHT_BANK, turn: E.BANKED_RIGHT_QUARTER_TURN_5_TILES, exit: E.RIGHT_BANK_TO_FLAT }],
]);

/** Tight turns, with the wide turn that can replace them. */
const WIDE_TURNS = new Map<number, number>([
  [E.LEFT_QUARTER_TURN_3_TILES, E.LEFT_QUARTER_TURN_5_TILES],
  [E.RIGHT_QUARTER_TURN_3_TILES, E.RIGHT_QUARTER_TURN_5_TILES],
  [E.LEFT_BANKED_QUARTER_TURN_3_TILES, E.BANKED_LEFT_QUARTER_TURN_5_TILES],
  [E.RIGHT_BANKED_QUARTER_TURN_3_TILES, E.BANKED_RIGHT_QUARTER_TURN_5_TILES],
]);

const CLIMB_SLOPE_TYPES = new Set<number>([E.FLAT_TO_UP_25, E.UP_25, E.UP_25_TO_FLAT]);
const DROP_SLOPE_TYPES = new Set<number>([E.FLAT_TO_DOWN_25, E.DOWN_25, E.DOWN_25_TO_FLAT]);

function findSectionIndex(sections: readonly DraftSection[], pieceIndex: number): number {
  for (let i = 0; i < sections.length; i++) {
    const s = sections[i]!;
    if (pieceIndex >= s.startIndex && pieceIndex < s.endIndex) {
      return i;
    }
  }
  return Math.max(0, sections.length - 1);
}

function sectionLabel(sections: readonly DraftSection[], sectionIndex: number): string {
  const sec = sections[sectionIndex];
  return sec ? `#${sectionIndex + 1} (${sec.label})` : `#${sectionIndex + 1}`;
}

function isPlainFlat(piece: { type: number; hasChain?: boolean } | undefined): boolean {
  return piece?.type === E.FLAT && !piece.hasChain;
}

/** Whether brakes or boosters could replace flat track shortly before a piece. */
function hasFlatBefore(pieces: readonly CoasterSimPieceInput[], beforeIndex: number): boolean {
  return pieces.slice(Math.max(0, beforeIndex - 4), beforeIndex).some(isPlainFlat);
}

function hasUnpoweredClimb(section: DraftSection | undefined): boolean {
  return !!section?.pieces.some((p) => CLIMB_SLOPE_TYPES.has(p.type) && !p.hasChain);
}

function canLowerHill(section: DraftSection | undefined): boolean {
  if (!section?.pieces.some((p) => p.type === E.UP_25)) return false;
  return section.pieces.some((p) => p.type === E.DOWN_25) || section.pieces.every((p) => CLIMB_SLOPE_TYPES.has(p.type));
}

function hasBankableTurn(section: DraftSection | undefined): boolean {
  return !!section?.pieces.some((p) => BANKED_TURNS.has(p.type));
}

function hasWidenableTurn(section: DraftSection | undefined): boolean {
  return !!section?.pieces.some((p) => WIDE_TURNS.has(p.type));
}

/** A lone turn between flat pieces can be banked without moving the track after it. */
function canBankInPlace(sections: readonly DraftSection[], sectionIndex: number): boolean {
  const sec = sections[sectionIndex];
  return sec?.pieces.length === 1 && hasBankableTurn(sec) &&
    isPlainFlat(sections[sectionIndex - 1]?.pieces.at(-1)) && isPlainFlat(sections[sectionIndex + 1]?.pieces[0]);
}

/**
 * Translates raw `CoasterSimResult` + per-piece telemetry into plain-English
 * diagnostics and actionable one-click fixes (`apply_fix`).
 */
export function analyzeCoasterSimulation(
  draft: CoasterDraftSnapshot,
  sim: CoasterSimResult,
  opts: { returnRouteFound?: boolean; allowFix?: (kind: CoasterFixKind, sectionIndex: number) => boolean } = {},
): CoasterAnalysisResult {
  const diagnostics: CoasterDiagnostic[] = [];
  const fixes: CoasterFix[] = [];
  const allowed = opts.allowFix ?? (() => true);
  const seenFixKeys = new Set<string>();
  const supported = new Set(draft.spec.supportedTrackTypes);

  const pushFix = (fix: Omit<CoasterFix, "fixId">): void => {
    const key = `${fix.kind}:${fix.sectionIndex}`;
    if (seenFixKeys.has(key)) return;
    seenFixKeys.add(key);
    fixes.push({ ...fix, fixId: fixes.length + 1 });
  };

  // Fix IDs follow diagnostic order and are used directly by apply_fix.
  const ctx = { draft, sim, diagnostics, allowed, supported, pushFix };
  // Track the game refuses cannot be run, so there is nothing else to report on it.
  if (!checkBlocked(ctx)) {
    checkCrash(ctx);
    checkStall(ctx);
    checkStation(ctx);
    checkForces(ctx);
  }

  if (opts.returnRouteFound === false) {
    diagnostics.push({
      sectionIndex: Math.max(0, draft.sections.length - 1),
      severity: "fatal",
      kind: "no_return_path",
      message: "No collision-free return path back to the station from current track head — undo recent elements.",
    });
  }

  return { diagnostics, fixes };
}

interface AnalysisContext {
  draft: CoasterDraftSnapshot;
  sim: CoasterSimResult;
  diagnostics: CoasterDiagnostic[];
  allowed: (kind: CoasterFixKind, sectionIndex: number) => boolean;
  supported: ReadonlySet<number>;
  pushFix: (fix: Omit<CoasterFix, "fixId">) => void;
}

/** Whether something now stands where the draft's own track is. */
function checkBlocked({ draft, sim, diagnostics }: AnalysisContext): boolean {
  if (!sim.placementError) return false;
  const sectionIndex = findSectionIndex(draft.sections, sim.placementErrorIndex ?? draft.pieces.length - 1);
  diagnostics.push({
    sectionIndex,
    severity: "fatal",
    kind: "blocked",
    message: `Section ${sectionLabel(draft.sections, sectionIndex)} is blocked: ${sim.placementError}. Undo back past it or clear what is in the way.`,
  });
  return true;
}

function checkCrash(ctx: AnalysisContext) {
  const { draft, sim, diagnostics } = ctx;
  // A crash inside the station is reported as entering it too fast.
  if (!sim.crashed || sim.stationOverspeed) return;
  const pieceIndex = sim.crashPieceIndex ?? draft.pieces.length - 1;
  const sectionIndex = findSectionIndex(draft.sections, pieceIndex);
  const mph = Math.round(sim.pieceStats[pieceIndex]?.maxSpeedMph ?? sim.maxSpeedMph);
  const hint = offerTrim(ctx, sectionIndex, pieceIndex) ? " — add trim brakes before it." : ".";
  diagnostics.push({
    sectionIndex,
    severity: "fatal",
    kind: "crash",
    message: `Train crashes in section ${sectionLabel(draft.sections, sectionIndex)} at ${mph} mph${hint}`,
  });
}

function checkStall({ draft, sim, allowed, supported, pushFix, diagnostics }: AnalysisContext) {
  if (sim.stalled) {
    const stallPieceIdx = sim.stallPieceIndex ?? Math.max(0, draft.pieces.length - 1);
    const secIdx = findSectionIndex(draft.sections, stallPieceIdx);
    const sec = draft.sections[secIdx];
    const entryMph = Math.round(sim.pieceStats[sec?.startIndex ?? stallPieceIdx]?.entrySpeedMph ?? 0);

    const fixHints: string[] = [];
    if (allowed("add_chain_lift", secIdx) && hasUnpoweredClimb(sec) && draft.spec.flags.chainLift) {
      fixHints.push("add a chain lift");
      pushFix({
        kind: "add_chain_lift",
        sectionIndex: secIdx,
        summary: `Add chain lift to unpowered climb in section ${sectionLabel(draft.sections, secIdx)}`,
      });
    }
    if (allowed("lower_hill", secIdx) && canLowerHill(sec)) {
      fixHints.push("lower the hill");
      pushFix({
        kind: "lower_hill",
        sectionIndex: secIdx,
        summary: `Lower crest height in section ${sectionLabel(draft.sections, secIdx)}`,
      });
    }
    if (allowed("boost_lift_speed", 0) && draft.spec.flags.chainLift && draft.liftSpeed < draft.spec.liftSpeedMax) {
      fixHints.push("increase lift speed");
      pushFix({
        kind: "boost_lift_speed",
        sectionIndex: 0,
        summary: `Increase chain lift speed (${draft.liftSpeed} -> ${Math.min(draft.spec.liftSpeedMax, draft.liftSpeed + 2)})`,
      });
    }
    if (
      allowed("add_booster", secIdx) && supported.has(E.BOOSTER) &&
      hasFlatBefore(draft.pieces, sec?.startIndex ?? stallPieceIdx)
    ) {
      fixHints.push("add boosters before the hill");
      pushFix({
        kind: "add_booster",
        sectionIndex: secIdx,
        summary: `Add booster track before section ${sectionLabel(draft.sections, secIdx)}`,
      });
    }

    const hintText = fixHints.length > 0 ? ` — ${fixHints.join(", or ")}.` : ".";
    diagnostics.push({
      sectionIndex: secIdx,
      severity: "fatal",
      kind: "stall",
      message: `Train stalls in section ${sectionLabel(draft.sections, secIdx)} (entered at ${entryMph} mph)${hintText}`,
    });
  }
}

function checkStation({ draft, sim, allowed, supported, pushFix, diagnostics }: AnalysisContext) {
  const lastPiece = sim.pieceStats[sim.pieceStats.length - 1];
  const exitIntoStationMph = sim.completedCircuit ? (lastPiece?.exitSpeedMph ?? 0) : 0;
  if (sim.stationOverspeed || (sim.completedCircuit && exitIntoStationMph > STATION_OVERSPEED_WARN_MPH)) {
    const lastSecIdx = Math.max(0, draft.sections.length - 1);
    const speedDisplay = Math.round(sim.stationOverspeed ? Math.max(sim.headSpeedMph, exitIntoStationMph) : exitIntoStationMph);
    const canBrake = allowed("add_station_brakes", lastSecIdx) && supported.has(E.BRAKES) && hasFlatBefore(draft.pieces, draft.pieces.length);
    if (canBrake) {
      pushFix({
        kind: "add_station_brakes",
        sectionIndex: lastSecIdx,
        summary: "Add graduated brake run before the station (~9 mph entry)",
      });
    }
    diagnostics.push({
      sectionIndex: lastSecIdx,
      severity: sim.stationOverspeed ? "fatal" : "warning",
      kind: "station_overspeed",
      message: `Train enters station fast (~${speedDisplay} mph)${canBrake ? " — add a brake run before closing the circuit." : "."}`,
    });
  }
}

/** Whether trim brakes were offered before the section. */
function offerTrim({ draft, allowed, supported, pushFix }: AnalysisContext, sectionIndex: number, pieceIndex: number): boolean {
  const start = draft.sections[sectionIndex]?.startIndex ?? pieceIndex;
  if (!allowed("add_trim_brakes", sectionIndex) || !supported.has(E.BRAKES) ||
    !hasFlatBefore(draft.pieces, start)) return false;
  pushFix({
    kind: "add_trim_brakes", sectionIndex,
    summary: `Add trim brakes before section ${sectionLabel(draft.sections, sectionIndex)}`,
  });
  return true;
}

function checkVertical(ctx: AnalysisContext, piece: CoasterPieceTelemetry, positive: boolean) {
  const sectionIndex = findSectionIndex(ctx.draft.sections, piece.pieceIndex);
  offerTrim(ctx, sectionIndex, piece.pieceIndex);
  const g = positive ? piece.maxVerticalG : piece.minVerticalG;
  const fatal = positive ? g > 5.8 : g < -2.4;
  const label = positive ? "High positive vertical G" : "Strong negative G";
  ctx.diagnostics.push({
    sectionIndex, severity: fatal ? "fatal" : "warning",
    kind: positive ? "high_vertical_g" : "negative_vertical_g",
    message: `${label} (${g.toFixed(2)}G at ${Math.round(piece.maxSpeedMph)} mph) in section ${sectionLabel(ctx.draft.sections, sectionIndex)}.`,
  });
}

function checkForces(ctx: AnalysisContext) {
  const { draft, sim, diagnostics, allowed, supported, pushFix } = ctx;
  let worstLatPiece: CoasterPieceTelemetry | null = null;
  let worstPosVertPiece: CoasterPieceTelemetry | null = null;
  let worstNegVertPiece: CoasterPieceTelemetry | null = null;

  for (const ps of sim.pieceStats) {
    if (!ps.visited) continue;
    if (!worstLatPiece || ps.maxLateralG > worstLatPiece.maxLateralG) worstLatPiece = ps;
    if (!worstPosVertPiece || ps.maxVerticalG > worstPosVertPiece.maxVerticalG) worstPosVertPiece = ps;
    if (!worstNegVertPiece || ps.minVerticalG < worstNegVertPiece.minVerticalG) worstNegVertPiece = ps;
  }

  if (worstLatPiece && worstLatPiece.maxLateralG > LATERAL_G_WARN) {
    const secIdx = findSectionIndex(draft.sections, worstLatPiece.pieceIndex);
    const sec = draft.sections[secIdx];
    const gStr = worstLatPiece.maxLateralG.toFixed(2);
    const mph = Math.round(worstLatPiece.maxSpeedMph);
    const hints: string[] = [];

    if (allowed("bank_turn", secIdx) && hasBankableTurn(sec) && supported.has(E.FLAT_TO_LEFT_BANK)) {
      hints.push("bank the turn");
      pushFix({
        kind: "bank_turn",
        sectionIndex: secIdx,
        summary: `Bank turn in section ${sectionLabel(draft.sections, secIdx)}`,
      });
    }
    if (
      allowed("widen_turn", secIdx) && hasWidenableTurn(sec) &&
      supported.has(E.LEFT_QUARTER_TURN_5_TILES) &&
      supported.has(E.RIGHT_QUARTER_TURN_5_TILES)
    ) {
      hints.push("widen radius to 5 tiles");
      pushFix({
        kind: "widen_turn",
        sectionIndex: secIdx,
        summary: `Widen tight turn in section ${sectionLabel(draft.sections, secIdx)}`,
      });
    }
    if (offerTrim(ctx, secIdx, worstLatPiece.pieceIndex)) hints.push("add trim brakes before the turn");

    diagnostics.push({
      sectionIndex: secIdx,
      severity: worstLatPiece.maxLateralG >= LATERAL_G_FATAL ? "fatal" : "warning",
      kind: "high_lateral_g",
      message: `High lateral G (${gStr}G at ${mph} mph) in section ${sectionLabel(draft.sections, secIdx)}${hints.length > 0 ? ` — ${hints.join(", or ")}.` : "."}`,
    });
  }

  if (worstPosVertPiece && worstPosVertPiece.maxVerticalG > POS_VERT_G_WARN) checkVertical(ctx, worstPosVertPiece, true);
  if (worstNegVertPiece && worstNegVertPiece.minVerticalG < NEG_VERT_G_WARN) checkVertical(ctx, worstNegVertPiece, false);
}

/**
 * Replaces the last run of plain flat track before a section, nearest piece
 * first, with at most `count` pieces that set the train's speed.
 */
function replacePrecedingFlats(
  sections: DraftSection[],
  targetSectionIndex: number,
  count: number,
  type: number,
  speed: (replaced: number) => number,
): boolean {
  let replaced = 0;
  for (let sIdx = targetSectionIndex - 1; sIdx >= 0 && replaced < count; sIdx--) {
    const { pieces } = sections[sIdx]!;
    for (let pIdx = pieces.length - 1; pIdx >= 0 && replaced < count; pIdx--) {
      if (isPlainFlat(pieces[pIdx])) {
        pieces[pIdx] = { type, brakeSpeed: speed(replaced++) };
      } else if (replaced > 0) {
        return true;
      }
    }
  }
  return replaced > 0;
}

/**
 * Purely applies a `CoasterFix` to a draft snapshot and re-walks every piece
 * from `draft.origin`. Returns `null` if the fix cannot be applied or walked.
 */
export function applyCoasterFix(
  draft: CoasterDraftSnapshot,
  fix: CoasterFix,
  segmentsByType: Map<number, TrackSegmentInfo>,
): AppliedCoasterFix | null {
  const sections: DraftSection[] = draft.sections.map((s) => ({
    ...s,
    pieces: s.pieces.map((p) => ({ ...p })),
  }));
  let liftSpeed = draft.liftSpeed;
  const target = sections[fix.sectionIndex];

  switch (fix.kind) {
    case "boost_lift_speed": {
      const nextSpeed = Math.min(draft.spec.liftSpeedMax, draft.liftSpeed + 2);
      if (nextSpeed <= draft.liftSpeed) return null;
      liftSpeed = nextSpeed;
      break;
    }

    case "add_chain_lift": {
      if (!target || !hasUnpoweredClimb(target)) return null;
      for (const piece of target.pieces) if (CLIMB_SLOPE_TYPES.has(piece.type)) piece.hasChain = true;
      break;
    }

    case "lower_hill": {
      if (!target) return null;
      const nextPieces: MacroPieceSpec[] = [];
      let removedUp = false;
      let removedDown = false;
      const hasDown = target.pieces.some((p) => DROP_SLOPE_TYPES.has(p.type));
      for (const piece of target.pieces) {
        if (!removedUp && piece.type === E.UP_25) {
          removedUp = true;
          continue;
        }
        if (hasDown && !removedDown && piece.type === E.DOWN_25) {
          removedDown = true;
          continue;
        }
        nextPieces.push(piece);
      }
      if (!removedUp || (hasDown && !removedDown)) return null;
      target.pieces = nextPieces;
      break;
    }

    case "bank_turn": {
      if (!target || !hasBankableTurn(target)) return null;
      if (canBankInPlace(sections, fix.sectionIndex)) {
        const { entry, turn, exit } = BANKED_TURNS.get(target.pieces[0]!.type)!;
        sections[fix.sectionIndex - 1]!.pieces.splice(-1, 1, { type: entry });
        target.pieces = [{ type: turn }];
        sections[fix.sectionIndex + 1]!.pieces.splice(0, 1, { type: exit });
      } else {
        target.pieces = target.pieces.flatMap((piece): MacroPieceSpec[] => {
          const banked = BANKED_TURNS.get(piece.type);
          return banked ? [{ type: banked.entry }, { type: banked.turn }, { type: banked.exit }] : [piece];
        });
      }
      break;
    }

    case "widen_turn": {
      if (!target || !hasWidenableTurn(target)) return null;
      for (const piece of target.pieces) piece.type = WIDE_TURNS.get(piece.type) ?? piece.type;
      break;
    }

    case "add_trim_brakes": {
      if (!replacePrecedingFlats(sections, fix.sectionIndex, 2, E.BRAKES, () => 10)) return null;
      break;
    }

    case "add_booster": {
      if (!replacePrecedingFlats(sections, fix.sectionIndex, 3, E.BOOSTER, () => 14)) return null;
      break;
    }

    case "add_station_brakes": {
      // Slowest right before the platform.
      if (!replacePrecedingFlats(sections, sections.length, 3, E.BRAKES, (replaced) => 4 + replaced * 2)) return null;
      break;
    }
  }

  // Recompute section piece spans and re-walk from origin.
  const flatSpecs: MacroPieceSpec[] = [];
  for (const sec of sections) {
    sec.startIndex = flatSpecs.length;
    flatSpecs.push(...sec.pieces);
    sec.endIndex = flatSpecs.length;
  }

  const walked = walkMacroSpecs(draft.origin, flatSpecs, segmentsByType);
  if (!walked) return null;

  return { sections, pieces: walked.pieces, liftSpeed };
}
