import type { TileRect, TileXY, WorldXY } from "./coords.ts";
import type { MapTilesWire } from "./map-codec.ts";
import type { LoadedObjectSummary, RideTrackPieceInfo, TrackSegmentInfo } from "./state.ts";

export const PATH_OCCUPIED = "Guests or staff still inside. Wait until the entire section is empty.";

export interface EngineActionCall {
  /** Recheck the complete closed area immediately before each permanent edit. */
  pathRemoval?: {
    /** TD6 bypass verified against live edges before this single cut. */
    diversion?: Array<TileXY & { z: number; edges: number; slope: number | null }>;
    area: Array<TileXY & { z: number; edges: number; slope: number | null }>;
    signs: import("./state.ts").SceneryFeature[];
  };
  relayEdges?: number;
  openFence?: import("./state.ts").WallSummary;
  /** Use the ride window for service or custom draft settings. */
  rideService?: boolean;
  /** Targeted clearance, restricted to verified multi-tile trees. */
  clearLargeTree?: boolean;
  /** Centre surface height for aiming the land rights brush. */
  landZ?: number;
  /** Requires exact height, rotation or quadrant selection. */
  exactScenery?: boolean;
  /** Optimistic guards for edits to a single agent-owned element. */
  expectedFeature?: import("./state.ts").SceneryFeature;
  expectedWall?: import("./state.ts").WallSummary;
  expectedDecoration?: import("./state.ts").OwnedDecoration;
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

export type HudMode = "PARK_DIRECTOR" | "PLACEMENT_MODE" | "COASTER_BUILDER" | "RIDE_BUILDER" | "IDLE";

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
  | "banner"
  | "wall"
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

export interface EditActor {
  kind: "agent" | "player" | "unknown";
  id: string;
  name: string;
  playerId?: number;
}

export interface AttributedDirtyRegion {
  actor: EditActor;
  full: boolean;
  rects: TileRect[];
}

/**
 * Tiles whose contents may have changed since the last `map_dirty` event,
 * whoever changed them (this orchestrator, another player, or a human in the
 * GUI). `full` means the plugin could not bound the change.
 */
export interface MapDirtyPayload {
  full: boolean;
  rects: TileRect[];
  actors?: EditActor[];
  attributed?: AttributedDirtyRegion[];
}

export interface RegisterAgentParams {
  agentId: string;
  agentName: string;
  role?: string;
}

export interface RegisterAgentResult {
  agentId: string;
  agentName: string;
  connectedAgents: Array<{ agentId: string; agentName: string }>;
}

export interface SiteReservationInfo {
  reservationId: string;
  agentId: string;
  agentName: string;
  tiles: TileXY[];
  label?: string;
  expiresAt: number;
}

export interface ReserveSiteParams {
  reservationId: string;
  tiles: TileXY[];
  label?: string;
  ttlMs?: number;
}

export interface ReserveSiteResult {
  reserved: boolean;
  reservationId: string;
  expiresAt: number;
  conflicts: SiteReservationInfo[];
}

export interface ReleaseSiteParams {
  reservationId?: string;
}

export interface ReleaseSiteResult {
  released: number;
}

export interface ListReservationsParams {
  excludeSelf?: boolean;
}

export interface ListReservationsResult {
  reservations: SiteReservationInfo[];
}
