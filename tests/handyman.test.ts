import { CleaningHistory } from "../packages/orchestrator/src/world/cleaning-history.ts";
import { cleanLitter } from "../packages/orchestrator/src/director/live/cleanup.ts";
import { PERSISTENT_LITTER_TICKS, type LitterSummary } from "@neuro-coaster/protocol";
import assert from "node:assert/strict";
import test from "node:test";
import {
  type GuestsSummary,
  type StaffSummary,
  type ZoneSummary,
  type RideSummary,
  RideType,
} from "@neuro-coaster/protocol";
import { makeParkGrid } from "./helpers/offline-world.ts";
import {
  cleaningGraph,
  cleaningCoverage,
  connect,
  key,
  patrolBoxes,
  planHandymen,
  zonePaths,
} from "../packages/orchestrator/src/world/handyman.ts";
import type { LiveContext } from "../packages/orchestrator/src/director/live/context.ts";
import { paint, rectangle } from "../packages/orchestrator/src/director/live/patrols.ts";

function midway() {
  const grid = makeParkGrid(60, 32);
  grid.applyTiles(
    Array.from({ length: 50 }, (_, i) => ({
      ...grid.get(i + 1, 8)!,
      hasPath: true,
      pathZ: 112,
      pathEdges: 5,
      isParkEntrance: i === 0,
    })),
  );
  return grid;
}
function worker(id: number): StaffSummary {
  return { id, name: "Helper " + id, x: 64, y: 256, z: 112, orders: 7, staffType: "handyman" };
}

test("full midway coverage, connected patrols, no lawn, overlap or churn", () => {
  const graph = cleaningGraph(midway(), []);
  assert.equal(graph.size, 49);
  for (let n = 1; n <= 7; n++) {
    const workers = Array.from({ length: n }, (_, i) => worker(i));
    const plans = planHandymen(graph, workers);
    const updated = workers.map((s) => {
      const area = plans.get(s.id)!;
      const xs = area.map((p) => p.x);
      assert.equal(Math.max(...xs) - Math.min(...xs) + 1, xs.length);
      assert.deepEqual(new Set(patrolBoxes(area).flatMap(rectangle).map(key)), new Set(area.map(key)));
      return { ...s, patrol: area };
    });
    assert.deepEqual(cleaningCoverage(graph, updated, []), { covered: 49, total: 49, overlap: 0, pressure: [] });
    const again = planHandymen(graph, updated.reverse());
    for (const s of updated) assert.deepEqual(again.get(s.id)?.map(key), s.patrol.map(key));
  }
});

test("patrol graph follows reciprocal slopes, upper paths and queues but excludes a height mismatch", () => {
  const grid = midway();
  grid.applyTiles([
    { ...grid.get(5, 8)!, pathEdges: 7 },
    { ...grid.get(5, 9)!, hasPath: true, pathIsQueue: true, pathZ: 112, pathEdges: 10, pathSlopeDir: 1 },
    {
      ...grid.get(5, 10)!,
      hasPath: true,
      pathIsQueue: true,
      pathZ: 80,
      pathEdges: 0,
      upperPaths: [{ pathZ: 128, pathEdges: 10, pathSlopeDir: null, pathIsQueue: true }],
    },
    { ...grid.get(5, 11)!, hasPath: true, pathIsQueue: true, pathZ: 112, pathEdges: 8 },
  ]);
  const graph = cleaningGraph(grid, []);
  assert.equal(graph.get("5,10")?.z, 128);
  assert.equal(graph.has("5,11"), false);
  assert.equal(graph.size, 51);
});

test("a busy food court with bins, litter and a high nausea exit gets a shorter route", () => {
  const grid = midway();
  grid.applyTiles([{ ...grid.get(6, 8)!, pathHasBin: true }]);
  const guests = { heatCells: [{ cellX: 0, cellY: 0, count: 32 }], litter: [{ x: 6, y: 8 }] } as GuestsSummary;
  const rides = [
    { type: RideType.FOOD_STALL, stations: [{ x: 6 * 32, y: 8 * 32 }] },
    { type: 33, nausea: 500, stations: [{ x: 45 * 32, y: 8 * 32, exit: { x: 7 * 32, y: 8 * 32 } }] },
  ] as RideSummary[];
  const graph = cleaningGraph(grid, rides, guests);
  assert.ok(graph.get("6,8")!.weight >= 16);
  const plans = planHandymen(graph, [worker(1), worker(2)]);
  assert.ok(plans.get(1)!.length < plans.get(2)!.length);
});

test("manual and roaming staff stay out of automatic rotation, with connectors only where necessary", () => {
  const graph = cleaningGraph(midway(), []);
  const zone = (centerX: number) => zonePaths(graph, { centerX, centerY: 8 } as ZoneSummary);
  assert.equal(zone(72).length, 0);
  const pinned = { ...worker(1), patrolMode: "manual" as const, patrol: zone(24) };
  const roaming = { ...worker(2), patrolMode: "roam" as const };
  const plans = planHandymen(graph, [pinned, roaming, worker(3), worker(4)]);
  assert.equal(plans.size, 2);
  assert.equal([...plans.values()].flat().length, 33);
  assert.equal(planHandymen(graph, [pinned, worker(3)]).get(3)?.length, 49);
  assert.equal(connect(graph, zone(8), zone(40))?.length, 46);
});

test("a manual crossing does not strand a worker on a short stub", () => {
  const graph = cleaningGraph(midway(), []);
  const pinned = { ...worker(1), patrolMode: "manual" as const, patrol: [{ x: 5, y: 8 }] };
  const plans = planHandymen(graph, [pinned, worker(2), worker(3)]);
  assert.deepEqual([...plans.values()].map((g) => g.length).sort(), [24, 25]);
  assert.equal(new Set([...plans.values()].flat()).size, 49);
});

test("a reciprocal edge at the wrong elevation cannot seed a disconnected path island", () => {
  const grid = midway();
  grid.applyTiles([{ ...grid.get(6, 8)!, pathZ: 144 }]);
  const graph = cleaningGraph(grid, []);
  assert.deepEqual([...graph.keys()], ["2,8", "3,8", "4,8", "5,8"]);
});

test("a short midway never traps a handyman on a single tile", () => {
  const grid = midway();
  grid.applyTiles([{ ...grid.get(4, 8)!, pathEdges: 1 }]);
  const paths = cleaningGraph(grid, []);
  const plans = planHandymen(paths, [worker(1), worker(2), worker(3)]);
  assert.deepEqual([...plans.values()].map((g) => g.length).sort(), [0, 0, 3]);
  assert.equal([...plans.values()].flat().length, paths.size);
});

test("failed pickup does not cancel a different held person or keep trying other destinations", async () => {
  const paths = [...cleaningGraph(midway(), []).values()];
  let pickups = 0;
  let cancels = 0;
  const ctx = {
    scenes: {
      act: async () => {
        pickups++;
        return { results: [{ ok: false, error: 2, cost: 0, errorMessage: "Cannot pick up" }] };
      },
    },
    client: {
      executeBatch: async () => {
        cancels++;
        return { results: [{ ok: true }] };
      },
    },
  } as unknown as LiveContext;
  await assert.rejects(paint(ctx, { ...worker(1), x: 0, patrol: paths }, paths), /Cannot pick up/);
  assert.equal(pickups, 1);
  assert.equal(cancels, 0);
});

const rubbish = (x: number, observedTicks = PERSISTENT_LITTER_TICKS): LitterSummary =>
  ({ x, y: 8, z: 112, observationId: x, observedTicks });

test("persistent litter is counted once per sector and once per covering sweeper, with recent service and rewind", () => {
  const history = new CleaningHistory();
  const guests = { litter: [rubbish(5), rubbish(6, PERSISTENT_LITTER_TICKS-1), rubbish(7), rubbish(20)] } as GuestsSummary;
  const zone = { id: 2, centerX: 8, centerY: 8 } as ZoneSummary;
  const sample = (tick: number, swept: number) => history.report("Castle", tick, guests, [
    { ...worker(1), patrol: [rubbish(5)], litterSwept: swept, binsEmptied: swept },
    { ...worker(2), patrol: [rubbish(5)] },
    { ...worker(3), patrol: [rubbish(7)], orders: 0 },
  ], [zone]);
  const report = sample(100, 5);
  assert.equal(report.persistent, 3);
  assert.equal(report.unassigned, 2);
  assert.equal(report.hotspots[0].count, 3);
  assert.deepEqual(sample(500, 8).workers.get(1), { elapsed: 400, sweeps: 3, bins: 3, persistent: 1 });
  assert.equal(sample(200, 6).workers.get(1)?.elapsed, 0);
  assert.equal(sample(9000, 9).workers.get(1)?.elapsed, 0);
});

test("several manual crossings cannot consume the remaining automatic workers on tiny islands", () => {
  const graph = cleaningGraph(midway(), []);
  const pin = { ...worker(7), patrolMode: "manual" as const, patrol: [rubbish(5), rubbish(9), rubbish(13)] };
  const routes = [...planHandymen(graph, [pin, worker(1), worker(2), worker(3), worker(4)]).values()];
  assert.equal(routes.length, 4);
  assert.ok(routes.every(r => r.length <= 16 && r.length >= 8));
  assert.equal(new Set([...routes.flat(), ...pin.patrol].map(key)).size, graph.size);
});

function emergency(items: LitterSummary[], paused = false) {
  const staff: StaffSummary[] = [];
  const drops: number[] = [];
  const grid = midway();
  const ctx = {
    world: { getGrid: () => grid },
    client: {
      getSnapshot: () => ({ paused }),
      getGuestsSummary: () => ({ litter: items }),
      getStaff: () => staff,
      setStaffPatrolMode: (id: number, mode: "roam") => { staff.find(s => s.id === id)!.patrolMode = mode; },
    },
    scenes: { act: (calls: {action: string; args: {id: number; x: number}}[]) => {
      if (calls[0].action === "staffhire") {
        staff.push(worker(77));
        return { results: [{ ok: true, data: { peep: 77 } }] };
      }
      assert.deepEqual(calls.map(c => c.action), ["peeppickup", "peeppickup"]);
      assert.ok(calls.every(c => c.args.id === 77));
      const x = calls[1].args.x / 32;
      drops.push(x);
      const target = items.find(p => p.x === x)!;
      if (!target) return { results: [{ ok: true }, { ok: true }] };
      // An unrelated entity reuses the ID before the sweep counter updates.
      target.observationId! += 100;
      target.observedTicks = 0;
      return { results: [{ ok: true }, { ok: true }] };
    } },
  } as unknown as LiveContext;
  return { staff, ctx, drops };
}

test("emergency hire reuses a single worker, longest observed first, bounded and verified independently of counters", async () => {
  const { ctx, staff, drops } = emergency(Array.from({length: 7}, (_,i) => rubbish(5+i, PERSISTENT_LITTER_TICKS+i)));
  const first = await cleanLitter(ctx, [...staff], true);
  assert.match(first.message, /6 drops, 6 targeted items gone, 0 sweeps recorded/);
  assert.deepEqual(drops, [11,10,9,8,7,6]);
  assert.equal(staff[0].patrolMode, "roam");
  assert.ok((await cleanLitter(ctx, staff, false, 77)).ok);
  assert.equal(drops[6], 5, "the remaining persistent item precedes newly observed replacements");
  assert.equal(staff.length, 1);
});

test("a recovery save can be cleaned immediately without any age information", async () => {
  const { ctx, staff, drops } = emergency([rubbish(5, 0), rubbish(10, 0), rubbish(11, 0)]);
  assert.ok((await cleanLitter(ctx, [...staff], true)).ok);
  assert.deepEqual(drops, [10, 11, 5]);
});

test("no emergency spending for empty areas, paused games or out-of-zone targets, and no patrol escape", async () => {
  for (const { ctx, staff } of [emergency([]), emergency([rubbish(5)], true), emergency([rubbish(22)])]) {
    const result = await cleanLitter(ctx, [...staff], true, undefined, { centerX: 8, centerY: 8 } as ZoneSummary);
    assert.equal(result.ok, false);
    assert.equal(staff.length, 0);
  }
  const { ctx, drops } = emergency([rubbish(5)]);
  const s = { ...worker(77), patrol: [rubbish(8), rubbish(9)] };
  assert.equal((await cleanLitter(ctx, [s], false, 77)).ok, false);
  assert.equal(drops.length, 0);
});

test("a temporarily unavailable worker moves once the same pickup becomes valid", async () => {
  const paths = [...cleaningGraph(midway(), []).values()];
  const member = { ...worker(1), x: 0, patrol: paths };
  let attempts = 0, queries = 0;
  const ctx = {
    scenes: {
      act: async () => {
        if (!attempts++) return { results: [{ ok:false, error:2 }] };
        member.x = 64;
        return { results: [{ok:true}, {ok:true}] };
      },
    },
    client: {
      getStaff: () => [member],
      queryBatch: () => ({ results: [{ ok: ++queries >= 2 }] }),
      executeBatch: () => assert.fail("unexpected cancellation"),
    },
  } as unknown as LiveContext;
  await paint(ctx,member,paths);
  assert.equal(attempts,2);
  assert.equal(queries,2);
});

test("emergency cleanup can reach an isolated path then returns the handyman to the main walk", async () => {
  const { ctx,staff,drops } = emergency([rubbish(20)]);
  const grid = await ctx.world.getGrid();
  grid.applyTiles([{...grid.get(15,8)!,hasPath:false}]);
  staff.push(worker(77));
  const result = await cleanLitter(ctx, staff,false,77);
  assert.match(result.message,/Returned to connected/);
  assert.deepEqual(drops,[20,2]);
});
