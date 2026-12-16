import assert from "node:assert/strict";
import test from "node:test";
import { tileKey, type RideSummary } from "@neuro-coaster/protocol";
import { makeGrid } from "./helpers/offline-world.ts";
import { planDiversion, removable, missingPaths } from "../packages/orchestrator/src/solver/path-diversion.ts";
import { pathConflict } from "../packages/orchestrator/src/solver/td6-placement.ts";
import {
  accessBaseline,
  accessProblem,
  divertPaths,
  repairPrompt,
  repairPaths,
} from "../packages/orchestrator/src/director/live/diversions.ts";
import type { LiveContext } from "../packages/orchestrator/src/director/live/context.ts";

function midway() {
  const grid = makeGrid(20, 20);
  for (let x = 1; x < 18; x++)
    grid.applyTiles([
      {
        ...grid.get(x, 8)!,
        hasPath: true,
        isParkEntrance: x === 1,
        pathEdges: 15,
        pathZ: 112,
        spans: [{ kind: "path", baseZ: 112, clearanceZ: 144 }],
      },
    ]);
  return grid;
}

test("saved track must clear every deck, including sloped paths and stacked crossings", () => {
  const t = midway().get(8, 8)!;
  const high = { lowZ: 144, highZ: 176 };
  assert.equal(pathConflict(t, [high]), false);
  assert.equal(pathConflict(t, [high, { lowZ: 136, highZ: 152 }]), true);
  assert.equal(pathConflict({ ...t, spans: [] }, [high]), true);
  const upper = { ...t, pathZ: 160, pathSlopeDir: 2 };
  assert.equal(pathConflict({ ...t, upperPaths: [upper] }, [high]), true);
  assert.equal(
    pathConflict({ ...t, upperPaths: [upper], spans: [...t.spans!, { kind: "path", baseZ: 160, clearanceZ: 208 }] }, [
      high,
    ]),
    true,
  );
});

test("a TD6 detour preserves every regular deck and avoids huts, cuts and protected tiles", () => {
  const grid = midway();
  const t = grid.get(8, 8)!;
  const hut = { x: 8, y: 9 };
  const plan = planDiversion(grid, [t], [hut], new Map([[tileKey(8, 8), [{ lowZ: 112, highZ: 168 }]]]));
  assert.ok(plan);
  assert.ok(plan.diversion.bypass.length > 0);
  assert.ok(plan.diversion.bypass.every((p) => p.x !== 8 || (p.y !== 9 && p.y !== 8)));
  const before = grid.getReachablePathTiles().filter((p) => p !== t);
  assert.equal(missingPaths(plan.grid, before).length, 0);
  assert.equal(missingPaths(grid.withoutPaths([t]), before).length, 9);
  assert.equal(grid.get(8, 8)!.hasPath, true);
  assert.ok(accessProblem(grid.withoutPaths([t]), accessBaseline(grid, [], [t])));
  for (const flags of [
    { pathIsQueue: true },
    { pathHasAddition: true },
    { isParkEntrance: true },
    { upperPaths: [t] },
    { owned: false },
  ])
    assert.equal(removable(grid, { ...t, ...flags }), false);
  const shop = { id: 1, stations: [{ x: 8 * 32, y: 9 * 32 }] } as RideSummary;
  assert.throws(() => accessBaseline(grid, [shop], [t]), /shop/);
});

function game() {
  let grid = midway();
  const remove = [grid.get(8, 8)!];
  let refuse = false;
  const edits: string[] = [];
  const ctx = {
    world: { getGrid: async () => grid, markDirty: () => {} },
    stage: { instant: true, presentBuildStep: async () => {}, setHighlight: async () => {} },
    catalog: { load: async () => ({ pathStyle: { surfaceObject: 0, railingsObject: 0 } }) },
    client: {
      getSnapshot: async () => ({ cash: 9999, date: { ticksElapsed: 1 }, parkName: "Test" }),
      getStaff: async () => [],
      getRides: async () => [],
      listReservations: async () => ({ reservations: [] }),
      queryBatch: async (calls: unknown[]) => ({ results: calls.map(() => ({ ok: true, cost: 10 })) }),
      executeBatch: async (calls: Array<{ action: string; args: { x: number; y: number } }>) => {
        if (refuse) return { completedCount: 0, results: [{ ok: false, error: 1, cost: 0 }] };
        for (const c of calls) {
          edits.push(c.action);
          const t = grid.get(c.args.x / 32, c.args.y / 32)!;
          grid.applyTiles([{ ...t, hasPath: c.action === "footpathplace", pathEdges: 15, pathZ: 112 }]);
        }
        return { completedCount: calls.length, results: calls.map(() => ({ ok: true, cost: 10 })) };
      },
    },
  } as unknown as LiveContext;
  return {
    ctx,
    edits,
    change: planDiversion(grid, remove, [], new Map())!.diversion,
    breakTile: (p: { x: number; y: number }) => {
      grid = grid.withoutPaths([grid.get(p.x, p.y)!]);
    },
    refuse: (v: boolean) => {
      refuse = v;
    },
    damage: () => {
      grid = midway().withoutPaths(remove);
    },
  };
}

test("failed bypass leaves the original path intact", async () => {
  const g = game();
  g.refuse(true);
  await assert.rejects(divertPaths(g.ctx, g.change), /0\/1 cuts/);
  assert.equal(g.edits.length, 0);
  assert.equal(repairPrompt(g.ctx), undefined);
});

test("a forced repair is single-use and a failed attempt can be retried without a force loop", async () => {
  const g = game();
  const done = await divertPaths(g.ctx, g.change);
  assert.equal(g.edits.at(-1), "footpathremove");
  assert.equal(repairPrompt(g.ctx), undefined);
  g.damage();
  const issue = await done.verify();
  assert.match(issue!, /repair-/);
  assert.equal(repairPrompt(g.ctx), issue);
  assert.equal(repairPrompt(g.ctx), undefined);
  const id = issue!.match(/repair-\d+/)![0];
  g.refuse(true);
  const failed = await repairPaths(g.ctx, id);
  assert.equal(failed.ok, false);
  assert.equal(repairPrompt(g.ctx), undefined);
  g.refuse(false);
  assert.equal((await repairPaths(g.ctx, id)).ok, false);
  assert.equal((await repairPaths(g.ctx, failed.message.match(/repair-\d+/)![0])).ok, true);
});

test("a missing middle bypass tile can be repaired without rebuilding the surviving ends", async () => {
  const g = game();
  const done = await divertPaths(g.ctx, g.change);
  assert.ok(g.change.bypass.length >= 3);
  g.breakTile(g.change.bypass[1]!);
  const issue = await done.verify();
  assert.match(issue!, /Restore 1 tile /);
  const count = g.edits.length;
  const repaired = await repairPaths(g.ctx, issue!.match(/repair-\d+/)![0]);
  assert.ok(repaired.ok);
  assert.equal(g.edits.length, count + 1);
  assert.equal(await done.verify(), undefined);
});
