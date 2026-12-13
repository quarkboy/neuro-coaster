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

export type CoasterFixKind =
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
  /** True when the fix keeps the exact track geometry and closure intact. */
  preservesGeometry: boolean;
}

export interface CoasterAnalysisResult {
  diagnostics: CoasterDiagnostic[];
  fixes: CoasterFix[];
  summaryLines: string[];
}

export interface AppliedCoasterFix {
  sections: DraftSection[];
  pieces: CoasterSimPieceInput[];
  liftSpeed: number;
}

const E = TrackElemType;

const LATERAL_G_WARN = 2.4;
const LATERAL_G_FATAL = 2.8;
const POS_VERT_G_WARN = 4.8;
const NEG_VERT_G_WARN = -1.8;
const STATION_OVERSPEED_WARN_MPH = 24;

const UNBANKED_TURN_TYPES = new Set<number>([
  E.LEFT_QUARTER_TURN_3_TILES,
  E.RIGHT_QUARTER_TURN_3_TILES,
  E.LEFT_QUARTER_TURN_5_TILES,
  E.RIGHT_QUARTER_TURN_5_TILES,
]);

const TIGHT_TURN_TYPES = new Set<number>([
  E.LEFT_QUARTER_TURN_3_TILES,
  E.RIGHT_QUARTER_TURN_3_TILES,
  E.LEFT_BANKED_QUARTER_TURN_3_TILES,
  E.RIGHT_BANKED_QUARTER_TURN_3_TILES,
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

function hasPrecedingFlatPieces(pieces: readonly CoasterSimPieceInput[], beforeIndex: number, minCount = 1): boolean {
  let count = 0;
  for (let i = beforeIndex - 1; i >= Math.max(0, beforeIndex - 4); i--) {
    const t = pieces[i]?.type;
    if (t === E.FLAT && !pieces[i]?.hasChain) count++;
  }
  return count >= minCount;
}

function hasTrailingFlatBeforeStation(pieces: readonly CoasterSimPieceInput[]): boolean {
  for (let i = pieces.length - 1; i >= Math.max(0, pieces.length - 4); i--) {
    if (pieces[i]?.type === E.FLAT && !pieces[i]?.hasChain) return true;
  }
  return false;
}

function hasUnpoweredClimb(section: DraftSection | undefined): boolean {
  if (!section) return false;
  return section.pieces.some((p) => CLIMB_SLOPE_TYPES.has(p.type) && !p.hasChain);
}

function canLowerHill(section: DraftSection | undefined): boolean {
  if (!section) return false;
  const up25 = section.pieces.filter((p) => p.type === E.UP_25).length;
  const down25 = section.pieces.filter((p) => p.type === E.DOWN_25).length;
  return up25 >= 1 && (down25 >= 1 || section.pieces.every((p) => CLIMB_SLOPE_TYPES.has(p.type)));
}

function hasBankableTurn(section: DraftSection | undefined): boolean {
  if (!section) return false;
  return section.pieces.some((p) => UNBANKED_TURN_TYPES.has(p.type));
}

function hasWidenableTurn(section: DraftSection | undefined): boolean {
  if (!section) return false;
  return section.pieces.some((p) => TIGHT_TURN_TYPES.has(p.type));
}

function canBankInPlace(sections: readonly DraftSection[], sectionIndex: number): boolean {
  const sec = sections[sectionIndex];
  if (!sec || sec.pieces.length !== 1 || !UNBANKED_TURN_TYPES.has(sec.pieces[0]!.type)) {
    return false;
  }
  const prev = sections[sectionIndex - 1];
  const next = sections[sectionIndex + 1];
  return Boolean(
    prev &&
      next &&
      prev.pieces.length > 0 &&
      next.pieces.length > 0 &&
      prev.pieces[prev.pieces.length - 1]!.type === E.FLAT &&
      !prev.pieces[prev.pieces.length - 1]!.hasChain &&
      next.pieces[0]!.type === E.FLAT &&
      !next.pieces[0]!.hasChain,
  );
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
  const ctx = { draft, sim, diagnostics, fixes, allowed, supported, pushFix };
  checkStall(ctx);
  checkStation(ctx);
  checkForces(ctx);

  if (opts.returnRouteFound === false) {
    diagnostics.push({
      sectionIndex: Math.max(0, draft.sections.length - 1),
      severity: "fatal",
      kind: "no_return_path",
      message: "No collision-free return path back to the station from current track head — undo recent elements.",
    });
  }

  const summaryLines = diagnostics.map((d) => `[${d.severity.toUpperCase()}] ${d.message}`);
  return { diagnostics, fixes, summaryLines };
}

interface AnalysisContext {
  draft: CoasterDraftSnapshot;
  sim: CoasterSimResult;
  diagnostics: CoasterDiagnostic[];
  fixes: CoasterFix[];
  allowed: (kind: CoasterFixKind, sectionIndex: number) => boolean;
  supported: ReadonlySet<number>;
  pushFix: (fix: Omit<CoasterFix, "fixId">) => void;
}

function checkStall({ draft, sim, allowed, supported, fixes, pushFix, diagnostics }: AnalysisContext) {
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
        preservesGeometry: true,
      });
    }
    if (allowed("lower_hill", secIdx) && canLowerHill(sec)) {
      fixHints.push("lower the hill");
      pushFix({
        kind: "lower_hill",
        sectionIndex: secIdx,
        summary: `Lower crest height in section ${sectionLabel(draft.sections, secIdx)}`,
        preservesGeometry: false,
      });
    }
    if (allowed("boost_lift_speed", 0) && draft.spec.flags.chainLift && draft.liftSpeed < draft.spec.liftSpeedMax) {
      fixHints.push("increase lift speed");
      pushFix({
        kind: "boost_lift_speed",
        sectionIndex: 0,
        summary: `Increase chain lift speed (${draft.liftSpeed} -> ${Math.min(draft.spec.liftSpeedMax, draft.liftSpeed + 2)})`,
        preservesGeometry: true,
      });
    }
    if (
      allowed("add_booster", secIdx) && draft.spec.flags.boosters &&
      supported.has(E.BOOSTER) &&
      hasPrecedingFlatPieces(draft.pieces, sec?.startIndex ?? stallPieceIdx, 1)
    ) {
      fixHints.push("add boosters before the hill");
      pushFix({
        kind: "add_booster",
        sectionIndex: secIdx,
        summary: `Add booster track before section ${sectionLabel(draft.sections, secIdx)}`,
        preservesGeometry: true,
      });
    }

    const hintText = fixHints.length > 0 ? ` — ${fixHints.join(", or ")}.` : ".";
    diagnostics.push({
      sectionIndex: secIdx,
      severity: "fatal",
      kind: "stall",
      message: `Train stalls in section ${sectionLabel(draft.sections, secIdx)} (entered at ${entryMph} mph)${hintText}`,
      suggestedFix: fixes[0]?.summary,
    });
  }

}

function checkStation({ draft, sim, allowed, supported, pushFix, diagnostics }: AnalysisContext) {
  const lastPiece = sim.pieceStats[sim.pieceStats.length - 1];
  const exitIntoStationMph = sim.completedCircuit ? (lastPiece?.exitSpeedMph ?? 0) : 0;
  if (sim.stationOverspeed || (sim.completedCircuit && exitIntoStationMph > STATION_OVERSPEED_WARN_MPH)) {
    const lastSecIdx = Math.max(0, draft.sections.length - 1);
    const speedDisplay = Math.round(sim.stationOverspeed ? Math.max(sim.headSpeedMph, exitIntoStationMph) : exitIntoStationMph);
    const canBrake = allowed("add_station_brakes", lastSecIdx) && draft.spec.flags.brakes && supported.has(E.BRAKES) && hasTrailingFlatBeforeStation(draft.pieces);
    if (canBrake) {
      pushFix({
        kind: "add_station_brakes",
        sectionIndex: lastSecIdx,
        summary: "Add graduated brake run before the station (~9 mph entry)",
        preservesGeometry: true,
      });
    }
    diagnostics.push({
      sectionIndex: lastSecIdx,
      severity: sim.stationOverspeed ? "fatal" : "warning",
      kind: "station_overspeed",
      message: `Train enters station fast (~${speedDisplay} mph)${canBrake ? " — add a brake run before closing the circuit." : "."}`,
      suggestedFix: canBrake ? "Add graduated brake run before the station" : undefined,
    });
  }

}

function offerTrim({ draft, allowed, supported, pushFix }: AnalysisContext, sectionIndex: number, pieceIndex: number) {
  const start = draft.sections[sectionIndex]?.startIndex ?? pieceIndex;
  if (!allowed("add_trim_brakes", sectionIndex) || !draft.spec.flags.brakes || !supported.has(E.BRAKES) ||
    !hasPrecedingFlatPieces(draft.pieces, start, 1)) return false;
  pushFix({
    kind: "add_trim_brakes", sectionIndex,
    summary: `Add trim brakes before section ${sectionLabel(draft.sections, sectionIndex)}`,
    preservesGeometry: true,
  });
  return true;
}

function checkVertical(ctx: AnalysisContext, piece: CoasterPieceTelemetry, positive: boolean) {
  const sectionIndex = findSectionIndex(ctx.draft.sections, piece.pieceIndex);
  const canTrim = offerTrim(ctx, sectionIndex, piece.pieceIndex);
  const g = positive ? piece.maxVerticalG : piece.minVerticalG;
  const fatal = positive ? g > 5.8 : g < -2.4;
  const label = positive ? "High positive vertical G" : "Strong negative G";
  const fix = positive ? "Add trim brakes before pullout" : "Add trim brakes before crest";
  ctx.diagnostics.push({
    sectionIndex, severity: fatal ? "fatal" : "warning",
    kind: positive ? "high_vertical_g" : "negative_vertical_g",
    message: `${label} (${g.toFixed(2)}G at ${Math.round(piece.maxSpeedMph)} mph) in section ${sectionLabel(ctx.draft.sections, sectionIndex)}.`,
    suggestedFix: canTrim ? fix : undefined,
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

    if (allowed("bank_turn", secIdx) && hasBankableTurn(sec) && draft.spec.flags.bankedCurves) {
      hints.push("bank the turn");
      pushFix({
        kind: "bank_turn",
        sectionIndex: secIdx,
        summary: `Bank turn in section ${sectionLabel(draft.sections, secIdx)}`,
        preservesGeometry: canBankInPlace(draft.sections, secIdx),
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
        preservesGeometry: false,
      });
    }
    if (offerTrim(ctx, secIdx, worstLatPiece.pieceIndex)) hints.push("add trim brakes before the turn");

    diagnostics.push({
      sectionIndex: secIdx,
      severity: worstLatPiece.maxLateralG >= LATERAL_G_FATAL ? "fatal" : "warning",
      kind: "high_lateral_g",
      message: `High lateral G (${gStr}G at ${mph} mph) in section ${sectionLabel(draft.sections, secIdx)}${hints.length > 0 ? ` — ${hints.join(", or ")}.` : "."}`,
      suggestedFix: hints[0],
    });
  }

  if (worstPosVertPiece && worstPosVertPiece.maxVerticalG > POS_VERT_G_WARN) checkVertical(ctx, worstPosVertPiece, true);
  if (worstNegVertPiece && worstNegVertPiece.minVerticalG < NEG_VERT_G_WARN) checkVertical(ctx, worstNegVertPiece, false);
}

function bankPiece(type: number): number | null {
  switch (type) {
    case E.LEFT_QUARTER_TURN_3_TILES:
      return E.LEFT_BANKED_QUARTER_TURN_3_TILES;
    case E.RIGHT_QUARTER_TURN_3_TILES:
      return E.RIGHT_BANKED_QUARTER_TURN_3_TILES;
    case E.LEFT_QUARTER_TURN_5_TILES:
      return E.BANKED_LEFT_QUARTER_TURN_5_TILES;
    case E.RIGHT_QUARTER_TURN_5_TILES:
      return E.BANKED_RIGHT_QUARTER_TURN_5_TILES;
    default:
      return null;
  }
}

function bankEntryAndExit(type: number): { entry: number; exit: number } | null {
  switch (type) {
    case E.LEFT_QUARTER_TURN_3_TILES:
    case E.LEFT_QUARTER_TURN_5_TILES:
      return { entry: E.FLAT_TO_LEFT_BANK, exit: E.LEFT_BANK_TO_FLAT };
    case E.RIGHT_QUARTER_TURN_3_TILES:
    case E.RIGHT_QUARTER_TURN_5_TILES:
      return { entry: E.FLAT_TO_RIGHT_BANK, exit: E.RIGHT_BANK_TO_FLAT };
    default:
      return null;
  }
}

function widenPiece(type: number): number | null {
  switch (type) {
    case E.LEFT_QUARTER_TURN_3_TILES:
      return E.LEFT_QUARTER_TURN_5_TILES;
    case E.RIGHT_QUARTER_TURN_3_TILES:
      return E.RIGHT_QUARTER_TURN_5_TILES;
    case E.LEFT_BANKED_QUARTER_TURN_3_TILES:
      return E.BANKED_LEFT_QUARTER_TURN_5_TILES;
    case E.RIGHT_BANKED_QUARTER_TURN_3_TILES:
      return E.BANKED_RIGHT_QUARTER_TURN_5_TILES;
    default:
      return null;
  }
}

function replacePrecedingFlats(
  sections: DraftSection[],
  targetSectionIndex: number,
  maxToReplace: number,
  replacementType: number,
  brakeSpeed: number,
): boolean {
  let replaced = 0;
  for (let sIdx = targetSectionIndex - 1; sIdx >= 0 && replaced < maxToReplace; sIdx--) {
    const sec = sections[sIdx]!;
    for (let pIdx = sec.pieces.length - 1; pIdx >= 0 && replaced < maxToReplace; pIdx--) {
      const pc = sec.pieces[pIdx]!;
      if (pc.type === E.FLAT && !pc.hasChain) {
        sec.pieces[pIdx] = { type: replacementType, brakeSpeed };
        replaced++;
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
      if (!target) return null;
      let changed = false;
      for (const piece of target.pieces) {
        if (CLIMB_SLOPE_TYPES.has(piece.type) && !piece.hasChain) {
          piece.hasChain = true;
          changed = true;
        }
      }
      if (!changed) return null;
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
      if (!target) return null;
      if (canBankInPlace(sections, fix.sectionIndex)) {
        const turnType = target.pieces[0]!.type;
        const banked = bankPiece(turnType);
        const transition = bankEntryAndExit(turnType);
        if (banked === null || transition === null) return null;
        const prev = sections[fix.sectionIndex - 1]!;
        const next = sections[fix.sectionIndex + 1]!;
        prev.pieces[prev.pieces.length - 1] = { type: transition.entry };
        target.pieces[0] = { type: banked };
        next.pieces[0] = { type: transition.exit };
      } else {
        const rebuilt: MacroPieceSpec[] = [];
        let changed = false;
        for (const piece of target.pieces) {
          const banked = bankPiece(piece.type);
          const transition = bankEntryAndExit(piece.type);
          if (banked !== null && transition !== null) {
            rebuilt.push({ type: transition.entry }, { type: banked }, { type: transition.exit });
            changed = true;
          } else {
            rebuilt.push(piece);
          }
        }
        if (!changed) return null;
        target.pieces = rebuilt;
      }
      break;
    }

    case "widen_turn": {
      if (!target) return null;
      let changed = false;
      for (const piece of target.pieces) {
        const wide = widenPiece(piece.type);
        if (wide !== null) {
          piece.type = wide;
          changed = true;
        }
      }
      if (!changed) return null;
      break;
    }

    case "add_trim_brakes": {
      if (!replacePrecedingFlats(sections, fix.sectionIndex, 2, E.BRAKES, 10)) return null;
      break;
    }

    case "add_booster": {
      if (!replacePrecedingFlats(sections, fix.sectionIndex, 3, E.BOOSTER, 14)) return null;
      break;
    }

    case "add_station_brakes": {
      let replaced = 0;
      outer: for (let sIdx = sections.length - 1; sIdx >= 0 && replaced < 3; sIdx--) {
        const sec = sections[sIdx]!;
        for (let pIdx = sec.pieces.length - 1; pIdx >= 0 && replaced < 3; pIdx--) {
          const pc = sec.pieces[pIdx]!;
          if (pc.type === E.FLAT && !pc.hasChain) {
            sec.pieces[pIdx] = { type: E.BRAKES, brakeSpeed: Math.min(30, 4 + replaced * 2) };
            replaced++;
          } else if (replaced > 0) {
            break outer;
          }
        }
      }
      if (replaced === 0) return null;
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

  return {
    sections,
    pieces: walked.pieces,
    liftSpeed,
  };
}
