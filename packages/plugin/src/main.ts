import {
  PROTOCOL_VERSION,
  type IpcMethod,
  type IpcParams,
  type IpcResponse,
  type IpcResult,
} from "@neuro-coaster/protocol";
import { focusCamera, setHighlight } from "./camera.ts";
import { markAllDirty, noteActionExecuted, takeDirty } from "./dirty.ts";
import { runExecuteBatch, runQueryBatch } from "./executor.ts";
import { ensureHudWindow, tickHud, updateHud } from "./hud.ts";
import {
  PLUGIN_VERSION,
  readGuestsSummary,
  readLoadedObjects,
  readMapTiles,
  readParkSnapshot,
  readPingResult,
  readResearchSummary,
  readRideSummaries,
  readStaffSummaries,
  readTrackSegments,
} from "./reader.ts";
import { PluginTransport } from "./transport.ts";

const DEFAULT_IPC_PORT = 11753;

class BadParamsError extends Error {}

/**
 * A handler receives loosely-typed params (the wire is untrusted) and must
 * call `respond` exactly once, now or from a game-action callback. Throwing
 * `BadParamsError` yields `BAD_PARAMS`; any other throw yields `INTERNAL_ERROR`.
 */
type Handler<M extends IpcMethod> = (
  params: Partial<IpcParams<M>>,
  respond: (result: IpcResult<M>) => void,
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
  query_batch: (p, respond) => {
    runQueryBatch(Array.isArray(p.calls) ? p.calls : [], (results) => respond({ results }));
  },
  execute_batch: (p, respond) => {
    runExecuteBatch(
      Array.isArray(p.calls) ? p.calls : [],
      p.stopOnError !== false,
      (results, completedCount) => respond({ results, completedCount }),
    );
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
};

type AnyHandler = (params: Record<string, unknown>, respond: (result: unknown) => void) => void;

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

  transport.start(port, (req, reply) => {
    const handler = (handlers as Record<string, AnyHandler | undefined>)[req.method];
    if (!handler) {
      reply(errorResponse(req.id, "UNKNOWN_METHOD", `Unknown IPC method: ${String(req.method)}`));
      return;
    }
    try {
      handler((req.params ?? {}) as Record<string, unknown>, (result) => {
        flushDirty();
        reply({ v: PROTOCOL_VERSION, type: "res", id: req.id, ok: true, result });
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      reply(errorResponse(req.id, err instanceof BadParamsError ? "BAD_PARAMS" : "INTERNAL_ERROR", message));
    }
  });

  context.subscribe("interval.tick", () => {
    pluginTicks++;
    flushDirty();
    if (hasUi && context.mode === "normal") {
      tickHud(pluginTicks);
    }
  });

  context.subscribe("action.execute", (e) => {
    noteActionExecuted(e.action, e.args as Record<string, unknown>, (e.result.error ?? 0) === 0);
  });

  context.subscribe("map.changed", () => {
    markAllDirty();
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
    transport.broadcastEvent("vehicle_crash", {
      entityId: e.id,
      crashIntoType: e.crashIntoType,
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
