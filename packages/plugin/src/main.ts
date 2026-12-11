import {
  PROTOCOL_VERSION,
  type IpcMethod,
  type IpcParams,
  type IpcResponse,
  type IpcResult,
} from "@neuro-coaster/protocol";
import { focusCamera, setHighlight } from "./camera.ts";
import {
  coasterCapabilities,
  coasterExportTd6,
  coasterRideSpec,
  coasterSimulate,
} from "./coaster.ts";
import { markAllDirty, noteActionExecuted, takeDirty } from "./dirty.ts";
import { runExecuteBatch, runQueryBatch } from "./executor.ts";
import { BadParamsError } from "./errors.ts";
import { ensureHudWindow, tickHud, updateHud } from "./hud.ts";
import {
  clearAllReservations,
  clearRideOwners,
  getClientActor,
  listReservations,
  noteRideAction,
  pruneExpiredReservations,
  registerClientAgent,
  releaseSite,
  reserveSite,
  resolveActionActor,
  unregisterClient,
} from "./multiplayer.ts";
import {
  initMotor,
  motorActions,
  motorCancel,
  motorCapabilities,
  motorCapture,
  motorClickWidget,
  motorCloseWindow,
  motorCursor,
  motorIdle,
  motorInspectWindow,
  motorLocate,
  motorOpenWindow,
  motorPan,
  motorPick,
  motorPlacement,
  motorTypeText,
  motorUiState,
  motorWorldToScreen,
  noteMotorAction,
  noteMotorRequest,
} from "./motor.ts";
import {
  PLUGIN_VERSION,
  readGuestsSummary,
  readLoadedObjects,
  readMapTiles,
  readParkSnapshot,
  readPingResult,
  readResearchSummary,
  readRideSummaries,
  readRideTracks,
  readStaffSummaries,
  readTrackSegments,
} from "./reader.ts";
import { PluginTransport } from "./transport.ts";

const DEFAULT_IPC_PORT = 11753;

/**
 * A handler receives loosely-typed params (the wire is untrusted) and must
 * call `respond` exactly once, now or from a game-action callback. Throwing
 * `BadParamsError` yields `BAD_PARAMS`; any other throw yields `INTERNAL_ERROR`.
 */
type Handler<M extends IpcMethod> = (
  params: Partial<IpcParams<M>>,
  respond: (result: IpcResult<M>) => void,
  clientId: number,
) => void;

let pluginTicks = 0;

/** Exhaustive over `IpcMethodMap`: a new protocol method fails to compile until handled here. */
const handlers: { [M in IpcMethod]: Handler<M> } = {
  ping: (_p, respond) => respond(readPingResult()),
  get_snapshot: (_p, respond) => respond(readParkSnapshot(pluginTicks)),
  get_rides: (_p, respond) => respond({ rides: readRideSummaries() }),
  get_objects: (p, respond) => {
    if (!p.objectType) {
      throw new BadParamsError("Missing objectType");
    }
    respond({ objects: readLoadedObjects(p.objectType) });
  },
  get_map_tiles: (p, respond) => respond(readMapTiles(p)),
  get_guests_summary: (_p, respond) => respond(readGuestsSummary()),
  get_staff: (_p, respond) => respond({ staff: readStaffSummaries() }),
  get_research: (_p, respond) => respond(readResearchSummary()),
  get_track_segments: (p, respond) => respond({ segments: readTrackSegments(p.types) }),
  get_ride_tracks: (p, respond) => respond(readRideTracks(p)),
  query_batch: (p, respond) => {
    runQueryBatch(Array.isArray(p.calls) ? p.calls : [], (results) => respond({ results }));
  },
  execute_batch: (p, respond, clientId) => {
    runExecuteBatch(
      Array.isArray(p.calls) ? p.calls : [],
      p.stopOnError !== false,
      (results, completedCount) => respond({ results, completedCount }),
      getClientActor(clientId),
    );
  },
  register_agent: (p, respond, clientId) => {
    if (typeof p.agentId !== "string" || !p.agentId.trim() || typeof p.agentName !== "string" || !p.agentName.trim()) {
      throw new BadParamsError("register_agent requires non-empty agentId and agentName");
    }
    respond(registerClientAgent(clientId, p.agentId, p.agentName));
  },
  reserve_site: (p, respond, clientId) => {
    if (typeof p.reservationId !== "string" || !p.reservationId.trim() || !Array.isArray(p.tiles)) {
      throw new BadParamsError("reserve_site requires reservationId and tiles[]");
    }
    respond(
      reserveSite(clientId, {
        reservationId: p.reservationId.trim(),
        tiles: p.tiles,
        ...(typeof p.label === "string" ? { label: p.label } : {}),
        ...(typeof p.ttlMs === "number" ? { ttlMs: p.ttlMs } : {}),
      }),
    );
  },
  release_site: (p, respond, clientId) => {
    const reservationId = typeof p.reservationId === "string" && p.reservationId.trim() ? p.reservationId.trim() : undefined;
    respond(releaseSite(clientId, reservationId));
  },
  list_reservations: (p, respond, clientId) => {
    respond(listReservations(clientId, Boolean(p.excludeSelf)));
  },
  focus_camera: (p, respond) => {
    if (typeof p.x !== "number" || typeof p.y !== "number") {
      throw new BadParamsError("focus_camera requires numeric x and y");
    }
    respond(focusCamera({ ...p, x: p.x, y: p.y }));
  },
  set_highlight: (p, respond) => {
    if (!Array.isArray(p.tiles)) {
      throw new BadParamsError("set_highlight requires tiles[]");
    }
    respond(setHighlight({ tiles: p.tiles }));
  },
  update_hud: (p, respond) => {
    if (!p.mode || typeof p.status !== "string" || !Array.isArray(p.lines)) {
      throw new BadParamsError("update_hud requires mode, status, lines");
    }
    respond(updateHud({ ...p, mode: p.mode, status: p.status, lines: p.lines }));
  },
  motor_capabilities: (_p, respond) => respond(motorCapabilities()),
  motor_cursor: (p, respond) => respond(motorCursor(p)),
  motor_pan: (p, respond) => respond(motorPan(p)),
  motor_open_window: (p, respond) => respond(motorOpenWindow(p)),
  motor_inspect_window: (p, respond) => respond(motorInspectWindow(p)),
  motor_click_widget: (p, respond) => respond(motorClickWidget(p)),
  motor_close_window: (p, respond) => respond(motorCloseWindow(p)),
  motor_world_to_screen: (p, respond) => respond(motorWorldToScreen(p)),
  motor_idle: (p, respond) => respond(motorIdle(p)),
  motor_cancel: (_p, respond) => respond(motorCancel()),
  motor_capture: (p, respond) => respond(motorCapture(p)),
  motor_placement: (p, respond) => respond(motorPlacement(p)),
  motor_ui_state: (_p, respond) => respond(motorUiState()),
  motor_locate: (p, respond) => respond(motorLocate(p)),
  motor_pick: (p, respond) => respond(motorPick(p)),
  motor_type_text: (p, respond) => respond(motorTypeText(p)),
  motor_actions: (p, respond) => respond(motorActions(p)),
  coaster_capabilities: (_p, respond) => respond(coasterCapabilities()),
  coaster_ride_spec: (p, respond) => respond(coasterRideSpec(p)),
  coaster_simulate: (p, respond) => respond(coasterSimulate(p)),
  coaster_export_td6: (p, respond) => respond(coasterExportTd6(p)),
};

type AnyHandler = (params: Record<string, unknown>, respond: (result: unknown) => void, clientId: number) => void;

function errorResponse(id: number, code: string, message: string): IpcResponse {
  return { v: PROTOCOL_VERSION, type: "res", id, ok: false, error: { code, message } };
}

function resolveIpcPort(): number {
  const configured = context.sharedStorage.get<number>("neuroCoaster.ipcPort");
  if (typeof configured === "number" && Number.isInteger(configured) && configured > 0 && configured <= 65535) {
    return configured;
  }
  return DEFAULT_IPC_PORT;
}

function main(): void {
  const transport = new PluginTransport();
  const port = resolveIpcPort();
  const hasUi = typeof ui !== "undefined";
  console.log(
    `[neuro-coaster] v${PLUGIN_VERSION} starting (mode=${context.mode}, hasUi=${hasUi}, ipcPort=${port})`,
  );

  if (hasUi && context.mode === "normal") {
    ensureHudWindow();
  }

  /**
   * Dirty-tile notices go out ahead of every response on the same socket, so a
   * client that awaits `execute_batch` has always seen the matching `map_dirty`.
   */
  const flushDirty = (): void => {
    if (!transport.hasClients()) {
      return;
    }
    const dirty = takeDirty();
    if (dirty) {
      transport.broadcastEvent("map_dirty", dirty);
    }
  };

  transport.start(
    port,
    (req, reply, clientId) => {
      const handler = (handlers as Record<string, AnyHandler | undefined>)[req.method];
      if (!handler) {
        reply(errorResponse(req.id, "UNKNOWN_METHOD", `Unknown IPC method: ${String(req.method)}`));
        return;
      }
      noteMotorRequest();
      try {
        handler(
          (req.params ?? {}) as Record<string, unknown>,
          (result) => {
            flushDirty();
            reply({ v: PROTOCOL_VERSION, type: "res", id: req.id, ok: true, result });
          },
          clientId,
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        reply(errorResponse(req.id, err instanceof BadParamsError ? "BAD_PARAMS" : "INTERNAL_ERROR", message));
      }
    },
    (clientId) => unregisterClient(clientId),
  );

  initMotor((payload) => transport.broadcastEvent("motor_done", payload));

  context.subscribe("interval.tick", () => {
    pluginTicks++;
    if (pluginTicks % 40 === 0) {
      pruneExpiredReservations();
    }
    flushDirty();
    if (hasUi && context.mode === "normal") {
      tickHud(pluginTicks);
    }
  });

  context.subscribe("action.execute", (e) => {
    const ok = (e.result.error ?? 0) === 0;
    const actor = resolveActionActor(e);
    noteActionExecuted(e.action, e.args as Record<string, unknown>, ok, actor);
    noteRideAction(e.action, e.args as Record<string, unknown>, e.result as Record<string, unknown>, ok, actor);
    noteMotorAction(e.action, e.args as Record<string, unknown>, e.result as Parameters<typeof noteMotorAction>[2]);
  });

  context.subscribe("map.changed", () => {
    markAllDirty();
    clearRideOwners();
    clearAllReservations();
  });

  context.subscribe("interval.day", () => {
    transport.broadcastEvent("day_changed", {
      year: date.year,
      month: date.month,
      day: date.day,
    });
  });

  context.subscribe("ride.breakdown", (e) => {
    transport.broadcastEvent("ride_breakdown", {
      rideId: e.rideId,
      breakdownReason: e.breakdownReason,
    });
  });

  context.subscribe("vehicle.crash", (e) => {
    let rideId: number | undefined;
    try {
      const car = map.getEntity(e.id) as Car | null;
      if (car && car.type === "car" && typeof car.ride === "number") {
        rideId = car.ride;
      }
    } catch {
      // Entity may already be cleared; fall back to payload without rideId.
    }
    transport.broadcastEvent("vehicle_crash", {
      entityId: e.id,
      crashIntoType: e.crashIntoType,
      ...(rideId !== undefined ? { rideId } : {}),
    });
  });
}

registerPlugin({
  name: "neuro-coaster",
  version: PLUGIN_VERSION,
  authors: ["neuro-coaster"],
  type: "remote",
  licence: "MIT",
  targetApiVersion: 124,
  main,
});
