import type {
  CameraFocusParams,
  CameraFocusResult,
  ExecuteBatchParams,
  ExecuteBatchResult,
  GetMapTilesParams,
  GetMapTilesResult,
  GetObjectsParams,
  GetObjectsResult,
  GetRideTracksParams,
  GetRideTracksResult,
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
  MotorActionsParams,
  MotorActionsResult,
  MotorCancelResult,
  MotorCapabilitiesResult,
  MotorCaptureParams,
  MotorCaptureResult,
  MotorClickWidgetParams,
  MotorClickWidgetResult,
  MotorCloseWindowResult,
  MotorCursorParams,
  MotorDonePayload,
  MotorIdleParams,
  MotorLocateParams,
  MotorLocateResult,
  MotorOpenWindowParams,
  MotorPanParams,
  MotorPickParams,
  MotorPickResult,
  MotorPlacementParams,
  MotorStartResult,
  MotorTypeTextParams,
  MotorTypeTextResult,
  MotorUiStateResult,
  MotorWindowRefParams,
  MotorWindowResult,
  MotorWorldToScreenParams,
  MotorWorldToScreenResult,
} from "./motor.ts";
import type {
  CoasterCapabilitiesResult,
  CoasterExportTd6Params,
  CoasterExportTd6Result,
  CoasterRideSpecParams,
  CoasterRideSpecResult,
  CoasterSimRequest,
  CoasterSimResult,
} from "./coaster.ts";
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
 * v3: `motor_*` methods and the `motor_done` event.
 * v4: pointer capture and the calls that drive the game's own construction
 * windows (`motor_capture`, `motor_placement`, `motor_ui_state`,
 * `motor_locate`, `motor_pick`, `motor_actions`).
 * v5: the management windows: more window kinds, list and dropdown entries by
 * id, text or value, dropdown contents and the text prompt in
 * `motor_ui_state`, `motor_type_text`, rides and people in `motor_pick`.
 * v6: Phase 2 custom coaster scratch simulator and `.td6` export (`coaster_*`).
 * v7: Phase 3 footpath addition & vandalism flags (`PATH_HAS_ADDITION`,
 * `PATH_ADDITION_BROKEN`), terrain object queries, and scenery metadata.
 * v8: `get_ride_tracks` IPC for multi-ride spatial attractors & dueling coasters.
 */
export const PROTOCOL_VERSION = 8 as const;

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
  get_ride_tracks: { params: GetRideTracksParams; result: GetRideTracksResult };
  query_batch: { params: QueryBatchParams; result: QueryBatchResult };
  execute_batch: { params: ExecuteBatchParams; result: ExecuteBatchResult };
  focus_camera: { params: CameraFocusParams; result: CameraFocusResult };
  set_highlight: { params: SetHighlightParams; result: SetHighlightResult };
  update_hud: { params: HudStateParams; result: HudStateResult };
  motor_capabilities: { params: NoParams; result: MotorCapabilitiesResult };
  motor_cursor: { params: MotorCursorParams; result: MotorStartResult };
  motor_pan: { params: MotorPanParams; result: MotorStartResult };
  motor_open_window: { params: MotorOpenWindowParams; result: MotorWindowResult };
  motor_inspect_window: { params: MotorWindowRefParams; result: MotorWindowResult };
  motor_click_widget: { params: MotorClickWidgetParams; result: MotorClickWidgetResult };
  motor_close_window: { params: MotorWindowRefParams; result: MotorCloseWindowResult };
  motor_world_to_screen: { params: MotorWorldToScreenParams; result: MotorWorldToScreenResult };
  motor_idle: { params: MotorIdleParams; result: MotorStartResult };
  motor_cancel: { params: NoParams; result: MotorCancelResult };
  motor_capture: { params: MotorCaptureParams; result: MotorCaptureResult };
  motor_placement: { params: MotorPlacementParams; result: MotorCaptureResult };
  motor_ui_state: { params: NoParams; result: MotorUiStateResult };
  motor_locate: { params: MotorLocateParams; result: MotorLocateResult };
  motor_pick: { params: MotorPickParams; result: MotorPickResult };
  motor_type_text: { params: MotorTypeTextParams; result: MotorTypeTextResult };
  motor_actions: { params: MotorActionsParams; result: MotorActionsResult };
  coaster_capabilities: { params: NoParams; result: CoasterCapabilitiesResult };
  coaster_ride_spec: { params: CoasterRideSpecParams; result: CoasterRideSpecResult };
  coaster_simulate: { params: CoasterSimRequest; result: CoasterSimResult };
  coaster_export_td6: { params: CoasterExportTd6Params; result: CoasterExportTd6Result };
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
  motor_done: MotorDonePayload;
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
