import { tileToWorld, worldToTile, type CameraFocusParams } from "@neuro-coaster/protocol";
import type { ActionExecutionFeedback, CameraTargetType } from "../engine.ts";
import type { DirectorWorldView } from "../../world/world-view.ts";
import type { LiveContext } from "./context.ts";
import { cameraMessages } from "../messages.ts";

export async function focusCamera(
  ctx: LiveContext,
  opts: {
  targetType: CameraTargetType;
  targetId?: number;
  world: DirectorWorldView;
}): Promise<ActionExecutionFeedback> {
  const { target, label } = resolveCameraTarget(ctx, opts.targetType, opts.targetId, opts.world);
  await ctx.stage.focus(target);
  return { ok: true, message: cameraMessages.focused(label) };
}

function resolveCameraTarget(
  ctx: LiveContext,
  targetType: CameraTargetType,
  targetId: number | undefined,
  world: DirectorWorldView,
): { target: CameraFocusParams; label: string } {
  const grid = ctx.world.peekGrid();
  const stationOf = (ride: DirectorWorldView["rides"][number] | undefined) => {
    const st = ride?.stations[0];
    return ride && st ? { target: { x: st.x, y: st.y, z: st.z }, label: cameraMessages.ride(ride.name) } : null;
  };

  if (targetType === "ride") {
    const hit = stationOf(world.rides.find((r) => r.id === targetId) ?? world.rides[0]);
    if (hit) return hit;
  } else if (targetType === "guest") {
    const active = grid?.getActiveParkBounds();
    const inPark = world.guests.sampleGuests.filter((g) => {
      if (g.x < 0 || g.y < 0) return false;
      const tx = worldToTile(g.x);
      const ty = worldToTile(g.y);
      if (grid && !grid.isOwned(tx, ty)) return false;
      return !active || (tx >= active.minX && tx <= active.maxX && ty >= active.minY && ty <= active.maxY);
    });
    const guest = inPark.find((g) => g.id === targetId) ?? inPark[0];
    if (guest) {
      return { target: { x: guest.x, y: guest.y, z: guest.z }, label: cameraMessages.guest(guest.name) };
    }
    const hit = stationOf(world.rides.find((r) => r.status === "open" && r.stations[0]));
    if (hit) return hit;
  } else if (targetType === "entrance") {
    const ent = grid?.getParkEntranceTile();
    if (ent) {
      return {
        target: { x: tileToWorld(ent.x), y: tileToWorld(ent.y), z: ent.surfaceZ },
        label: cameraMessages.entrance(),
      };
    }
  }

  const zones = world.analysis.zones;
  const zone = (targetType === "zone" ? zones.find((z) => z.id === targetId) : undefined) ?? zones[0];
  if (zone) {
    return {
      target: { x: tileToWorld(zone.centerX), y: tileToWorld(zone.centerY) },
      label: cameraMessages.zone(zone.name),
    };
  }
  const bounds = grid?.getActiveParkBounds() ?? grid?.getOwnedBounds();
  return {
    target: bounds
      ? {
          x: Math.floor(tileToWorld(bounds.minX + bounds.maxX) / 2),
          y: Math.floor(tileToWorld(bounds.minY + bounds.maxY) / 2),
        }
      : {
          x: Math.floor(tileToWorld(world.snapshot.mapSize.x) / 2),
          y: Math.floor(tileToWorld(world.snapshot.mapSize.y) / 2),
        },
    label: cameraMessages.center(),
  };
}
