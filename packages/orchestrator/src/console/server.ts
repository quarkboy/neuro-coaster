import crypto from "node:crypto";
import http from "node:http";
import type net from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import { errorText } from "../errors.ts";
import type { ConsoleBackend, OverrideCommand } from "./controller.ts";
import { renderOverlayHtml } from "./overlay.html.ts";
import { renderConsoleHtml } from "./ui.html.ts";

interface ConsoleServerOptions {
  host?: string;
  port: number;
  controller: ConsoleBackend;
  authToken?: string;
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => {
      raw += chunk;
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

function safeEqualToken(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(actual, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const localHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** Browser requests must originate at this console. Native clients may omit Origin.
 * For a tokenless console also pin Host to loopback, even when Origin matches it. */
function trustedRequest(req: http.IncomingMessage, localOnly: boolean): boolean {
  const { host, origin } = req.headers;
  if (!host || /[^a-zA-Z0-9.:[\]_-]/.test(host)) return false;
  try {
    const authority = new URL("http://" + host);
    if (localOnly && !localHosts.has(authority.hostname)) return false;
    if (origin === undefined) return req.headers["sec-fetch-site"] !== "cross-site";
    const source = new URL(origin);
    if (source.origin !== origin || !["http:", "https:"].includes(source.protocol)) return false;
    // TLS may terminate at a reverse proxy. Preserve Host and ignore forwarded headers.
    if (source.protocol === "https:" && localOnly) return false;
    return source.origin === new URL(source.protocol + "//" + host).origin;
  } catch {
    return false;
  }
}

export class ConsoleServer {
  private readonly host: string;
  private readonly requestedPort: number;
  private readonly controller: ConsoleBackend;
  private readonly authToken: string | undefined;
  private httpServer: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private wsClients = new Set<WebSocket>();
  private unsubscribeState: (() => void) | null = null;
  private boundPort = 0;

  constructor(options: ConsoleServerOptions) {
    const host = options.host ?? "127.0.0.1";
    this.host = host === "localhost" ? "127.0.0.1" : host;
    this.requestedPort = options.port;
    this.controller = options.controller;
    const trimmed = options.authToken?.trim();
    this.authToken = trimmed || undefined;
    if (!this.authToken && this.host !== "127.0.0.1" && this.host !== "::1") {
      throw new Error("Remote console access requires CONSOLE_TOKEN or --console-token.");
    }
  }

  private isAuthorized(req: http.IncomingMessage, url: URL): boolean {
    if (!this.authToken) return true;
    const authHeader = typeof req.headers.authorization === "string" ? req.headers.authorization.trim() : "";
    if (authHeader.toLowerCase().startsWith("bearer ")) {
      const provided = authHeader.slice(7).trim();
      if (safeEqualToken(this.authToken, provided)) return true;
    }
    const queryToken = url.searchParams.get("token");
    if (queryToken !== null && safeEqualToken(this.authToken, queryToken)) {
      return true;
    }
    return false;
  }

  getUrl(): string {
    return `http://${this.host.includes(":") ? "[" + this.host + "]" : this.host}:${this.boundPort}/`;
  }

  getPort(): number {
    return this.boundPort;
  }

  async start(): Promise<void> {
    const server = http.createServer((req, res) => {
      void this.handleHttp(req, res);
    });
    this.httpServer = server;

    const wss = new WebSocketServer({
      server,
      path: "/ws",
      maxPayload: 64 * 1024,
      verifyClient: ({ req }, done) => {
        if (!trustedRequest(req, !this.authToken)) return done(false, 403);
        if (!this.isAuthorized(req, new URL(req.url!, "http://localhost"))) return done(false, 401);
        done(true);
      },
    });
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
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Frame-Options", "DENY");
    if (!trustedRequest(req, !this.authToken)) {
      sendJson(res, 403, { error: "Untrusted console host or origin" });
      return;
    }
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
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

      if (url.pathname.startsWith("/api/") && !this.isAuthorized(req, url)) {
        sendJson(res, 401, { ok: false, error: "Unauthorized" });
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/state") {
        sendJson(res, 200, this.controller.getStateSnapshot());
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/game/start") {
        if (!this.controller.startGame) {
          sendJson(res, 501, { ok: false, message: "Game lifecycle control is not enabled." });
          return;
        }
        const body = await readJsonBody(req);
        const result = await this.controller.startGame(body);
        sendJson(res, result.ok ? 200 : 400, result);
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/game/stop") {
        if (!this.controller.stopGame) {
          sendJson(res, 501, { ok: false, message: "Game lifecycle control is not enabled." });
          return;
        }
        const result = await this.controller.stopGame();
        sendJson(res, result.ok ? 200 : 400, result);
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/game/restart") {
        if (!this.controller.restartGame) {
          sendJson(res, 501, { ok: false, message: "Game lifecycle control is not enabled." });
          return;
        }
        const body = await readJsonBody(req);
        const result = await this.controller.restartGame(body);
        sendJson(res, result.ok ? 200 : 400, result);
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

      if (req.method === "POST" && url.pathname === "/api/spotlight") {
        const body = await readJsonBody(req);
        const target = typeof body.agentId === "string" && body.agentId.trim() ? body.agentId.trim() : "next";
        const cmd: OverrideCommand =
          target === "next" ? { type: "cycle_spotlight" } : { type: "focus_agent", agentId: target };
        const result = await this.controller.runOverride(cmd);
        const snap = this.controller.getStateSnapshot();
        sendJson(res, result.ok ? 200 : 400, {
          ...result,
          cameraFocus: snap.cameraFocus,
          spotlightAgentId: snap.spotlightAgentId,
        });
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
