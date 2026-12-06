import type {
  CameraFocusParams,
  CameraFocusResult,
  ExecuteBatchParams,
  ExecuteBatchResult,
  GetMapTilesParams,
  GetMapTilesResult,
  GetObjectsParams,
  GetObjectsResult,
  GetTrackSegmentsParams,
  GetTrackSegmentsResult,
  HudStateParams,
  HudStateResult,
  MapDirtyPayload,
  QueryBatchParams,
  QueryBatchResult,
  SetHighlightParams,
  SetHighlightResult,
} from "./actions.ts";
import type {
  GuestsSummary,
  ParkSnapshot,
  PingResult,
  ResearchSummary,
  RideSummary,
  StaffSummary,
} from "./state.ts";

/**
 * v2: columnar `get_map_tiles`, `set_highlight`, `map_dirty` events; removed
 * `execute_batch.stepDelayMs` and the `highlightTiles` side channels.
 */
export const PROTOCOL_VERSION = 2 as const;

type NoParams = Record<string, never>;

/**
 * Single source of truth for the plugin <-> orchestrator RPC surface. The
 * plugin's handler table and the orchestrator's `IpcClient.request` are both
 * typed from this map, so adding a method here is a compile error until both
 * sides implement it.
 *
 * Convention: every request completes promptly (within a game tick or two).
 * Anything long-running is paced by the orchestrator as a series of short
 * requests, or started by a request that returns at once and reports
 * completion through an event, so cancelling is just "send nothing more" or
 * one more short request.
 */
export interface IpcMethodMap {
  ping: { params: NoParams; result: PingResult };
  get_snapshot: { params: NoParams; result: ParkSnapshot };
  get_rides: { params: NoParams; result: { rides: RideSummary[] } };
  get_objects: { params: GetObjectsParams; result: GetObjectsResult };
  get_map_tiles: { params: GetMapTilesParams; result: GetMapTilesResult };
  get_guests_summary: { params: NoParams; result: GuestsSummary };
  get_staff: { params: NoParams; result: { staff: StaffSummary[] } };
  get_research: { params: NoParams; result: ResearchSummary };
  get_track_segments: { params: GetTrackSegmentsParams; result: GetTrackSegmentsResult };
  query_batch: { params: QueryBatchParams; result: QueryBatchResult };
  execute_batch: { params: ExecuteBatchParams; result: ExecuteBatchResult };
  focus_camera: { params: CameraFocusParams; result: CameraFocusResult };
  set_highlight: { params: SetHighlightParams; result: SetHighlightResult };
  update_hud: { params: HudStateParams; result: HudStateResult };
}

export type IpcMethod = keyof IpcMethodMap;
export type IpcParams<M extends IpcMethod> = IpcMethodMap[M]["params"];
export type IpcResult<M extends IpcMethod> = IpcMethodMap[M]["result"];

/** Unsolicited plugin -> orchestrator broadcasts and their payloads. */
export interface IpcEventMap {
  day_changed: { year: number; month: number; day: number };
  ride_breakdown: { rideId: number; breakdownReason: string };
  vehicle_crash: { entityId: number; crashIntoType: string };
  map_dirty: MapDirtyPayload;
}

export type IpcEventName = keyof IpcEventMap;

export interface IpcRequest<M extends IpcMethod = IpcMethod> {
  v: typeof PROTOCOL_VERSION;
  type: "req";
  id: number;
  method: M;
  params?: IpcParams<M>;
}

export interface IpcError {
  code: string;
  message: string;
}

export interface IpcResponse<R = unknown> {
  v: typeof PROTOCOL_VERSION;
  type: "res";
  id: number;
  ok: boolean;
  result?: R;
  error?: IpcError;
}

/** Discriminated on `event`, so `evt.payload` narrows with `evt.event`. */
export type IpcEvent = {
  [E in IpcEventName]: {
    v: typeof PROTOCOL_VERSION;
    type: "evt";
    event: E;
    payload: IpcEventMap[E];
  };
}[IpcEventName];

export type IpcMessage = IpcRequest | IpcResponse | IpcEvent;

/** Encodes a protocol message as a single newline-delimited JSON line. */
export function encodeIpcLine(msg: IpcMessage): string {
  return JSON.stringify(msg) + "\n";
}

/** Parses one NDJSON line into a validated protocol envelope, or throws on malformed data. */
export function parseIpcLine(line: string): IpcMessage {
  const trimmed = line.trim();
  if (!trimmed) {
    throw new Error("Empty IPC line");
  }
  const parsed: unknown = JSON.parse(trimmed);
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("IPC message must be a JSON object");
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.v !== PROTOCOL_VERSION) {
    throw new Error(`Unsupported IPC protocol version: ${String(obj.v)}`);
  }
  if (obj.type === "req") {
    if (typeof obj.id !== "number" || typeof obj.method !== "string") {
      throw new Error("Invalid IPC request envelope");
    }
    return parsed as IpcRequest;
  }
  if (obj.type === "res") {
    if (typeof obj.id !== "number" || typeof obj.ok !== "boolean") {
      throw new Error("Invalid IPC response envelope");
    }
    return parsed as IpcResponse;
  }
  if (obj.type === "evt") {
    if (typeof obj.event !== "string") {
      throw new Error("Invalid IPC event envelope");
    }
    return parsed as IpcEvent;
  }
  throw new Error(`Unknown IPC message type: ${String(obj.type)}`);
}
