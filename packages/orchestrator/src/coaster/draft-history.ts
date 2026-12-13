import type { CoasterSimPieceInput, TrackSegmentInfo } from "@neuro-coaster/protocol";
import { walkTrack, type TrackHead } from "../solver/track-walker.ts";
import type { DraftSection, MacroPieceSpec } from "./catalog.ts";
import { optionMessages } from "./messages.ts";

/** Only the session commits a new history, after its live edits succeed. */
export interface DraftHistory {
  readonly pieces: CoasterSimPieceInput[];
  readonly sections: DraftSection[];
  readonly head: TrackHead;
  readonly isClosed: boolean;
}

export function headsMatch(a: TrackHead, b: TrackHead): boolean {
  return a.x === b.x && a.y === b.y && a.z === b.z && (a.direction & 3) === (b.direction & 3);
}

export function toMacroSpecs(pieces: readonly CoasterSimPieceInput[]): MacroPieceSpec[] {
  return pieces.map((p) => ({
    type: p.type,
    ...(p.hasChain ? { hasChain: true } : {}),
    ...(p.brakeSpeed !== undefined ? { brakeSpeed: p.brakeSpeed } : {}),
    ...(p.seatRotation !== undefined ? { seatRotation: p.seatRotation } : {}),
  }));
}

export function stationHistory(pieces: CoasterSimPieceInput[], head: TrackHead): DraftHistory {
  const station: DraftSection = {
    id: "station",
    label: optionMessages.stationSection(),
    category: "station",
    pieces: toMacroSpecs(pieces),
    startIndex: 0,
    endIndex: pieces.length,
  };
  return { pieces, sections: [station], head, isClosed: false };
}

export function appendSection(
  current: DraftHistory,
  section: Omit<DraftSection, "startIndex" | "endIndex">,
  added: CoasterSimPieceInput[],
  head: TrackHead,
  isClosed: boolean,
): DraftHistory {
  const pieces = current.pieces.concat(added);
  const sections = current.sections.concat({ ...section, startIndex: current.pieces.length, endIndex: pieces.length });
  return { pieces, sections, head: { ...head }, isClosed };
}

/** Undo and fix rewrites both need a fresh endpoint for the retained track. */
export function replayHistory(
  pieces: CoasterSimPieceInput[],
  sections: DraftSection[],
  segments: Map<number, TrackSegmentInfo>,
  origin: TrackHead,
  shuttle: boolean,
): DraftHistory {
  const walked = walkTrack(pieces.map(p => p.type), segments, origin);
  const head = walked?.end ?? { ...origin };
  return { pieces, sections, head, isClosed: sections.length > 1 && (shuttle || headsMatch(head, origin)) };
}

export function planUndo(history: DraftHistory, count: number) {
  if (!Number.isInteger(count) || count < 1 || count >= history.sections.length) {
    throw new RangeError("Undo must retain the station");
  }
  const sections = history.sections.slice(0, -count);
  const boundary = sections.at(-1)!.endIndex;
  return { sections, pieces: history.pieces.slice(0, boundary), removed: history.pieces.slice(boundary) };
}
