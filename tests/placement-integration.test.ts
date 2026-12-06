import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { DIR_DELTAS, type InventedRideInfo } from "@neuro-coaster/protocol";
import { resolveFootpathStyle } from "../packages/orchestrator/src/bridge/footpath-style.ts";
import { IpcClient } from "../packages/orchestrator/src/bridge/ipc-client.ts";
import { OpenRct2Launcher } from "../packages/orchestrator/src/bridge/launcher.ts";
import { loadConfig } from "../packages/orchestrator/src/config.ts";
import { buildFirstViable, type BuildResult } from "../packages/orchestrator/src/director/build-executor.ts";
import { withRideOptions, type BuildPlan } from "../packages/orchestrator/src/solver/build-plan.ts";
import { FLAT_RIDE_SPECS, planFlatRideSites } from "../packages/orchestrator/src/solver/flat-rides.ts";
import { matchTd6ToInventedRide, planTd6Sites } from "../packages/orchestrator/src/solver/td6-placement.ts";
import { scanTd6Directory, type ParsedTd6 } from "../packages/orchestrator/src/solver/td6.ts";
import { HeadlessStage } from "../packages/orchestrator/src/stage/stage.ts";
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

    // 2b. Place a thrill ride (preferring Swinging Ship / Pirate Ship, rideType 26) to regression-test fences near open areas.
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

    // 3c. Place Mine Mania + Ghost Train (regressions from live playtest).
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

    const reachesBaselineRegularPath = (startX: number, startY: number): boolean => {
      const startTile = postGrid.get(startX, startY);
      if (!startTile || !startTile.hasPath || startTile.pathIsQueue) return false;
      const visited = new Set<string>([`${startX},${startY}`]);
      const queue: Array<{ x: number; y: number }> = [{ x: startX, y: startY }];
      while (queue.length > 0) {
        const cur = queue.shift()!;
        const key = `${cur.x},${cur.y}`;
        if (baselineRegularPaths.has(key)) return true;
        const t = postGrid.get(cur.x, cur.y);
        if (!t || !t.hasPath || t.pathIsQueue) continue;
        for (const { dx, dy, dir } of DIR_DELTAS) {
          if ((t.pathEdges & (1 << dir)) === 0) continue;
          const nb = postGrid.get(cur.x + dx, cur.y + dy);
          if (!nb || !nb.hasPath || nb.pathIsQueue) continue;
          if ((nb.pathEdges & (1 << ((dir + 2) & 3))) === 0) continue;
          const nKey = `${nb.x},${nb.y}`;
          if (!visited.has(nKey)) {
            visited.add(nKey);
            queue.push({ x: nb.x, y: nb.y });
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
        const before = initialGrid.get(x, y);
        const after = postGrid.get(x, y);
        if (!after) continue;
        if (after.hasEntrance && !baselineEntrances.has(`${x},${y}`)) {
          newEntrances.push({ x, y });
        }
        if (after.hasPath && !before?.hasPath) {
          if (after.pathSlopeDir !== null) {
            const hiDir = after.pathSlopeDir;
            const loDir = (hiDir + 2) & 3;
            const perpMask = (1 << ((hiDir + 1) & 3)) | (1 << ((hiDir + 3) & 3));
            assert.equal(
              after.pathEdges & perpMask,
              0,
              `Sloped path at (${x},${y}) has illegal perpendicular pathEdges=${after.pathEdges}`,
            );
            assert.equal(
              (after.pathEdges & (1 << hiDir)) !== 0 && (after.pathEdges & (1 << loDir)) !== 0,
              true,
              `Sloped path at (${x},${y}) disconnected on slope ends (pathEdges=${after.pathEdges}, slopeDir=${hiDir})`,
            );
          }
          if (after.pathIsQueue) {
            newlyPlacedQueues.push(after);
          }
        }
      }
    }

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
      for (const { dx, dy, dir } of DIR_DELTAS) {
        const nb = postGrid.get(hut.x + dx, hut.y + dy);
        if (!nb || !nb.hasPath) continue;
        const backBit = 1 << ((dir + 2) & 3);
        if ((nb.pathEdges & backBit) === 0) continue;

        if (nb.pathIsQueue) {
          // Trace strictly through connected queue pathEdges until reaching a regular path tile.
          const qVisited = new Set<string>([`${nb.x},${nb.y}`]);
          const qQueue: Array<{ x: number; y: number }> = [{ x: nb.x, y: nb.y }];
          let reachedBaselineViaQueue = false;
          while (qQueue.length > 0) {
            const cur = qQueue.shift()!;
            const qt = postGrid.get(cur.x, cur.y);
            if (!qt || !qt.hasPath) continue;
            for (const step of DIR_DELTAS) {
              if ((qt.pathEdges & (1 << step.dir)) === 0) continue;
              const adj = postGrid.get(cur.x + step.dx, cur.y + step.dy);
              if (!adj || !adj.hasPath) continue;
              if ((adj.pathEdges & (1 << ((step.dir + 2) & 3))) === 0) continue;
              if (!adj.pathIsQueue) {
                if (reachesBaselineRegularPath(adj.x, adj.y)) {
                  reachedBaselineViaQueue = true;
                }
              } else {
                const k = `${adj.x},${adj.y}`;
                if (!qVisited.has(k)) {
                  qVisited.add(k);
                  qQueue.push({ x: adj.x, y: adj.y });
                }
              }
            }
          }
          if (reachedBaselineViaQueue) {
            hutConnected = true;
            connectedViaQueue++;
            break;
          }
        } else if (reachesBaselineRegularPath(nb.x, nb.y)) {
          hutConnected = true;
          connectedViaRegular++;
          break;
        }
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

    // Run briefly at speed 4 to confirm stability with guests and rides running.
    await client.executeBatch([{ action: "gamesetspeed", args: { speed: 4 } }]);
    await new Promise((r) => setTimeout(r, 1500));
    const afterSnap = await client.getSnapshot();
    assert.equal(afterSnap.pluginTicks > snap.pluginTicks, true);
    world.dispose();
  } finally {
    client.close();
    await launcher.stop();
    fs.rmSync(testUserDir, { recursive: true, force: true });
  }
});
