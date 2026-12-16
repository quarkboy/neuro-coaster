import assert from "node:assert/strict";
import { PeepPickupType, tileToWorld } from "@neuro-coaster/protocol";
import { withMotorSession } from "../tests/helpers/motor-session.ts";
import { freshGrid, released, requireNative } from "../tests/helpers/motor-checks.ts";
import { mechanicLandings } from "../packages/orchestrator/src/solver/ride-operations.ts";

const [save, ride, staff] = process.argv.slice(2).filter(arg => arg !== "--visible");
assert.ok(save && ride && staff, "Supply a save with a broken ride, its ride ID and a covering mechanic ID.");
const rideId = Number(ride);
const staffId = Number(staff);
await withMotorSession(
  { agentId: "mechanic", agentName: "Mechanic", ipcPort: 19873, hostPort: 11973, userDir: "run/test-mechanic", save },
  async session => {
    const { client, motor, engine } = session;
    await engine.refreshWorld();
    const current = async () => (await client.getRides()).find(r => r.id === rideId);
    const broken = await current();
    assert.ok(broken?.brokenDown);
    const grid = await freshGrid(session);
    const exits = broken.stations.flatMap(s => mechanicLandings(grid, s.exit));
    requireNative(session);
    const mark = await motor.actionMark();
    const result = await engine.manageStaff({ action: "dispatch_mechanic", rideId, staffId });
    assert.ok(result.ok, result.message);
    const moves = (await motor.actionsSince(mark)).filter(e => e.action === "peeppickup" && e.args.type !== PeepPickupType.CANCEL);
    assert.deepEqual(moves.map(e => e.args.type), [PeepPickupType.PICKUP, PeepPickupType.PLACE]);
    assert.ok(moves.every(e => e.ok && e.args.id === staffId));
    const { x, y, z } = moves[1]!.args;
    assert.ok(exits.some(p => tileToWorld(p.x) === x && tileToWorld(p.y) === y && p.z === z));
    await released(session);
    console.log(result.message, x, y, z);
  },
);
