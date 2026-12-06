import net from "node:net";
import {
  PROTOCOL_VERSION,
  encodeIpcLine,
  parseIpcLine,
  type CameraFocusParams,
  type CameraFocusResult,
  type EngineActionCall,
  type ExecuteBatchResult,
  type GetMapTilesParams,
  type GetMapTilesResult,
  type GetObjectsResult,
  type GuestsSummary,
  type HudStateParams,
  type HudStateResult,
  type IpcEvent,
  type IpcMethod,
  type IpcResponse,
  type ParkSnapshot,
  type PingResult,
  type QueryBatchResult,
  type QueryObjectType,
  type ResearchSummary,
  type RideSummary,
  type StaffSummary,
  type TrackSegmentInfo,
} from "@neuro-coaster/protocol";

export interface IpcClientOptions {
  host?: string;
  port: number;
  requestTimeoutMs?: number;
}

interface PendingRequest {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export type EventListener = (evt: IpcEvent) => void;

export class IpcClient {
  private readonly host: string;
  private readonly port: number;
  private readonly requestTimeoutMs: number;
  private socket: net.Socket | null = null;
  private nextId = 1;
  private buffer = "";
  private pending = new Map<number, PendingRequest>();
  private eventListeners = new Set<EventListener>();

  constructor(options: IpcClientOptions) {
    this.host = options.host ?? "127.0.0.1";
    this.port = options.port;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 10_000;
  }

  async connect(retries = 40, retryDelayMs = 250): Promise<void> {
    let lastError: Error | null = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        await this.connectOnce();
        return;
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        if (attempt < retries) {
          await new Promise((r) => setTimeout(r, retryDelayMs));
        }
      }
    }
    throw lastError ?? new Error(`Failed to connect to ${this.host}:${this.port}`);
  }

  private connectOnce(): Promise<void> {
    return new Promise((resolve, reject) => {
      const sock = net.createConnection({ host: this.host, port: this.port });
      let settled = false;

      const onConnect = (): void => {
        settled = true;
        sock.setNoDelay(true);
        this.attachSocket(sock);
        resolve();
      };

      const onError = (err: Error): void => {
        if (!settled) {
          settled = true;
          sock.destroy();
          reject(err);
        }
      };

      sock.once("connect", onConnect);
      sock.once("error", onError);
    });
  }

  private attachSocket(sock: net.Socket): void {
    this.socket = sock;
    this.buffer = "";

    sock.on("data", (chunk: Buffer) => {
      this.buffer += chunk.toString("utf8");
      let nl = this.buffer.indexOf("\n");
      while (nl !== -1) {
        const line = this.buffer.slice(0, nl);
        this.buffer = this.buffer.slice(nl + 1);
        nl = this.buffer.indexOf("\n");
        this.handleLine(line);
      }
    });

    sock.on("error", (err) => {
      this.rejectAllPending(new Error(`IPC socket error: ${err.message}`));
    });

    sock.on("close", () => {
      this.socket = null;
      this.rejectAllPending(new Error("IPC socket closed"));
    });
  }

  private handleLine(rawLine: string): void {
    if (!rawLine.trim()) return;
    let msg;
    try {
      msg = parseIpcLine(rawLine);
    } catch {
      return;
    }
    if (msg.type === "evt") {
      for (const listener of this.eventListeners) {
        listener(msg);
      }
      return;
    }
    if (msg.type === "res") {
      this.handleResponse(msg);
    }
  }

  private handleResponse(res: IpcResponse): void {
    const entry = this.pending.get(res.id);
    if (!entry) return;
    this.pending.delete(res.id);
    clearTimeout(entry.timer);
    if (res.ok) {
      entry.resolve(res.result);
    } else {
      const msg = res.error
        ? `${res.error.code}: ${res.error.message}`
        : "Unknown IPC error";
      entry.reject(new Error(msg));
    }
  }

  private rejectAllPending(err: Error): void {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(err);
      this.pending.delete(id);
    }
  }

  onEvent(listener: EventListener): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  request<R = unknown>(method: IpcMethod, params?: unknown, timeoutMs?: number): Promise<R> {
    const sock = this.socket;
    if (!sock || sock.destroyed) {
      return Promise.reject(new Error("IPC client is not connected"));
    }
    const id = this.nextId++;
    const payload = encodeIpcLine({
      v: PROTOCOL_VERSION,
      type: "req",
      id,
      method,
      params,
    });
    const effectiveTimeout = timeoutMs ?? this.requestTimeoutMs;

    return new Promise<R>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`IPC request ${method} (#${id}) timed out after ${effectiveTimeout}ms`));
      }, effectiveTimeout);

      this.pending.set(id, {
        resolve: resolve as (r: unknown) => void,
        reject,
        timer,
      });

      sock.write(payload, (err) => {
        if (err) {
          const entry = this.pending.get(id);
          if (entry) {
            clearTimeout(entry.timer);
            this.pending.delete(id);
            reject(err);
          }
        }
      });
    });
  }

  ping(): Promise<PingResult> {
    return this.request<PingResult>("ping", {});
  }

  getSnapshot(): Promise<ParkSnapshot> {
    return this.request<ParkSnapshot>("get_snapshot", {});
  }

  async getRides(): Promise<RideSummary[]> {
    const res = await this.request<{ rides: RideSummary[] }>("get_rides", {});
    return res.rides;
  }

  getObjects(objectType: QueryObjectType): Promise<GetObjectsResult> {
    return this.request<GetObjectsResult>("get_objects", { objectType });
  }

  getMapTiles(params: GetMapTilesParams = {}): Promise<GetMapTilesResult> {
    return this.request<GetMapTilesResult>("get_map_tiles", params);
  }

  getGuestsSummary(): Promise<GuestsSummary> {
    return this.request<GuestsSummary>("get_guests_summary", {});
  }

  async getStaff(): Promise<StaffSummary[]> {
    const res = await this.request<{ staff: StaffSummary[] }>("get_staff", {});
    return res.staff;
  }

  getResearch(): Promise<ResearchSummary> {
    return this.request<ResearchSummary>("get_research", {});
  }

  async getTrackSegments(types?: number[]): Promise<TrackSegmentInfo[]> {
    const res = await this.request<{ segments: TrackSegmentInfo[] }>(
      "get_track_segments",
      types ? { types } : {},
    );
    return res.segments;
  }

  queryBatch(calls: EngineActionCall[]): Promise<QueryBatchResult> {
    return this.request<QueryBatchResult>("query_batch", { calls });
  }

  executeBatch(
    calls: EngineActionCall[],
    stopOnError = true,
    stepDelayMs = 0,
  ): Promise<ExecuteBatchResult> {
    const params = stepDelayMs > 0 ? { calls, stopOnError, stepDelayMs } : { calls, stopOnError };
    const timeoutMs =
      stepDelayMs > 0
        ? Math.max(this.requestTimeoutMs, calls.length * stepDelayMs + 10_000)
        : undefined;
    return this.request<ExecuteBatchResult>("execute_batch", params, timeoutMs);
  }

  focusCamera(params: CameraFocusParams): Promise<CameraFocusResult> {
    return this.request<CameraFocusResult>("focus_camera", params);
  }

  updateHud(params: HudStateParams): Promise<HudStateResult> {
    return this.request<HudStateResult>("update_hud", params);
  }

  close(): void {
    this.rejectAllPending(new Error("IPC client closed"));
    if (this.socket) {
      this.socket.destroy();
      this.socket = null;
    }
  }
}
