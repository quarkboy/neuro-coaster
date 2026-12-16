import type { CoasterRideSpec, LoadedObjectSummary, TrackSegmentInfo } from "@neuro-coaster/protocol";
import { resolveFootpathStyle } from "./footpath-style.ts";
import type { BuildMenuOption } from "../presenter.ts";
import type { BuildCategory } from "../schemas.ts";
import type { IpcClient } from "../../bridge/ipc-client.ts";
import type { FootpathStyleConfig } from "../../solver/pathfinder.ts";
import { scanTd6Directory, type ParsedTd6 } from "../../solver/td6.ts";

/** Per-park data that does not change during a session. */
export interface StaticCatalog {
  td6Designs: ParsedTd6[];
  segmentsByType: Map<number, TrackSegmentInfo>;
  pathStyle: FootpathStyleConfig;
  sceneryGroups: LoadedObjectSummary[];
  terrainSurfaces: LoadedObjectSummary[];
}

/** Loads and caches what the planners need to know about the park's objects and track pieces. */
export class EngineCatalog {
  private readonly client: IpcClient;
  private readonly tracksDir: string;
  private readonly numbers = new Map<BuildCategory, Map<string, number>>();
  private loading: Promise<StaticCatalog> | null = null;
  private readonly coasterSpecs = new Map<string, CoasterRideSpec | null>();

  constructor(client: IpcClient, tracksDir: string) {
    this.client = client;
    this.tracksDir = tracksDir;
  }

  /** Refresh availability and labels on every query, but never recycle a number. */
  numberOptions(category: BuildCategory, current: BuildMenuOption[]): BuildMenuOption[] {
    const ids = this.numbers.get(category) ?? new Map<string, number>();
    this.numbers.set(category, ids);
    return current.map(option => {
      const ride = option.rideItem;
      const key = JSON.stringify([ride?.rideType, ride?.identifier, ride?.objectIndex, option.td6Name, option.layoutName]);
      const number = ids.get(key) ?? ids.size + 1;
      ids.set(key, number);
      return { ...option, number };
    }).sort((a, b) => a.number - b.number);
  }

  /** The game can unlock or restrict individual objects during play. */
  async loadScenery() {
    const [catalog, scenery, walls, large, banners] = await Promise.all([
      this.load(), this.client.getObjects("small_scenery"), this.client.getObjects("wall"),
      this.client.getObjects("large_scenery"), this.client.getObjects("banner"),
    ]);
    return { ...catalog, smallScenery: scenery.objects, walls: walls.objects, features: [...large.objects, ...banners.objects] };
  }

  /** The static catalog, loaded once. A failed load is retried on the next call. */
  load(): Promise<StaticCatalog> {
    if (!this.loading) {
      const loading = (async (): Promise<StaticCatalog> => {
        const [segments, pathStyle, groups, surfaces] = await Promise.all([
          this.client.getTrackSegments(),
          resolveFootpathStyle(this.client),
          this.client.getObjects("scenery_group"),
          this.client.getObjects("terrain_surface"),
        ]);
        return {
          td6Designs: scanTd6Directory(this.tracksDir),
          segmentsByType: new Map(segments.map((s) => [s.type, s])),
          pathStyle,
          sceneryGroups: groups.objects,
          terrainSurfaces: surfaces.objects,
        };
      })();
      this.loading = loading;
      loading.catch(() => {
        if (this.loading === loading) this.loading = null;
      });
    }
    return this.loading;
  }

  /** What a tracked ride type can do (pieces, modes, limits); null when the game cannot say. */
  async coasterSpec(rideType: number, rideObject: number): Promise<CoasterRideSpec | null> {
    const key = `${rideType}:${rideObject}`;
    if (this.coasterSpecs.has(key)) {
      return this.coasterSpecs.get(key) ?? null;
    }
    const { spec } = await this.client.coasterRideSpec({ rideType, rideObject });
    this.coasterSpecs.set(key, spec);
    return spec;
  }
}
