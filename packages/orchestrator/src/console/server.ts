import http from "node:http";
import type net from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import { errorText } from "../errors.ts";
import type { OverrideCommand, SessionController } from "./controller.ts";
import { renderConsoleHtml, renderOverlayHtml } from "./ui.html.ts";

export interface ConsoleServerOptions {
  host?: string;
  port: number;
  controller: SessionController;
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk: Buffer) => {
      raw += chunk.toString("utf8");
      if (raw.length > 64 * 1024) {
        reject(new Error("Request body too large"));
      }
    });
    req.on("end", () => {
      if (!raw.trim()) {
        resolve({});
        return;
      }
      try {
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          reject(new Error("Body must be a JSON object"));
          return;
        }
        resolve(parsed as Record<string, unknown>);
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

export class ConsoleServer {
  private readonly host: string;
  private readonly requestedPort: number;
  private readonly controller: SessionController;
  private httpServer: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private wsClients = new Set<WebSocket>();
  private unsubscribeState: (() => void) | null = null;
  private boundPort = 0;

  constructor(options: ConsoleServerOptions) {
    this.host = options.host ?? "127.0.0.1";
    this.requestedPort = options.port;
    this.controller = options.controller;
  }

  getUrl(): string {
    return `http://${this.host}:${this.boundPort}/`;
  }

  getPort(): number {
    return this.boundPort;
  }

  async start(): Promise<void> {
    const server = http.createServer((req, res) => {
      void this.handleHttp(req, res);
    });
    this.httpServer = server;

    const wss = new WebSocketServer({ server, path: "/ws" });
    this.wss = wss;
    wss.on("connection", (ws) => {
      this.wsClients.add(ws);
      ws.on("close", () => this.wsClients.delete(ws));
      ws.send(JSON.stringify(this.controller.getStateSnapshot()));
    });

    this.unsubscribeState = this.controller.onStateChange((state) => {
      const payload = JSON.stringify(state);
      for (const ws of this.wsClients) {
        if (ws.readyState === ws.OPEN) {
          ws.send(payload);
        }
      }
    });

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.requestedPort, this.host, () => {
        server.off("error", reject);
        resolve();
      });
    });

    const addr = server.address() as net.AddressInfo;
    this.boundPort = addr.port;
  }

  private async handleHttp(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", `http://${this.host}`);

    try {
      if (req.method === "GET" && url.pathname === "/") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(renderConsoleHtml());
        return;
      }

      if (req.method === "GET" && url.pathname === "/overlay") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(renderOverlayHtml());
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/state") {
        sendJson(res, 200, this.controller.getStateSnapshot());
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/settings") {
        const body = await readJsonBody(req);
        const agentId = typeof body.agentId === "string" && body.agentId.trim() ? body.agentId.trim() : undefined;
        const updated = await this.controller.updateSettings(body, agentId);
        sendJson(res, 200, updated);
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/nudge") {
        const body = await readJsonBody(req);
        const msg = typeof body.message === "string" ? body.message : "";
        const agentId = typeof body.agentId === "string" && body.agentId.trim() ? body.agentId.trim() : undefined;
        const result = this.controller.sendNudge(msg, agentId);
        sendJson(res, result.ok ? 200 : 400, result);
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/override") {
        const body = await readJsonBody(req);
        if (typeof body.type !== "string") {
          sendJson(res, 400, { ok: false, message: "Missing override type" });
          return;
        }
        const result = await this.controller.runOverride(body as unknown as OverrideCommand);
        sendJson(res, result.ok ? 200 : 400, result);
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      sendJson(res, 500, { error: errorText(err) });
    }
  }

  async close(): Promise<void> {
    if (this.unsubscribeState) {
      this.unsubscribeState();
      this.unsubscribeState = null;
    }
    for (const ws of this.wsClients) {
      ws.terminate();
    }
    this.wsClients.clear();
    if (this.wss) {
      await new Promise<void>((resolve) => this.wss!.close(() => resolve()));
      this.wss = null;
    }
    if (this.httpServer) {
      this.httpServer.closeAllConnections();
      await new Promise<void>((resolve) => this.httpServer!.close(() => resolve()));
      this.httpServer = null;
    }
  }
}
