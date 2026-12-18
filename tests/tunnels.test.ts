import { prepareTunnelSite } from "./helpers/tunnel-site.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { TrackElemType as E, dirDelta, tileToWorld } from "@neuro-coaster/protocol";
import { makeGrid, makeOfflineSegments, makeOfflineSpec, makeParkGrid } from "./helpers/offline-world.ts";
import { withLiveDirector } from "./helpers/live-session.ts";
import { startDraft } from "./helpers/coaster-drafts.ts";
import { describeStationSite } from "../packages/orchestrator/src/coaster/messages.ts";
import {
  planCustomCoasterStationSites,
  replanCustomCoasterStationSite,
} from "../packages/orchestrator/src/coaster/station-sites.ts";
import { HeadlessStage } from "../packages/orchestrator/src/stage/stage.ts";
import { cleaningGraph } from "../packages/orchestrator/src/world/handyman.ts";
import { terrainBand, TileGrid } from "../packages/orchestrator/src/world/tile-grid.ts";
import { findPath, findQueue } from "../packages/orchestrator/src/solver/pathfinder.ts";
import { resolveFootpathStyle } from "../packages/orchestrator/src/director/live/footpath-style.ts";
import { pathSteps, trackPlaceCall } from "../packages/orchestrator/src/solver/track-steps.ts";
import { advanceHead } from "../packages/orchestrator/src/solver/track-walker.ts";
import { tunnelCandidates, tunnelDescription } from "../packages/orchestrator/src/coaster/tunnels.ts";
import { isTrackFootprintClear, buildOccupiedSpans, getSupportedMacroElements } from "../packages/orchestrator/src/coaster/catalog.ts";
import { findReturnToStationPath, canCloseCircuit } from "../packages/orchestrator/src/coaster/router.ts";
import { needsGame } from "./helpers/needs-game.ts";

test("full cover, lakebeds, blocked portals and multi-tile elements", () => {
  const grid = makeGrid(8, 8, 112);
  const t = grid.get(3, 3)!;
  const span = { x: 3, y: 3, lowZ: 80, highZ: 112 };
  const clear = () => isTrackFootprintClear(grid, [span], new Map());
  assert.equal(terrainBand(t, 80, 112), "underground");
  assert.ok(clear());
  assert.equal(grid.isZRangeFree(3, 3, 80, 112), false);
  assert.ok(!isTrackFootprintClear(grid, [span], new Map(), { clearanceHeight: 40 }));
  assert.ok(!isTrackFootprintClear(grid, [span], buildOccupiedSpans([span])));
  t.slope = 3;
  t.waterHeight = 144;
  assert.ok(clear());
  assert.equal(terrainBand(t, 88, 120), "blocked");
  assert.equal(terrainBand(t, 112, 144), "blocked");
  assert.equal(terrainBand(t, 0, 32), "blocked");
  t.spans = [{ kind: "track", baseZ: 72, clearanceZ: 88 }];
  assert.ok(!clear());
  t.spans = [];
  t.owned = false;
  assert.ok(!clear());
  t.owned = true;
  const flat = makeOfflineSegments().get(E.FLAT)!;
  const head = { x: 96, y: 96, direction: 0, z: 80 };
  const above = advanceHead(head, { ...flat, onlyAboveGround: true });
  assert.ok(!isTrackFootprintClear(grid, above.piece.tiles, new Map()));
  const mixed = advanceHead(head, {
    ...flat,
    elements: [
      { x: 0, y: 0, z: 0 },
      { x: 32, y: 0, z: 0 },
    ],
  });
  grid.get(4, 3)!.surfaceZ = 80;
  assert.ok(!isTrackFootprintClear(grid, mixed.piece.tiles, new Map()));
});

test("reachability and closure cross a ridge and reject a buried obstruction", () => {
  const grid = makeGrid(10, 1, 64);
  for (let x = 3; x <= 6; x++) grid.get(x, 0)!.surfaceZ = 128;
  const args = [
    grid,
    { x: 32, y: 0, z: 64, direction: 2 },
    { x: 256, y: 0, z: 64, direction: 2 },
    makeOfflineSpec([E.FLAT]),
    makeOfflineSegments(),
    buildOccupiedSpans([]),
  ] as const;
  assert.ok(canCloseCircuit(...args));
  assert.equal(findReturnToStationPath(...args).pieces.length, 7);
  assert.ok(!canCloseCircuit(...args, { surfaceOnly: true }));
  grid.get(5, 0)!.spans = [{ kind: "path", baseZ: 64, clearanceZ: 96 }];
  assert.ok(!canCloseCircuit(...args));
});

test("draft suggestions can turn toward a ridge or drop into it and respect reserved paths", () => {
  const grid = makeGrid(32, 32, 64);
  const segments = makeOfflineSegments();
  const palette = getSupportedMacroElements(makeOfflineSpec(), segments);
  const head = { x: tileToWorld(12), y: tileToWorld(12), z: 64, direction: 2 };
  const occupied = buildOccupiedSpans([]);
  const probe = () => tunnelCandidates(grid, head, false, palette, segments, occupied, {});
  assert.deepEqual(probe(), []);
  // The ridge is off the current heading, beyond a quarter turn.
  const side = grid.get(13, 15)!;
  side.surfaceZ = 128;
  const turn = probe()[0]!;
  assert.equal(turn.macro.category, "turn");
  assert.equal(tunnelDescription(grid, turn.tiles, false)?.exits, true);
  occupied.set("13,15", [{ lowZ: 64, highZ: 96 }]);
  assert.deepEqual(probe(), []);

  // A level train clears the hill from above. A four-piece drop reaches
  // the right height to dive under it instead.
  head.z = 112;
  grid.get(16, 12)!.surfaceZ = 112;
  const dive = probe().find(w => w.macro.category === "drop");
  assert.ok(dive);
  assert.equal(dive.next.z, 64);
  assert.equal(tunnelDescription(grid, dive.tiles, false)?.label, "Through tunnel (1 covered tile)");
});

test("a tunnel queue preserves the reachable surface midway and cannot join it through rock", () => {
  const grid = makeGrid(10, 7, 64);
  for (let y = 0; y < 7; y++) {
    Object.assign(grid.get(4, y)!, {
      surfaceZ: 128,
      hasPath: true,
      pathZ: 128,
      pathEdges: 10,
      isParkEntrance: y === 0,
    });
  }
  const start = { x: 1, y: 3, z: 64, direction: 2 };
  const target = { x: 8, y: 3, z: 64 };
  const path = findPath(grid, start, [target], { isQueue: true, connectToAnyExistingPath: false });
  assert.ok(path);
  assert.ok(path.some((t) => t.x === 4 && t.baseZ === 64));
  grid.get(4, 3)!.pathHasBin = true;
  const updated = grid.withSimulatedPaths([{ x: 4, y: 3, z: 64, isQueue: true, slopeDirection: null }]);
  const crossing = cleaningGraph(updated, []).get("4,3")!;
  assert.equal(crossing.layers?.size, 1);
  assert.equal(crossing.weight, 3);
  assert.ok(updated.getReachablePathTiles().some((p) => p.y === 6 && p.pathZ === 128));
  assert.ok(!updated.getReachablePathTiles().some((p) => p.pathZ === 64));
  assert.equal(
    findPath(updated, { x: 3, y: 3, z: 128, direction: 2 }, [], { isQueue: false, connectToAnyExistingPath: true })
      ?.length,
    1,
  );
});

test("surface walls leave a tunnel open, but a wall at the walking height blocks it", () => {
  const grid = makeGrid(5, 1, 64);
  const ridge = grid.get(2, 0)!;
  ridge.surfaceZ = 128;
  ridge.wallEdges = 1;
  const wall = { object: 0, direction: 0, owned: false, primaryColour: 0, secondaryColour: 0, tertiaryColour: 0 };
  ridge.walls = [{ ...wall, z: 128 }];
  ridge.spans = [{ kind: "wall", baseZ: 128, clearanceZ: 160 }];
  const route = () => findPath(grid, { x: 0, y: 0, z: 64 }, [{ x: 4, y: 0, z: 64 }], { isQueue: false });
  assert.ok(route());
  ridge.walls.push({ ...wall, z: 64 });
  ridge.spans.push({ kind: "wall", baseZ: 64, clearanceZ: 96 });
  assert.equal(route(), null);
});

test("both queue and exit use a buried ramp and respect reserved track", () => {
  const grid = makeGrid(9, 1, 64);
  for (let x = 2; x <= 6; x++) grid.get(x, 0)!.surfaceZ = 128;
  grid.get(7, 0)!.surfaceZ = 80;
  Object.assign(grid.get(8, 0)!, { hasPath: true, pathZ: 80, surfaceZ: 80, pathEdges: 5 });
  const start = { x: 1, y: 0, z: 64, direction: 2 };
  for (const isQueue of [true, false]) {
    const route = isQueue
      ? findQueue(grid, start, 7, {})
      : findPath(grid, start, [], { isQueue, connectToAnyExistingPath: true });
    assert.equal(route?.length, 7);
    assert.ok(route?.some((p) => p.slopeType === 1 && p.x >= 2 && p.x <= 6));
    const blockedZIntervals = new Map([["4,0", [{ lowZ: 16, highZ: 128 }]]]);
    assert.equal(findPath(grid, start, [], { isQueue, connectToAnyExistingPath: true, blockedZIntervals }), null);
  }
});

test("OpenRCT2 builds an actual buried coaster return, walkway and queue beneath a lakebed and elevated path", needsGame(), async () => {
  await withLiveDirector({ userDir: "run/test-tunnels", ipcPort: 14662, hostPort: 14663 }, async ({ session }) => {
    const client = session.ipc;
    const { x, y, z, read, apply } = await prepareTunnelSite(client);

    const wx = tileToWorld(x + 3);
    await apply([{ action: "waterraise", args: { x1: wx, y1: tileToWorld(y), x2: wx, y2: tileToWorld(y + 4) } }]);
    const style = await resolveFootpathStyle(client);
    const crossing = [0, 1, 2, 3, 4].map((j) => ({
      x: x + 3,
      y: y + j,
      baseZ: z + 96,
      exitZ: z + 96,
      slopeType: 0 as const,
      slopeDirection: 0,
      isQueue: false,
    }));
    await apply(pathSteps(crossing, style).map((s) => s.call));
    const grid = await read();
    assert.equal(grid.get(x + 3, y)!.surfaceZ, z + 64);
    for (const j of [0, 2]) {
      const path = findPath(grid, { x, y: y + j, z, direction: 2 }, [{ x: x + 6, y: y + j, z }], {
        isQueue: j === 2,
        connectToAnyExistingPath: false,
      });
      assert.ok(path);
      assert.ok(path.some((p) => p.x === x + 3 && p.baseZ === z));
      const calls = pathSteps(path, style).map((s) => s.call);
      assert.ok((await client.queryBatch(calls)).results.every((r) => r.ok));
      await apply(calls);
    }
    const obj = (await client.getResearch()).inventedRides.find((r) => r.category === "rollercoaster")!;
    const { spec } = await client.coasterRideSpec({ rideType: obj.rideType, rideObject: obj.objectIndex });
    assert.ok(spec);
    const created = await client.executeBatch([
      {
        action: "ridecreate",
        args: {
          rideType: obj.rideType,
          rideObject: obj.objectIndex,
          entranceObject: 0,
          colour1: 0,
          colour2: 0,
          inspectionInterval: 2,
        },
      },
    ]);
    const id = created.results[0]?.data?.ride;
    assert.equal(typeof id, "number");
    const segments = new Map((await client.getTrackSegments()).map((t) => [t.type, t]));
    const start = { x: tileToWorld(x), y: tileToWorld(y + 4), z, direction: 2 };
    const route = findReturnToStationPath(
      grid,
      start,
      { ...start, x: tileToWorld(x + 6) },
      spec,
      segments,
      new Map(),
      { brakeRunTiles: 0 },
    );
    assert.ok(route.found);
    const proposals = tunnelCandidates(grid, start, false, getSupportedMacroElements(spec, segments),
      segments, new Map(), { clearanceHeight: spec.clearanceHeight });
    const crossingTrack = proposals.find(w => w.next.x === tileToWorld(x + 5) && w.next.y === start.y);
    assert.ok(crossingTrack);
    assert.equal(tunnelDescription(grid, crossingTrack.tiles, false)?.label, "Through tunnel (1 covered tile)");
    assert.equal(tunnelDescription(grid, crossingTrack.tiles, false)?.crossing, "under lakebed + path");
    assert.deepEqual(crossingTrack.pieces.map(p => p.type), route.pieces.slice(0, 5).map(p => p.type));
    const track = [...crossingTrack.pieces, ...route.pieces.slice(5)].map((p) => trackPlaceCall(p, obj.rideType, id as number));
    assert.ok((await client.queryBatch(track)).results.every((r) => r.ok));
    await apply(track);
    const final = await read();
    for (const j of [0, 2, 4]) {
      const tile = final.get(x + 3, y + j)!;
      assert.ok(tile.waterHeight > tile.surfaceZ);
      assert.ok(
        tile.spans?.some(
          (s) => s.baseZ === z && s.clearanceZ <= tile.surfaceZ && s.kind === (j === 4 ? "track" : "path"),
        ),
      );
      if (j !== 4) {
        assert.equal(tile.pathIsQueue, j === 2);
        assert.equal(tile.pathEdges, 5);
        assert.equal(tile.upperPaths?.[0]?.pathZ, z + 96);
        if (j === 2) assert.equal(tile.upperPaths?.[0]?.pathEdges, 10);
      }
    }
  });
});

test("station menus balance open ground and reachable tunnels and drop stale hints", () => {
  const grid = makeParkGrid(52, 52, 112);
  for (let x = 8; x < 44; x++) Object.assign(grid.get(x, 12)!, { hasPath: true, pathZ: 112, pathEdges: 5 });
  const spec = makeOfflineSpec();
  const segments = makeOfflineSegments();
  const ride = {
    category: "rollercoaster", rideType: spec.rideType, objectIndex: 0,
    identifier: "rct2.ride.co1", legacyIdentifier: "CO1", name: "Junior Coaster",
  };
  const scan = (preferTunnels: boolean) => planCustomCoasterStationSites(grid, ride, spec, segments, { preferTunnels });
  const ridge = (z: number) => {
    for (let x = 4; x < 48; x++) for (let y = 26; y < 29; y++) grid.get(x, y)!.surfaceZ = z;
  };
  ridge(176);
  const balanced = scan(false);
  assert.equal(balanced.length, 5);
  assert.ok(!balanced[0]!.tunnel);
  assert.equal(balanced[1]!.tunnel?.coveredTiles, 3);
  assert.equal(balanced[1]!.queue.length, 10);
  const [preferred] = scan(true);
  assert.ok(preferred?.tunnel);
  assert.match(describeStationSite(preferred), /Possible tunnel .*Short chain lift.*Short gentle drop/);
  ridge(112);
  const refreshed = replanCustomCoasterStationSite(grid, preferred, segments);
  assert.ok(refreshed);
  assert.equal(refreshed.tunnel, undefined);
  assert.deepEqual(scan(true), scan(false));
});

test("OpenRCT2 builds the tunnel opening advertised by the station menu", needsGame(), async () => {
  await withLiveDirector({ userDir: "run/test-tunnel-site", ipcPort: 15662, hostPort: 15663 }, async ({ session }) => {
    const client = session.ipc;
    const getGrid = async () => TileGrid.fromMapResult(await client.getMapTiles());
    const segmentsByType = new Map((await client.getTrackSegments()).map(t => [t.type, t]));
    const ride = (await client.getResearch()).inventedRides.find(r => r.category === "rollercoaster")!;
    const { spec } = await client.coasterRideSpec({ rideType: ride.rideType, rideObject: ride.objectIndex });
    assert.ok(spec);
    const grid = await getGrid();
    // Create a test ridge in otherwise flat land beyond the lift. Re-scan the whole park afterwards.
    const sites = planCustomCoasterStationSites(grid, ride, spec, segmentsByType, { maxSites: 10 });
    const ridge = sites.map(site => {
      const { dx, dy } = dirDelta(site.origin.direction);
      const end = site.stationTiles.at(-1)!;
      return [8, 9, 10].map(i => grid.get(end.x + dx * i, end.y + dy * i)!);
    }).find((tiles, i) => tiles.every(t => t?.owned && !t.spans?.length && !t.slope && t.surfaceZ === sites[i]!.origin.z));
    assert.ok(ridge);
    const raised = await client.executeBatch(ridge.map(t => ({
      action: "landsetheight", args: { x: tileToWorld(t.x), y: tileToWorld(t.y), height: t.surfaceZ / 8 + 8, style: 0 },
    })));
    assert.equal(raised.completedCount, ridge.length);
    const wx = tileToWorld(ridge[1]!.x), wy = tileToWorld(ridge[1]!.y);
    const lake = await client.executeBatch([{ action: "waterraise", args: { x1: wx, y1: wy, x2: wx, y2: wy } }]);
    assert.equal(lake.completedCount, 1);
    const [site] = planCustomCoasterStationSites(await getGrid(), ride, spec, segmentsByType, { preferTunnels: true });
    assert.ok(site?.tunnel);
    assert.match(describeStationSite(site), /under lakebed/);
    const started = await startDraft({
      client, getGrid, segmentsByType, stage: new HeadlessStage(), pathStyle: await resolveFootpathStyle(client),
    }, site, { name: "Hill" });
    assert.ok(started.ok);
    const starter = started.view.options[0]!;
    assert.equal(starter.macroId, site.tunnel.starterId);
    assert.match(starter.label, /toward tunnel/);
    const first = await started.session.addElement(starter.choice);
    const crossing = first.draft?.options.find(o => o.macroId === site.tunnel!.crossingId);
    assert.ok(crossing);
    assert.match(crossing.label, /under lakebed/);
    const built = await started.session.addElement(crossing.choice);
    assert.ok(built.ok, built.message);
    const after = await getGrid();
    const buried = site.tunnel.footprint.filter(p => {
      const tile = after.get(p.x, p.y)!;
      return tile.spans?.some(s => s.kind === "track" && s.baseZ === p.lowZ && s.clearanceZ <= tile.surfaceZ);
    });
    assert.equal(buried.length, site.tunnel.coveredTiles);
  });
});

test("long crossings identify lakebeds, paths and track only when they pass underneath", () => {
  const grid = makeGrid(24, 1, 64);
  const segments = makeOfflineSegments();
  const palette = getSupportedMacroElements(makeOfflineSpec([E.FLAT]), segments);
  const head = { x: 32, y: 0, z: 64, direction: 2 };
  const plan = () => tunnelCandidates(grid, head, false, palette, segments, new Map(), {});
  for (let x = 3; x <= 19; x++) grid.get(x, 0)!.surfaceZ = 128;
  grid.get(5, 0)!.waterHeight = 160;
  grid.get(6, 0)!.spans = [{ kind: "path", baseZ: 128, clearanceZ: 160 }];
  grid.get(7, 0)!.spans = [{ kind: "track", baseZ: 112, clearanceZ: 144 }];
  const [route] = plan();
  assert.ok(route);
  assert.equal(route.next.x, tileToWorld(21));
  const info = tunnelDescription(grid, route.tiles, false)!;
  assert.equal(info.length, 17);
  assert.equal(info.crossing, "under lakebed + path + track");
  grid.get(7, 0)!.spans = [{ kind: "track", baseZ: 16, clearanceZ: 48 }];
  assert.equal(tunnelDescription(grid, route.tiles, false)?.track, false);
  grid.get(5, 0)!.surfaceZ = 80;
  assert.ok(plan().every(w => w.next.x <= tileToWorld(5)), "water cannot supply missing cover");
});

test("an underground turn finds daylight around an obstruction without crossing reserved track", () => {
  const grid = makeGrid(22, 22, 64);
  const segments = makeOfflineSegments();
  const palette = getSupportedMacroElements(makeOfflineSpec(), segments);
  const head = { x: tileToWorld(2), y: tileToWorld(10), z: 64, direction: 2 };
  for (let x = 4; x <= 18; x++) for (let y = 6; y <= 14; y++) grid.get(x, y)!.surfaceZ = 144;
  const occupied = buildOccupiedSpans([{ x: 11, y: 10, lowZ: 16, highZ: 144 }]);
  const choices = tunnelCandidates(grid, head, false, palette, segments, occupied, {});
  const bend = choices.find(w => w.macro.id.includes("_then_turn_"));
  assert.ok(bend);
  assert.ok(bend.tiles.every(t => t.x !== 11 || t.y !== 10));
  assert.ok(bend.next.direction !== head.direction);
  assert.ok(tunnelDescription(grid, bend.tiles, false)?.exits);
  assert.ok(isTrackFootprintClear(grid, bend.tiles, occupied));
});

test("a buried descent clears a shallow bed, with a level exit on the far bank", () => {
  const grid = makeGrid(24, 1, 112);
  const segments = makeOfflineSegments();
  const palette = getSupportedMacroElements(makeOfflineSpec(), segments);
  const head = { x: 32, y: 0, z: 112, direction: 2 };
  for (let x = 3; x <= 9; x++) grid.get(x, 0)!.surfaceZ = 176;
  for (let x = 10; x <= 14; x++) grid.get(x, 0)!.waterHeight = 144;
  for (let x = 15; x <= 23; x++) grid.get(x, 0)!.surfaceZ = 64;
  const choices = tunnelCandidates(grid, head, false, palette, segments, new Map(), {});
  const dive = choices.find(w => w.macro.id.includes("_then_drop_"));
  assert.ok(dive);
  assert.equal(dive.next.z, 64);
  assert.equal(dive.next.x, tileToWorld(16));
  assert.ok(tunnelDescription(grid, dive.tiles, false)?.lakebed);
  assert.ok(isTrackFootprintClear(grid, dive.tiles, new Map()));
});
