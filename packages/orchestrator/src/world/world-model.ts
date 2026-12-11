import {
  decodeMapTiles,
  rectArea,
  rectsTouch,
  type MapDirtyPayload,
  type TileRect,
} from "@neuro-coaster/protocol";
import type { IpcClient } from "../bridge/ipc-client.ts";
import { TileGrid } from "./tile-grid.ts";

export interface WorldModelOptions {
  /**
   * Rows per request when loading the whole map. A request is answered on a
   * game tick (~25 ms each), so the default reads a typical map in one go and
   * only splits the largest maps, where one read would hold a tick too long.
   */
  bandRows?: number;
  /** Reload everything once dirty rectangles cover more than this fraction of the map. */
  fullReloadFraction?: number;
}

interface ChangeRecord {
  revision: number;
  /** null = the whole map was reloaded. */
  rect: TileRect | null;
}

const CHANGE_LOG_LIMIT = 128;

/**
 * Orchestrator-side cache of the map, kept current from the plugin's
 * `map_dirty` events rather than by polling.
 *
 * The plugin reports dirty tiles for every executed `GameAction`, whoever
 * issued it, so edits by a second AI player or a human in the GUI invalidate
 * the cache exactly like our own. `getGrid()` re-reads just the pending
 * rectangles; `changedSince()` lets a planner tell whether the area a stored
 * plan depends on was touched after it was made.
 */
export class WorldModel {
  private readonly client: IpcClient;
  private readonly bandRows: number;
  private readonly fullReloadFraction: number;

  private grid: TileGrid | null = null;
  private pendingFull = true;
  private pendingRects: TileRect[] = [];
  private revision = 0;
  private changes: ChangeRecord[] = [];
  private refreshChain: Promise<unknown> = Promise.resolve();
  private unsubscribe: (() => void) | null = null;

  constructor(client: IpcClient, options: WorldModelOptions = {}) {
    this.client = client;
    this.bandRows = Math.max(1, options.bandRows ?? 128);
    this.fullReloadFraction = options.fullReloadFraction ?? 0.5;
  }

  /** Starts listening for `map_dirty`; call once the IPC client exists. */
  attach(): void {
    if (this.unsubscribe) return;
    this.unsubscribe = this.client.onEvent((evt) => {
      if (evt.event === "map_dirty") {
        this.markDirty(evt.payload);
      }
    });
  }

  dispose(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  markDirty(payload: MapDirtyPayload): void {
    if (payload.full) {
      this.pendingFull = true;
      this.pendingRects = [];
      return;
    }
    if (this.pendingFull) return;
    this.pendingRects.push(...payload.rects);
  }

  /** Monotonic counter, bumped once per applied refresh. */
  getRevision(): number {
    return this.revision;
  }

  /** Last loaded grid without triggering a refresh (may be slightly stale). */
  peekGrid(): TileGrid | null {
    return this.grid;
  }

  /** The grid with every known-dirty region re-read. */
  getGrid(): Promise<TileGrid> {
    const run = this.refreshChain.then(() => this.refresh());
    this.refreshChain = run.catch(() => {});
    return run;
  }

  /**
   * True when `rect` was touched after `revision`: by a refresh applied since
   * then, or by dirt the plugin has reported that no refresh has read yet (or
   * the history needed to answer has been discarded).
   */
  changedSince(revision: number, rect: TileRect): boolean {
    if (this.pendingFull || this.pendingRects.some((r) => rectsTouch(r, rect))) return true;
    if (revision >= this.revision) return false;
    const oldest = this.changes[0];
    if (!oldest || oldest.revision > revision + 1) return true;
    for (const c of this.changes) {
      if (c.revision <= revision) continue;
      if (c.rect === null || rectsTouch(c.rect, rect)) return true;
    }
    return false;
  }

  private record(rect: TileRect | null): void {
    this.revision++;
    this.changes.push({ revision: this.revision, rect });
    if (this.changes.length > CHANGE_LOG_LIMIT) {
      this.changes.shift();
    }
  }

  private async refresh(): Promise<TileGrid> {
    if (!this.grid || this.pendingFull) {
      return this.loadFull();
    }
    if (this.pendingRects.length === 0) {
      return this.grid;
    }

    const grid = this.grid;
    const rects = this.pendingRects.map((r) => clampRect(r, grid)).filter((r): r is TileRect => r !== null);
    this.pendingRects = [];
    const dirtyArea = rects.reduce((sum, r) => sum + rectArea(r), 0);
    if (dirtyArea > grid.width * grid.height * this.fullReloadFraction) {
      return this.loadFull();
    }

    for (const rect of rects) {
      const wire = await this.client.getMapTiles({
        x0: rect.x0,
        y0: rect.y0,
        width: rect.x1 - rect.x0 + 1,
        height: rect.y1 - rect.y0 + 1,
      });
      if (wire.mapWidth !== grid.width || wire.mapHeight !== grid.height) {
        return this.loadFull();
      }
      grid.applyTiles(decodeMapTiles(wire));
      this.record(rect);
    }
    return grid;
  }

  private async loadFull(): Promise<TileGrid> {
    // Dirt reported while the bands are in flight must survive this load.
    this.pendingFull = false;
    this.pendingRects = [];

    const first = await this.client.getMapTiles({ x0: 0, y0: 0, height: this.bandRows });
    const parts = [first];
    for (let y0 = first.height; y0 < first.mapHeight; y0 += this.bandRows) {
      parts.push(await this.client.getMapTiles({ x0: 0, y0, height: this.bandRows }));
    }
    this.grid = TileGrid.fromMapResult(...parts);
    this.record(null);
    return this.grid;
  }
}

function clampRect(r: TileRect, grid: TileGrid): TileRect | null {
  const x0 = Math.max(0, r.x0);
  const y0 = Math.max(0, r.y0);
  const x1 = Math.min(grid.width - 1, r.x1);
  const y1 = Math.min(grid.height - 1, r.y1);
  return x0 <= x1 && y0 <= y1 ? { x0, y0, x1, y1 } : null;
}
