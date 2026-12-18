import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { dirDelta, LAND_STEP_Z, RideType } from "@neuro-coaster/protocol";
import { loadConfig } from "../packages/orchestrator/src/config.ts";
import {
  planCustomCoasterStationSites, replanCustomCoasterStationSite, stationStillFits,
} from "../packages/orchestrator/src/coaster/station-sites.ts";
import { payloadOf } from "../packages/orchestrator/src/director/live/proposals.ts";
import { rideAccess } from "../packages/orchestrator/src/solver/ride-operations.ts";
import { planFlatRideOrStallAtSite } from "../packages/orchestrator/src/solver/flat-rides.ts";
import { makeOfflineSegments, makeOfflineSpec, makeParkGrid } from "./helpers/offline-world.ts";
import { withLiveDirector } from "./helpers/live-session.ts";
import { needsGame } from "./helpers/needs-game.ts";

test("deep water supports a connected station but never substitutes for ground under track supports", () => {
  const grid = makeParkGrid();
  const segments = makeOfflineSegments();
  const spec = makeOfflineSpec();
  const ride = {
    category: "rollercoaster", rideType: spec.rideType, objectIndex: 0,
    identifier: "rct2.ride.co1", legacyIdentifier: "CO1", name: "Junior Coaster",
  };
  for (let x = 2; x < 46; x++) for (let y = 2; y < 46; y++) {
    const tile = grid.get(x, y)!;
    if (y === 8) Object.assign(tile, { hasPath: true, pathZ: 112, pathEdges: 5 });
    else Object.assign(tile, { surfaceZ: 16, waterHeight: 96 });
  }
  const [site] = planCustomCoasterStationSites(grid, ride, spec, segments, { maxSites: 1 });
  assert.ok(site);
  assert.equal(site.origin.z, 112);
  assert.ok(site.queue.length && site.exitPath.length);
  for (const p of [...site.queue, ...site.exitPath]) {
    assert.ok(p.baseZ >= grid.get(p.x, p.y)!.waterHeight + LAND_STEP_Z);
  }
  assert.ok(replanCustomCoasterStationSite(grid, site, segments));
  assert.equal(stationStillFits(grid, { ...site, spec: { ...spec, maxHeight: 4 } }), false);
  for (const p of [...site.stationTiles, site.entrance, site.exit]) {
    const tile = grid.get(p.x, p.y)!;
    for (const change of [{ waterHeight: 112 }, { owned: false, hasRights: true }, { hasPath: true },
      { spans: [{ kind: "track" as const, baseZ: 120, clearanceZ: 152 }] }]) {
      grid.applyTiles([{ ...tile, ...change }]);
      assert.equal(stationStillFits(grid, site), false);
      grid.applyTiles([tile]);
    }
  }
});

test("Lucky Lake opens a custom Mouse Cars coaster with station, huts and access over water", needsGame(), async () => {
  await withLiveDirector({
    userDir: "run/test-water-station", ipcPort: 18341, hostPort: 18342,
    scenarioPath: path.join(loadConfig().rct2DataPath, "Scenarios", "Lucky Lake.SC6"),
  }, async ({ session }) => {
    const { engine, world, ipc } = session;
    const view = await engine.refreshWorld();
    const options = await engine.listBuildCatalog("custom_coaster", view);
    const mouse = options.find(o => o.rideItem?.identifier === "rct2.ride.smc1");
    assert.ok(mouse);
    const menu = await engine.proposeSites("custom_coaster", mouse, view);
    const grid = await world.getGrid();
    const proposal = menu.proposals.find(p => {
      const data = payloadOf(p);
      if (data.kind !== "custom_coaster_station") return false;
      const s = data.stationSite;
      return [...s.stationTiles, s.entrance, s.exit].every(t => grid.get(t.x, t.y)!.waterHeight > 0);
    });
    await engine.endPlacement();
    assert.ok(proposal);
    assert.match(proposal.summary, /station over water/);
    const start = await engine.commitSite({ ...menu, category: "custom_coaster", menuId: 1 }, proposal, {});
    const lift = start.coasterDraft?.options.find(o => o.macroId === "lift_short");
    assert.ok(lift, start.message);
    const added = await engine.addCoasterElement(lift.choice);
    assert.ok(added.ok, added.message);
    // Simulate a UI batch that reports success but leaves the station
    // without its entrance. A second loss must preserve the draft.
    const execute = ipc.executeBatch.bind(ipc);
    let losses = 0;
    ipc.executeBatch = async (calls, stop) => {
      const result = await execute(calls, stop);
      const entrance = calls.find(c => c.action === "rideentranceexitplace" && !c.args.isExit);
      if (entrance && losses < 3) {
        if (losses === 1) assert.deepEqual(calls, [entrance]);
        const { x, y, ride, station } = entrance.args;
        const removed = await execute([{ action: "rideentranceexitremove", args: { x, y, ride, station, isExit: false } }]);
        assert.equal(removed.completedCount, 1);
        losses++;
      }
      return result;
    };
    const opts = { name: "Water Mouse", openImmediately: true };
    const defer = engine.work.deferPatrols;
    assert.ok(defer);
    let requests = 0;
    engine.work.deferPatrols = () => { requests++; defer(); };
    const interrupted = await engine.finishCoaster(opts);
    assert.equal(requests, 0, "a refused finish stays in the builder");
    assert.equal(interrupted.ok, false);
    assert.match(interrupted.message, /no entrance after retry/);
    assert.ok(interrupted.draft?.isClosed);
    const result = await engine.finishCoaster(opts);
    assert.equal(losses, 3);
    assert.equal(requests, 1, "a confirmed finish schedules one patrol update");
    assert.ok(result.ok, result.message);
    const ride = (await ipc.getRides()).find(r => r.id === start.rideId);
    assert.equal(ride?.status, "open");
    const after = await world.getGrid();
    const access = rideAccess(after)(ride.id, ride.stations[0]!);
    assert.ok(access.entranceOK && access.exitOK);
    assert.ok(access.queue.length > 0);
    for (const deck of [...access.queue, access.exit!]) {
      const t = after.get(deck.x, deck.y)!;
      assert.ok(t.waterHeight > 0 && deck.pathZ > t.waterHeight);
    }
  });
});

const lakeBuilds = [
  [["thrill_ride", "Twist"], ["shop_stall", "Drinks Stall"], ["custom_ride", "Log Flume"]],
  [["transport_ride", "Small Monorail"], ["transport_ride", "American Style Steam"]],
] as const;

for (const [index, builds] of lakeBuilds.entries()) {
  test("Lucky Lake opens accessible water builds for " + builds.map(b => b[1]).join(", "), needsGame(), async () => {
    await withLiveDirector({
      userDir: "run/test-lake-builds-" + index, ipcPort: 18631 + index, hostPort: 18732 + index,
      scenarioPath: path.join(loadConfig().rct2DataPath, "Scenarios", "Lucky Lake.SC6"),
    }, async ({ session: { engine, world, ipc } }) => {
      for (const [category, label] of builds) {
        const view = await engine.refreshWorld();
        const option = (await engine.listBuildCatalog(category, view)).find(o => o.label.includes(label));
        assert.ok(option, label);
        const menu = await engine.proposeSites(category, option, view);
        await engine.endPlacement();
        const grid = await world.getGrid();
        const proposal = menu.proposals.find(p => {
          const data = payloadOf(p);
          if (data.kind !== "build_plan") return false;
          const { plan } = data;
          return plan.steps.some(s => s.kind === "track" && s.tile && grid.get(s.tile.x, s.tile.y)?.waterHeight);
        });
        assert.ok(proposal, label + " needs a site with track over water");
        const data = payloadOf(proposal);
        assert.ok(data.kind === "build_plan" && data.replan(grid));
        const result = await engine.commitSite({ ...menu, category, menuId: 1 }, proposal, {});
        assert.ok(result.ok, result.message);
        const ride = (await ipc.getRides()).find(r => r.id === result.rideId);
        assert.equal(ride?.status, "open", result.message);
        const after = await world.getGrid();
        const { plan } = data;
        assert.ok(plan.footprint.some(t => {
          const cell = after.get(t.x, t.y);
          return cell?.waterHeight && cell.hasTrack;
        }));
        if (plan.kind === "stall") {
          const { dx, dy } = dirDelta(Number(plan.steps[0]!.call.args.direction));
          assert.ok(after.getReachablePathTiles().some(p => p.x === plan.site.x + dx && p.y === plan.site.y + dy &&
            p.pathZ === plan.baseZ && !p.pathIsQueue));
        } else {
          assert.equal(ride.stations.length, category === "transport_ride" ? 2 : 1);
          const access = rideAccess(after);
          for (const station of ride.stations) {
            const check = access(ride.id, station);
            assert.ok(check.entranceOK && check.exitOK && check.queue.length, label);
          }
        }
      }
    });
  });
}

test("a stall deck uses the water level for access and the lake bed for support limits", () => {
  const grid = makeParkGrid();
  const tile = { ...grid.get(10, 10)!, surfaceZ: 48, waterHeight: 96 };
  grid.applyTiles([tile, { ...grid.get(10, 11)!, hasPath: true, pathZ: 112, pathEdges: 5 }]);
  const site = { x: 10, y: 10, baseZ: 112, tiles: [tile] };
  const plan = () => planFlatRideOrStallAtSite(grid, site, { rideType: RideType.DRINK_STALL });
  assert.equal(grid.isClearForBuilding(10, 10), false);
  assert.equal(plan()?.baseZ, 112);
  for (const change of [{ surfaceZ: 32 }, { owned: false }, { hasTrack: true }, { hasPath: true },
    { spans: [{ kind: "track" as const, baseZ: 112, clearanceZ: 144 }] }]) {
    grid.applyTiles([{ ...tile, ...change }]);
    assert.equal(plan(), null);
  }
});
