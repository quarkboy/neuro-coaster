import net from "node:net";
import {
  PROTOCOL_VERSION,
  encodeIpcLine,
  parseIpcLine,
  type CameraFocusParams,
  type CameraFocusResult,
  type CoasterCapabilitiesResult,
  type CoasterExportTd6Params,
  type CoasterExportTd6Result,
  type CoasterRideSpecParams,
  type CoasterRideSpecResult,
  type CoasterSimRequest,
  type CoasterSimResult,
  type EngineActionCall,
  type ExecuteBatchResult,
  type GetMapTilesParams,
  type GetMapTilesResult,
  type GetObjectsResult,
  type GetRideTracksResult,
  type GuestsSummary,
  type HudStateParams,
  type HudStateResult,
  type IpcEvent,
  type IpcMethod,
  type IpcParams,
  type IpcRequest,
  type IpcResponse,
  type IpcResult,
  type ListReservationsResult,
  type ParkSnapshot,
  type PatrolMode,
  type PingResult,
  type QueryBatchResult,
  type QueryObjectType,
  type RegisterAgentParams,
  type RegisterAgentResult,
  type ReleaseSiteResult,
  type ResearchSummary,
  type ReserveSiteParams,
  type ReserveSiteResult,
  type RideSummary,
  type SetHighlightResult,
  type StaffSummary,
  type TileXY,
  type TrackSegmentInfo,
} from "@neuro-coaster/protocol";

interface IpcClientOptions {
  host?: string;
  port: number;
  requestTimeoutMs?: number;
}

interface PendingRequest {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

type EventListener = (evt: IpcEvent) => void;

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

    // Decodes across chunk boundaries, so a split multi-byte character survives.
    sock.setEncoding("utf8");
    sock.on("data", (chunk: string) => {
      this.buffer += chunk;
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
      // A stale plugin bundle answers in its own protocol version; say so instead of timing out.
      const theirs = peekProtocolVersion(rawLine);
      if (theirs !== undefined && theirs !== PROTOCOL_VERSION) {
        this.rejectAllPending(
          new Error(
            `OpenRCT2 plugin speaks IPC protocol v${theirs} but the orchestrator expects v${PROTOCOL_VERSION}; rebuild it with "npm run build:plugin".`,
          ),
        );
      }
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

  /** Typed from `IpcMethodMap`: params and result follow from the method name. */
  request<M extends IpcMethod>(
    method: M,
    params: IpcParams<M>,
  ): Promise<IpcResult<M>> {
    const sock = this.socket;
    if (!sock || sock.destroyed) {
      return Promise.reject(new Error("IPC client is not connected"));
    }
    const id = this.nextId++;
    const req: IpcRequest<M> = { v: PROTOCOL_VERSION, type: "req", id, method, params };
    const payload = escapeNonAscii(encodeIpcLine(req as IpcRequest));

    return new Promise<IpcResult<M>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`IPC request ${method} (#${id}) timed out after ${this.requestTimeoutMs}ms`));
      }, this.requestTimeoutMs);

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
    return this.request("ping", {});
  }

  getSnapshot(): Promise<ParkSnapshot> {
    return this.request("get_snapshot", {});
  }

  async getRides(): Promise<RideSummary[]> {
    return (await this.request("get_rides", {})).rides;
  }

  getObjects(objectType: QueryObjectType): Promise<GetObjectsResult> {
    return this.request("get_objects", { objectType });
  }

  /** Raw columnar tiles for a rectangle; `WorldModel` is the usual consumer. */
  getMapTiles(params: GetMapTilesParams = {}): Promise<GetMapTilesResult> {
    return this.request("get_map_tiles", params);
  }

  getGuestsSummary(): Promise<GuestsSummary> {
    return this.request("get_guests_summary", {});
  }

  async setStaffPatrolMode(id: number, mode: PatrolMode): Promise<void> {
    const result = await this.request("set_staff_patrol_mode", { id, mode });
    if (!result.ok) throw new Error("Staff member disappeared while saving patrol.");
  }

  async getStaff(): Promise<StaffSummary[]> {
    return (await this.request("get_staff", {})).staff;
  }

  getResearch(): Promise<ResearchSummary> {
    return this.request("get_research", {});
  }

  async getTrackSegments(types?: number[]): Promise<TrackSegmentInfo[]> {
    return (await this.request("get_track_segments", types ? { types } : {})).segments;
  }

  getRideTracks(rideId?: number): Promise<GetRideTracksResult> {
    return this.request("get_ride_tracks", rideId !== undefined ? { rideId } : {});
  }

  queryBatch(calls: EngineActionCall[]): Promise<QueryBatchResult> {
    return this.request("query_batch", { calls });
  }

  executeBatch(calls: EngineActionCall[], stopOnError = true): Promise<ExecuteBatchResult> {
    return this.request("execute_batch", { calls, stopOnError });
  }

  registerAgent(params: RegisterAgentParams): Promise<RegisterAgentResult> {
    return this.request("register_agent", params);
  }

  reserveSite(params: ReserveSiteParams): Promise<ReserveSiteResult> {
    return this.request("reserve_site", params);
  }

  releaseSite(reservationId?: string): Promise<ReleaseSiteResult> {
    return this.request("release_site", reservationId !== undefined ? { reservationId } : {});
  }

  listReservations(excludeSelf = false): Promise<ListReservationsResult> {
    return this.request("list_reservations", { excludeSelf });
  }

  focusCamera(params: CameraFocusParams): Promise<CameraFocusResult> {
    return this.request("focus_camera", params);
  }

  setHighlight(tiles: TileXY[]): Promise<SetHighlightResult> {
    return this.request("set_highlight", { tiles });
  }

  updateHud(params: HudStateParams): Promise<HudStateResult> {
    return this.request("update_hud", params);
  }

  coasterCapabilities(): Promise<CoasterCapabilitiesResult> {
    return this.request("coaster_capabilities", {});
  }

  coasterRideSpec(params: CoasterRideSpecParams): Promise<CoasterRideSpecResult> {
    return this.request("coaster_ride_spec", params);
  }

  coasterSimulate(params: CoasterSimRequest): Promise<CoasterSimResult> {
    return this.request("coaster_simulate", params);
  }

  coasterExportTd6(params: CoasterExportTd6Params): Promise<CoasterExportTd6Result> {
    return this.request("coaster_export_td6", params);
  }

  close(): void {
    this.rejectAllPending(new Error("IPC client closed"));
    if (this.socket) {
      this.socket.destroy();
      this.socket = null;
    }
  }
}

/**
 * OpenRCT2 decodes each 16 KiB socket read on its own, which would corrupt a
 * multi-byte character on the boundary. JSON escapes keep requests ASCII.
 */
function escapeNonAscii(json: string): string {
  return json.replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

function peekProtocolVersion(rawLine: string): number | undefined {
  try {
    const v = (JSON.parse(rawLine) as { v?: unknown } | null)?.v;
    return typeof v === "number" ? v : undefined;
  } catch {
    return undefined;
  }
}
