import {
  tileToWorld,
  type CameraFocusParams,
  type CameraFocusResult,
  type SetHighlightParams,
  type SetHighlightResult,
} from "@neuro-coaster/protocol";

export function focusCamera(params: CameraFocusParams): CameraFocusResult {
  if (typeof ui === "undefined") {
    return { applied: false, reason: "headless" };
  }

  const target: CoordsXY | CoordsXYZ =
    params.z !== undefined
      ? { x: params.x, y: params.y, z: params.z }
      : { x: params.x, y: params.y };

  ui.mainViewport.scrollTo(target);
  return { applied: true };
}

/** The only writer of `ui.tileSelection`: one IPC method owns the overlay. */
export function setHighlight(params: SetHighlightParams): SetHighlightResult {
  if (typeof ui === "undefined") {
    return { applied: false, reason: "headless" };
  }
  ui.tileSelection.tiles = params.tiles.map((t) => ({
    x: tileToWorld(t.x),
    y: tileToWorld(t.y),
  }));
  return { applied: true };
}
