import {
  decodeMapTiles,
  rectArea,
  rectsTouch,
  type AttributedDirtyRegion,
  type EditActor,
  type MapDirtyPayload,
  type TileRect,
} from "@neuro-coaster/protocol";
import type { IpcClient } from "../bridge/ipc-client.ts";
import { TileGrid } from "./tile-grid.ts";

interface WorldModelOptions {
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
  attributed?: AttributedDirtyRegion[];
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
  private pendingAttributed: AttributedDirtyRegion[] = [];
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
    for (const entry of payload.attributed ?? []) this.mergePendingAttribution(entry);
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

  /**
   * Lists known actors (other agents or players) that touched `rect` since
   * `revision`, optionally excluding `excludeAgentId`.
   */
  actorsSince(revision: number, rect: TileRect, excludeAgentId?: string): EditActor[] {
    const out: EditActor[] = [];
    const seen = new Set<string>();
    const collect = (entries: readonly AttributedDirtyRegion[] | undefined): void => {
      if (!entries) return;
      for (const entry of entries) {
        if (excludeAgentId && entry.actor.kind === "agent" && entry.actor.id === excludeAgentId) {
          continue;
        }
        const touches = entry.full || entry.rects.some((r) => rectsTouch(r, rect));
        if (!touches) continue;
        const key = `${entry.actor.kind}:${entry.actor.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(entry.actor);
      }
    };

    collect(this.pendingAttributed);
    for (const c of this.changes) {
      if (c.revision <= revision) continue;
      collect(c.attributed);
    }
    return out;
  }

  private mergePendingAttribution(entry: AttributedDirtyRegion): void {
    const existing = this.pendingAttributed.find(
      (p) => p.actor.kind === entry.actor.kind && p.actor.id === entry.actor.id,
    );
    if (!existing) {
      this.pendingAttributed.push({
        actor: entry.actor,
        full: entry.full,
        rects: [...entry.rects],
      });
      return;
    }
    existing.actor = entry.actor;
    if (entry.full) {
      existing.full = true;
      existing.rects = [];
    } else if (!existing.full) {
      existing.rects.push(...entry.rects);
    }
  }

  private record(rect: TileRect | null, attributed?: AttributedDirtyRegion[]): void {
    this.revision++;
    this.changes.push({
      revision: this.revision,
      rect,
      ...(attributed && attributed.length > 0 ? { attributed } : {}),
    });
    if (this.changes.length > CHANGE_LOG_LIMIT) {
      this.changes.shift();
    }
  }

  private async refresh(): Promise<TileGrid> {
    if (this.grid && !this.pendingFull && this.pendingRects.length === 0) {
      return this.grid;
    }
    // Claim the dirt before the first await, so changes reported while the
    // reads are in flight stay pending for the next refresh.
    const full = this.pendingFull;
    const rects = this.pendingRects.splice(0);
    const attributed = this.pendingAttributed.splice(0);
    this.pendingFull = false;
    try {
      if (this.grid && !full && await this.rereadRects(this.grid, rects, attributed)) {
        return this.grid;
      }
      return await this.loadFull(attributed);
    } catch (err) {
      // The claimed dirt may not have been read.
      this.pendingFull = true;
      for (const entry of attributed) this.mergePendingAttribution(entry);
      throw err;
    }
  }

  /** Re-reads the dirty rectangles in place. False when the whole map has to be loaded instead. */
  private async rereadRects(grid: TileGrid, dirty: TileRect[], attributed: AttributedDirtyRegion[]): Promise<boolean> {
    const rects = dirty.map((r) => clampRect(r, grid)).filter((r): r is TileRect => r !== null);
    const dirtyArea = rects.reduce((sum, r) => sum + rectArea(r), 0);
    if (dirtyArea > grid.width * grid.height * this.fullReloadFraction) return false;

    for (let i = 0; i < rects.length; i++) {
      const rect = rects[i]!;
      const wire = await this.client.getMapTiles({
        x0: rect.x0,
        y0: rect.y0,
        width: rect.x1 - rect.x0 + 1,
        height: rect.y1 - rect.y0 + 1,
      });
      if (wire.mapWidth !== grid.width || wire.mapHeight !== grid.height) return false;
      grid.applyTiles(decodeMapTiles(wire));
      const matchingAttr = attributed.filter(
        (a) => a.full || a.rects.some((ar) => rectsTouch(ar, rect)),
      );
      this.record(rect, i === 0 && matchingAttr.length === 0 ? attributed : matchingAttr);
    }
    return true;
  }

  private async loadFull(attributed: AttributedDirtyRegion[]): Promise<TileGrid> {
    const first = await this.client.getMapTiles({ x0: 0, y0: 0, height: this.bandRows });
    const parts = [first];
    for (let y0 = first.height; y0 < first.mapHeight; y0 += this.bandRows) {
      parts.push(await this.client.getMapTiles({ x0: 0, y0, height: this.bandRows }));
    }
    this.grid = TileGrid.fromMapResult(...parts);
    this.record(null, attributed);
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
