import type { EngineActionCall, EngineActionResult } from "@neuro-coaster/protocol";

const RESERVED_KEYS = new Set(["error", "errorTitle", "errorMessage", "cost"]);

function toEngineResult(res: GameActionResult): EngineActionResult {
  const data: Record<string, unknown> = {};
  const raw = res as unknown as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (!RESERVED_KEYS.has(key) && raw[key] !== undefined) {
      data[key] = raw[key];
    }
  }
  const errCode = res.error ?? 0;
  const out: EngineActionResult = {
    ok: errCode === 0,
    error: errCode,
    cost: res.cost ?? 0,
  };
  if (res.errorTitle !== undefined) out.errorTitle = res.errorTitle;
  if (res.errorMessage !== undefined) out.errorMessage = res.errorMessage;
  if (Object.keys(data).length > 0) out.data = data;
  return out;
}

function invokeAction(
  mode: "query" | "execute",
  call: EngineActionCall,
  done: (result: EngineActionResult) => void,
): void {
  // OpenRCT2 throws synchronously if action names or arg shapes are invalid;
  // wrap in try/catch so IPC calls never hang waiting for a callback.
  try {
    const fn = mode === "query" ? context.queryAction : context.executeAction;
    fn(
      call.action as ActionType,
      call.args as unknown as GameActionArgs,
      (res: GameActionResult) => {
        done(toEngineResult(res));
      },
    );
  } catch (err) {
    done({
      ok: false,
      error: -1,
      cost: 0,
      exception: err instanceof Error ? err.message : String(err),
    });
  }
}

export function runQueryBatch(
  calls: EngineActionCall[],
  done: (results: EngineActionResult[]) => void,
): void {
  const results: EngineActionResult[] = [];
  let idx = 0;

  const step = (): void => {
    if (idx >= calls.length) {
      done(results);
      return;
    }
    const call = calls[idx++];
    invokeAction("query", call, (res) => {
      results.push(res);
      step();
    });
  };

  step();
}

const SPATIAL_BUILD_ACTIONS = new Set([
  "trackplace",
  "rideentranceexitplace",
  "footpathplace",
  "footpathremove",
]);

function setHighlightTileIfSpatial(call: EngineActionCall): boolean {
  if (typeof ui === "undefined" || !SPATIAL_BUILD_ACTIONS.has(call.action)) {
    return false;
  }
  const x = call.args.x;
  const y = call.args.y;
  if (typeof x === "number" && typeof y === "number") {
    ui.tileSelection.tiles = [{ x, y }];
    return true;
  }
  return false;
}

function clearTileSelection(): void {
  if (typeof ui !== "undefined") {
    ui.tileSelection.tiles = [];
  }
}

export function runExecuteBatch(
  calls: EngineActionCall[],
  stopOnError: boolean,
  done: (results: EngineActionResult[], completedCount: number) => void,
  stepDelayMs = 0,
): void {
  const results: EngineActionResult[] = [];
  let idx = 0;
  let completedCount = 0;
  const animate = stepDelayMs > 0 && typeof ui !== "undefined";

  const finish = (): void => {
    if (animate) {
      clearTileSelection();
    }
    done(results, completedCount);
  };

  const step = (): void => {
    if (idx >= calls.length) {
      finish();
      return;
    }
    const call = calls[idx++];
    const highlighted = animate ? setHighlightTileIfSpatial(call) : false;
    invokeAction("execute", call, (res) => {
      results.push(res);
      if (res.ok) {
        completedCount++;
      }
      if (!res.ok && stopOnError) {
        finish();
        return;
      }
      if (animate && highlighted && idx < calls.length) {
        context.setTimeout(step, stepDelayMs);
      } else {
        step();
      }
    });
  };

  step();
}
