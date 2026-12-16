import { ACTION_HANDLERS } from "./action-handlers.ts";
import { getStableActions, type DirectorMode, type SchemaOptions } from "./schemas.ts";

// Placement is usually a single decision and briefly closes before a draft opens.
// Keep its tools with park management to avoid two extra swaps per build.
export function catalogFor(mode: DirectorMode) {
  return mode === "PLACEMENT_MODE" ? "PARK_DIRECTOR" : mode;
}

export function registeredActions(mode: DirectorMode, options: SchemaOptions = {}) {
  const catalog = catalogFor(mode);
  const names = new Set(ACTION_HANDLERS
    .filter(handler => handler.modes.some(m => catalogFor(m) === catalog))
    .map(handler => handler.def.name));
  return getStableActions(options).filter(action => names.has(action.name));
}
