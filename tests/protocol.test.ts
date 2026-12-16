import assert from "node:assert/strict";
import net from "node:net";
import test from "node:test";
import {
  PROTOCOL_VERSION,
  encodeIpcLine,
  parseIpcLine,
  type IpcRequest,
} from "../packages/protocol/src/index.ts";
import { IpcClient } from "../packages/orchestrator/src/bridge/ipc-client.ts";

test("encodeIpcLine and parseIpcLine round-trip request, response, and event", () => {
  const reqLine = encodeIpcLine({
    v: PROTOCOL_VERSION,
    type: "req",
    id: 42,
    method: "ping",
    params: {},
  });
  assert.equal(reqLine.endsWith("\n"), true);
  const parsedReq = parseIpcLine(reqLine);
  assert.deepEqual(parsedReq, {
    v: PROTOCOL_VERSION,
    type: "req",
    id: 42,
    method: "ping",
    params: {},
  });

  const evtLine = encodeIpcLine({
    v: PROTOCOL_VERSION,
    type: "evt",
    event: "day_changed",
    payload: { year: 1, month: 0, day: 2 },
  });
  const parsedEvt = parseIpcLine(evtLine);
  assert.equal(parsedEvt.type, "evt");
});

test("parseIpcLine rejects malformed JSON, empty input, and bad protocol versions", () => {
  assert.throws(() => parseIpcLine("   "));
  assert.throws(() => parseIpcLine("{not json"));
  assert.throws(() => parseIpcLine(JSON.stringify({ v: 99, type: "req", id: 1, method: "ping" })));
  assert.throws(() => parseIpcLine(JSON.stringify({ v: PROTOCOL_VERSION, type: "wat" })));
});

function trackServer(server: net.Server): () => Promise<void> {
  const sockets = new Set<net.Socket>();
  server.on("connection", (sock) => {
    sockets.add(sock);
    sock.once("close", () => sockets.delete(sock));
  });
  return () => {
    for (const sock of sockets) {
      sock.destroy();
    }
    return new Promise<void>((resolve) => server.close(() => resolve()));
  };
}

test("IpcClient correlates concurrent requests, emits events, and propagates errors", async () => {
  const server = net.createServer((sock) => {
    let buf = "";
    sock.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      let nl = buf.indexOf("\n");
      while (nl !== -1) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        nl = buf.indexOf("\n");
        const req = parseIpcLine(line) as IpcRequest;
        if (req.method === "ping") {
          sock.write(
            encodeIpcLine({
              v: PROTOCOL_VERSION,
              type: "evt",
              event: "day_changed",
              payload: { year: 1, month: 0, day: 5 },
            }),
          );
          sock.write(
            encodeIpcLine({
              v: PROTOCOL_VERSION,
              type: "res",
              id: req.id,
              ok: true,
              result: { protocolVersion: PROTOCOL_VERSION, pluginVersion: "test", apiVersion: 124, hasUi: false, gameMode: "normal", gameSpeed: 1, paused: false, parkName: "Mock" },
            }),
          );
        } else {
          sock.write(
            encodeIpcLine({
              v: PROTOCOL_VERSION,
              type: "res",
              id: req.id,
              ok: false,
              error: { code: "BAD_PARAMS", message: "Nope" },
            }),
          );
        }
      }
    });
  });
  const closeServer = trackServer(server);

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as net.AddressInfo;

  const client = new IpcClient({ host: "127.0.0.1", port: addr.port, requestTimeoutMs: 2000 });
  const events: string[] = [];
  client.onEvent((evt) => events.push(evt.event));

  try {
    await client.connect(5, 50);
    const ping = await client.ping();
    assert.equal(ping.parkName, "Mock");
    assert.deepEqual(events, ["day_changed"]);
    await assert.rejects(() => client.getSnapshot(), /BAD_PARAMS: Nope/);
  } finally {
    client.close();
    await closeServer();
  }
});

test("IpcClient keeps multi-byte text intact when the socket splits it", async () => {
  const requests: Buffer[] = [];
  const server = net.createServer((sock) => {
    sock.setNoDelay(true);
    sock.on("data", async (chunk: Buffer) => {
      requests.push(chunk);
      const reply = Buffer.from(JSON.stringify({ v: PROTOCOL_VERSION, type: "res", id: 1, ok: true, result: { typed: true, echo: "Café 🎢" } }) + "\n");
      for (const byte of reply) {
        sock.write(Buffer.from([byte]));
        await new Promise((resolve) => setImmediate(resolve));
      }
    });
  });
  const closeServer = trackServer(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as net.AddressInfo).port;
  const client = new IpcClient({ host: "127.0.0.1", port, requestTimeoutMs: 2000 });
  try {
    await client.connect(5, 50);
    const result = await client.request("motor_type_text", { text: "Café 🎢" });
    assert.equal((result as unknown as { echo: string }).echo, "Café 🎢");
    const sent = Buffer.concat(requests);
    assert.equal(sent.every((byte) => byte < 0x80), true, "requests are pure ASCII on the wire");
    assert.deepEqual(JSON.parse(sent.toString()).params, { text: "Café 🎢" });
  } finally {
    client.close();
    await closeServer();
  }
});

test("IpcClient rejects timed-out requests cleanly", async () => {
  const server = net.createServer((sock) => {
    // Deliberately never respond.
    sock.resume();
  });
  const closeServer = trackServer(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as net.AddressInfo;
  const client = new IpcClient({ host: "127.0.0.1", port: addr.port, requestTimeoutMs: 120 });

  try {
    await client.connect(5, 50);
    await assert.rejects(() => client.ping(), /timed out/);
  } finally {
    client.close();
    await closeServer();
  }
});

test("IpcClient reports a plugin on another protocol version instead of timing out", async () => {
  const server = net.createServer((sock) => {
    sock.on("data", () => {
      // What a plugin built for an older protocol sends back for a request it cannot parse.
      sock.write(JSON.stringify({ v: PROTOCOL_VERSION - 1, type: "res", id: -1, ok: false, error: { code: "BAD_REQUEST", message: "Unsupported IPC protocol version" } }) + "\n");
    });
  });
  const closeServer = trackServer(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as net.AddressInfo).port;
  const client = new IpcClient({ host: "127.0.0.1", port, requestTimeoutMs: 5000 });
  try {
    await client.connect();
    const started = Date.now();
    await assert.rejects(client.ping(), /protocol v\d+ but the orchestrator expects v\d+.*build:plugin/);
    assert.equal(Date.now() - started < 1000, true, "fails fast, not by timeout");
  } finally {
    client.close();
    await closeServer();
  }
});
