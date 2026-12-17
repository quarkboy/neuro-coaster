import fs from "node:fs";
import path from "node:path";
import type { CoasterRideSpec, LoadedObjectSummary, TrackSegmentInfo } from "@neuro-coaster/protocol";
import { resolveFootpathStyle } from "./footpath-style.ts";
import type { BuildMenuOption } from "../presenter.ts";
import type { BuildCategory } from "../schemas.ts";
import type { IpcClient } from "../../bridge/ipc-client.ts";
import type { FootpathStyleConfig } from "../../solver/pathfinder.ts";
import { isTrackDesignFile, readTrackDesign, scanTd6Directory, trackDesignName, type ParsedTd6 } from "../../solver/td6.ts";

/** Per-park data that does not change during a session. */
export interface StaticCatalog {
  segmentsByType: Map<number, TrackSegmentInfo>;
  pathStyle: FootpathStyleConfig;
  sceneryGroups: LoadedObjectSummary[];
  terrainSurfaces: LoadedObjectSummary[];
}

/** A track design the player can build. `saved` ones come from the game's own save folder. */
export type CatalogDesign = ParsedTd6 & { saved: boolean };

/** Loads and caches what the planners need to know about the park's objects and track pieces. */
export class EngineCatalog {
  private readonly client: IpcClient;
  private readonly tracksDir: string;
  private readonly savedTracksDir: string | undefined;
  private stockDesigns: CatalogDesign[] | null = null;
  /** Parsed saved designs by file name; `stamp` tells when a file was replaced. */
  private readonly savedDesigns = new Map<string, { stamp: string; design: ParsedTd6 | null }>();
  private readonly numbers = new Map<BuildCategory, Map<string, number>>();
  private loading: Promise<StaticCatalog> | null = null;
  private readonly coasterSpecs = new Map<string, CoasterRideSpec | null>();

  constructor(client: IpcClient, tracksDir: string, savedTracksDir?: string) {
    this.client = client;
    this.tracksDir = tracksDir;
    this.savedTracksDir = savedTracksDir;
  }

  /**
   * The designs shipped with RCT2 and those saved in the game, by Neuro or a
   * human. The save folder is read again on every call, so a new one is listed
   * right away. The game lists designs per vehicle and is searched by name, so
   * of several with the same name for one vehicle only the first is offered.
   */
  designs(): CatalogDesign[] {
    this.stockDesigns ??= scanTd6Directory(this.tracksDir).map(design => ({ ...design, saved: false }));
    const seen = new Set<string>();
    return [...this.stockDesigns, ...this.readSavedDesigns()].filter(({ name, rideType, vehicleObjectId }) => {
      const key = `${rideType}:${vehicleObjectId}:${name.toLowerCase()}`;
      return !seen.has(key) && seen.add(key);
    });
  }

  private readSavedDesigns(): CatalogDesign[] {
    const dir = this.savedTracksDir;
    const designs: CatalogDesign[] = [];
    for (const file of listFiles(dir).filter(isTrackDesignFile).sort()) {
      const fullPath = path.join(dir!, file);
      const stat = fs.statSync(fullPath, { throwIfNoEntry: false });
      if (!stat) continue;
      const stamp = `${stat.mtimeMs}:${stat.size}`;
      let entry = this.savedDesigns.get(file);
      if (entry?.stamp !== stamp) {
        entry = { stamp, design: readTrackDesign(fullPath) };
        this.savedDesigns.set(file, entry);
      }
      if (entry.design) designs.push({ ...entry.design, saved: true });
    }
    return designs;
  }

  /** Where to save a ride as a new design, never over an existing one; undefined without a save folder. */
  newDesignPath(rideName: string): string | undefined {
    if (!this.savedTracksDir) return undefined;
    fs.mkdirSync(this.savedTracksDir, { recursive: true });
    const taken = new Set([...listFiles(this.tracksDir), ...listFiles(this.savedTracksDir)]
      .map(file => trackDesignName(file).toLowerCase()));
    // These characters are safe in file names everywhere.
    const base = rideName.replace(/[^a-zA-Z0-9 '_-]+/g, " ").replace(/ +/g, " ").trim().slice(0, 40).trim() || "Neuro Coaster";
    let name = base;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base} ${n}`;
    return path.join(this.savedTracksDir, `${name}.td6`);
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

function listFiles(dir: string | undefined): string[] {
  return dir && fs.existsSync(dir)
    ? fs.readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isFile()).map(entry => entry.name)
    : [];
}
