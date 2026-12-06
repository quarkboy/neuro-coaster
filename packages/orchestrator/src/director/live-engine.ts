import path from "node:path";
import type {
  CameraFocusParams,
  EngineActionCall,
  HudStateParams,
  TrackSegmentInfo,
} from "@neuro-coaster/protocol";
import type { IpcClient } from "../bridge/ipc-client.ts";
import { findCandidateSites } from "../solver/footprints.ts";
import {
  findPath,
  pathToActionCalls,
  type FootpathStyleConfig,
} from "../solver/pathfinder.ts";
import {
  FLAT_RIDE_SPECS,
  buildWalkedTd6,
  matchTd6ToInventedRide,
  placeFlatRideOrStall,
  placeTd6Design,
  planFlatRideOrStallAtSite,
  planTd6AtSite,
  resolveFootpathStyle,
} from "../solver/prebuilts.ts";
import { scanTd6Directory, type ParsedTd6 } from "../solver/td6.ts";
import { analyzePark } from "../world/analyzer.ts";
import { DIR_DELTAS, TileGrid } from "../world/tile-grid.ts";
import { computeStaffPatrolAssignments } from "../world/zones.ts";
import {
  formatDollars,
  type BuildMenuOption,
  type DirectorWorldView,
} from "./presenter.ts";
import type { BuildCategory } from "./schemas.ts";
import {
  summarizeEngineErrors,
  type ActionExecutionFeedback,
  type CrisisEvent,
  type DirectorEngine,
  type PlacementMenu,
  type SiteProposal,
} from "./state-machine.ts";

const RESEARCH_CATEGORY_BITS: Record<string, number> = {
  transport: 1 << 0,
  gentle: 1 << 1,
  coasters: 1 << 2,
  thrill: 1 << 3,
  water: 1 << 4,
  shops: 1 << 5,
  scenery: 1 << 6,
};

const AD_CAMPAIGN_TYPES: Record<string, number> = {
  free_entry: 0,
  half_price: 2,
  food_voucher: 3,
  park_ads: 4,
};

interface CachedCatalog {
  td6Designs: ParsedTd6[];
  segmentsByType: Map<number, TrackSegmentInfo>;
  pathStyle: FootpathStyleConfig;
}

export interface LiveDirectorEngineOptions {
  animateBuilds?: boolean;
  gridCacheMs?: number;
}

export class LiveDirectorEngine implements DirectorEngine {
  private readonly client: IpcClient;
  private readonly tracksDir: string;
  private readonly animateBuilds: boolean;
  private readonly gridCacheMs: number;
  private grid: TileGrid | null = null;
  private gridFetchedAt = 0;
  private gridDirty = true;
  private cached: CachedCatalog | null = null;
  private cachedPromise: Promise<CachedCatalog> | null = null;

  constructor(
    client: IpcClient,
    rct2DataPath: string,
    options: LiveDirectorEngineOptions = {},
  ) {
    this.client = client;
    this.tracksDir = path.join(rct2DataPath, "Tracks");
    this.animateBuilds = options.animateBuilds ?? false;
    this.gridCacheMs = options.gridCacheMs ?? 30_000;
  }

  private async getOrRefreshGrid(force = false): Promise<TileGrid> {
    const expired = Date.now() - this.gridFetchedAt > this.gridCacheMs;
    if (force || !this.grid || this.gridDirty || expired) {
      const mapTiles = await this.client.getMapTiles();
      this.grid = TileGrid.fromMapResult(mapTiles);
      this.gridFetchedAt = Date.now();
      this.gridDirty = false;
    }
    return this.grid;
  }

  private ensureStaticCache(): Promise<CachedCatalog> {
    if (this.cached) return Promise.resolve(this.cached);
    if (this.cachedPromise) return this.cachedPromise;
    this.cachedPromise = (async () => {
      const [segments, pathStyle] = await Promise.all([
        this.client.getTrackSegments(),
        resolveFootpathStyle(this.client),
      ]);
      const segmentsByType = new Map(segments.map((s) => [s.type, s]));
      const td6Designs = scanTd6Directory(this.tracksDir);
      this.cached = { td6Designs, segmentsByType, pathStyle };
      return this.cached;
    })().finally(() => {
      this.cachedPromise = null;
    });
    return this.cachedPromise;
  }

  async refreshWorld(): Promise<DirectorWorldView> {
    if (!this.cached) {
      void this.ensureStaticCache().catch(() => {});
    }
    const [snapshot, rides, guests, staff, research, grid] = await Promise.all([
      this.client.getSnapshot(),
      this.client.getRides(),
      this.client.getGuestsSummary(),
      this.client.getStaff(),
      this.client.getResearch(),
      this.getOrRefreshGrid(false),
    ]);
    const analysis = analyzePark(snapshot, rides, guests, grid);
    return { snapshot, rides, guests, staff, research, analysis };
  }

  async listBuildCatalog(
    category: BuildCategory,
    world: DirectorWorldView,
  ): Promise<BuildMenuOption[]> {
    const cache = await this.ensureStaticCache();
    const out: BuildMenuOption[] = [];
    let num = 1;

    if (category === "path_expansion") {
      return [{ number: 1, label: "Extend park footpath network" }];
    }

    if (category === "prebuilt_coaster") {
      const matchedList: Array<{ td6: ParsedTd6; matched: NonNullable<ReturnType<typeof matchTd6ToInventedRide>> }> = [];
      for (const td6 of cache.td6Designs) {
        const matched = matchTd6ToInventedRide(td6, world.research.inventedRides);
        if (matched) matchedList.push({ td6, matched });
      }
      matchedList.sort((a, b) => a.td6.trackElements.length - b.td6.trackElements.length);
      for (const { td6, matched } of matchedList.slice(0, 12)) {
        out.push({
          number: num++,
          label: `${td6.name} (${matched.name}, ${td6.spaceRequiredX}x${td6.spaceRequiredY}, E=${(td6.excitement / 100).toFixed(1)})`,
          rideItem: matched,
          td6Name: td6.name,
        });
      }
      return out;
    }

    const wantedCat =
      category === "gentle_ride"
        ? "gentle"
        : category === "thrill_ride"
          ? "thrill"
          : "shop";

    for (const item of world.research.inventedRides) {
      if (item.category !== wantedCat) continue;
      if (!FLAT_RIDE_SPECS[item.rideType]) continue;
      out.push({
        number: num++,
        label: item.name,
        rideItem: item,
      });
    }
    return out;
  }

  private clampCameraToPark(target: CameraFocusParams): CameraFocusParams {
    const bounds = this.grid?.getOwnedBounds();
    if (!bounds) return target;
    return {
      ...target,
      x: Math.max(bounds.minX * 32, Math.min(bounds.maxX * 32, target.x)),
      y: Math.max(bounds.minY * 32, Math.min(bounds.maxY * 32, target.y)),
    };
  }

  private async frameCandidateProposals(proposals: SiteProposal[]): Promise<void> {
    if (!this.animateBuilds || proposals.length === 0) return;
    const seen = new Set<string>();
    const allTiles: Array<{ x: number; y: number }> = [];
    for (const p of proposals) {
      for (const tile of p.cameraTarget.highlightTiles ?? []) {
        const k = `${tile.x},${tile.y}`;
        if (!seen.has(k)) {
          seen.add(k);
          allTiles.push(tile);
        }
      }
    }
    if (allTiles.length === 0) return;

    const first = proposals[0].cameraTarget;
    const nearby = proposals.filter(
      (p) =>
        Math.abs(p.cameraTarget.x - first.x) + Math.abs(p.cameraTarget.y - first.y) <=
        16 * 32,
    );
    const avgX = Math.round(
      nearby.reduce((sum, p) => sum + p.cameraTarget.x, 0) / nearby.length,
    );
    const avgY = Math.round(
      nearby.reduce((sum, p) => sum + p.cameraTarget.y, 0) / nearby.length,
    );
    await this.client.focusCamera(
      this.clampCameraToPark({
        x: avgX,
        y: avgY,
        z: first.z,
        highlightTiles: allTiles,
      }),
    );
  }

  async proposeSites(
    category: BuildCategory,
    option: BuildMenuOption | null,
    world: DirectorWorldView,
  ): Promise<{ itemName: string; proposals: SiteProposal[] }> {
    const cache = await this.ensureStaticCache();
    const grid = await this.getOrRefreshGrid(false);

    if (category === "path_expansion") {
      const proposals = await this.proposePathExpansions(grid, cache.pathStyle);
      await this.frameCandidateProposals(proposals);
      return { itemName: "Path Expansion", proposals };
    }

    if (!option?.rideItem) {
      return { itemName: "Unknown", proposals: [] };
    }

    if (category === "prebuilt_coaster" && option.td6Name) {
      const td6 = cache.td6Designs.find((d) => d.name === option.td6Name);
      if (!td6) return { itemName: option.label, proposals: [] };

      const rotatedCandidates: Array<{
        x: number;
        y: number;
        originZ: number;
        elevated: boolean;
        rotation: number;
        nearestPathDist: number;
        score: number;
        highlightTiles: Array<{ x: number; y: number }>;
        pathCalls: EngineActionCall[];
      }> = [];

      for (let rot = 0; rot < 4; rot++) {
        const walked = buildWalkedTd6(td6, 20, 20, 128, rot, cache.segmentsByType);
        if (!walked) continue;

        const candidates = findCandidateSites(grid, {
          width: 1,
          height: 1,
          tileMask: walked.occupiedMask,
          existingRides: world.rides,
          rideType: option.rideItem.rideType,
          heatCells: world.guests.heatCells,
          maxPathDistance: 16,
          limit: 8,
          minSpacing: 6,
          requireFlat: false,
        });

        for (const c of candidates) {
          const plan = planTd6AtSite(grid, td6, c, rot, cache.segmentsByType);
          if (!plan) continue;
          rotatedCandidates.push({
            x: c.x,
            y: c.y,
            originZ: plan.originZ,
            elevated: plan.originZ > plan.minOriginZ,
            rotation: rot,
            nearestPathDist: c.nearestPathDist,
            score: c.score - (plan.originZ > plan.minOriginZ ? 4 : 0),
            highlightTiles: [
              ...c.tiles.map((t) => ({ x: t.x * 32, y: t.y * 32 })),
              { x: plan.entTile.x * 32, y: plan.entTile.y * 32 },
              { x: plan.exitTile.x * 32, y: plan.exitTile.y * 32 },
            ],
            pathCalls: [
              ...pathToActionCalls(plan.exitPath, cache.pathStyle),
              ...pathToActionCalls(plan.queue, cache.pathStyle),
            ],
          });
        }
      }

      rotatedCandidates.sort((a, b) => b.score - a.score);
      const distinct: typeof rotatedCandidates = [];
      for (const c of rotatedCandidates) {
        const tooClose = distinct.some(
          (d) => Math.abs(d.x - c.x) + Math.abs(d.y - c.y) < 4 && d.rotation === c.rotation,
        );
        if (tooClose) continue;
        if (c.pathCalls.length > 0) {
          const qRes = await this.client.queryBatch(c.pathCalls);
          if (!qRes.results.every((r) => r.ok)) continue;
        }
        distinct.push(c);
        if (distinct.length >= 5) break;
      }

      const proposals: SiteProposal[] = distinct.map((c, idx) => ({
        choice: idx + 1,
        summary: `Near (${c.x},${c.y}) rot=${c.rotation}, ${c.nearestPathDist} tiles from path, Z=${c.originZ}${c.elevated ? " (elevated)" : ""}`,
        cost: 0,
        cameraTarget: {
          x: c.x * 32,
          y: c.y * 32,
          z: c.originZ,
          highlightTiles: c.highlightTiles,
        },
        payload: {
          td6Name: td6.name,
          rideItem: option.rideItem,
          site: { x: c.x, y: c.y, rotation: c.rotation },
        },
      }));
      await this.frameCandidateProposals(proposals);
      return { itemName: td6.name, proposals };
    }

    const spec = FLAT_RIDE_SPECS[option.rideItem.rideType];
    if (!spec) {
      return { itemName: option.rideItem.name, proposals: [] };
    }

    const flatCandidates = findCandidateSites(grid, {
      width: 1,
      height: 1,
      tileMask: spec.tileMask,
      existingRides: world.rides,
      rideType: option.rideItem.rideType,
      heatCells: world.guests.heatCells,
      maxPathDistance: spec.needsEntranceExit ? 12 : 6,
      limit: 16,
      minSpacing: spec.needsEntranceExit ? 4 : 2,
      requireFlat: true,
    });

    const validated: Array<{
      site: (typeof flatCandidates)[number];
      baseZ: number;
      elevated: boolean;
      highlightTiles: Array<{ x: number; y: number }>;
    }> = [];
    const seenSites = new Set<string>();

    const collectValidated = (list: typeof flatCandidates, isFlatPass: boolean): void => {
      for (const c of list) {
        if (validated.length >= 5) break;
        const k = `${c.x},${c.y}`;
        if (seenSites.has(k)) continue;
        seenSites.add(k);
        const plan = planFlatRideOrStallAtSite(grid, c, option.rideItem!);
        if (!plan) continue;
        const highlightTiles = c.tiles.map((t) => ({ x: t.x * 32, y: t.y * 32 }));
        if (plan.chosenPair) {
          highlightTiles.push(
            { x: plan.chosenPair.entrance.x * 32, y: plan.chosenPair.entrance.y * 32 },
            { x: plan.chosenPair.exit.x * 32, y: plan.chosenPair.exit.y * 32 },
          );
        }
        validated.push({
          site: c,
          baseZ: plan.baseZ,
          elevated: !isFlatPass || plan.baseZ > c.baseZ,
          highlightTiles,
        });
      }
    };

    collectValidated(flatCandidates, true);
    if (validated.length < 5) {
      const elevatedCandidates = findCandidateSites(grid, {
        width: 1,
        height: 1,
        tileMask: spec.tileMask,
        existingRides: world.rides,
        rideType: option.rideItem.rideType,
        heatCells: world.guests.heatCells,
        maxPathDistance: spec.needsEntranceExit ? 14 : 8,
        limit: 16,
        minSpacing: spec.needsEntranceExit ? 4 : 2,
        requireFlat: false,
        maxRelief: 48,
      });
      collectValidated(elevatedCandidates, false);
    }

    const proposals: SiteProposal[] = validated.map(({ site, baseZ, elevated, highlightTiles }, idx) => ({
      choice: idx + 1,
      summary: `Tile (${site.x},${site.y}), ${site.nearestPathDist} tiles from path${elevated ? ` (elevated Z=${baseZ})` : ""} (score=${Math.round(site.score)})`,
      cost: 0,
      cameraTarget: {
        x: site.x * 32,
        y: site.y * 32,
        z: baseZ,
        highlightTiles,
      },
      payload: {
        rideItem: option.rideItem,
        site: { x: site.x, y: site.y, baseZ },
      },
    }));
    await this.frameCandidateProposals(proposals);
    return { itemName: option.rideItem.name, proposals };
  }

  private async proposePathExpansions(
    grid: TileGrid,
    pathStyle: FootpathStyleConfig,
  ): Promise<SiteProposal[]> {
    const pathTiles = grid.getReachablePathTiles();
    const proposals: SiteProposal[] = [];
    const seen = new Set<string>();

    for (const pt of pathTiles) {
      for (const { dx, dy, dir } of DIR_DELTAS) {
        if (grid.hasWallBetween(pt.x, pt.y, dir)) continue;
        const nx = pt.x + dx;
        const ny = pt.y + dy;
        const key = `${nx},${ny}`;
        if (seen.has(key)) continue;
        if (!grid.isClearForBuilding(nx, ny, true) || grid.wouldCreateWidePath(nx, ny, pt.pathZ)) {
          continue;
        }
        seen.add(key);

        // Extend 3 tiles straight in the same direction if clear.
        const steps: Array<{
          x: number;
          y: number;
          baseZ: number;
          exitZ: number;
          slopeType: 0 | 1;
          slopeDirection: number;
          isQueue: boolean;
        }> = [];
        let prevX = pt.x;
        let prevY = pt.y;
        let cx = nx;
        let cy = ny;
        for (let len = 0; len < 3; len++) {
          if (grid.hasWallBetween(prevX, prevY, dir)) break;
          const tile = grid.get(cx, cy);
          if (!tile || !grid.isClearForBuilding(cx, cy, true) || tile.surfaceZ > pt.pathZ) {
            break;
          }
          if (grid.wouldCreateWidePath(cx, cy, pt.pathZ)) break;
          steps.push({
            x: cx,
            y: cy,
            baseZ: pt.pathZ,
            exitZ: pt.pathZ,
            slopeType: 0,
            slopeDirection: 0,
            isQueue: false,
          });
          prevX = cx;
          prevY = cy;
          cx += dx;
          cy += dy;
        }
        if (steps.length === 0) continue;

        const calls = pathToActionCalls(steps, pathStyle);
        const queryRes = await this.client.queryBatch(calls);
        if (queryRes.results.every((r) => r.ok)) {
          const totalCost = queryRes.results.reduce((acc, r) => acc + r.cost, 0);
          proposals.push({
            choice: proposals.length + 1,
            summary: `Extend ${steps.length} path tiles from (${pt.x},${pt.y}) toward (${cx},${cy}) (${formatDollars(totalCost)})`,
            cost: totalCost,
            cameraTarget: {
              x: nx * 32,
              y: ny * 32,
              z: pt.pathZ,
              highlightTiles: steps.map((s) => ({ x: s.x * 32, y: s.y * 32 })),
            },
            payload: { calls },
          });
          if (proposals.length >= 5) return proposals;
        }
      }
    }
    return proposals;
  }

  async commitSite(
    menu: PlacementMenu,
    proposal: SiteProposal,
    opts: { name?: string; priceTenths?: number },
  ): Promise<ActionExecutionFeedback> {
    const cache = await this.ensureStaticCache();
    const grid = await this.getOrRefreshGrid(true);

    if (this.animateBuilds) {
      await this.client.focusCamera(
        this.clampCameraToPark({ ...proposal.cameraTarget, highlightTiles: [] }),
      );
    }

    if (menu.category === "path_expansion") {
      const { calls } = proposal.payload as { calls: EngineActionCall[] };
      const stepDelayMs = this.animateBuilds ? 90 : 0;
      const res = await this.client.executeBatch(calls, true, stepDelayMs);
      this.gridDirty = true;
      if (res.completedCount === calls.length) {
        await this.rebalanceStaffPatrolZones();
        return { ok: true, message: `Extended park footpath (${calls.length} tiles).` };
      }
      return { ok: false, message: `Path expansion failed: ${summarizeEngineErrors(res.results)}` };
    }

    const rides = await this.client.getRides();
    const payload = proposal.payload as {
      td6Name?: string;
      rideItem: NonNullable<BuildMenuOption["rideItem"]>;
      site?: { x: number; y: number; rotation?: number; baseZ?: number };
    };

    if (menu.category === "prebuilt_coaster" && payload.td6Name) {
      const td6 = cache.td6Designs.find((d) => d.name === payload.td6Name);
      if (!td6) {
        return { ok: false, message: `Missing TD6 design "${payload.td6Name}".` };
      }
      const outcome = await placeTd6Design({
        client: this.client,
        grid,
        td6,
        rideItem: payload.rideItem,
        segmentsByType: cache.segmentsByType,
        existingRides: rides,
        pathStyle: cache.pathStyle,
        customName: opts.name,
        priceOverride: opts.priceTenths,
        preferredSite: payload.site,
        animateBuild: this.animateBuilds,
      });
      this.gridDirty = true;
      if (outcome.ok) {
        await this.rebalanceStaffPatrolZones();
        await this.client.focusCamera(
          this.clampCameraToPark({ ...proposal.cameraTarget, highlightTiles: [] }),
        );
        return {
          ok: true,
          message: `Built and opened coaster "${outcome.name}" (#${outcome.rideId}) for ${formatDollars(outcome.cost)} (already open).`,
        };
      }
      return { ok: false, message: outcome.error ?? "Failed to place coaster." };
    }

    const outcome = await placeFlatRideOrStall({
      client: this.client,
      grid,
      item: payload.rideItem,
      existingRides: rides,
      pathStyle: cache.pathStyle,
      customName: opts.name,
      priceOverride: opts.priceTenths,
      preferredSite: payload.site
        ? { x: payload.site.x, y: payload.site.y, baseZ: payload.site.baseZ }
        : undefined,
      animateBuild: this.animateBuilds,
    });
    this.gridDirty = true;
    if (outcome.ok) {
      await this.rebalanceStaffPatrolZones();
      await this.client.focusCamera(
        this.clampCameraToPark({ ...proposal.cameraTarget, highlightTiles: [] }),
      );
      return {
        ok: true,
        message: `Built and opened "${outcome.name}" (#${outcome.rideId}) for ${formatDollars(outcome.cost)} (already open).`,
      };
    }
    return { ok: false, message: outcome.error ?? "Failed to place attraction." };
  }

  async updateRide(opts: {
    rideId: number;
    status?: "open" | "close" | "test";
    priceTenths?: number;
    name?: string;
  }): Promise<ActionExecutionFeedback> {
    const calls: EngineActionCall[] = [];
    if (opts.name) {
      calls.push({ action: "ridesetname", args: { ride: opts.rideId, name: opts.name } });
    }
    if (opts.priceTenths !== undefined) {
      calls.push({
        action: "ridesetprice",
        args: { ride: opts.rideId, price: opts.priceTenths, isPrimaryPrice: true },
      });
    }
    if (opts.status) {
      const code = opts.status === "open" ? 1 : opts.status === "test" ? 2 : 0;
      calls.push({ action: "ridesetstatus", args: { ride: opts.rideId, status: code } });
    }
    if (calls.length === 0) {
      return { ok: false, message: "No ride changes specified." };
    }
    const res = await this.client.executeBatch(calls, false);
    const anyOk = res.results.some((r) => r.ok);
    if (!anyOk) {
      return { ok: false, message: `Ride #${opts.rideId} update failed: ${summarizeEngineErrors(res.results)}` };
    }
    return { ok: true, message: `Updated ride #${opts.rideId}.` };
  }

  async demolishRide(rideId: number): Promise<ActionExecutionFeedback> {
    const res = await this.client.executeBatch([
      { action: "ridedemolish", args: { ride: rideId, modifyType: 0 } },
    ]);
    if (res.results[0]?.ok) {
      this.gridDirty = true;
      return { ok: true, message: `Demolished ride #${rideId}.` };
    }
    return { ok: false, message: `Failed to demolish ride #${rideId}: ${summarizeEngineErrors(res.results)}` };
  }

  private async rebalanceStaffPatrolZones(): Promise<void> {
    try {
      const [grid, rides, staff] = await Promise.all([
        this.getOrRefreshGrid(true),
        this.client.getRides(),
        this.client.getStaff(),
      ]);
      const assignments = computeStaffPatrolAssignments(grid, rides, staff);
      if (assignments.length === 0) return;

      const calls: EngineActionCall[] = [];
      for (const a of assignments) {
        if (a.staffType === "handyman") {
          // Ensure sweeping, watering, bin emptying ONLY — disable mowing (bit 3) so handymen stay on paths.
          calls.push({
            action: "staffsetorders",
            args: { id: a.staffId, staffOrders: 7 },
          });
        }
        calls.push({
          action: "staffsetpatrolarea",
          args: { id: a.staffId, x1: 32, y1: 32, x2: 32, y2: 32, mode: 2 },
        });
        for (const box of a.boxes) {
          calls.push({
            action: "staffsetpatrolarea",
            args: { id: a.staffId, x1: box.x1, y1: box.y1, x2: box.x2, y2: box.y2, mode: 0 },
          });
        }
      }
      await this.client.executeBatch(calls, false);
    } catch {
      // Best-effort patrol update.
    }
  }

  async manageStaff(opts: {
    action: "hire_handyman" | "hire_mechanic" | "hire_security" | "hire_entertainer" | "fire";
    staffId?: number;
  }): Promise<ActionExecutionFeedback> {
    if (opts.action === "fire") {
      const res = await this.client.executeBatch([
        { action: "stafffire", args: { id: opts.staffId ?? 0 } },
      ]);
      if (res.results[0]?.ok) {
        await this.rebalanceStaffPatrolZones();
        return { ok: true, message: `Fired staff #${opts.staffId}.` };
      }
      return { ok: false, message: `Could not fire staff #${opts.staffId}: ${summarizeEngineErrors(res.results)}` };
    }

    const staffTypeMap = {
      hire_handyman: { type: 0, orders: 7, label: "Handyman" },
      hire_mechanic: { type: 1, orders: 3, label: "Mechanic" },
      hire_security: { type: 2, orders: 0, label: "Security Guard" },
      hire_entertainer: { type: 3, orders: 0, label: "Entertainer" },
    } as const;
    const spec = staffTypeMap[opts.action];

    let costumeIndex = 0;
    if (spec.type === 3) {
      const candidates = [3, 4, 5, 6, 7, 8];
      const qRes = await this.client.queryBatch(
        candidates.map((c) => ({
          action: "staffhire",
          args: { autoPosition: true, staffType: 3, costumeIndex: c, staffOrders: 0 },
        })),
      );
      const validIdx = qRes.results.findIndex((r) => r.ok);
      if (validIdx === -1) {
        return { ok: false, message: "No entertainer costumes available in this park." };
      }
      costumeIndex = candidates[validIdx];
    }

    const res = await this.client.executeBatch([
      {
        action: "staffhire",
        args: {
          autoPosition: true,
          staffType: spec.type,
          costumeIndex,
          staffOrders: spec.orders,
        },
      },
    ]);
    if (!res.results[0]?.ok) {
      return { ok: false, message: `Could not hire ${spec.label}: ${summarizeEngineErrors(res.results)}` };
    }
    if (opts.action === "hire_handyman" || opts.action === "hire_mechanic") {
      await this.rebalanceStaffPatrolZones();
      return {
        ok: true,
        message: `Hired a new ${spec.label} and assigned park patrol zones.`,
      };
    }
    return { ok: true, message: `Hired a new ${spec.label}.` };
  }

  async manageFinances(opts: {
    loanDeltaTenths?: number;
    parkEntryFeeTenths?: number;
    researchFocus?: string;
    adCampaign?: string;
  }): Promise<ActionExecutionFeedback> {
    const snap = await this.client.getSnapshot();
    const calls: EngineActionCall[] = [];

    if (opts.loanDeltaTenths !== undefined) {
      const targetLoan = Math.max(
        0,
        Math.min(snap.maxBankLoan, snap.bankLoan + opts.loanDeltaTenths),
      );
      calls.push({ action: "parksetloan", args: { value: targetLoan } });
    }
    if (opts.parkEntryFeeTenths !== undefined) {
      calls.push({
        action: "parksetentrancefee",
        args: { value: Math.max(0, opts.parkEntryFeeTenths) },
      });
    }
    if (opts.researchFocus && RESEARCH_CATEGORY_BITS[opts.researchFocus]) {
      calls.push({
        action: "parksetresearchfunding",
        args: {
          priorities: RESEARCH_CATEGORY_BITS[opts.researchFocus],
          fundingAmount: 2,
        },
      });
    }
    if (opts.adCampaign && AD_CAMPAIGN_TYPES[opts.adCampaign] !== undefined) {
      calls.push({
        action: "parkmarketing",
        args: {
          type: AD_CAMPAIGN_TYPES[opts.adCampaign],
          item: 0,
          duration: 2,
        },
      });
    }

    if (calls.length === 0) {
      return { ok: false, message: "No financial changes provided." };
    }
    const res = await this.client.executeBatch(calls, false);
    const anyOk = res.results.some((r) => r.ok);
    return anyOk
      ? { ok: true, message: "Updated park finances/campaigns." }
      : { ok: false, message: `Finance update failed: ${summarizeEngineErrors(res.results)}` };
  }

  async focusCamera(opts: {
    targetType: "ride" | "zone" | "guest" | "entrance";
    targetId?: number;
    world: DirectorWorldView;
  }): Promise<ActionExecutionFeedback> {
    const { targetType, targetId, world } = opts;
    let target: CameraFocusParams | null = null;
    let label = "park center";

    if (targetType === "ride") {
      const ride = world.rides.find((r) => r.id === targetId) ?? world.rides[0];
      const st = ride?.stations[0];
      if (ride && st) {
        target = { x: st.x, y: st.y, z: st.z };
        label = `ride "${ride.name}"`;
      }
    } else if (targetType === "zone") {
      const zone = world.analysis.zones.find((z) => z.id === targetId) ?? world.analysis.zones[0];
      if (zone) {
        target = { x: zone.centerX * 32, y: zone.centerY * 32 };
        label = `zone ${zone.name}`;
      }
    } else if (targetType === "guest") {
      const activeBounds = this.grid?.getActiveParkBounds();
      const inParkGuests = world.guests.sampleGuests.filter((g) => {
        if (g.x < 0 || g.y < 0) return false;
        const tx = Math.floor(g.x / 32);
        const ty = Math.floor(g.y / 32);
        if (this.grid) {
          const tile = this.grid.get(tx, ty);
          if (!tile || !tile.owned) return false;
        }
        if (activeBounds) {
          if (
            tx < activeBounds.minX ||
            tx > activeBounds.maxX ||
            ty < activeBounds.minY ||
            ty > activeBounds.maxY
          ) {
            return false;
          }
        }
        return true;
      });
      const guest =
        inParkGuests.find((g) => g.id === targetId) ?? inParkGuests[0];
      if (guest) {
        target = { x: guest.x, y: guest.y, z: guest.z };
        label = `guest "${guest.name}"`;
      } else {
        const fallbackRide = world.rides.find((r) => r.status === "open" && r.stations[0]);
        if (fallbackRide?.stations[0]) {
          target = {
            x: fallbackRide.stations[0].x,
            y: fallbackRide.stations[0].y,
            z: fallbackRide.stations[0].z,
          };
          label = `ride "${fallbackRide.name}"`;
        }
      }
    } else if (targetType === "entrance") {
      const ent = this.grid?.getParkEntranceTile();
      if (ent) {
        target = { x: ent.x * 32, y: ent.y * 32, z: ent.surfaceZ };
        label = "park entrance";
      }
    }

    if (!target) {
      const zone = world.analysis.zones[0];
      if (zone) {
        target = { x: zone.centerX * 32, y: zone.centerY * 32 };
        label = `zone ${zone.name}`;
      } else {
        const active = this.grid?.getActiveParkBounds() ?? this.grid?.getOwnedBounds();
        target = active
          ? {
              x: Math.floor(((active.minX + active.maxX) * 32) / 2),
              y: Math.floor(((active.minY + active.maxY) * 32) / 2),
            }
          : {
              x: Math.floor((world.snapshot.mapSize.x * 32) / 2),
              y: Math.floor((world.snapshot.mapSize.y * 32) / 2),
            };
        label = "park center";
      }
    }

    await this.client.focusCamera(this.clampCameraToPark(target));
    return { ok: true, message: `Focused camera on ${label}.` };
  }

  async previewCoordinates(target: CameraFocusParams): Promise<void> {
    await this.client.focusCamera(this.clampCameraToPark(target));
  }

  async guestAction(opts: {
    guestId: number;
    action: "rename" | "drop_in_water";
    name?: string;
    world: DirectorWorldView;
  }): Promise<ActionExecutionFeedback> {
    if (opts.action === "rename") {
      const res = await this.client.executeBatch([
        { action: "guestsetname", args: { peep: opts.guestId, name: opts.name ?? "VIP" } },
      ]);
      return res.results[0]?.ok
        ? { ok: true, message: `Renamed guest #${opts.guestId} to "${opts.name}".` }
        : { ok: false, message: `Failed to rename guest #${opts.guestId}: ${summarizeEngineErrors(res.results)}` };
    }

    // drop_in_water: find a water tile on the map, pick up & drop.
    const grid = this.grid ?? TileGrid.fromMapResult(await this.client.getMapTiles());
    const guest = opts.world.guests.sampleGuests.find((g) => g.id === opts.guestId);
    if (!guest) {
      return { ok: false, message: `Guest #${opts.guestId} not found in recent sample.` };
    }
    let waterTile: { x: number; y: number; z: number } | null = null;
    for (let y = 0; y < grid.height && !waterTile; y++) {
      for (let x = 0; x < grid.width; x++) {
        const t = grid.get(x, y);
        if (t && t.waterHeight > t.surfaceZ) {
          waterTile = { x: x * 32 + 16, y: y * 32 + 16, z: t.waterHeight };
          break;
        }
      }
    }
    if (!waterTile) {
      return { ok: false, message: "No water tiles found in this park." };
    }
    const res = await this.client.executeBatch([
      { action: "peeppickup", args: { type: 0, id: guest.id, x: guest.x, y: 0, z: 0, playerId: 0 } },
      { action: "peeppickup", args: { type: 2, id: guest.id, x: waterTile.x, y: waterTile.y, z: waterTile.z, playerId: 0 } },
    ]);
    return res.completedCount === 2
      ? { ok: true, message: `Dropped "${guest.name}" into the water!` }
      : { ok: false, message: `Guest drop failed: ${summarizeEngineErrors(res.results)}` };
  }

  async resolveCrisis(
    crisis: CrisisEvent,
    choice: number,
    world: DirectorWorldView,
  ): Promise<ActionExecutionFeedback> {
    if (crisis.kind === "rain" && choice === 1) {
      const kiosks = world.rides.filter((r) => r.type === 35);
      if (kiosks.length === 0) {
        return { ok: true, message: "No Information Kiosks built to adjust umbrella prices." };
      }
      const res = await this.client.executeBatch(
        kiosks.map((k) => ({
          action: "ridesetprice",
          args: { ride: k.id, price: 200, isPrimaryPrice: false },
        })),
        false,
      );
      return res.completedCount > 0
        ? { ok: true, message: `Raised umbrella prices to $20 at ${res.completedCount} kiosk(s).` }
        : { ok: false, message: "Failed to raise umbrella prices." };
    }

    if (crisis.kind === "ride_breakdown") {
      if (choice === 1) {
        return this.manageStaff({ action: "hire_mechanic" });
      }
      if (choice === 2 && crisis.rideId !== undefined) {
        return this.updateRide({ rideId: crisis.rideId, status: "close" });
      }
    }

    if (crisis.kind === "low_rating" && choice === 1) {
      return this.manageStaff({ action: "hire_handyman" });
    }

    if (crisis.kind === "low_cash" && choice === 1) {
      return this.manageFinances({ loanDeltaTenths: 20_000 });
    }

    return { ok: true, message: `Event #${crisis.eventId} acknowledged.` };
  }

  async setGameSpeed(speed: 1 | 2 | 3 | 4): Promise<ActionExecutionFeedback> {
    const res = await this.client.executeBatch([
      { action: "gamesetspeed", args: { speed } },
    ]);
    return res.results[0]?.ok
      ? { ok: true, message: `Game speed set to ${speed}.` }
      : { ok: false, message: `Failed to set game speed: ${summarizeEngineErrors(res.results)}` };
  }

  async setPaused(paused: boolean): Promise<ActionExecutionFeedback> {
    const snap = await this.client.getSnapshot();
    if (snap.paused === paused) {
      return { ok: true, message: `Game already ${paused ? "paused" : "running"}.` };
    }
    const res = await this.client.executeBatch([
      { action: "pausetoggle", args: {} },
    ]);
    return res.results[0]?.ok
      ? { ok: true, message: paused ? "Game paused." : "Game unpaused." }
      : { ok: false, message: `Failed to toggle pause: ${summarizeEngineErrors(res.results)}` };
  }

  async setParkOpen(open: boolean): Promise<ActionExecutionFeedback> {
    const res = await this.client.executeBatch([
      { action: "parksetparameter", args: { parameter: open ? 1 : 0, value: 0 } },
    ]);
    return res.results[0]?.ok
      ? { ok: true, message: open ? "Park opened." : "Park closed." }
      : { ok: false, message: `Failed to ${open ? "open" : "close"} park: ${summarizeEngineErrors(res.results)}` };
  }

  async updateHud(params: HudStateParams): Promise<void> {
    await this.client.updateHud(params);
  }
}
