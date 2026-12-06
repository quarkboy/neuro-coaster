import type { CameraFocusParams, CameraFocusResult } from "@neuro-coaster/protocol";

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
  if (Array.isArray(params.highlightTiles)) {
    ui.tileSelection.tiles = params.highlightTiles.map((t) => ({ x: t.x, y: t.y }));
  }

  return { applied: true };
}
