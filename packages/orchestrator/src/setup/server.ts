import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { AppConfig } from "../config.ts";
import { errorText } from "../errors.ts";
import { saveLaunch, type LaunchSettings } from "../launch-settings.ts";
import { browse, checkFolder, defaults, validateChoice } from "./choices.ts";
import { setupHtml } from "./ui.ts";

export function openBrowser(url: string) {
  const win = process.platform === "win32";
  const opener = spawn(win ? "rundll32.exe" : "xdg-open",
    win ? ["url.dll,FileProtocolHandler", url] : [url], { stdio: "ignore", detached: true, windowsHide: true });
  const fallback = () => console.warn("Open the setup link above in a browser on this computer.");
  opener.once("error", fallback);
  opener.once("exit", code => { if (code) fallback(); });
  opener.unref();
}

async function requestBody(req: http.IncomingMessage) {
  let raw = "";
  req.setEncoding("utf8");
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 32_768) throw new Error("Setup request too large.");
  }
  const body = JSON.parse(raw);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Invalid setup request.");
  return body as Record<string, unknown>;
}

/** The short-lived file chooser must never be available on the streamer's LAN console. */
export async function startSetup(config: AppConfig, launch: (settings: LaunchSettings) => Promise<string>) {
  const route = "/" + randomBytes(24).toString("hex");
  let origin = "";
  let launching = false;
  const server = http.createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'");
    if (req.url !== route || "http://" + req.headers.host !== origin) {
      res.writeHead(404).end();
      return;
    }
    if (req.method === "GET") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(setupHtml);
      return;
    }
    if (req.method !== "POST" || req.headers.origin !== origin || req.headers["content-type"] !== "application/json") {
      res.writeHead(403).end();
      return;
    }
    res.setHeader("Content-Type", "application/json");
    try {
      const body = await requestBody(req);
      if (launching) throw new Error("A game is already starting.");
      switch (body.action) {
        case "defaults": res.end(JSON.stringify(defaults(config))); break;
        case "browse": res.end(JSON.stringify(browse(body.folder, body.parks === true))); break;
        case "check": res.end(JSON.stringify(checkFolder(config, body.assets))); break;
        case "start": {
          const settings = validateChoice(config, body);
          saveLaunch(config.rootDir, config.userDataPath, settings);
          launching = true;
          try {
            const url = await launch(settings);
            res.end(JSON.stringify({ url }));
            server.close();
          } catch (error) {
            launching = false;
            throw error;
          }
          break;
        }
        default: throw new Error("Unknown setup action.");
      }
    } catch (error) {
      res.writeHead(400).end(JSON.stringify({ error: errorText(error) }));
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  return { url: origin + route, close: () => server.close() };
}
