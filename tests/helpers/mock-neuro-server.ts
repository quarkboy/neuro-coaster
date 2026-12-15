import type net from "node:net";
import { WebSocketServer, type WebSocket } from "ws";

export interface RecordedNeuroFrame {
  game: string;
  command: string;
  data?: Record<string, unknown>;
}

/** A minimal Neuro SDK server that records every frame the game sends. */
export class MockNeuroServer {
  readonly wss: WebSocketServer;
  readonly port: number;
  readonly frames: RecordedNeuroFrame[] = [];
  private sockets = new Set<WebSocket>();
  private waiters: Array<{
    pred: (f: RecordedNeuroFrame) => boolean;
    resolve: (f: RecordedNeuroFrame) => void;
  }> = [];

  private constructor(wss: WebSocketServer, port: number) {
    this.wss = wss;
    this.port = port;
    wss.on("connection", (ws) => {
      this.sockets.add(ws);
      ws.on("close", () => this.sockets.delete(ws));
      ws.on("message", (raw) => {
        const parsed = JSON.parse(raw.toString("utf8")) as RecordedNeuroFrame;
        this.frames.push(parsed);
        for (let i = this.waiters.length - 1; i >= 0; i--) {
          if (this.waiters[i].pred(parsed)) {
            const w = this.waiters.splice(i, 1)[0];
            w.resolve(parsed);
          }
        }
      });
    });
  }

  static async start(): Promise<MockNeuroServer> {
    const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve) => wss.once("listening", resolve));
    const addr = wss.address() as net.AddressInfo;
    return new MockNeuroServer(wss, addr.port);
  }

  /** The outcome can precede HUD cleanup and release of the write lane. */
  waitForReady(fromIndex: number, timeoutMs = 5000): Promise<RecordedNeuroFrame> {
    return this.waitForFrame(
      f => f.command === "context" && f.data?.silent === false && String(f.data.message).startsWith("Motor ready. Queue empty."),
      fromIndex,
      timeoutMs,
    );
  }

  waitForFrame(
    pred: (f: RecordedNeuroFrame) => boolean,
    fromIndex = 0,
    timeoutMs = 5000,
  ): Promise<RecordedNeuroFrame> {
    const hit = this.frames.slice(fromIndex).find(pred);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const waiter = {
        pred,
        resolve: (frame: RecordedNeuroFrame) => {
          clearTimeout(timer);
          resolve(frame);
        },
      };
      const timer = setTimeout(() => {
        const index = this.waiters.indexOf(waiter);
        if (index >= 0) this.waiters.splice(index, 1);
        const recent = this.frames.slice(fromIndex).slice(-5).map(f => f.command);
        reject(new Error(`Timed out waiting for Neuro frame after ${timeoutMs}ms. Recent commands: ${recent.join(", ") || "none"}`));
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  sendAction(id: string, name: string, args: Record<string, unknown> = {}): void {
    const sock = [...this.sockets][this.sockets.size - 1];
    if (!sock) throw new Error("No connected NeuroClient socket");
    sock.send(
      JSON.stringify({
        command: "action",
        data: { id, name, data: JSON.stringify(args) },
      }),
    );
  }

  sendRaw(frame: Record<string, unknown>): void {
    const sock = [...this.sockets][this.sockets.size - 1];
    if (!sock) throw new Error("No connected NeuroClient socket");
    sock.send(JSON.stringify(frame));
  }

  dropAllClients(): void {
    for (const s of this.sockets) {
      s.terminate();
    }
  }

  async close(): Promise<void> {
    for (const s of this.sockets) {
      s.terminate();
    }
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
  }
}
