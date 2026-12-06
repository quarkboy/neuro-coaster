import {
  PROTOCOL_VERSION,
  type CameraFocusParams,
  type ExecuteBatchParams,
  type GetMapTilesParams,
  type GetObjectsParams,
  type GetTrackSegmentsParams,
  type HudStateParams,
  type IpcRequest,
  type IpcResponse,
  type QueryBatchParams,
} from "@neuro-coaster/protocol";
import { focusCamera } from "./camera.ts";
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

function okResponse(id: number, result: unknown): IpcResponse {
  return {
    v: PROTOCOL_VERSION,
    type: "res",
    id,
    ok: true,
    result,
  };
}

function errorResponse(id: number, code: string, message: string): IpcResponse {
  return {
    v: PROTOCOL_VERSION,
    type: "res",
    id,
    ok: false,
    error: { code, message },
  };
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
  let pluginTicks = 0;

  const port = resolveIpcPort();
  const hasUi = typeof ui !== "undefined";
  console.log(
    `[neuro-coaster] v${PLUGIN_VERSION} starting (mode=${context.mode}, hasUi=${hasUi}, ipcPort=${port})`,
  );

  if (hasUi && context.mode === "normal") {
    ensureHudWindow();
  }

  transport.start(port, (req: IpcRequest, reply) => {
    try {
      switch (req.method) {
        case "ping": {
          reply(okResponse(req.id, readPingResult()));
          return;
        }
        case "get_snapshot": {
          reply(okResponse(req.id, readParkSnapshot(pluginTicks)));
          return;
        }
        case "get_rides": {
          reply(okResponse(req.id, { rides: readRideSummaries() }));
          return;
        }
        case "get_objects": {
          const params = (req.params ?? {}) as Partial<GetObjectsParams>;
          if (!params.objectType) {
            reply(errorResponse(req.id, "BAD_PARAMS", "Missing objectType"));
            return;
          }
          reply(okResponse(req.id, { objects: readLoadedObjects(params.objectType) }));
          return;
        }
        case "get_map_tiles": {
          const params = (req.params ?? {}) as GetMapTilesParams;
          reply(okResponse(req.id, readMapTiles(params)));
          return;
        }
        case "get_guests_summary": {
          reply(okResponse(req.id, readGuestsSummary()));
          return;
        }
        case "get_staff": {
          reply(okResponse(req.id, { staff: readStaffSummaries() }));
          return;
        }
        case "get_research": {
          reply(okResponse(req.id, readResearchSummary()));
          return;
        }
        case "get_track_segments": {
          const params = (req.params ?? {}) as GetTrackSegmentsParams;
          reply(okResponse(req.id, { segments: readTrackSegments(params.types) }));
          return;
        }
        case "query_batch": {
          const params = (req.params ?? {}) as Partial<QueryBatchParams>;
          const calls = Array.isArray(params.calls) ? params.calls : [];
          runQueryBatch(calls, (results) => {
            reply(okResponse(req.id, { results }));
          });
          return;
        }
        case "execute_batch": {
          const params = (req.params ?? {}) as Partial<ExecuteBatchParams>;
          const calls = Array.isArray(params.calls) ? params.calls : [];
          const stopOnError = params.stopOnError !== false;
          const stepDelayMs = typeof params.stepDelayMs === "number" && params.stepDelayMs > 0 ? params.stepDelayMs : 0;
          runExecuteBatch(
            calls,
            stopOnError,
            (results, completedCount) => {
              reply(okResponse(req.id, { results, completedCount }));
            },
            stepDelayMs,
          );
          return;
        }
        case "focus_camera": {
          const params = (req.params ?? {}) as Partial<CameraFocusParams>;
          if (typeof params.x !== "number" || typeof params.y !== "number") {
            reply(errorResponse(req.id, "BAD_PARAMS", "focus_camera requires numeric x and y"));
            return;
          }
          reply(okResponse(req.id, focusCamera(params as CameraFocusParams)));
          return;
        }
        case "update_hud": {
          const params = (req.params ?? {}) as Partial<HudStateParams>;
          if (!params.mode || typeof params.status !== "string" || !Array.isArray(params.lines)) {
            reply(errorResponse(req.id, "BAD_PARAMS", "update_hud requires mode, status, lines"));
            return;
          }
          reply(okResponse(req.id, updateHud(params as HudStateParams)));
          return;
        }
        default: {
          reply(errorResponse(req.id, "UNKNOWN_METHOD", `Unknown IPC method: ${String(req.method)}`));
          return;
        }
      }
    } catch (err) {
      reply(
        errorResponse(
          req.id,
          "INTERNAL_ERROR",
          err instanceof Error ? err.message : String(err),
        ),
      );
    }
  });

  context.subscribe("interval.tick", () => {
    pluginTicks++;
    if (hasUi && context.mode === "normal") {
      tickHud(pluginTicks);
    }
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
