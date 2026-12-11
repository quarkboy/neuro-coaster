import type { FootpathStyleConfig } from "../../solver/pathfinder.ts";
import type { IpcClient } from "../../bridge/ipc-client.ts";

/** Picks the footpath, queue and railing objects loaded in the current park. */
export async function resolveFootpathStyle(client: IpcClient): Promise<FootpathStyleConfig> {
  const [surfaces, railings] = await Promise.all([
    client.getObjects("footpath_surface"),
    client.getObjects("footpath_railings"),
  ]);
  if (surfaces.objects.length > 0 && railings.objects.length > 0) {
    const isQueue = (id: string): boolean => id.toLowerCase().includes("queue");
    const regular = surfaces.objects.find((o) => !isQueue(o.identifier)) ?? surfaces.objects[0];
    const queue =
      surfaces.objects.find((o) => o.identifier.toLowerCase().includes("queue_blue")) ??
      surfaces.objects.find((o) => isQueue(o.identifier)) ??
      regular;
    return {
      surfaceObject: regular.index,
      queueSurfaceObject: queue.index,
      railingsObject: railings.objects[0].index,
      isLegacyPathObject: false,
    };
  }
  const legacy = await client.getObjects("footpath");
  const idx = legacy.objects[0]?.index ?? 0;
  return {
    surfaceObject: idx,
    queueSurfaceObject: idx,
    railingsObject: 0,
    isLegacyPathObject: true,
  };
}
