import { TrackElemType, type TrackSegmentInfo } from "@neuro-coaster/protocol";
import { advanceHead, type PieceTile, type TrackHead } from "../solver/track-walker.ts";
import { hasWater, type TileGrid } from "../world/tile-grid.ts";
import {
  isTrackFootprintClear, walkMacroElement, type MacroElementDef,
  type OccupiedTrackSpans, type TrackClearanceOptions, type WalkedMacro,
} from "./catalog.ts";

/** Call on a cleared footprint. The previous piece determines which side of the portal we start on. */
export function tunnelDescription(grid: TileGrid, tiles: readonly PieceTile[], inside: boolean) {
  let enters = false;
  let exits = false;
  const covered = new Set<string>();
  let lakebed = false, path = false, track = false;
  for (const t of tiles) {
    const cell = grid.get(t.x, t.y);
    const buried = !!cell && t.highZ <= cell.surfaceZ;
    if (buried) {
      covered.add(`${t.x},${t.y}`);
      lakebed ||= hasWater(cell);
      path ||= (cell.hasPath && cell.pathZ >= t.highZ) ||
        !!cell.spans?.some(s => s.kind === "path" && s.baseZ >= t.highZ);
      track ||= !!cell.spans?.some(s => s.kind === "track" && s.baseZ >= t.highZ);
    }
    if (!inside && buried) enters = true;
    if (inside && !buried) exits = true;
    inside = buried;
  }
  if (!covered.size && !exits) return null;
  const action = enters && exits ? (inside ? "Exit and re-enter tunnel" : "Through tunnel")
    : enters ? "Enter tunnel" : exits ? "Exit tunnel" : "Continue underground";
  const length = covered.size;
  const features = [lakebed && "lakebed", path && "path", track && "track"].filter(Boolean);
  const crossing = features.length ? "under " + features.join(" + ") : "";
  return {
    label: action + (length ? ` (${length} covered tile${length === 1 ? "" : "s"})` : ""),
    crossing, lakebed, path, track, exits, enters, length, endsInside: inside,
  };
}

/**
 * Probe the forward line and the headings reached by supported turns and
 * grades. Stop just beyond the portal so the next decision stays with Neuro.
 * Keep only a short list for the more expensive return search and simulation.
 */
export function tunnelCandidates(
  grid: TileGrid, head: TrackHead, inside: boolean, ranked: readonly MacroElementDef[],
  segments: Map<number, TrackSegmentInfo>, occupied: OccupiedTrackSpans, opts: TrackClearanceOptions,
): WalkedMacro[] {
  const straight = ranked.find(m => m.id === "straight_2");
  const flat = straight && segments.get(TrackElemType.FLAT);
  const starts = ranked.filter(m => m === straight || m.category === "turn" ||
    m.category === "drop" || (inside && m.category === "lift"));
  const candidates: { walk: WalkedMacro; score: number }[] = [];
  const exits = ranked.filter(m => m.id.endsWith("_90_tight") || m.id === "climb_unpowered" ||
    m.id === "lift_short" || m.id === "drop_gentle_short");
  const maxPieces = 24;
  let branches = 32;

  // Walk each straight extension once. Materialize an entire macro only at
  // a portal or a possible change of heading/grade inside the hill.
  function probe(base: MacroElementDef, continuation = false) {
    const canBranch = !continuation && (base.category === "straight" || base.category === "drop");
    const initial = walkMacroElement(head, base, segments);
    if (!initial || !isTrackFootprintClear(grid, initial.tiles, occupied, opts)) return;
    let cursor = initial.next;
    const terrain = tunnelDescription(grid, initial.tiles, inside);
    let below = terrain?.endsInside ?? inside;
    let entered = terrain?.enters ?? false;
    let exit = !!terrain?.exits && !below;
    const joints: number[] = [];
    let entry: WalkedMacro | undefined;
    const materialize = (extra: number) => {
      if (!extra) return initial;
      const existing = !base.pieces.length && ranked.find(m => m.id === `straight_${extra}`);
      return walkMacroElement(head, existing || {
        ...base, id: `tunnel_${base.id}_${extra}`,
        label: !base.pieces.length ? `Straight (${extra} ${extra === 1 ? "tile" : "tiles"})`
          : `${base.label} + ${extra} straight`,
        pieces: [...base.pieces, ...Array.from({ length: extra }, () => ({ type: TrackElemType.FLAT }))],
      }, segments)!;
    };
    for (let extra = 0; ; extra++) {
      if (exit) {
        const walk = materialize(extra);
        const info = tunnelDescription(grid, walk.tiles, inside)!;
        const bonus = (info.lakebed ? 8 : 0) + (info.path || info.track ? 4 : 0);
        candidates.push({ walk, score: 20 + bonus + Math.min(4, info.length) - walk.pieces.length / 4 });
        break;
      }
      if (below && canBranch && base.pieces.length + extra > 0) joints.push(extra);
      if (entered && !entry && !continuation) entry = materialize(extra);
      if (!flat || base.pieces.length + extra >= maxPieces || (!below && extra >= 8)) break;
      const step = advanceHead(cursor, flat);
      if (!isTrackFootprintClear(grid, step.piece.tiles, occupied, opts)) break;
      const t = step.piece.tiles[0]!;
      const buried = t.highZ <= grid.get(t.x, t.y)!.surfaceZ;
      exit = below && !buried;
      entered ||= !below && buried;
      below = buried;
      cursor = step.next;
    }
    if (entry) candidates.push({ walk: entry, score: -entry.pieces.length });

    // A blind bore may have daylight to one side, or need to descend
    // beneath a shallow bed. Back up from the obstruction to fit the bend.
    if (exit || !canBranch || branches <= 0) return;
    for (const extra of joints.reverse()) {
      const prefix = materialize(extra).macro;
      for (const change of exits) {
        if (prefix.pieces.length + change.pieces.length > maxPieces) continue;
        if (branches <= 0) return;
        branches--;
        probe({
          ...change, id: `${prefix.id}_then_${change.id}`,
          label: `${prefix.label} then ${change.label}`,
          pieces: [...prefix.pieces, ...change.pieces],
        }, true);
      }
    }
  }

  if (straight) probe({ ...straight, pieces: [] });
  for (const start of starts) {
    if (start !== straight && start.pieces.length <= maxPieces) probe(start);
  }
  return candidates.sort((a, b) => b.score - a.score).slice(0, 4).map(c => c.walk);
}

/** An optional two-section opening, checked geometrically before the ride exists. */
export interface StationTunnel {
  starterId: string;
  starterLabel: string;
  crossingId: string;
  crossingLabel: string;
  coveredTiles: number;
  crossing: string;
  footprint: PieceTile[];
}
