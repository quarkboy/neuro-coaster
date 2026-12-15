import assert from "node:assert/strict";
import { RideSetAppearanceType, RideSetSetting, type EditActor, type EngineActionCall } from "@neuro-coaster/protocol";
import { withMotorSession } from "../tests/helpers/motor-session.ts";

/** Exercise the live custom coaster station and its operating controls. */
await withMotorSession(
  {
    agentId: "draft-test",
    agentName: "Draft Test",
    ipcPort: 21711,
    hostPort: 11711,
    userDir: "run/test-draft-motor",
  },
  async ({ client, engine, motor, stage }) => {
    const direct: EngineActionCall[] = [];
    const execute = client.executeBatch.bind(client);
    client.executeBatch = (calls, stop) => {
      direct.push(...calls);
      return execute(calls, stop);
    };
    const view = await engine.refreshWorld();
    const category = "custom_coaster";
    const [item] = await engine.listBuildCatalog(category, view);
    assert.ok(item);
    const menu = await engine.proposeSites(category, item, view);
    const [site] = menu.proposals;
    await engine.endPlacement();
    assert.ok(site, menu.feedback);

    const actors: EditActor[] = [];
    const unsubscribe = client.onEvent(event => {
      if (event.event === "map_dirty") actors.push(...(event.payload.actors ?? []));
    });
    const mark = await motor.actionMark();
    const result = await engine.commitSite({ ...menu, menuId: 1, category }, site, {
      name: "Crosswind",
      priceTenths: 17,
      colorTheme: "neon",
    });
    console.log(result.message, direct);
    assert.ok(result.ok, result.message);
    const tuned = await engine.tuneCoaster({ liftSpeedMph: 6, trains: 1 });
    console.log(tuned.message, direct);
    await stage.settle();
    const entries = (await motor.actionsSince(mark)).filter((e) => e.ok);
    assert.ok(tuned.ok);
    assert.equal(entries.filter((e) => e.action === "ridecreate").length, 1);
    assert.equal(entries.filter((e) => e.action === "trackplace").length, 4);
    assert.ok(entries.some((e) => e.action === "ridesetappearance"));
    assert.ok(entries.some((e) => e.action === "ridesetname"));
    assert.ok(
      entries.some(
        (e) => e.action === "ridesetsetting" && e.args.setting === RideSetSetting.LIFT_HILL_SPEED && e.args.value === 6,
      ),
    );
    assert.ok(tuned.draft);
    let draft = tuned.draft;
    for (const pattern of [/lift/i, /drop/i, /close circuit/i, /close circuit/i, /close circuit/i, /close circuit/i]) {
      if (draft.isClosed) break;
      const choice =
        draft.options.find((o) => pattern.test(o.label)) ??
        draft.options.find((o) => !o.warning && /hill|turn|banked/i.test(o.label)) ??
        draft.options[0];
      assert.ok(choice);
      const next = await engine.addCoasterElement(choice.choice);
      console.log(next.message);
      assert.ok(next.ok && next.draft, next.message);
      draft = next.draft;
    }
    assert.ok(draft.isClosed);
    const finishMark = await motor.actionMark();
    const finished = await engine.finishCoaster({ name: "Crosswind", priceTenths: 24, openImmediately: true });
    console.log(finished.message, direct);
    assert.ok(finished.ok, finished.message);
    const actions = (await motor.actionsSince(finishMark)).filter((e) => e.ok).map((e) => e.action);
    assert.ok(actions.includes("ridesetstatus"));
    assert.ok(actions.includes("footpathplace"));
    assert.ok(
      direct.length <= 1 &&
        direct.every(
          (call) =>
            call.action === "ridesetappearance" && call.args.type === RideSetAppearanceType.VEHICLE_COLOUR_TERTIARY,
        ),
      JSON.stringify(direct),
    );
    unsubscribe();
    assert.ok(actors.length, "station and circuit construction emitted map edits");
    for (const actor of actors) assert.deepEqual(actor, { kind: "agent", id: "draft-test", name: "Draft Test" });
    assert.equal(motor.captured, false);
  },
);
