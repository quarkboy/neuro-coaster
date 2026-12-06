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

  const vp = ui.mainViewport;
  const target: CoordsXY | CoordsXYZ =
    params.z !== undefined
      ? { x: params.x, y: params.y, z: params.z }
      : { x: params.x, y: params.y };

  if (params.smooth === false) {
    vp.moveTo(target);
  } else {
    vp.scrollTo(target);
  }

  if (params.zoom !== undefined) {
    vp.zoom = params.zoom;
  }
  if (params.rotation !== undefined) {
    vp.rotation = params.rotation;
  }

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
