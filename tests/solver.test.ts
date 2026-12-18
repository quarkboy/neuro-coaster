import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { dirDelta, TrackElemType, type TileSummary, type TrackSegmentInfo } from "@neuro-coaster/protocol";
import { loadConfig } from "../packages/orchestrator/src/config.ts";
import { findCandidateSites } from "../packages/orchestrator/src/solver/footprints.ts";
import { findQueue, findPath, pathToSimulatedSteps, type PlannedPathTile, type ZInterval } from "../packages/orchestrator/src/solver/pathfinder.ts";
import { withRideOptions } from "../packages/orchestrator/src/solver/build-plan.ts";
import { planFlatRideAt, planFlatRideOrStallAtSite, planFlatRideSites } from "../packages/orchestrator/src/solver/flat-rides.ts";
import { planPathExpansions } from "../packages/orchestrator/src/solver/path-expansion.ts";
import { aboveScenery, layoutTd6, td6TrackZIntervals } from "../packages/orchestrator/src/solver/td6-placement.ts";
import { parseTd6, td6TrackType, scanTd6Directory, type ParsedTd6 } from "../packages/orchestrator/src/solver/td6.ts";
import { TileGrid } from "../packages/orchestrator/src/world/tile-grid.ts";
import { computeStaffPatrolAssignments } from "../packages/orchestrator/src/world/zones.ts";
import { advanceHead } from "../packages/orchestrator/src/solver/track-walker.ts";
import { buildOccupiedSpans, isTrackFootprintClear } from "../packages/orchestrator/src/coaster/catalog.ts";
import { makeGrid, makeOfflineSegments } from "./helpers/offline-world.ts";
import { needsGame } from "./helpers/needs-game.ts";

function setTile(grid: TileGrid, x: number, y: number, patch: Partial<TileSummary>): void {
  const t = grid.get(x, y);
  if (!t) throw new Error(`Out of bounds (${x},${y})`);
  Object.assign(t, patch);
}

test("TileGrid.wouldCreateWidePath forbids 2x2 plazas but allows T/L junctions", () => {
  const grid = makeGrid(10, 10);
  // Existing L-shape at (4,4), (5,4), (4,5)
  setTile(grid, 4, 4, { hasPath: true, pathZ: 112, pathIsQueue: false });
  setTile(grid, 5, 4, { hasPath: true, pathZ: 112, pathIsQueue: false });
  setTile(grid, 4, 5, { hasPath: true, pathZ: 112, pathIsQueue: false });

  // (5,5) would complete a 2x2 square!
  assert.equal(grid.wouldCreateWidePath(5, 5, 112), true);
  // (3,4) makes a T-junction -> allowed.
  assert.equal(grid.wouldCreateWidePath(3, 4, 112), false);
  // (6,4) continues straight -> allowed.
  assert.equal(grid.wouldCreateWidePath(6, 4, 112), false);
});

test("findPath routes around obstacles and respects sloped terrain (+/-16 Z)", () => {
  const grid = makeGrid(16, 16, 112);
  // Existing path along x = 2
  for (let y = 2; y <= 10; y++) {
    setTile(grid, 2, y, { hasPath: true, pathZ: 112, pathIsQueue: false });
  }
  // Raised plateau on x >= 7 at surfaceZ = 128 (+16 higher)
  for (let y = 0; y < 16; y++) {
    for (let x = 7; x < 16; x++) {
      setTile(grid, x, y, { surfaceZ: 128 });
    }
  }
  // Obstacle block at (5,5)
  setTile(grid, 5, 5, { hasTrack: true });

  const planned = findPath(
    grid,
    { x: 10, y: 5, z: 128 },
    [],
    { isQueue: false, connectToAnyExistingPath: true },
  );
  assert.ok(planned, "Expected valid sloped path");
  assert.equal(planned.some((p) => p.x === 5 && p.y === 5), false);
  assert.equal(planned.some((p) => p.slopeType === 1), true);
  // Verify start tile height matches 128 and reaches x=3 adjacent to existing path at z=112.
  assert.equal(planned[0]?.x, 10);
  assert.equal(planned[0]?.y, 5);
  assert.equal(planned[planned.length - 1]?.exitZ, 112);
});

test("a switchback meets a queue target with no shortcut, even beside blocked track", () => {
  const grid = makeGrid(18, 18, 112);
  for (let x = 1; x < 17; x++) setTile(grid, x, 12, { hasPath: true, pathZ: 112 });
  const start = { x: 8, y: 9, z: 112 };
  const blockedTiles = new Set(["8,8", "7,9"]);
  const blockedZIntervals = new Map([["9,9", [{ lowZ: 112, highZ: 144 }]]]);
  const queue = findQueue(grid, start, 10, { blockedTiles, blockedZIntervals });
  assert.ok(queue && queue.length === 10);
  assert.equal(queue.at(-1)!.y, 11);
  for (const [i, tile] of queue.entries()) {
    assert.ok(tile.isQueue);
    const key = tile.x + "," + tile.y;
    assert.ok(!blockedTiles.has(key) && !blockedZIntervals.has(key));
    if (i < queue.length - 1) assert.ok(tile.y < 11);
    for (let j = 0; j < i; j++) {
      const d = Math.abs(tile.x - queue[j]!.x) + Math.abs(tile.y - queue[j]!.y);
      assert.ok(j === i - 1 ? d === 1 : d > 1);
    }
  }
});

test("a narrow corridor keeps the shorter queue, and a sealed corridor remains impossible", () => {
  const grid = makeGrid(12, 12, 112);
  setTile(grid, 5, 9, { hasPath: true, pathZ: 112 });
  const start = { x: 5, y: 6, z: 112 };
  const blockedTiles = new Set(["5,5", "4,6", "6,6", "4,7", "6,7", "4,8", "6,8"]);
  assert.equal(findQueue(grid, start, 10, { blockedTiles })?.length, 3);
  blockedTiles.add("5,7");
  assert.equal(findQueue(grid, start, 10, { blockedTiles }), null);
});

test("findPath plans separate non-overlapping queue and exit paths via withSimulatedPaths", () => {
  const grid = makeGrid(14, 14, 112);
  for (let x = 2; x <= 11; x++) {
    setTile(grid, x, 10, { hasPath: true, pathZ: 112, pathIsQueue: false });
  }

  const queue = findPath(
    grid,
    { x: 5, y: 6, z: 112 },
    [],
    { isQueue: true, connectToAnyExistingPath: true },
  );
  assert.ok(queue);

  const afterQ = grid.withSimulatedPaths(pathToSimulatedSteps(queue));
  // Regular path directly bordering an existing queue tile is forbidden (protects railings/queue chains).
  const adjacentExit = findPath(
    afterQ,
    { x: 6, y: 6, z: 112 },
    [],
    { isQueue: false, connectToAnyExistingPath: true },
  );
  assert.equal(adjacentExit, null);

  // Separated by 1 tile (typical ride entrance/exit spacing), exit path routes cleanly without overlap or bordering.
  const exitPath = findPath(
    afterQ,
    { x: 7, y: 6, z: 112 },
    [],
    { isQueue: false, connectToAnyExistingPath: true },
  );
  assert.ok(exitPath);

  const qKeys = new Set(queue.map((p) => `${p.x},${p.y}`));
  for (const e of exitPath) {
    assert.equal(qKeys.has(`${e.x},${e.y}`), false);
  }
});

test("findPath never turns 90deg off a sloped tile and isolates queue from exit path", () => {
  const grid = makeGrid(20, 20, 112);
  // Existing regular path trunk along y = 14
  for (let x = 2; x <= 17; x++) {
    setTile(grid, x, 14, { hasPath: true, pathZ: 112, pathIsQueue: false });
  }
  // Track / station obstacles along y = 7 and a ride track spine along x = 10 dividing queue (x=8) from exit (x=12)
  for (let x = 6; x <= 13; x++) {
    setTile(grid, x, 7, { hasTrack: true });
  }
  for (let y = 8; y <= 13; y++) {
    setTile(grid, 10, y, { hasTrack: true });
  }
  setTile(grid, 8, 8, { hasEntrance: true });  // Elevated entrance at z = 144 (+32 above ground)
  setTile(grid, 12, 8, { hasEntrance: true }); // Elevated exit at z = 144 (+32 above ground)

  // Plan exit path FIRST while reserving entrance start tile (8,9)
  const exitPath = findPath(
    grid,
    { x: 12, y: 9, z: 144, fromDir: 1 },
    [],
    {
      isQueue: false,
      connectToAnyExistingPath: true,
      blockedTiles: new Set(["8,8", "12,8", "8,9"]),
    },
  );
  assert.ok(exitPath && exitPath.length >= 2, "Expected valid elevated exit staircase path");
  assert.equal(exitPath.some((p) => p.slopeType === 1), true, "Expected sloped stairs on exit path");

  const gridAfterExit = grid.withSimulatedPaths(pathToSimulatedSteps(exitPath));
  const queue = findPath(
    gridAfterExit,
    { x: 8, y: 9, z: 144, fromDir: 1 },
    [],
    {
      isQueue: true,
      connectToAnyExistingPath: true,
      blockedTiles: new Set(["8,8", "12,8"]),
    },
  );
  assert.ok(queue && queue.length >= 2, "Expected valid elevated queue staircase path");
  assert.equal(queue.some((p) => p.slopeType === 1), true, "Expected sloped stairs on queue path");

  // 1. Zero overlap between exitPath and queue tiles.
  const qSet = new Set(queue.map((p) => `${p.x},${p.y}`));
  for (const e of exitPath) {
    assert.equal(qSet.has(`${e.x},${e.y}`), false);
  }

  // 2. Every sloped tile must enter AND exit strictly along its slope axis (no 90deg turns off stairs).
  const assertStraightSlopes = (steps: PlannedPathTile[], entryFromDir: number) => {
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i];
      if (s.slopeType !== 1) continue;
      const prev = steps[i - 1];
      if (prev) {
        const enterDir =
          s.x - prev.x === -1 ? 0 : s.x - prev.x === 1 ? 2 : s.y - prev.y === 1 ? 1 : 3;
        const expectedDir = s.baseZ === prev.exitZ ? s.slopeDirection : (s.slopeDirection + 2) & 3;
        assert.equal(enterDir, expectedDir, `Sloped tile (${s.x},${s.y}) entered along wrong axis`);
      } else {
        assert.equal((s.slopeDirection - entryFromDir) & 1, 0, "Initial slope must align with doorway");
      }
      const next = steps[i + 1];
      if (next) {
        const exitDir =
          next.x - s.x === -1 ? 0 : next.x - s.x === 1 ? 2 : next.y - s.y === 1 ? 1 : 3;
        const expectedDir = s.exitZ > s.baseZ ? s.slopeDirection : (s.slopeDirection + 2) & 3;
        assert.equal(exitDir, expectedDir, `Sloped tile (${s.x},${s.y}) exited 90deg off its side`);
      }
    }
  };
  assertStraightSlopes(exitPath, 1);
  assertStraightSlopes(queue, 1);

  // 3. No queue tile self-touches a non-adjacent tile in the queue (no U-turn short-circuit).
  const qList: PlannedPathTile[] = queue;
  for (let i = 0; i < qList.length; i++) {
    for (let j = i + 2; j < qList.length; j++) {
      const tileDist = Math.abs(qList[i].x - qList[j].x) + Math.abs(qList[i].y - qList[j].y);
      assert.equal(tileDist > 1, true, `Queue self-touched between steps ${i} and ${j}`);
    }
  }
});

test("TileGrid & findPath block paths through fences/walls and exclude unreachable path courtyards", () => {
  const grid = makeGrid(18, 18, 112);

  // Park entrance at (1, 12) connected to main trunk along y = 12 (x = 2..15)
  setTile(grid, 1, 12, { isParkEntrance: true, hasEntrance: true });
  for (let x = 2; x <= 15; x++) {
    const edges = (x > 2 ? 1 : 1) | (x < 15 ? 4 : 0); // West bit (1) connects back to entrance/left; East bit (4) right
    setTile(grid, x, 12, { hasPath: true, pathZ: 112, pathIsQueue: false, pathEdges: edges });
  }

  // Unreachable walled-off courtyard path at (9..11, 5..6)
  for (let y = 5; y <= 6; y++) {
    for (let x = 9; x <= 11; x++) {
      setTile(grid, x, y, {
        hasPath: true,
        pathZ: 112,
        pathIsQueue: false,
        pathEdges: 0b1111,
        wallEdges: y === 6 ? 1 << 1 : 0, // South fence separating courtyard at y=6 from y=7
      });
    }
  }

  // Additional 3-tile fence along south edge of (9..11, 8) forcing detour around fence ends (x=8 or x=12)
  for (let x = 9; x <= 11; x++) {
    setTile(grid, x, 8, { wallEdges: 1 << 1 });
  }

  const reachable = grid.getReachablePathTiles();
  const reachableKeys = new Set(reachable.map((t) => `${t.x},${t.y}`));
  assert.equal(reachableKeys.has("10,12"), true);
  assert.equal(reachableKeys.has("10,6"), false, "Courtyard must be excluded from reachable park paths");
  assert.equal(reachableKeys.has("10,5"), false);

  // Start just south of the courtyard at (10, 7); must ignore (10, 6) behind fence AND route around (9..11, 8) fence.
  const planned = findPath(
    grid,
    { x: 10, y: 7, z: 112 },
    [],
    { isQueue: false, connectToAnyExistingPath: true },
  );
  assert.ok(planned && planned.length > 2, "Expected detour path around fence to reachable park path");
  const steps: PlannedPathTile[] = planned;

  // Confirm path never lands in the courtyard and never crosses any wall edge.
  for (const step of steps) {
    assert.equal(step.y >= 7, true, `Path erroneously entered courtyard row y=${step.y}`);
  }
  for (let i = 0; i + 1 < steps.length; i++) {
    const a = steps[i];
    const b = steps[i + 1];
    const dir = b.x - a.x === -1 ? 0 : b.x - a.x === 1 ? 2 : b.y - a.y === 1 ? 1 : 3;
    assert.equal(grid.hasWallBetween(a.x, a.y, dir), false, "Planned path crossed a wall");
  }
  const last = steps[steps.length - 1];
  assert.equal(last.y, 11, "Expected path to terminate adjacent to reachable trunk y=12");
});

test("TileGrid.getOwnedBounds and getActiveParkBounds constrain camera within active park", () => {
  const tiles: TileSummary[] = [];
  for (let y = 0; y < 50; y++) {
    for (let x = 0; x < 50; x++) {
      const owned = x >= 10 && x <= 40 && y >= 8 && y <= 42;
      tiles.push({
        x,
        y,
        surfaceZ: 112,
        slope: 0,
        waterHeight: 0,
        owned,
        hasRights: false,
        hasPath: x >= 15 && x <= 22 && y === 15,
        pathZ: 112,
        pathIsQueue: false,
        pathSlopeDir: null,
        pathEdges: (x >= 15 ? 1 : 0) | (x < 22 ? 4 : 0),
        hasTrack: x === 20 && y === 18,
        hasScenery: false,
        hasEntrance: x === 14 && y === 15,
        ...(x === 14 && y === 15 ? { isParkEntrance: true } : {}),
      });
    }
  }
  const grid = new TileGrid(50, 50, tiles);
  assert.deepEqual(grid.getOwnedBounds(), { minX: 10, maxX: 40, minY: 8, maxY: 42 });
  assert.deepEqual(grid.getActiveParkBounds(5), { minX: 10, maxX: 27, minY: 10, maxY: 23 });
  assert.equal(grid.getParkEntranceTile()?.x, 14);
});

test("findPath with blockedZIntervals bridges over low tracks and walks under elevated tracks", () => {
  const grid = makeGrid(16, 16, 112);
  // Existing regular path at y = 12
  for (let x = 2; x <= 13; x++) {
    setTile(grid, x, 12, { hasPath: true, pathZ: 112, pathIsQueue: false });
  }

  const blockedZ = new Map<string, ZInterval[]>();
  // Closed low-track loop at [112, 144] surrounding an elevated entrance at (7, 5) z=144 (like Jungle Racers)
  for (let x = 5; x <= 9; x++) {
    blockedZ.set(`${x},3`, [{ lowZ: 112, highZ: 144 }]);
    blockedZ.set(`${x},7`, [{ lowZ: 112, highZ: 144 }]);
  }
  for (let y = 4; y <= 6; y++) {
    blockedZ.set(`5,${y}`, [{ lowZ: 112, highZ: 144 }]);
    blockedZ.set(`9,${y}`, [{ lowZ: 112, highZ: 144 }]);
  }
  // Overhead elevated coaster spine along y = 10 at [176, 208] allowing paths cleanly underneath at z = 112
  for (let x = 2; x <= 13; x++) {
    blockedZ.set(`${x},10`, [{ lowZ: 176, highZ: 208 }]);
  }

  // Entrance hut at (7,5) pointing north/south; qStart at (7,6) z = 144
  const bridgeQueue = findPath(
    grid,
    { x: 7, y: 6, z: 144, fromDir: 1 },
    [],
    {
      isQueue: true,
      connectToAnyExistingPath: true,
      blockedTiles: new Set(["7,5"]),
      blockedZIntervals: blockedZ,
    },
  );
  assert.ok(bridgeQueue && bridgeQueue.length >= 4, "Expected queue to bridge over low [112,144] track loop");
  // Must cross y = 7 at baseZ >= 144 (clearing highZ = 144) and cross y = 10 under [176,208] at z = 112.
  const bridgeTile = bridgeQueue.find((p) => p.y === 7);
  assert.ok(bridgeTile && bridgeTile.baseZ >= 144, "Expected bridge tile at y=7 to clear low track top");
  const underpassTile = bridgeQueue.find((p) => p.y === 10);
  assert.ok(underpassTile && underpassTile.baseZ <= 144, "Expected path at y=10 to pass underneath overhead track");

  // Conversely, at ground z=112 from inside (7,6), a same-level [112,144] wall should block escape cleanly.
  const blockedSameLevel = findPath(
    grid,
    { x: 7, y: 6, z: 112 },
    [],
    {
      isQueue: false,
      connectToAnyExistingPath: true,
      blockedZIntervals: new Map([
        ...blockedZ,
        // Cap max height below 144 so it cannot climb above the same-level track
      ]),
      maxHeightAboveSurface: 16,
    },
  );
  assert.equal(blockedSameLevel, null);
});

test("planFlatRideOrStallAtSite supports elevated placement over sloped terrain", () => {
  const grid = makeGrid(14, 14, 112);
  for (let x = 2; x <= 11; x++) {
    setTile(grid, x, 10, { hasPath: true, pathZ: 112, pathIsQueue: false });
  }
  // Make the candidate 2x2 area (5..6, 5..6) contain a sloped tile (effective groundZ = 128)
  setTile(grid, 5, 5, { slope: 1 });
  const site = {
    x: 5,
    y: 5,
    baseZ: 112,
    nearestPathZ: 112,
    tiles: [
      { x: 5, y: 5 },
      { x: 5, y: 6 },
      { x: 6, y: 5 },
      { x: 6, y: 6 },
    ],
  };
  const plan = planFlatRideOrStallAtSite(grid, site, { rideType: 21 });
  assert.ok(plan, "Expected elevated flat ride plan over sloped tile");
  assert.equal(plan.baseZ >= 128, true, "Expected ride elevated to clear sloped ground corner");
  assert.equal(plan.planExit.length > 0, true);
  assert.equal(plan.planQueue.length > 0, true);
});

test("planFlatRideOrStallAtSite only puts huts where the game's entrance tool accepts them", () => {
  // A swinging ship lying along x, with a path passing right by its west end.
  const grid = makeGrid(16, 16, 112);
  for (let y = 2; y <= 12; y++) {
    setTile(grid, 4, y, { hasPath: true, pathZ: 112, pathIsQueue: false });
  }
  const site = {
    x: 8,
    y: 6,
    baseZ: 112,
    nearestPathZ: 112,
    tiles: [6, 7, 8, 9, 10].map((x) => ({ x, y: 6 })),
  };
  for (const rideType of [26, 27, 77]) {
    const plan = planFlatRideOrStallAtSite(grid, site, { rideType });
    assert.ok(plan?.chosenPair, `Expected a plan for ride type ${rideType}`);
    for (const hut of [plan.chosenPair.entrance, plan.chosenPair.exit]) {
      assert.notEqual(hut.y, 6, "Huts never go on the ends of a long thin ride");
      assert.ok(hut.x >= 7 && hut.x <= 9, "Huts never sit beside the end tiles");
      // The swinging inverter ship only loads from its south-east side.
      if (rideType === 27) assert.equal(hut.y, 7);
    }
  }
});

test("flat ride build plans lay each path from the park's paths towards the hut", () => {
  const grid = makeGrid(20, 20, 112);
  for (let x = 2; x <= 17; x++) {
    setTile(grid, x, 14, { hasPath: true, pathZ: 112, pathIsQueue: false });
  }
  const item = { rideType: 21, objectIndex: 0, name: "Test Ride" } as Parameters<typeof planFlatRideSites>[1];
  const style = { surfaceObject: 0, railingsObject: 0, isLegacyPathObject: false };
  const first = planFlatRideSites(grid, item, style).next().value;
  assert.ok(first, "Expected a plan");
  const steps = first.plan.steps;
  for (const kind of ["path", "queue"] as const) {
    const run = steps.filter((s: { kind: string }) => s.kind === kind);
    assert.ok(run.length > 0, `Expected ${kind} steps`);
    const start = run[0].tile!;
    const touchesNetwork = [-1, 1].some((d) => grid.get(start.x + d, start.y)?.hasPath || grid.get(start.x, start.y + d)?.hasPath);
    assert.ok(touchesNetwork, `The first ${kind} piece continues from an existing path`);
    for (let i = 1; i < run.length; i++) {
      const dist = Math.abs(run[i].tile!.x - run[i - 1].tile!.x) + Math.abs(run[i].tile!.y - run[i - 1].tile!.y);
      assert.equal(dist, 1, "Each further piece continues from the one before");
      if (kind === "queue") {
        const direction = Number(run[i]!.call.args.direction);
        assert.ok(direction >= 0 && direction < 4);
        const { dx, dy } = dirDelta(direction);
        assert.equal(run[i - 1]!.tile!.x + dx, run[i]!.tile!.x);
        assert.equal(run[i - 1]!.tile!.y + dy, run[i]!.tile!.y);
      }
    }
  }
});

test("findCandidateSites prefers near-path high-traffic clear sites and penalizes duplicates", () => {
  const grid = makeGrid(24, 24, 112);
  for (let x = 4; x <= 18; x++) {
    setTile(grid, x, 12, { hasPath: true, pathZ: 112, pathIsQueue: false });
  }
  const sites = findCandidateSites(grid, {
    tileMask: [0, 1, 2].flatMap((dy) => [0, 1, 2].map((dx) => ({ dx, dy }))),
    heatCells: [{ cellX: 2, cellY: 1, count: 40 }],
    rideType: 33,
    existingRides: [
      {
        id: 1,
        name: "Existing MGR",
        type: 33,
        classification: "ride",
        status: "open",
        price: [15],
        excitement: 200,
        intensity: 100,
        nausea: 50,
        runningCost: 20,
        totalProfit: 100,
        totalCustomers: 20,
        downtime: 0,
        stations: [{ x: 5 * 32, y: 9 * 32, z: 112, hasEntrance: true, hasExit: true }],
      },
    ],
  });

  assert.equal(sites.length > 0, true);
  // Best site should favor cell (2,1) (tiles 16..23) away from duplicate at x=5.
  assert.equal(sites[0]!.x > 10, true);
});

test("saved track retains trees only when every crossing clears their canopy", () => {
  const grid = makeGrid(8, 8, 112);
  const high = { lowZ: 208, highZ: 240 };
  const low = { lowZ: 152, highZ: 184 };
  setTile(grid, 3, 3, { hasScenery: true, spans: [] });
  assert.equal(aboveScenery(grid, 3, 3, [high]), false);
  setTile(grid, 3, 3, { spans: [{ kind: "large_scenery", baseZ: 112, clearanceZ: 208 }] });
  assert.equal(aboveScenery(grid, 3, 3, [high]), true);
  assert.equal(aboveScenery(grid, 3, 3, [high, low]), false);
});

test("saved designs keep the engine's brake, booster and block brake speeds", () => {
  const parse = (version: number, elements: number[]) => {
    const header = new Array<number>(0xa3).fill(0);
    header[0x07] = version << 2;
    const data = [...header, ...elements, 0xff, 0xff, 0xff];
    const packed: number[] = [];
    for (let i = 0; i < data.length; i += 128) {
      const run = data.slice(i, i + 128);
      packed.push(run.length - 1, ...run);
    }
    return parseTd6(new Uint8Array([...packed, 0, 0, 0, 0]), "test")
      .trackElements.map((el) => [el.type, el.brakeBoosterSpeed]);
  };
  const { BRAKES, BOOSTER, BLOCK_BRAKES } = TrackElemType;
  assert.deepEqual(parse(2, [BRAKES, 5, BOOSTER, 7, BLOCK_BRAKES, 4]), [[BRAKES, 10], [BOOSTER, 14], [BLOCK_BRAKES, 2]]);
  assert.deepEqual(parse(3, [BLOCK_BRAKES, 0, 4]), [[BLOCK_BRAKES, 8]]);
});

test("legacy TD6 aliases depend on ride family", () => {
  assert.equal(td6TrackType(100, 54), 256);
  assert.equal(td6TrackType(100, 94), 256);
  assert.equal(td6TrackType(100, 15), 100);
  assert.equal(td6TrackType(101, 54), 255);
  assert.equal(td6TrackType(252, 54), 252);
});

test("scanTd6Directory parses real RCT2 .td6 coaster designs cleanly", needsGame(), () => {
  const config = loadConfig();
  const tracksDir = path.join(config.rct2DataPath, "Tracks");
  const designs = scanTd6Directory(tracksDir);
  assert.equal(designs.length > 50, true);
  const neptune = designs.find(d => d.name === "Neptune's Knot");
  if (neptune) assert.equal(neptune.lengthMetres, 976);
  assert.ok(designs.some(d => (d.lengthMetres ?? 0) > 1000));

  const sample = designs.find((d) => d.trackElements.length > 10 && d.entranceElements.length >= 2);
  assert.ok(sample);
  assert.equal(sample.vehicleObjectId.length > 0, true);
  assert.equal(sample.spaceRequiredX > 0, true);
  assert.equal(sample.spaceRequiredY > 0, true);
});

test("layoutTd6 / td6TrackZIntervals rotate multi-tile curve offsets by each segment tc.direction", () => {
  // Segment 1: right 90deg turn at dir=0 advancing by (0,0) and turning endDirection=1 (southbound).
  // Segment 2: 2-tile multi-element piece with local elements at (0,0) and (0,32).
  // When ride originRotation = 0, segment 2 starts at direction = 1 (facing +Y),
  // so rotateCoordsXY(0, 32, 1) -> (-32, 0), NOT rotateCoordsXY(0, 32, 0) -> (0, 32).
  const segmentsByType = new Map<number, TrackSegmentInfo>([
    [
      10,
      {
        type: 10,
        beginZ: 0,
        endZ: 0,
        endX: 0,
        endY: 0,
        beginDirection: 0,
        endDirection: 1,
        elements: [{ x: 0, y: 0, z: 0 }],
      },
    ],
    [
      42,
      {
        type: 42,
        beginZ: 0,
        endZ: 0,
        endX: 0,
        endY: 0,
        beginDirection: 0,
        endDirection: 0,
        elements: [
          { x: 0, y: 0, z: 0 },
          { x: 0, y: 32, z: 0 },
        ],
      },
    ],
  ]);

  const td6: ParsedTd6 = {
    name: "Turn Curve Fixture",
    rideType: 72,
    rideMode: 0,
    vehicleObjectId: "MONBK",
    numberOfTrains: 1,
    numberOfCarsPerTrain: 1,
    minWaitingTime: 5,
    maxWaitingTime: 10,
    operationSetting: 10,
    departFlags: 0,
    liftHillSpeed: 5,
    numCircuits: 1,
    spaceRequiredX: 4,
    spaceRequiredY: 4,
    excitement: 20,
    intensity: 10,
    nausea: 5,
    isMaze: false,
    version: "td6",
    trackElements: [
      {
        type: 10,
        hasChain: false,
        isInverted: false,
        colourScheme: 0,
        brakeBoosterSpeed: 0,
        seatRotation: 0,
      },
      {
        type: 42,
        hasChain: false,
        isInverted: false,
        colourScheme: 0,
        brakeBoosterSpeed: 0,
        seatRotation: 0,
      },
    ],
    entranceElements: [],
  };

  const layout = layoutTd6(td6, 0, segmentsByType);
  assert.ok(layout);
  // Segment 0 starts at the origin dir=0, turns to dir=1 and steps COORDS_DELTA[1]=(0, +32) -> segment 1 one tile +Y, dir=1.
  assert.equal(layout.pieces[1]?.direction, 1);
  assert.deepEqual({ x: layout.pieces[1]?.x, y: layout.pieces[1]?.y }, { x: 0, y: 32 });

  const zIntervals = td6TrackZIntervals(layout, { x: 20, y: 20 }, 128);
  // Correct tc.direction = 1: rotateCoordsXY(0, 32, 1) = (+32, 0) -> tile (21, 21)
  assert.deepEqual(zIntervals.get("21,21"), [{ lowZ: 128, highZ: 160 }]);
  // Buggy originRotation = 0 would have blocked (20, 22) instead:
  assert.equal(zIntervals.has("20,22"), false);
});

test("planFlatRideOrStallAtSite never faces a walk-up stall into a sloped path", () => {
  // Case 1: Adjacent perpendicular AND longitudinal sloped paths vs nearby flat path.
  // Stall at (5,5) baseZ=112:
  // - West (4,5) dir=0: sloped path (pathSlopeDir=1 perpendicular, pathZ=112) -> MUST NOT face dir=0
  // - North (5,4) dir=3: sloped path going uphill North (pathSlopeDir=3 longitudinal, pathZ=112) -> MUST NOT face dir=3
  // - South (5,6) dir=1: empty, connecting south to flat trunk at (5,8) z=112
  // Stall MUST pick dir=1 (facing South) and plan flat approach tiles instead of facing any sloped path.
  {
    const grid = makeGrid(12, 12, 112);
    setTile(grid, 4, 5, { hasPath: true, pathZ: 112, pathSlopeDir: 1, pathIsQueue: false });
    setTile(grid, 5, 4, { hasPath: true, pathZ: 112, pathSlopeDir: 3, pathIsQueue: false });
    setTile(grid, 5, 8, { hasPath: true, pathZ: 112, pathSlopeDir: null, pathIsQueue: false });
    setTile(grid, 6, 5, { hasTrack: true }); // block East so South is the only flat option

    const plan = planFlatRideOrStallAtSite(
      grid,
      { x: 5, y: 5, baseZ: 112, nearestPathZ: 112, tiles: [{ x: 5, y: 5 }] },
      { rideType: 28 }, // Food Stall
    );
    assert.ok(plan, "Expected stall to find flat path connection via South");
    assert.equal(plan.stallDir, 1, "Stall must not face adjacent sloped paths");
    assert.equal(plan.planExit.length > 0, true);
    assert.equal(plan.planExit[0]?.slopeType, 0, "Tile directly in front of stall must be flat");
  }

  // Case 2: Elevated stall on sloped ground (surfaceZ=112, slope=1 -> baseZ=128) connecting down to z=112 trunk.
  // The tile directly in front of the stall (planExit[0]) MUST be flat at z=128 before stepping down.
  {
    const grid = makeGrid(12, 12, 112);
    setTile(grid, 5, 5, { slope: 1 });
    for (let x = 2; x <= 9; x++) {
      setTile(grid, x, 9, { hasPath: true, pathZ: 112, pathSlopeDir: null, pathIsQueue: false });
    }
    const plan = planFlatRideOrStallAtSite(
      grid,
      { x: 5, y: 5, baseZ: 128, nearestPathZ: 112, tiles: [{ x: 5, y: 5 }] },
      { rideType: 30 }, // Drink Stall / Ice Cream Stall category
    );
    assert.ok(plan, "Expected elevated stall plan");
    assert.equal(plan.baseZ, 128);
    assert.equal(plan.planExit.length >= 2, true);
    assert.equal(plan.planExit[0]?.slopeType, 0, "Stall front tile must be flat before any staircase");
    assert.equal(plan.planExit[0]?.baseZ, 128);
  }

  // Case 3: Boxed-in stall whose only adjacent reachable path is sloped (z=112) must return null.
  {
    const boxedGrid = makeGrid(8, 8, 112);
    setTile(boxedGrid, 4, 3, { hasPath: true, pathZ: 112, pathSlopeDir: 0, pathIsQueue: false });
    setTile(boxedGrid, 3, 4, { hasTrack: true });
    setTile(boxedGrid, 5, 4, { hasTrack: true });
    setTile(boxedGrid, 4, 5, { hasTrack: true });
    const plan = planFlatRideOrStallAtSite(
      boxedGrid,
      { x: 4, y: 4, baseZ: 112, nearestPathZ: 112, tiles: [{ x: 4, y: 4 }] },
      { rideType: 28 },
    );
    assert.equal(plan, null, "Boxed-in stall with only a sloped path adjacent must be rejected");
  }
});

test("findPath requires +32 Z clearance over diagonal double-sloped terrain", () => {
  const grid = makeGrid(10, 10, 112);
  // Goal path at (5, 7) z=112.
  setTile(grid, 5, 7, { hasPath: true, pathZ: 112, pathSlopeDir: null, pathIsQueue: false });
  // Start at (5, 5) z=128 (one step above 112) going straight south over (5, 6),
  // which has a diagonal double slope (slope=23 -> effectiveGroundZ = 144).
  // Block East, West, and North sides around (5,5) so (5,6) is the only exit.
  setTile(grid, 5, 6, { surfaceZ: 112, slope: 23 });
  setTile(grid, 5, 4, { hasTrack: true });
  setTile(grid, 4, 5, { hasTrack: true });
  setTile(grid, 6, 5, { hasTrack: true });
  setTile(grid, 4, 6, { hasTrack: true });
  setTile(grid, 6, 6, { hasTrack: true });

  // At baseZ=128 (< 144), flat path across (5,6) would fail in OpenRCT2 with "Raise or lower land first".
  const plan = findPath(
    grid,
    { x: 5, y: 5, z: 128 },
    [],
    { isQueue: false, connectToAnyExistingPath: true, maxHeightAboveSurface: 32 },
  );
  // Path cannot cross (5,6) flat at z=128 without climbing above cap -> null.
  assert.equal(plan, null);

  // On a fresh grid, starting at z=144 (effectiveGroundZ = 144) crosses (5,6) flat at z=144 and steps down to (5,9) z=112.
  const grid2 = makeGrid(10, 12, 112);
  setTile(grid2, 5, 6, { surfaceZ: 112, slope: 23 });
  setTile(grid2, 5, 4, { hasTrack: true });
  setTile(grid2, 4, 5, { hasTrack: true });
  setTile(grid2, 6, 5, { hasTrack: true });
  setTile(grid2, 4, 6, { hasTrack: true });
  setTile(grid2, 6, 6, { hasTrack: true });
  setTile(grid2, 5, 9, { hasPath: true, pathZ: 112, pathSlopeDir: null, pathIsQueue: false });
  const elevatedPlan = findPath(
    grid2,
    { x: 5, y: 5, z: 144 },
    [],
    { isQueue: false, connectToAnyExistingPath: true, maxHeightAboveSurface: 64 },
  );
  assert.ok(elevatedPlan, "Expected path at z=144 to clear double-sloped tile");
  const mid = elevatedPlan.find((p) => p.x === 5 && p.y === 6);
  assert.ok(mid && mid.baseZ >= 144, "Expected path on double-sloped tile to stay at >= 144 Z");
});

test("computeStaffPatrolAssignments partitions active paths for handymen and rides for mechanics", () => {
  const grid = makeGrid(60, 60, 112);
  setTile(grid, 10, 20, { isParkEntrance: true, hasEntrance: true });
  // East-west path trunk from x=11..35 at y=20 (all anchored within 12 tiles of entrance/rides)
  for (let x = 11; x <= 35; x++) {
    const edges = (x > 11 ? 1 : 0) | (x < 35 ? 4 : 0);
    setTile(grid, x, 20, { hasPath: true, pathZ: 112, pathIsQueue: false, pathEdges: edges });
  }
  // Connect entrance at (10,20) east bit to (11,20)
  setTile(grid, 11, 20, { hasPath: true, pathZ: 112, pathIsQueue: false, pathEdges: 1 | 4 });

  const rides = [
    {
      id: 0,
      name: "West Spin",
      type: 33,
      classification: "ride",
      status: "open",
      price: [15],
      excitement: 200,
      intensity: 100,
      nausea: 50,
      runningCost: 20,
      totalProfit: 100,
      totalCustomers: 10,
      downtime: 0,
      stations: [{ x: 14 * 32, y: 18 * 32, z: 112, hasEntrance: true, hasExit: true }],
    },
    {
      id: 1,
      name: "East Flyer",
      type: 26,
      classification: "ride",
      status: "open",
      price: [20],
      excitement: 250,
      intensity: 150,
      nausea: 60,
      runningCost: 20,
      totalProfit: 120,
      totalCustomers: 12,
      downtime: 0,
      stations: [{ x: 34 * 32, y: 18 * 32, z: 112, hasEntrance: true, hasExit: true }],
    },
  ];
  const staff = [
    { id: 10, name: "Handyman 1", staffType: "handyman" as const, x: 320, y: 640, orders: 7 },
    { id: 11, name: "Handyman 2", staffType: "handyman" as const, x: 640, y: 640, orders: 7 },
    { id: 12, name: "Mechanic 1", staffType: "mechanic" as const, x: 320, y: 640, orders: 3 },
    { id: 13, name: "Mechanic 2", staffType: "mechanic" as const, x: 960, y: 640, orders: 3 },
  ];

  const assignments = computeStaffPatrolAssignments(grid, rides, staff);
  assert.equal(assignments.length, 4);

  const h1 = assignments.find((a) => a.staffId === 10)!;
  const h2 = assignments.find((a) => a.staffId === 11)!;
  // Handymen patrol boxes must stay tightly bounded around y=20 (y1>=18*32, y2<=22*32) and split west vs east.
  assert.equal(h1.boxes[0].y1 >= 18 * 32 && h1.boxes[0].y2 <= 22 * 32, true);
  assert.equal(h1.boxes[0].x2 < h2.boxes[0].x2, true);
  assert.equal(h1.boxes[0].x1 < h2.boxes[0].x1, true);

  const m1 = assignments.find((a) => a.staffId === 12)!;
  const m2 = assignments.find((a) => a.staffId === 13)!;
  assert.equal(m1.boxes[0].x1 <= 14 * 32 && m1.boxes[0].x2 >= 14 * 32, true);
  assert.equal(m2.boxes[0].x1 <= 34 * 32 && m2.boxes[0].x2 >= 34 * 32, true);
  assert.equal(m1.boxes[0].x2 < m2.boxes[0].x1, true, "Mechanics should cover separated ride zones");
});

const PATH_STYLE = { surfaceObject: 0, queueSurfaceObject: 1, railingsObject: 0, isLegacyPathObject: false };
const MERRY_GO_ROUND = {
  category: "gentle" as const,
  rideType: 33,
  objectIndex: 7,
  identifier: "rct2.ride.mgr1",
  name: "Merry-Go-Round",
};

test("planFlatRideSites yields build plans as ordered, tagged steps and replans at the same site", () => {
  const grid = makeGrid(24, 24, 112);
  for (let x = 2; x <= 21; x++) {
    setTile(grid, x, 12, { hasPath: true, pathZ: 112, pathIsQueue: false });
  }
  const [first] = planFlatRideSites(grid, MERRY_GO_ROUND, PATH_STYLE);
  assert.ok(first, "expected at least one site");
  const { plan, site } = first;

  assert.equal(plan.kind, "flat_ride");
  assert.ok(plan.queueTiles >= 6);
  assert.deepEqual(plan.ride, { rideType: 33, rideObject: 7 });
  const kinds = plan.steps.map((s) => s.kind);
  assert.equal(kinds[0], "track");
  assert.equal(kinds.at(-1), "open");
  assert.equal(kinds.includes("entrance") && kinds.includes("exit"), true);
  assert.equal(kinds.filter((k) => k === "queue").length, plan.queueTiles);
  assert.equal(kinds.filter((k) => k === "path").length, plan.exitTiles);
  // Every placed thing is inside the declared footprint (what concurrency checks and highlights use).
  const footprint = new Set(plan.footprint.map((t) => `${t.x},${t.y}`));
  for (const step of plan.steps) {
    if (step.tile) assert.equal(footprint.has(`${step.tile.x},${step.tile.y}`), true, `${step.kind} outside footprint`);
    // A step with a place has a height too; the cursor aims at the ground otherwise.
    assert.equal(step.tile !== undefined, typeof step.z === "number", `${step.kind} needs both tile and z`);
  }
  assert.equal(plan.steps.find((s) => s.kind === "entrance")?.z, plan.baseZ);

  // Name and price chosen at commit time are applied without mutating the stored plan.
  const named = withRideOptions(plan, { name: "Neuro Spin", priceTenths: 25 });
  const arg = (p: typeof plan, action: string, key: string) =>
    p.steps.find((s) => s.call.action === action)?.call.args[key];
  assert.equal(arg(named, "ridesetname", "name"), "Neuro Spin");
  assert.equal(arg(named, "ridesetprice", "price"), 25);
  assert.equal(arg(plan, "ridesetname", "name"), undefined);
  assert.notEqual(arg(plan, "ridesetprice", "price"), 25);

  // Same site, unchanged map: the replan is the same build.
  const again = planFlatRideAt(grid, MERRY_GO_ROUND, PATH_STYLE, site, plan.baseZ);
  assert.deepEqual(again?.steps, plan.steps);

  // Someone else builds on the footprint: the site is gone, and nothing else is substituted.
  setTile(grid, site.tiles[0].x, site.tiles[0].y, { hasTrack: true });
  assert.equal(planFlatRideAt(grid, MERRY_GO_ROUND, PATH_STYLE, site, plan.baseZ), null);
});

test("planPathExpansions extends straight off the network without widening paths", () => {
  const grid = makeGrid(12, 12, 112);
  for (let x = 2; x <= 6; x++) {
    setTile(grid, x, 5, { hasPath: true, pathZ: 112, pathIsQueue: false });
  }
  const expansions = [...planPathExpansions(grid, PATH_STYLE)];
  assert.equal(expansions.length > 0, true);
  for (const { plan } of expansions) {
    assert.equal(plan.kind, "path");
    assert.equal(plan.ride, undefined);
    assert.equal(plan.steps.length >= 1 && plan.steps.length <= 3, true);
    assert.equal(plan.steps.every((s) => s.kind === "path" && s.call.action === "footpathplace" && !s.usesRide), true);
    for (const t of plan.footprint) {
      assert.equal(grid.get(t.x, t.y)?.hasPath, false, "never re-places an existing path tile");
    }
  }
  // The row end continues straight for the full three tiles.
  const straight = expansions.find((e) => e.from.x === 6 && e.plan.site.x === 7);
  assert.deepEqual(straight?.plan.footprint, [
    { x: 7, y: 5 },
    { x: 8, y: 5 },
    { x: 9, y: 5 },
  ]);
});

test("ordinary ride doorsteps can climb matching ground slopes in all four directions", () => {
  // OpenRCT2 accepts these four raised-edge masks at surface height.
  for (const [dir, slope, dx, dy] of [[0, 12, -1, 0], [1, 9, 0, 1], [2, 3, 1, 0], [3, 6, 0, -1]]) {
    const grid = makeGrid(7, 7, 112);
    setTile(grid, 3, 3, { slope });
    setTile(grid, 3 + dx, 3 + dy, { surfaceZ: 128, hasPath: true, pathZ: 128 });
    const start = { x: 3, y: 3, z: 112, fromDir: dir };
    for (const isQueue of [false, true]) {
      const options = { isQueue, connectToAnyExistingPath: true };
      const path = findPath(grid, start, [], options);
      assert.deepEqual(path, [{
        x: 3, y: 3, baseZ: 112, exitZ: 128, slopeType: 1, slopeDirection: dir, isQueue,
      }]);
      assert.equal(findPath(grid, start, [], { ...options, requireFlatStart: true }), null);
      assert.equal(findPath(grid, { ...start, fromDir: (dir + 2) & 3 }, [], options), null);
    }
    setTile(grid, 3, 3, { slope: 23 });
    assert.equal(findPath(grid, start, [], { isQueue: false, connectToAnyExistingPath: true }), null);
  }
});

test("an exit cannot gain height by doubling back through its own ramp", () => {
  const grid = makeGrid(6, 5, 112);
  // The only apparent route climbs east from the hut, doubles back west
  // over the first ramp, then turns north onto the higher path.
  setTile(grid, 2, 1, { hasPath: true, pathZ: 128 });
  const blockedTiles = new Set<string>();
  for (let y = 0; y < 5; y++) {
    for (let x = 0; x < 6; x++) {
      if ((y === 2 && x >= 2 && x <= 4) || (x === 2 && y === 1)) continue;
      blockedTiles.add(`${x},${y}`);
    }
  }
  const path = findPath(grid, { x: 2, y: 2, z: 112, fromDir: 2 }, [], {
    isQueue: false, connectToAnyExistingPath: true, blockedTiles,
  });
  assert.equal(path, null);
});

test("queues climb over a midway and the ride's own track, then descend to a separate path", () => {
  const grid = makeGrid(13, 11, 112);
  for (const x of [4, 10]) setTile(grid, x, 5, { hasPath: true, pathZ: 112 });
  const blockedTiles = new Set<string>(["1,5"]);
  for (let x = 0; x < 13; x++) {
    blockedTiles.add(x + ",4");
    blockedTiles.add(x + ",6");
  }
  const blockedZIntervals = new Map([["5,5", [{ lowZ: 112, highZ: 144 }]]]);
  const start = { x: 2, y: 5, z: 112, fromDir: 2 };
  const queue = findQueue(grid, start, 8, { blockedTiles, blockedZIntervals });
  assert.ok(queue);
  assert.deepEqual(queue.map(p => p.x), [2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(queue[0]!.slopeDirection, 2);
  for (const p of queue.slice(2, 4)) assert.ok(p.baseZ >= 144);
  assert.equal(queue.at(-1)!.exitZ, 112);
  const overlay = grid.withSimulatedPaths(pathToSimulatedSteps(queue));
  assert.equal(overlay.get(4, 5)!.pathIsQueue, false);
  assert.equal(overlay.isZRangeFree(4, 5, 144, 176), false);

  // A third deck or a high track blocks the bridge. Keep the two-tile connection.
  setTile(grid, 4, 5, { spans: [{ kind: "path", baseZ: 144, clearanceZ: 176 }] });
  assert.equal(findQueue(grid, start, 8, { blockedTiles, blockedZIntervals })?.length, 2);
  setTile(grid, 4, 5, { spans: [] });
  blockedZIntervals.set("5,5", [{ lowZ: 112, highZ: 208 }]);
  assert.equal(findQueue(grid, start, 8, { blockedTiles, blockedZIntervals })?.length, 2);
});

test("Crazy Castle monorail cannot descend through the outbound track at tile 50,47", () => {
  const grid = makeGrid(64,64);
  const segments = makeOfflineSegments();
  const head = {x:50*32,y:47*32,z:216,direction:3};
  const lower = advanceHead(head,segments.get(TrackElemType.DOWN_25_TO_FLAT)!).piece;
  assert.deepEqual(lower.tiles,[{x:50,y:47,lowZ:208,highZ:248}]);
  const above = (z:number) => buildOccupiedSpans(advanceHead({...head,z},segments.get(TrackElemType.FLAT)!).piece.tiles);
  assert.equal(isTrackFootprintClear(grid,lower.tiles,above(240)),false);
  assert.equal(isTrackFootprintClear(grid,lower.tiles,above(248)),true);
});

test("mechanics can leave the station area when the exit path doubles back outside the box", () => {
  const grid = makeGrid(64, 64, 112);
  // Two parallel runs connected only at x=58, outside the exit's five-tile margin.
  for (let x = 45; x <= 58; x++) {
    const edges = (x > 45 ? 1 : 0) | (x < 58 ? 4 : 0);
    setTile(grid, x, 30, { hasPath: true, pathZ: 112, pathEdges: edges | (x === 58 ? 2 : 0) });
    setTile(grid, x, 34, { hasPath: true, pathZ: 112, pathEdges: edges | (x === 58 ? 8 : 0) });
  }
  for (let y = 31; y < 34; y++) setTile(grid, 58, y, { hasPath: true, pathZ: 112, pathEdges: 10 });
  const mechanic = { id: 55, name: "M", staffType: "mechanic" as const, orders: 3, x: 45*32, y: 30*32 };
  const ride = {
    id: 8, name: "Whirligig", type: 1, classification: "ride", status: "open", price: [30],
    excitement: 0, intensity: 0, nausea: 0, runningCost: 0, totalProfit: 0, totalCustomers: 446, downtime: 0,
    stations: [{ x: 47*32, y: 32*32, z: 112, hasEntrance: true, hasExit: true, exit: { x: 47*32, y: 33*32 } }],
  };
  const plans = computeStaffPatrolAssignments(grid, [ride], [mechanic, { ...mechanic, id: 507, patrolMode: "roam" }]);
  assert.deepEqual(plans, [{ staffId: 55, staffType: "mechanic", boxes: [] }]);
});
