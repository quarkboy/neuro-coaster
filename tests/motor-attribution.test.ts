import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { buildSync } from "esbuild";
import { PROTOCOL_VERSION, type EditActor, type IpcMethod, type IpcResult, type MapDirtyPayload } from "@neuro-coaster/protocol";

// Run the real plugin hooks and IPC dispatcher without requiring a graphical client.
const source = buildSync({
  entryPoints: ["packages/plugin/src/main.ts"], bundle: true, write: false, platform: "neutral", format: "iife",
}).outputFiles[0].text;

function park() {
  let now = 1000;
  let captured = false;
  let connect!: (socket: unknown) => void;
  const hooks = new Map<string, (e: unknown) => void>();
  const network = {
    mode: "none", currentPlayer: { id: 1, name: "Host" },
    getPlayer: (id: number) => ({ id, name: "Visitor" }),
    createListener: () => ({
      on(_event: string, listener: typeof connect) { connect = listener; },
      listen() {},
    }),
  };
  function execute(action: string, player = -1, args = { x: 160, y: 160 }) {
    const result = { error: 0, ride: 7 };
    hooks.get("action.execute")!({ action, player, args, result });
    return result;
  }
  vm.runInNewContext(source, {
    registerPlugin(plugin: { main(): void }) { plugin.main(); },
    ui: {}, network, Date: { now: () => now },
    neuroMotor: {
      version: 4, state: () => ({ visible: true, captured }),
      capture(enabled: boolean) { return captured = enabled; },
    },
    map: { rides: [{ id: 7, price: [], vehicles: [], stations: [], object: { index: 0 } }] },
    context: {
      mode: "edit", sharedStorage: { get: () => undefined }, setInterval() {},
      subscribe(name: string, handler: (e: unknown) => void) { hooks.set(name, handler); },
      executeAction(action: string, args: { x: number; y: number }, done: (r: unknown) => void) {
        done(execute(action, -1, args));
      },
    },
  });
  function client(name: string) {
    const events = new Map<string, (chunk?: string) => void>();
    const dirt: MapDirtyPayload[] = [];
    const replies: Array<{ ok: boolean; result: unknown }> = [];
    connect({
      on(event: string, handler: (chunk?: string) => void) { events.set(event, handler); },
      write(line: string) {
        const msg = JSON.parse(line);
        if (msg.event === "map_dirty") dirt.push(msg.payload);
        if (msg.type === "res") replies.push(msg);
      },
    });
    function request<M extends IpcMethod>(method: M, params = {}): IpcResult<M> {
      events.get("data")!(JSON.stringify({ v: PROTOCOL_VERSION, type: "req", id: 1, method, params }) + "\n");
      const reply = replies.shift();
      assert.ok(reply?.ok, JSON.stringify(reply));
      return reply.result as IpcResult<M>;
    }
    const actor: EditActor = { kind: "agent", id: name.toLowerCase(), name };
    request("register_agent", { agentId: actor.id, agentName: name });
    return {
      actor, request, dirt,
      capture: (enabled: boolean) => request("motor_capture", { enabled }).captured,
      owner: () => request("get_rides").rides[0].owner,
      disconnect: () => events.get("close")!(),
    };
  }
  return { client, execute, network, advance(ms: number) { now += ms; }, dropPointer() { captured = false; } };
}

test("motor attribution reaches ride ownership and dirty tiles before construction completes", () => {
  const { client, execute } = park();
  const neuro = client("Neuro");
  const observer = client("Observer");
  assert.ok(neuro.capture(true));
  execute("ridecreate");
  assert.deepEqual(observer.owner(), neuro.actor);
  assert.equal(observer.capture(true), false);
  observer.capture(false);
  for (const action of ["trackplace", "rideentranceexitplace", "footpathplace", "trackdesign"]) {
    const before = observer.dirt.length;
    execute(action);
    observer.owner();
    assert.equal(observer.dirt.length, before + 1, action);
    assert.deepEqual(observer.dirt.at(-1)?.actors, [neuro.actor]);
    assert.deepEqual(observer.dirt.at(-1)?.attributed?.[0].actor, neuro.actor);
  }
  neuro.capture(false);
  execute("footpathplace");
  assert.deepEqual(observer.owner(), neuro.actor);
  assert.equal(observer.dirt.at(-1)?.actors?.[0].kind, "player");
});

test("remote players and direct IPC batches keep their own identities during motor capture", () => {
  const { client, execute, network } = park();
  const neuro = client("Neuro");
  const evil = client("Evil");
  network.mode = "server";
  neuro.capture(true);
  execute("ridecreate", 2);
  assert.deepEqual(evil.owner(), { kind: "player", id: "2", name: "Visitor", playerId: 2 });
  evil.request("execute_batch", { calls: [{ action: "ridecreate", args: {} }] });
  assert.deepEqual(evil.owner(), evil.actor);
  execute("ridecreate", 1);
  assert.deepEqual(evil.owner(), neuro.actor);
  neuro.capture(false);
  execute("ridecreate", 1);
  assert.equal(evil.owner()?.name, "Host");
});

test("observers cannot renew capture and lost pointers or disconnected clients cannot claim edits", () => {
  const { client, execute, advance, dropPointer } = park();
  const neuro = client("Neuro");
  const other = client("Other");
  neuro.capture(true);
  advance(4000);
  other.owner();
  advance(1001);
  execute("ridecreate");
  assert.equal(other.owner()?.name, "Human");
  neuro.capture(true);
  dropPointer();
  execute("ridecreate");
  assert.equal(other.owner()?.name, "Human");
  neuro.capture(true);
  neuro.disconnect();
  execute("ridecreate");
  assert.equal(other.owner()?.name, "Human");
  assert.ok(other.capture(true));
  execute("ridecreate");
  assert.deepEqual(other.owner(), other.actor);
});

test("layout and terrain subactions use the captured actor without claiming unrelated edits", () => {
  const { client, execute, network } = park();
  const neuro = client("Neuro");
  const observer = client("Observer");
  assert.ok(neuro.capture(true));
  const actions = [
    "footpathlayoutplace", "mazeplacetrack", "tracksetbrakespeed", "signsetstyle",
    "landsetrights", "landsmooth", "landsetheight", "watersetheight",
  ];
  for (const action of actions) {
    const before = observer.dirt.length;
    execute(action);
    observer.owner(); // Flush pending edits through the real IPC dispatcher.
    assert.equal(observer.dirt.length, before + 1, action);
    assert.deepEqual(observer.dirt.at(-1)?.actors, [neuro.actor], action);
  }
  execute("tilemodify");
  observer.owner();
  assert.equal(observer.dirt.at(-1)?.actors?.[0].kind, "player");
  assert.deepEqual(Array.from(observer.request("motor_actions", { after: 0 }).entries, e => e.action), actions);
  network.mode = "server";
  execute("footpathlayoutplace", 2);
  observer.owner();
  assert.equal(observer.dirt.at(-1)?.actors?.[0].name, "Visitor");
  neuro.capture(false);
  execute("footpathlayoutplace", 1);
  observer.owner();
  assert.equal(observer.dirt.at(-1)?.actors?.[0].name, "Host");
});
