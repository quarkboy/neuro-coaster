import type { TileRect, TileXY, WorldXY } from "./coords.ts";
import type { MapTilesWire } from "./map-codec.ts";
import type { LoadedObjectSummary, RideTrackPieceInfo, TrackSegmentInfo } from "./state.ts";

export interface EngineActionCall {
  action: string;
  args: Record<string, unknown>;
}

export interface EngineActionResult {
  ok: boolean;
  error: number;
  cost: number;
  errorTitle?: string;
  errorMessage?: string;
  exception?: string;
  /** Optional raw result fields returned by OpenRCT2 (e.g. ride, peep). */
  data?: Record<string, unknown>;
}

/** Human-readable reason for the first failed result, or "ok" when none failed. */
export function describeEngineError(results: EngineActionResult[]): string {
  const err = results.find((r) => !r.ok);
  if (!err) return "ok";
  for (const cand of [err.exception, err.errorMessage, err.errorTitle]) {
    if (typeof cand === "string" && cand.trim().length > 0) {
      return cand.trim();
    }
  }
  return `error ${err.error}`;
}

export interface QueryBatchParams {
  calls: EngineActionCall[];
}

export interface QueryBatchResult {
  results: EngineActionResult[];
}

export interface ExecuteBatchParams {
  calls: EngineActionCall[];
  stopOnError?: boolean;
}

export interface ExecuteBatchResult {
  results: EngineActionResult[];
  completedCount: number;
}

/** Camera target in world coordinates. */
export interface CameraFocusParams extends WorldXY {
  z?: number;
  zoom?: number;
  rotation?: number;
  smooth?: boolean;
}

export interface UiCallResult {
  applied: boolean;
  reason?: string;
}
export type CameraFocusResult = UiCallResult;
export type HudStateResult = UiCallResult;
export type SetHighlightResult = UiCallResult;

/** Replaces the in-game tile selection overlay. An empty list clears it. */
export interface SetHighlightParams {
  tiles: TileXY[];
}

export interface HudToastParams {
  title?: string;
  message: string;
  durationMs?: number;
}

export type HudMode = "PARK_DIRECTOR" | "PLACEMENT_MODE" | "COASTER_BUILDER" | "IDLE";

export interface HudStateParams {
  mode: HudMode;
  status: string;
  lines: string[];
  visible?: boolean;
  kpiLine?: string;
  menuLines?: string[];
  toast?: HudToastParams;
}

export type QueryObjectType =
  | "ride"
  | "footpath"
  | "footpath_surface"
  | "footpath_railings"
  | "footpath_addition"
  | "small_scenery"
  | "large_scenery"
  | "scenery_group"
  | "terrain_surface"
  | "terrain_edge";

export interface GetObjectsParams {
  objectType: QueryObjectType;
}

export interface GetObjectsResult {
  objects: LoadedObjectSummary[];
}

/** Tile rectangle to read; omitted fields default to the full map. */
export interface GetMapTilesParams {
  x0?: number;
  y0?: number;
  width?: number;
  height?: number;
}

export type GetMapTilesResult = MapTilesWire;

export interface GetTrackSegmentsParams {
  types?: number[];
}

export interface GetTrackSegmentsResult {
  segments: TrackSegmentInfo[];
}

export interface GetRideTracksParams {
  rideId?: number;
}

export interface GetRideTracksResult {
  pieces: RideTrackPieceInfo[];
}

/**
 * Tiles whose contents may have changed since the last `map_dirty` event,
 * whoever changed them (this orchestrator, another player, or a human in the
 * GUI). `full` means the plugin could not bound the change.
 */
export interface MapDirtyPayload {
  full: boolean;
  rects: TileRect[];
}
