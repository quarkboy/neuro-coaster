export const PROTOCOL_VERSION = 1 as const;

export type IpcMethod =
  | "ping"
  | "get_snapshot"
  | "get_rides"
  | "get_objects"
  | "get_map_tiles"
  | "get_guests_summary"
  | "get_staff"
  | "get_research"
  | "get_track_segments"
  | "query_batch"
  | "execute_batch"
  | "focus_camera"
  | "update_hud";

export type IpcEventName =
  | "day_changed"
  | "ride_breakdown"
  | "vehicle_crash";

export interface IpcRequest<P = unknown> {
  v: typeof PROTOCOL_VERSION;
  type: "req";
  id: number;
  method: IpcMethod;
  params?: P;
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

export interface IpcEvent<P = unknown> {
  v: typeof PROTOCOL_VERSION;
  type: "evt";
  event: IpcEventName;
  payload: P;
}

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
