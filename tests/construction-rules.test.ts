import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { existsSync } from "node:fs";
import { resolveFootpathStyle } from "../packages/orchestrator/src/director/live/footpath-style.ts";
import { encodeMapTiles } from "@neuro-coaster/protocol";
import { loadConfig } from "../packages/orchestrator/src/config.ts";
import { TileGrid } from "../packages/orchestrator/src/world/tile-grid.ts";
import { isTrackFootprintClear } from "../packages/orchestrator/src/coaster/catalog.ts";
import { findPath, canSupportPathAt, pathTileToActionCall } from "../packages/orchestrator/src/solver/pathfinder.ts";
import { planPathExpansions } from "../packages/orchestrator/src/solver/path-expansion.ts";
import { planTerraformZone } from "../packages/orchestrator/src/solver/terraform.ts";
import { surveyLand } from "../packages/orchestrator/src/director/live/land.ts";
import { makeGrid } from "./helpers/offline-world.ts";
import { makeStubWorld } from "./helpers/stub-engine.ts";
import { withLiveDirector } from "./helpers/live-session.ts";

const style = { surfaceObject: 0, railingsObject: 0, isLegacyPathObject: false };

test("local height cap checks the top of every sequence and survives simulated path placement", () => {
  const source = makeGrid(3, 1, 96);
  const tiles = [0,1,2].map(x => source.get(x,0)!);
  tiles[1]!.surfaceZ = 80;
  tiles[2]!.landForSale = true;
  const grid = TileGrid.fromMapResult(encodeMapTiles({
    width:3, height:1, x0:0, y0:0, mapWidth:3, mapHeight:1,
    construction:{heightCap:true,landscapeLocked:true,landPrice:500,rightsPrice:250},
  }, tiles)).withSimulatedPaths([{x:2,y:0,z:96,isQueue:false,slopeDirection:null}]);
  assert.ok(grid.get(2,0)?.landForSale);
  const span = { x:0, y:0, lowZ:200, highZ:232 };
  assert.ok(isTrackFootprintClear(grid,[span],new Map()));
  assert.ok(!isTrackFootprintClear(grid,[span,{...span,x:1}],new Map()));
  assert.ok(!isTrackFootprintClear(grid,[span],new Map(),{ clearanceHeight:48 }));
  assert.ok(grid.permits(tiles[1]!,192,224));
  assert.equal(planTerraformZone(grid, [], makeStubWorld(), {zoneId:1,operation:"raise_hill"}).steps.length,0);
});

test("rights permit track, queue and exit crossings above and below land but never on the surface", () => {
  const grid = makeGrid(7,1,80);
  const t = grid.get(3,0)!;
  Object.assign(t,{ owned:false, hasRights:true });
  for (const z of [48,80,96,104]) {
    const legal = z === 48 || z === 104;
    assert.equal(isTrackFootprintClear(grid,[{x:3,y:0,lowZ:z,highZ:z+32}],new Map()),legal);
    for (const queue of [true,false])
      assert.equal(canSupportPathAt(grid,3,0,z,z,null,queue,64,true),legal);
  }
  t.surfaceZ = 128;
  for (const isQueue of [true,false]) {
    const crossing = findPath(grid,{x:0,y:0,z:80},[{x:6,y:0,z:80}],{isQueue});
    assert.ok(crossing?.some(p => p.x === 3 && p.baseZ === 80));
  }
  assert.ok(!grid.isClearForBuilding(3,0));
});

test("ramp extensions start at the open edge height and never leave sideways", () => {
  for (const uphill of [0, 2]) {
    const landingZ = uphill === 2 ? 96 : 80;
    const grid = makeGrid(5, 3, landingZ);
    const ramp = grid.get(2, 1)!;
    Object.assign(ramp, { surfaceZ: 80, hasPath: true, pathZ: 80, pathEdges: 1, pathSlopeDir: uphill });
    const plans = [...planPathExpansions(grid, style)];
    assert.equal(plans.length, 1);
    assert.deepEqual(plans[0]!.plan.site, { x: 3, y: 1 });
    assert.equal(plans[0]!.plan.baseZ, landingZ);
    ramp.pathEdges = 5;
    assert.deepEqual([...planPathExpansions(grid, style)], []);
  }
});

test("a path expansion bridges a public path and returns to owned dry land", () => {
  const grid = makeGrid(11,1,80);
  Object.assign(grid.get(0,0)!,{hasPath:true,pathZ:80,pathEdges:4});
  Object.assign(grid.get(4,0)!,{owned:false,hasRights:true,hasPath:true,pathZ:80,
    spans:[{kind:"path",baseZ:80,clearanceZ:112}]});
  const first = [...planPathExpansions(grid, style)][0]!;
  assert.equal(first.plan.steps.find(s => s.tile?.x === 4)?.z,112);
  assert.equal(first.plan.steps.at(-1)?.z,80);
  grid.get(4,0)!.hasRights = false;
  assert.ok([...planPathExpansions(grid,style)].every(p => !p.plan.footprint.some(t => t.x === 4)));
});

test("Dusty Greens SDK survey, cancellation, cap, purchase and stale quote", async () => {
  await withLiveDirector({ userDir:"run/test-land",ipcPort:16670,hostPort:16671,
    scenarioPath:path.join(loadConfig().rct2DataPath,"Scenarios","Dusty Greens.SC6") }, async ({session,srv}) => {
    const {engine,world} = session;
    const {parcels} = surveyLand(await world.getGrid());
    const one = parcels.find(p => p.size === 1 && p.kind === "rights")!;
    assert.ok(one.price > 0);
    srv.sendAction("land","manage_land",{action:"survey"});
    await srv.waitForFrame(f=>f.command==="context" && String(f.data?.message).includes("max_cost_dollars"));
    const quote = parcels.indexOf(one)+1;
    assert.equal((await engine.manageLand({action:"buy",quote,cap:one.price-1})).ok,false);
    await engine.manageLand({action:"cancel"});
    assert.equal((await engine.manageLand({action:"buy",quote,cap:one.price})).ok,false);
    assert.ok(!(await world.getGrid()).get(one.x,one.y)?.hasRights);
    await engine.manageLand({action:"survey"});
    const next = quote + parcels.length;
    const result = await engine.manageLand({action:"buy",quote:next,cap:one.price});
    assert.ok(result.ok,result.message);
    assert.ok((await world.getGrid()).get(one.x,one.y)?.hasRights);
    assert.equal((await engine.manageLand({action:"buy",quote:next,cap:one.price})).ok,false);
  });
});

for (const [i, name] of ["Lucky Lake", "Rainbow Summit", "South America - Inca Lost City",
  "Asia - Japanese Coastal Reclaim", "North America - Grand Canyon", "South America - Rain Forest Plateau",
  "Prehistoric - After the Asteroid"].entries()) {
  const scenarioPath = path.join(loadConfig().rct2DataPath, "Scenarios", name + ".SC6");
  test(name + " builds a connected path extension and opens a ride", {
    skip: i >= 2 && !existsSync(scenarioPath) && (i === 6 ? "Time Twister unavailable" : "Wacky Worlds unavailable"),
  }, async () => {
    await withLiveDirector({ userDir: "run/test-spatial-" + i, ipcPort: 16868 + i*2, hostPort: 16869 + i*2,
      scenarioPath }, async ({session}) => {
      const {engine, world, ipc} = session;
      const grid = await world.getGrid();
      if (i === 2) {
        assert.equal(grid.getReachablePathTiles().filter(t => t.owned).length, 0);
        assert.ok([...grid.gateStarts()].length);
        const style = await resolveFootpathStyle(ipc);
        let verified = false;
        outer: for (let y = 2; y < grid.height-2; y++) for (let x = 2; x < grid.width-2; x++) {
          const t = grid.get(x,y)!;
          if (t.owned || !t.hasRights || t.slope || t.waterHeight || t.spans?.length || t.surfaceZ < 64) continue;
          const calls = [0,32,-32].map(dz => pathTileToActionCall({
            x, y, baseZ:t.surfaceZ+dz, exitZ:t.surfaceZ+dz, slopeType:0, slopeDirection:0, isQueue:false,
          },style));
          const query = await ipc.queryBatch(calls);
          assert.deepEqual(query.results.map(r => r.ok), [false,true,true], JSON.stringify(query));
          verified = true;
          break outer;
        }
        assert.ok(verified);
      }
      if (i === 1 || i === 3) assert.ok(grid.construction?.heightCap);
      if (i === 4 || i === 5) assert.ok(grid.construction?.landscapeLocked);
      for (const category of ["path_expansion", "gentle_ride"] as const) {
        const view = await engine.refreshWorld();
        const [option] = await engine.listBuildCatalog(category,view);
        assert.ok(option);
        const menu = await engine.proposeSites(category,option,view);
        const [site] = menu.proposals;
        assert.ok(site);
        if (i === 0) assert.match(site.summary, /crosses water/);
        const result = await engine.commitSite({...menu,menuId:1,category},site,{});
        assert.ok(result.ok, result.message);
        if (category === "path_expansion") {
          const paths = (await world.getGrid()).getReachablePathTiles();
          assert.ok(site.tiles.every(t => paths.some(n => n.x === t.x && n.y === t.y)));
          if (i === 6) {
            const first = site.tiles[0]!;
            const ramp = grid.get(first.x + 1, first.y)!;
            assert.equal(ramp.pathSlopeDir, 2);
            const last = site.tiles.at(-1)!;
            const landing = paths.find(t => t.x === last.x && t.y === last.y)!;
            assert.equal(landing.pathSlopeDir, null);
            assert.equal(landing.pathZ, landing.surfaceZ);
          }
        } else {
          assert.match(result.message,/opened/);
        }
      }
    });
  });
}
