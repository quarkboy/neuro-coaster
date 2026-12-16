import { LiveDirectorEngine } from "../packages/orchestrator/src/director/live-engine.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { DIR_DELTAS, LAND_STEP_Z, type PathLayer, type InventedRideInfo } from "@neuro-coaster/protocol";
import { resolveFootpathStyle } from "../packages/orchestrator/src/director/live/footpath-style.ts";
import { IpcClient } from "../packages/orchestrator/src/bridge/ipc-client.ts";
import { OpenRct2Launcher } from "../packages/orchestrator/src/bridge/launcher.ts";
import { loadConfig } from "../packages/orchestrator/src/config.ts";
import { executeBuildPlan, type BuildResult } from "../packages/orchestrator/src/director/build-executor.ts";
import { withRideOptions, type BuildPlan } from "../packages/orchestrator/src/solver/build-plan.ts";
import { FLAT_RIDE_SPECS, planFlatRideSites } from "../packages/orchestrator/src/solver/flat-rides.ts";
import { matchTd6ToInventedRide, planTd6Sites } from "../packages/orchestrator/src/solver/td6-placement.ts";
import { scanTd6Directory, type ParsedTd6 } from "../packages/orchestrator/src/solver/td6.ts";
import { HeadlessStage, type Stage } from "../packages/orchestrator/src/stage/stage.ts";
import { analyzePark } from "../packages/orchestrator/src/world/analyzer.ts";
import { TileGrid } from "../packages/orchestrator/src/world/tile-grid.ts";
import { WorldModel } from "../packages/orchestrator/src/world/world-model.ts";
import { computeStaffPatrolAssignments } from "../packages/orchestrator/src/world/zones.ts";

/** Sites best-first, each as a ready-to-run plan carrying the custom name. */
function* named(sites: Iterable<{ plan: BuildPlan }>, name: string): Generator<BuildPlan> {
  for (const { plan } of sites) {
    yield withRideOptions(plan, { name });
  }
}

/** Tries plans in order until one builds; a lack of cash would fail them all. */
async function buildFirstViable(client: IpcClient, plans: Iterable<BuildPlan>, stage: Stage): Promise<BuildResult> {
  let last: BuildResult | null = null;
  for (const plan of plans) {
    last = await executeBuildPlan(client, plan, stage);
    if (last.ok || last.failure === "cash") return last;
  }
  return last ?? { ok: false, cost: 0, queueTiles: 0, exitTiles: 0, error: "No buildable site found." };
}

test("headless Crazy Castle integration places stall, flat ride, and TD6 coaster with connected paths", async () => {
  const config = loadConfig();
  const testUserDir = path.join(config.rootDir, "run/test-placement-user");
  const ipcPort = 19854;
  const hostPort = 11900;

  const launcher = new OpenRct2Launcher(config);
  const client = new IpcClient({ host: "127.0.0.1", port: ipcPort, requestTimeoutMs: 15_000 });

  try {
    launcher.start({
      headless: true,
      userDataPath: testUserDir,
      ipcPort,
      hostPort,
    });
    await client.connect();

    // The map cache under test: kept current from the plugin's dirty events, never force-reloaded here.
    const world = new WorldModel(client);
    world.attach();
    const stage = new HeadlessStage();

    // Ensure plenty of cash for placing a stall, flat ride, coasters, and staff in the test.
    let snap = await client.getSnapshot();
    if (snap.cash < 220000) {
      await client.executeBatch([
        { action: "parksetloan", args: { value: Math.min(snap.maxBankLoan, snap.bankLoan + 220000) } },
        { action: "parksetparameter", args: { parameter: 1, value: 0 } },
      ]);
      snap = await client.getSnapshot();
    }

    const [research, segments, pathStyle, guests] = await Promise.all([
      client.getResearch(),
      client.getTrackSegments(),
      resolveFootpathStyle(client),
      client.getGuestsSummary(),
    ]);
    const segmentsByType = new Map(segments.map((s) => [s.type, s]));

    // Capture pre-existing reachable park-entrance paths & entrances before building anything.
    const initialGrid = TileGrid.fromMapResult(await client.getMapTiles());
    const reachableBaseline = initialGrid.getReachablePathTiles();
    assert.equal(reachableBaseline.length > 0, true, "Expected reachable paths connected to Crazy Castle entrance");
    const baselineRegularPaths = new Set(reachableBaseline.map((p) => `${p.x},${p.y}`));
    const baselineEntrances = new Set<string>();
    for (let y = 0; y < initialGrid.height; y++) {
      for (let x = 0; x < initialGrid.width; x++) {
        if (initialGrid.get(x, y)?.hasEntrance) baselineEntrances.add(`${x},${y}`);
      }
    }

    const placeFlat = async (item: InventedRideInfo, name: string): Promise<BuildResult> => {
      const [grid, existingRides] = await Promise.all([world.getGrid(), client.getRides()]);
      return buildFirstViable(client, named(planFlatRideSites(grid, item, pathStyle, { existingRides }), name), stage);
    };
    const placeTd6 = async (td6: ParsedTd6, rideItem: InventedRideInfo, name: string): Promise<BuildResult> => {
      const [grid, existingRides] = await Promise.all([world.getGrid(), client.getRides()]);
      const sites = planTd6Sites(grid, td6, rideItem, segmentsByType, pathStyle, { existingRides });
      return buildFirstViable(client, named(sites, name), stage);
    };

    // 1. Place a 1x1 stall (food/drink/shop/toilets).
    const analysis = analyzePark(snap, await client.getRides(), guests, await world.getGrid());
    assert.equal(analysis.zones.length > 0, true);

    const stallItem = research.inventedRides.find(
      (r) => FLAT_RIDE_SPECS[r.rideType]?.needsEntranceExit === false,
    );
    assert.ok(stallItem, "Expected an invented stall in Crazy Castle");

    const stallOutcome = await placeFlat(stallItem, "Neuro Burger");
    assert.equal(stallOutcome.ok, true, `Stall failed: ${stallOutcome.error}`);

    // 2. Place a flat ride (needs entrance, exit, queue, exit path).
    const flatItem = research.inventedRides.find(
      (r) => FLAT_RIDE_SPECS[r.rideType]?.needsEntranceExit === true,
    );
    assert.ok(flatItem, "Expected an invented flat ride in Crazy Castle");

    const flatOutcome = await placeFlat(flatItem, "Neuro Spin");
    assert.equal(flatOutcome.ok, true, `Flat ride failed: ${flatOutcome.error}`);
    assert.equal(flatOutcome.queueTiles > 0, true);
    assert.equal(flatOutcome.exitTiles > 0, true);

    // 2b. Place a thrill ride (preferring Swinging Ship / Pirate Ship, rideType 26) to check fences near open areas.
    const thrillItem =
      research.inventedRides.find((r) => r.rideType === 26 && FLAT_RIDE_SPECS[r.rideType]) ??
      research.inventedRides.find((r) => r.category === "thrill" && FLAT_RIDE_SPECS[r.rideType]?.needsEntranceExit === true);
    let thrillOutcome: BuildResult | null = null;
    if (thrillItem) {
      thrillOutcome = await placeFlat(thrillItem, `Neuro ${thrillItem.name}`);
      assert.equal(thrillOutcome.ok, true, `Thrill ride failed: ${thrillOutcome.error}`);
      assert.equal(thrillOutcome.queueTiles > 0, true);
      assert.equal(thrillOutcome.exitTiles > 0, true);
    }

    // 3. Place a matching .td6 prebuilt coaster from Tracks/ (specifically testing Jungle Racers bridge-over-track).
    const allTd6 = scanTd6Directory(path.join(config.rct2DataPath, "Tracks"));
    const candidateTd6 = allTd6
      .map((td6) => ({ td6, rideItem: matchTd6ToInventedRide(td6, research.inventedRides) }))
      .filter((x): x is { td6: NonNullable<typeof x.td6>; rideItem: NonNullable<typeof x.rideItem> } => Boolean(x.rideItem))
      .sort((a, b) => {
        const aJungle = a.td6.name.toLowerCase() === "jungle racers" ? -2 : 0;
        const bJungle = b.td6.name.toLowerCase() === "jungle racers" ? -2 : 0;
        if (aJungle !== bJungle) return aJungle - bJungle;
        return a.td6.trackElements.length - b.td6.trackElements.length;
      });

    assert.equal(candidateTd6.length > 0, true, "Expected matching TD6 coaster for Crazy Castle");

    let coasterOutcome: BuildResult | null = null;
    for (const { td6, rideItem } of candidateTd6.slice(0, 8)) {
      const res = await placeTd6(td6, rideItem, `Neuro ${td6.name}`);
      if (res.ok) {
        coasterOutcome = res;
        break;
      }
    }
    assert.ok(coasterOutcome?.ok, "Expected Jungle Racers / TD6 prebuilt to place cleanly");
    assert.equal(coasterOutcome.name, "Neuro Jungle Racers", "Expected Jungle Racers specifically to place cleanly via 3D bridge clearance");
    assert.equal(coasterOutcome.queueTiles > 0, true);
    assert.equal(coasterOutcome.exitTiles > 0, true);

    // 3b. Place Monorail Cycles ("Aerial Cycles", rideType 72) which exercises multi-tile curves in different directions.
    const monorailEntry =
      candidateTd6.find((x) => /aerial cycles/i.test(x.td6.name)) ??
      candidateTd6.find((x) => x.rideItem.rideType === 72);
    assert.ok(monorailEntry, "Expected Aerial Cycles / Monorail Cycles TD6 candidate in Crazy Castle");
    const monorailOutcome = await placeTd6(monorailEntry.td6, monorailEntry.rideItem, `Neuro ${monorailEntry.td6.name}`);
    assert.equal(monorailOutcome.ok, true, `Monorail Cycles failed: ${monorailOutcome.error}`);
    assert.equal(monorailOutcome.queueTiles > 0, true);
    assert.equal(monorailOutcome.exitTiles > 0, true);

    // 3c. Place Mine Mania + Ghost Train.
    const mineManiaEntry = candidateTd6.find((x) => /^mine mania$/i.test(x.td6.name));
    assert.ok(mineManiaEntry, "Expected Mine Mania TD6 candidate in Crazy Castle");
    const mineManiaOutcome = await placeTd6(mineManiaEntry.td6, mineManiaEntry.rideItem, "Neuro Mine Mania");
    assert.equal(mineManiaOutcome.ok, true, `Mine Mania failed: ${mineManiaOutcome.error}`);
    assert.equal(mineManiaOutcome.queueTiles > 0, true);
    assert.equal(mineManiaOutcome.exitTiles > 0, true);

    // Verify all placed attractions in live game state.
    const finalRides = await client.getRides();
    const placedStall = finalRides.find((r) => r.id === stallOutcome.rideId);
    const placedFlat = finalRides.find((r) => r.id === flatOutcome.rideId);
    const placedCoaster = finalRides.find((r) => r.id === coasterOutcome!.rideId);
    const placedMonorail = finalRides.find((r) => r.id === monorailOutcome.rideId);
    const placedMineMania = finalRides.find((r) => r.id === mineManiaOutcome.rideId);

    assert.equal(placedStall?.status, "open");
    assert.equal(placedFlat?.status, "open");
    assert.equal(placedFlat?.stations[0]?.hasEntrance, true);
    assert.equal(placedFlat?.stations[0]?.hasExit, true);
    assert.equal(placedCoaster?.status, "open");
    assert.equal(placedCoaster?.stations[0]?.hasEntrance, true);
    assert.equal(placedCoaster?.stations[0]?.hasExit, true);
    assert.equal(placedMonorail?.status, "open");
    assert.equal(placedMonorail?.stations[0]?.hasEntrance, true);
    assert.equal(placedMonorail?.stations[0]?.hasExit, true);
    assert.equal(placedMineMania?.status, "open");
    assert.equal(placedMineMania?.stations[0]?.hasEntrance, true);
    assert.equal(placedMineMania?.stations[0]?.hasExit, true);
    if (thrillOutcome?.rideId !== undefined) {
      const placedThrill = finalRides.find((r) => r.id === thrillOutcome.rideId);
      assert.equal(placedThrill?.status, "open");
      assert.equal(placedThrill?.stations[0]?.hasEntrance, true);
      assert.equal(placedThrill?.stations[0]?.hasExit, true);
    }

    // 4. Ground-truth OpenRCT2 pathEdges BFS connectivity verification (no walls blocking, must reach park entrance).
    const postGrid = TileGrid.fromMapResult(await client.getMapTiles());

    // The incrementally maintained cache must equal a from-scratch read of the whole map,
    // i.e. every tile our builds (and their rollbacks) touched was reported dirty.
    const cachedGrid = await world.getGrid();
    let staleTiles = 0;
    for (let y = 0; y < postGrid.height; y++) {
      for (let x = 0; x < postGrid.width; x++) {
        try {
          assert.deepEqual(cachedGrid.get(x, y), postGrid.get(x, y));
        } catch {
          if (staleTiles++ === 0) {
            console.error("first stale tile", JSON.stringify(cachedGrid.get(x, y)), JSON.stringify(postGrid.get(x, y)));
          }
        }
      }
    }
    assert.equal(staleTiles, 0, `${staleTiles} tiles in the WorldModel cache differ from the live map`);
    const popcount4 = (mask: number): number => {
      let c = 0;
      for (let d = 0; d < 4; d++) if (mask & (1 << d)) c++;
      return c;
    };

    // Follow reciprocal edges on the same deck. A 2D lookup can jump
    // from a queue bridge to the path underneath it, or lose the queue.
    type Deck = PathLayer & { x: number; y: number };
    function decks(grid: TileGrid, x: number, y: number): Deck[] {
      const t = grid.get(x, y);
      return t?.hasPath ? [t, ...(t.upperPaths ?? []).map(layer => ({ ...layer, x, y }))] : [];
    }
    const edgeZ = (p: Deck, dir: number) => p.pathZ + (p.pathSlopeDir === dir ? LAND_STEP_Z : 0);
    const reachesBaseline = (start: Deck): boolean => {
      const visited = new Set<string>();
      const queue = [start];
      for (const cur of queue) {
        const key = `${cur.x},${cur.y},${cur.pathZ}`;
        if (visited.has(key)) continue;
        visited.add(key);
        if (!cur.pathIsQueue && baselineRegularPaths.has(`${cur.x},${cur.y}`) &&
            initialGrid.get(cur.x, cur.y)?.pathZ === cur.pathZ) return true;
        for (const { dx, dy, dir } of DIR_DELTAS) {
          if (!(cur.pathEdges & (1 << dir))) continue;
          const back = (dir + 2) & 3;
          for (const nb of decks(postGrid, cur.x + dx, cur.y + dy)) {
            if (!cur.pathIsQueue && nb.pathIsQueue) continue;
            if ((nb.pathEdges & (1 << back)) && edgeZ(cur, dir) === edgeZ(nb, back)) queue.push(nb);
          }
        }
      }
      return false;
    };

    // Every newly placed sloped footpath tile must only connect along its slope axis (never perpendicularly).
    const newlyPlacedQueues = [];
    const newEntrances: Array<{ x: number; y: number }> = [];
    for (let y = 0; y < postGrid.height; y++) {
      for (let x = 0; x < postGrid.width; x++) {
        const after = postGrid.get(x, y);
        if (!after) continue;
        if (after.hasEntrance && !baselineEntrances.has(`${x},${y}`)) {
          newEntrances.push({ x, y });
        }
        for (const deck of decks(postGrid, x, y)) {
          if (decks(initialGrid, x, y).some(p => p.pathZ === deck.pathZ)) continue;
          if (deck.pathSlopeDir !== null) {
            const hiDir = deck.pathSlopeDir;
            const loDir = (hiDir + 2) & 3;
            const perpMask = (1 << ((hiDir + 1) & 3)) | (1 << ((hiDir + 3) & 3));
            assert.equal(
              deck.pathEdges & perpMask,
              0,
              `Sloped path at (${x},${y}) has illegal perpendicular pathEdges=${deck.pathEdges}`,
            );
            assert.equal(
              (deck.pathEdges & (1 << hiDir)) !== 0 && (deck.pathEdges & (1 << loDir)) !== 0,
              true,
              `Sloped path at (${x},${y}) disconnected on slope ends (pathEdges=${deck.pathEdges}, slopeDir=${hiDir})`,
            );
          }
          if (deck.pathIsQueue) {
            newlyPlacedQueues.push(deck);
          }
        }
      }
    }

    const expectedQueues = flatOutcome.queueTiles + (thrillOutcome?.queueTiles ?? 0) +
      coasterOutcome.queueTiles + monorailOutcome.queueTiles + mineManiaOutcome.queueTiles;
    assert.equal(newlyPlacedQueues.length, expectedQueues, "Every planned queue tile exists, including upper decks");
    assert.ok(newlyPlacedQueues.some(p => postGrid.get(p.x, p.y)!.pathZ < p.pathZ),
      "Expected a queue bridge over another path");
    assert.ok(newlyPlacedQueues.some(p => postGrid.spansAt(p.x, p.y).some(s =>
      s.kind === "track" && s.clearanceZ <= p.pathZ)), "Expected a queue bridge over track");

    // Every new queue tile must have exact degree 2 in OpenRCT2's pathEdges bitmask.
    for (const qTile of newlyPlacedQueues) {
      assert.equal(
        popcount4(qTile.pathEdges),
        2,
        `Queue tile (${qTile.x},${qTile.y}) broken pathEdges=${qTile.pathEdges}`,
      );
    }

    // Verify all newly placed ride entrance/exit huts connect via real unobstructed pathEdges to park-entrance paths.
    const expectedHutRides = 4 + (thrillOutcome ? 1 : 0);
    assert.equal(
      newEntrances.length,
      expectedHutRides * 2,
      `Expected ${expectedHutRides * 2} new ride entrance/exit huts, got ${newEntrances.length}`,
    );
    let connectedViaQueue = 0;
    let connectedViaRegular = 0;
    for (const hut of newEntrances) {
      let hutConnected = false;
      const hutZ = postGrid.get(hut.x, hut.y)?.spans?.find(s => s.kind === "entrance")?.baseZ;
      for (const { dx, dy, dir } of DIR_DELTAS) {
        const back = (dir + 2) & 3;
        const nb = decks(postGrid, hut.x + dx, hut.y + dy).find(p =>
          (p.pathEdges & (1 << back)) && edgeZ(p, back) === hutZ);
        if (!nb || !reachesBaseline(nb)) continue;
        hutConnected = true;
        if (nb.pathIsQueue) connectedViaQueue++;
        else connectedViaRegular++;
        break;
      }
      assert.equal(hutConnected, true, `Hut at (${hut.x},${hut.y}) failed OpenRCT2 pathEdges BFS to park entrance`);
    }
    assert.equal(connectedViaQueue, expectedHutRides, `Expected ${expectedHutRides} entrance huts connected via queue pathEdges`);
    assert.equal(connectedViaRegular, expectedHutRides, `Expected ${expectedHutRides} exit huts connected via regular pathEdges`);

    // 5. Hire non-mowing Handyman (orders=7) and Mechanic, and assign bounded patrol zones via staffsetpatrolarea.
    const hireRes = await client.executeBatch([
      { action: "staffhire", args: { autoPosition: true, staffType: 0, costumeIndex: 0, staffOrders: 7 } },
      { action: "staffhire", args: { autoPosition: true, staffType: 1, costumeIndex: 0, staffOrders: 3 } },
    ]);
    assert.equal(hireRes.results.every((r) => r.ok), true, "Expected handyman + mechanic hire to succeed");

    const staffList = await client.getStaff();
    const patrolAssignments = computeStaffPatrolAssignments(postGrid, finalRides, staffList);
    assert.equal(patrolAssignments.length, 2);

    const patrolCalls = patrolAssignments.flatMap((a) => [
      { action: "staffsetpatrolarea" as const, args: { id: a.staffId, x1: 32, y1: 32, x2: 32, y2: 32, mode: 2 } },
      ...a.boxes.map((box) => ({
        action: "staffsetpatrolarea" as const,
        args: { id: a.staffId, x1: box.x1, y1: box.y1, x2: box.x2, y2: box.y2, mode: 0 },
      })),
    ]);
    const patrolRes = await client.executeBatch(patrolCalls, false);
    assert.equal(
      patrolRes.results.every((r) => r.ok),
      true,
      `Expected all staffsetpatrolarea calls to succeed: ${JSON.stringify(patrolRes.results)}`,
    );
    assert.equal(staffList.some((s) => s.staffType === "handyman" && s.orders === 7), true);

    // Verify the game's actual patrol mask and mode across director instances.
    const makeDirector = () => new LiveDirectorEngine({
      client, world, stage, tracksDir: path.join(config.rct2DataPath, "Tracks"),
    });
    const director = makeDirector();
    const staffId = staffList.find(s => s.staffType === "handyman")!.id;
    const baseline = await director.refreshWorld();
    const mechanic = baseline.staff.find(s => s.staffType === "mechanic")!;
    assert.ok(baseline.cleaning && baseline.cleaning.covered > 400);
    const zone = baseline.analysis.zones.find(z => z.trafficScore > 0)!;
    const assigned = await director.manageStaff({ action: "assign_patrol", staffId, zoneId: zone.id, world: baseline });
    assert.ok(assigned.ok, assigned.message);
    const pinned = (await makeDirector().refreshWorld()).staff.find(s => s.id === staffId)!;
    assert.equal(pinned.patrolMode, "manual");
    assert.ok(pinned.patrol!.length > 0 && pinned.patrol!.length <= 256);
    // A successful headless drop must release the player’s pickup reference.
    // Two consecutive moves of the same worker used to toggle the second pickup off.
    const other = baseline.analysis.zones.find(z => z.id !== zone.id && z.trafficScore > 0)!;
    for (const target of [other, zone]) {
      const moved = await director.manageStaff({action:"assign_patrol",staffId,zoneId:target.id,world:baseline});
      assert.ok(moved.ok, moved.message);
      const actual = (await client.getStaff()).find(s=>s.id===staffId)!;
      assert.ok(actual.patrol?.some(t=>t.x===Math.floor(actual.x/32) && t.y===Math.floor(actual.y/32)));
    }
    const cleared = await director.manageStaff({ action: "clear_patrol", staffId });
    assert.ok(cleared.ok, cleared.message);
    const roaming = (await client.getStaff()).find(s => s.id === staffId)!;
    assert.equal(roaming.patrolMode, "roam");
    assert.deepEqual(roaming.patrol, []);
    const restored = await director.manageStaff({ action: "auto_patrol", staffId });
    assert.ok(restored.ok, restored.message);
    const after = await director.refreshWorld();
    assert.equal(after.cleaning?.covered, baseline.cleaning.covered);
    assert.deepEqual(after.staff.find(s => s.id === mechanic.id)?.patrol, mechanic.patrol);

    // Run briefly at speed 4 to confirm stability with guests and rides running.
    await client.executeBatch([{ action: "gamesetspeed", args: { speed: 4 } }]);
    await new Promise((r) => setTimeout(r, 1500));
    const afterSnap = await client.getSnapshot();
    assert.equal(afterSnap.date.ticksElapsed > snap.date.ticksElapsed, true);
    world.dispose();
  } finally {
    client.close();
    await launcher.stop();
    fs.rmSync(testUserDir, { recursive: true, force: true });
  }
});
