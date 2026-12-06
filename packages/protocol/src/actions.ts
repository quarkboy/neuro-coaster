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

export interface QueryBatchParams {
  calls: EngineActionCall[];
}

export interface QueryBatchResult {
  results: EngineActionResult[];
}

export interface ExecuteBatchParams {
  calls: EngineActionCall[];
  stopOnError?: boolean;
  stepDelayMs?: number;
}

export interface ExecuteBatchResult {
  results: EngineActionResult[];
  completedCount: number;
}

export interface CameraFocusParams {
  x: number;
  y: number;
  z?: number;
  zoom?: number;
  rotation?: number;
  smooth?: boolean;
  highlightTiles?: Array<{ x: number; y: number }>;
}

export interface CameraFocusResult {
  applied: boolean;
  reason?: string;
}

export interface HudToastParams {
  title?: string;
  message: string;
  durationMs?: number;
}

export interface HudStateParams {
  mode: "PARK_DIRECTOR" | "PLACEMENT_MODE" | "COASTER_BUILDER" | "IDLE";
  status: string;
  lines: string[];
  visible?: boolean;
  kpiLine?: string;
  menuLines?: string[];
  toast?: HudToastParams;
  highlightTiles?: Array<{ x: number; y: number }>;
}

export interface HudStateResult {
  applied: boolean;
  reason?: string;
}

export type QueryObjectType =
  | "ride"
  | "footpath"
  | "footpath_surface"
  | "footpath_railings"
  | "footpath_addition"
  | "small_scenery"
  | "large_scenery"
  | "scenery_group";

export interface GetObjectsParams {
  objectType: QueryObjectType;
}

export interface GetObjectsResult {
  objects: Array<{
    type: string;
    index: number;
    identifier: string;
    legacyIdentifier?: string;
    name: string;
    rideTypes?: number[];
    shopItem?: number;
    shopItemSecondary?: number;
  }>;
}

export interface GetMapTilesParams {
  x0?: number;
  y0?: number;
  width?: number;
  height?: number;
}

export interface GetMapTilesResult {
  mapWidth: number;
  mapHeight: number;
  x0: number;
  y0: number;
  width: number;
  height: number;
  tiles: Array<{
    x: number;
    y: number;
    surfaceZ: number;
    slope: number;
    waterHeight: number;
    owned: boolean;
    hasRights: boolean;
    hasPath: boolean;
    pathZ: number;
    pathIsQueue: boolean;
    pathSlopeDir: number | null;
    pathEdges: number;
    hasTrack: boolean;
    hasScenery: boolean;
    hasEntrance: boolean;
  }>;
}

export interface GetTrackSegmentsParams {
  types?: number[];
}

export interface GetTrackSegmentsResult {
  segments: Array<{
    type: number;
    beginZ: number;
    endZ: number;
    endX: number;
    endY: number;
    beginDirection: number;
    endDirection: number;
    elements: Array<{ x: number; y: number; z: number }>;
  }>;
}
