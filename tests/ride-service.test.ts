import { plantEdits, plantFreeGrid, neededPlants } from "../packages/orchestrator/src/solver/vegetation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { existsSync } from "node:fs";
import type { RideSummary } from "@neuro-coaster/protocol";
import { RideWatch, rideAccess } from "../packages/orchestrator/src/solver/ride-operations.ts";
import { planAccess } from "../packages/orchestrator/src/solver/ride-access.ts";
import { loadConfig } from "../packages/orchestrator/src/config.ts";
import { makeStubWorld } from "./helpers/stub-engine.ts";
import { makeGrid } from "./helpers/offline-world.ts";
import { withLiveDirector } from "./helpers/live-session.ts";

function fixture() {
  const grid = makeGrid(10, 7);
  for (let x = 1; x < 7; x++) Object.assign(grid.get(x, 3)!, { hasPath: true, pathZ: 112, pathEdges: 5 });
  Object.assign(grid.get(0, 3)!, { isParkEntrance: true, hasEntrance: true });
  Object.assign(grid.get(6, 3)!, { pathEdges: 3 });
  Object.assign(grid.get(5, 3)!, { pathEdges: 7 });
  Object.assign(grid.get(5, 4)!, {
    hasPath: true,
    pathZ: 112,
    pathEdges: 10,
    pathIsQueue: true,
    queueRideId: 7,
    queueStation: 0,
  });
  const station = {
    x: 160,
    y: 192,
    z: 112,
    stationIndex: 0,
    queueMinutes: 15,
    hasEntrance: true,
    hasExit: true,
    entrance: { x: 160, y: 160, z: 112, direction: 1 },
    exit: { x: 192, y: 128, z: 112, direction: 1 },
  };
  const ride: RideSummary = {
    id: 7,
    type: 1,
    name: "Test",
    classification: "ride",
    status: "open",
    price: [0],
    stations: [station],
    excitement: 500,
    intensity: 500,
    nausea: 300,
    runningCost: 200,
    totalProfit: 100,
    totalCustomers: 500,
    downtime: 0,
  };
  return { grid, ride, station };
}

test("station access checks queue ownership, directed exit and height independently", () => {
  const { grid, station } = fixture();
  const access = () => rideAccess(grid)(7, station);
  assert.ok(access().entranceOK && access().exitOK);
  grid.get(5, 4)!.queueStation = 1;
  assert.equal(access().entranceOK, false);
  grid.get(5, 4)!.queueStation = 0;
  station.exit.z += 16;
  assert.equal(access().exitOK, false);
  station.exit.z -= 16;
  Object.assign(grid.get(4, 3)!, { features: [{ type: "banner", direction: 0, noEntry: true, z: 128 }] });
  assert.equal(access().exitOK, false);
  assert.equal(access().entranceOK, true);
});

test("separate loading and unloading platforms can share one working pair of doors", () => {
  const { grid, ride, station } = fixture();
  const { snapshot } = makeStubWorld();
  const watch = new RideWatch();
  const { exit, ...loading } = station;
  const { entrance, ...unloading } = station;
  ride.stations = [
    { ...loading, hasExit: false },
    { ...unloading, stationIndex: 1, hasEntrance: false },
  ];
  assert.doesNotMatch(watch.report(grid, [ride], snapshot).join(" "), /missing|unreachable|no return/);
  ride.stations.pop();
  assert.match(watch.report(grid, [ride], snapshot).join(" "), /missing exit building/);
});

test("history counts breakdown transitions once and samples low throughput only with a wait", () => {
  const { grid, ride, station } = fixture();
  const { snapshot } = makeStubWorld();
  snapshot.parkOpen = true;
  const watch = new RideWatch();
  const observe = (tick: number, brokenDown = false) => {
    snapshot.date.ticksElapsed = tick;
    return watch.report(grid, [{ ...ride, brokenDown }], snapshot).join(" ");
  };
  assert.doesNotMatch(observe(10), /low throughput/);
  assert.match(observe(4200), /low throughput/);
  station.queueMinutes = 0;
  assert.doesNotMatch(observe(4300), /low throughput/);
  observe(5000, true);
  assert.doesNotMatch(observe(5010, true), /observed breakdowns/);
  observe(5100);
  assert.match(observe(5200, true), /2 observed breakdowns/);
  assert.doesNotMatch(observe(22000, true), /observed breakdowns/);
  assert.doesNotMatch(observe(1, true), /observed breakdowns/);
});

test("repair previews clear only plants crossed by a path or queue and leave the live map intact", () => {
  for (const job of ["repair_exit", "repair_entrance"] as const) {
    const { grid, ride, station } = fixture();
    const x = job === "repair_exit" ? 6 : 5;
    const y = job === "repair_exit" ? 3 : 4;
    const shrub = {
      hasPath: false,
      pathIsQueue: false,
      hasSmallScenery: true,
      hasScenery: true,
      smallSceneryIndices: [4],
    };
    Object.assign(grid.get(x, y)!, shrub);
    Object.assign(grid.get(8, 4)!, shrub);
    const catalog = {
      smallScenery: [{ type: "small_scenery", identifier: "shrub", index: 4, name: "Shrub" }],
      features: [],
    };
    assert.equal(planAccess(grid, ride, station, job), null);
    const preview = plantFreeGrid(grid, plantEdits(grid, catalog));
    const route = planAccess(preview.grid, ride, station, job);
    assert.ok(route);
    const edits = neededPlants(preview.byTile, route);
    assert.deepEqual(
      edits.map((e) => e.step.tile),
      [{ x, y }],
    );
    assert.ok(grid.get(x, y)!.hasScenery);
    assert.equal(plantEdits(grid, catalog, new Set([x + "," + y])).length, 1);
  }
});

test("access repairs do not replace a working route or existing scenery", () => {
  const { grid, ride, station } = fixture();
  assert.equal(planAccess(grid, ride, station, "repair_exit"), null);
  Object.assign(grid.get(6, 3)!, { hasPath: false, hasScenery: true });
  assert.equal(planAccess(grid, ride, station, "repair_exit"), null);
  grid.get(6, 3)!.hasScenery = false;
  assert.ok(planAccess(grid, ride, station, "repair_exit"));
});

const scenario = (file: string) => path.join(loadConfig().rct2DataPath, "Scenarios", file + ".SC6");
const ashes = scenario("Europe - Renovation");
test(
  "From the Ashes reconnects existing paths, refurbishes and reopens without demolition",
  {
    skip: !existsSync(ashes) && "Wacky Worlds unavailable",
  },
  async () => {
    await withLiveDirector(
      { userDir: "run/test-operations", ipcPort: 17482, hostPort: 17483, scenarioPath: ashes },
      async ({ session, srv }) => {
        const { world, engine, ipc } = session;
        srv.sendAction("ops", "inspect_park", { topic: "operations" });
        await srv.waitForFrame(
          (f) => f.command === "context" && String(f.data?.message).includes("entrance unreachable"),
        );
        const before = await engine.refreshWorld();
        const grid = await world.getGrid();
        const walls = grid.get(51, 39)?.walls;
        assert.ok(walls?.length);
        const paths = grid.getPathTiles().map((t) => [t.x, t.y, t.pathZ, t.queueRideId]);
        const repair = { ride_id: 3, action: "repair_exit" } as const;
        assert.match((await engine.serviceRide(repair)).message, /quoted/);
        assert.equal((await engine.serviceRide({ ...repair, max_cost_dollars: 0 })).ok, false);
        assert.equal((await world.getGrid()).getPathTiles().length, paths.length);
        const result = await engine.serviceRide({ ...repair, max_cost_dollars: 500 });
        assert.ok(result.ok, result.message);
        const after = await engine.refreshWorld();
        const issues = (rows: string[] = []) => rows.filter((r) => r.includes("unreachable")).length;
        assert.ok(issues(after.operations) < issues(before.operations));
        const current = await world.getGrid();
        assert.deepEqual(current.get(51, 39)?.walls, walls);
        for (const [x, y, z, queue] of paths) {
          const t = current.get(x!, y!)!;
          assert.ok(t.hasPath && t.pathZ === z && t.queueRideId === queue);
        }
        const renew = { ride_id: 1, action: "refurbish" } as const;
        assert.match((await engine.serviceRide(renew)).message, /quoted/);
        assert.equal((await engine.serviceRide({ ...renew, max_cost_dollars: 1 })).ok, false);
        assert.ok((await engine.serviceRide({ ...renew, max_cost_dollars: 500 })).ok);
        srv.sendAction("inspection", "service_ride", { ride_id: 1, action: "inspection", minutes: 10 });
        await srv.waitForFrame(
          (f) => f.command === "context" && String(f.data?.message).includes("Updated inspection on #1"),
        );
        assert.ok((await engine.updateRide({ rideId: 1, status: "open" })).ok);
        const rides = await ipc.getRides();
        assert.equal(rides.length, before.rides.length);
        const egg = rides.find((r) => r.id === 1)!;
        assert.equal(egg.status, "open");
        assert.equal(egg.maintenance?.inspectionInterval, 0);
        assert.ok(egg.maintenance!.reliability > before.rides.find((r) => r.id === 1)!.maintenance!.reliability);
        assert.equal((await engine.serviceRide({ ...renew, max_cost_dollars: 500 })).ok, false);
        assert.ok((await engine.serviceRide({ ride_id: 2, action: "trains", trains: 1 })).ok);
        assert.ok((await engine.serviceRide({ ride_id: 2, action: "dispatch", dispatch: "balanced" })).ok);
        assert.equal((await ipc.getRides()).find((r) => r.id === 2)?.maintenance?.maxWait, 30);
      },
    );
  },
);

test("Magic Mountain extends an inherited queue and keeps the exit connected", async () => {
  await withLiveDirector(
    {
      userDir: "run/test-queue-retrofit",
      ipcPort: 17484,
      hostPort: 17485,
      scenarioPath: scenario("Six Flags Magic Mountain"),
    },
    async ({ session }) => {
      const { engine, world, ipc } = session;
      const req = { ride_id: 72, action: "extend_queue", max_cost_dollars: 500 } as const;
      assert.equal((await engine.serviceRide(req)).ok, false);
      assert.ok((await engine.updateRide({ rideId: 72, status: "close" })).ok);
      const st = (await ipc.getRides()).find((r) => r.id === 72)!.stations[0]!;
      const before = rideAccess(await world.getGrid())(72, st);
      const result = await engine.serviceRide(req);
      assert.ok(result.ok, result.message);
      const after = rideAccess(await world.getGrid())(72, st);
      assert.ok(after.exitOK && after.entranceOK && after.queue.length > before.queue.length);
      assert.ok((await engine.updateRide({ rideId: 72, status: "open" })).ok);
    },
  );
});

test("a single mesh fence can restore a disconnected station, without bypassing signs or changing paths", async () => {
  const { reconnections } = await import("../packages/orchestrator/src/solver/path-reconnect.ts");
  const { grid, ride } = fixture();
  const wall = {direction:2,z:112,object:32,owned:false,primaryColour:0,secondaryColour:0,tertiaryColour:0};
  const inspect = () => reconnections(grid,[ride],32);
  assert.equal(inspect().length,0);
  grid.applyTiles([{...grid.get(4,3)!,pathEdges:1,walls:[wall],wallEdges:4},
    {...grid.get(5,3)!,pathEdges:6}]);
  const links = inspect();
  assert.equal(links.length,1);
  assert.equal(links[0].target.x,5);
  assert.equal(grid.get(5,3)?.pathEdges,6);
  assert.equal(reconnections(grid,[ride],31).length,0);
  grid.applyTiles([{...grid.get(5,3)!,pathHasAddition:true}]);
  assert.equal(inspect().length,0);
  grid.applyTiles([{...grid.get(5,3)!,pathHasAddition:false,pathEdges:7},
    {...grid.get(4,3)!,pathEdges:5, features:[{x:4,y:3,type:"banner",noEntry:true,...wall,z:128}]}]);
  assert.equal(inspect().length,0);
});
