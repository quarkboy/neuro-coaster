/** Terminal peer for one live Neuro SDK game. No connection to the game IPC or operator console. */
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync } from "node:fs";
import { WebSocket, WebSocketServer } from "ws";

const port = Number(process.argv[2] ?? 19887);
mkdirSync("run", { recursive: true });
const log = "run/neuro-play-" + Date.now() + ".jsonl";
function record(direction: "in" | "out", frame: unknown) {
  appendFileSync(log, JSON.stringify({ time: new Date(), direction, frame }) + "\n");
}
const server = new WebSocketServer({ host: "127.0.0.1", port, maxPayload: 2 ** 20,
  verifyClient: (info: { origin: string }) => !info.origin });
const actions = new Map<string, unknown>();
let game: WebSocket | undefined;
server.on("listening", () => console.log("Listening at ws://127.0.0.1:" + port, log));
server.on("connection", ws => {
  if (game) return ws.close(1008, "Already connected");
  game = ws;
  ws.on("error", e => console.error(e.message));
  ws.on("close", () => {
    actions.clear();
    game = undefined;
    console.log("Waiting for reconnect");
  });
  ws.on("message", buffer => {
    try {
      const frame = JSON.parse(buffer.toString());
      record("in", frame);
      const { command, data } = frame;
      switch (command) {
        case "startup": actions.clear(); console.log(frame.game); break;
        case "actions/register":
          for (const action of data.actions) actions.set(action.name, action);
          console.log("Registered", data.actions.map((a: {name: string}) => a.name).join(" "));
          break;
        case "actions/unregister":
          for (const name of data.action_names) actions.delete(name);
          break;
        case "context": console.log(data.message); break;
        case "actions/force": console.log(data.state, data.query, data.action_names); break;
        case "action/result": console.log(data.success ? "OK" : "Rejected", data.message); break;
        default: console.log(frame);
      }
    } catch (e) { console.error(e); }
  });
});

const input = createInterface({ input: process.stdin, terminal: false });
input.on("line", line => {
  try {
    const [name, ...rest] = line.trim().split(/\s+/);
    if (!name) return;
    if (name === "?") {
      if (!rest.length) console.log([...actions.keys()].join(" "));
      for (const key of rest) console.log(JSON.stringify(actions.get(key)) ?? "Unknown action");
      return;
    }
    if (game?.readyState !== WebSocket.OPEN || !actions.has(name)) throw Error("Action not registered");
    const args = JSON.parse(line.trim().slice(name.length).trim() || "{}");
    if (!args || typeof args !== "object" || Array.isArray(args)) throw Error("Expected JSON object");
    const frame = { command: "action", data: { id: randomUUID(), name, data: JSON.stringify(args) } };
    record("out", frame);
    game.send(JSON.stringify(frame));
  } catch (e) { console.error(String(e)); }
});
input.on("close", () => { game?.close(); server.close(); });
