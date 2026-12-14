import { openBrowser, startSetup } from "./setup/server.ts";
import os from "node:os";
import { parseArgs } from "node:util";
import { isGameSpeed } from "@neuro-coaster/protocol";
import { formatScorecard, runBenchmark } from "./bench/runner.ts";
import { loadConfig, parseMotorSpeedText, type AppConfig } from "./config.ts";
import { ConsoleServer } from "./console/server.ts";
import { errorText } from "./errors.ts";
import { StreamManager } from "./session/stream-manager.ts";

const HELP = `neuro-coaster CLI

Usage:
  npm start -- <command> [options]

Commands:
  setup [--no-browser]    Find RCT2, choose a player and start a park in the local launcher
  console [options]   Launch the remote Stream Console web server (start/stop/pause/speed from a browser)
  watch [options]     Launch OpenRCT2 native SDL2 GUI + Neuro director + Stream Console
  headless [options]  Launch headless OpenRCT2 + Neuro director + Stream Console
  bench [options]     Run headless scenario benchmark using MockDirector & print scorecard
  help                Show this help message

Options:
  --scenario=<path>       Path to .SC6/.park scenario file
  --sdk=<ws://...>        Neuro SDK WebSocket URL (default ws://127.0.0.1:8000)
  --evil-sdk=<ws://...>   Evil Neuro SDK WebSocket URL (implies --versus; default ws://127.0.0.1:8001)
  --versus                Enable Twin-Neuro ("Neuro vs. Evil") concurrent play in the same park
  --mock                  Use built-in deterministic MockDirector instead of external Neuro SDK
  --mock-evil             Use built-in MockDirector for Evil Neuro (implies --versus)
  --coaster-demo          Run MockDirector with the coaster_demo playbook (builds custom coasters right away)
  --agent-id=<id>         Agent ID when running single/attached instance (default "neuro")
  --agent-name=<name>     Agent display name (default "Neuro")
  --attach                Connect to an already-running OpenRCT2 plugin instead of launching OpenRCT2
  --ipc-port=<port>       Plugin TCP IPC port (default 11753)
  --think-ms=<ms>         Simulated decision delay for MockDirector (default 0 in bench, 2200 in watch)
  --console-host=<ip>     Stream console bind address (default 127.0.0.1; use 0.0.0.0 for LAN/remote)
  --console-port=<port>   Streamer web console port (default 4185)
  --console-token=<tok>   Optional bearer token protecting /api/* and /ws (recommended on 0.0.0.0)
  --autostart             Start OpenRCT2 immediately on boot when running the "console" command
  --headless              Default launch mode to headless OpenRCT2 when running the "console" command
  --chaos                 Enable optional chaos guest_action
  --no-hud                Start with in-window retro HUD hidden
  --no-auto-camera        Disable periodic auto-director camera panning
  --auto-pause            Auto-pause simulation while Neuro is in PLACEMENT_MODE
  --motor-speed=<0..4>    Pace of the on-screen cursor: 1 human speed (default), 2 twice as fast,
                          0 instant (no cursor motion). Also MOTOR_SPEED in .env; live in the console.
                          Needs the patched build (scripts/build-openrct2.sh); ignored by headless.

Bench options:
  --days=<n>              In-game days to simulate (default 5)
  --ticks=<n>             Exact ticks to simulate (overrides --days)
  --speed=<1..4>          Simulation speed (default 4)
  --max-wall-ms=<ms>      Wall-clock timeout (default 45000)
  --json-out=<path>       Write JSON scorecard to disk
`;

const FLAGS = {
  "no-browser": { type: "boolean" },
  scenario: { type: "string" },
  sdk: { type: "string" },
  "evil-sdk": { type: "string" },
  versus: { type: "boolean" },
  mock: { type: "boolean" },
  "mock-evil": { type: "boolean" },
  "coaster-demo": { type: "boolean" },
  "agent-id": { type: "string" },
  "agent-name": { type: "string" },
  attach: { type: "boolean" },
  "ipc-port": { type: "string" },
  "think-ms": { type: "string" },
  "console-host": { type: "string" },
  "console-port": { type: "string" },
  "console-token": { type: "string" },
  autostart: { type: "boolean" },
  headless: { type: "boolean" },
  chaos: { type: "boolean" },
  "no-hud": { type: "boolean" },
  "no-auto-camera": { type: "boolean" },
  "auto-pause": { type: "boolean" },
  "motor-speed": { type: "string" },
  days: { type: "string" },
  ticks: { type: "string" },
  speed: { type: "string" },
  "max-wall-ms": { type: "string" },
  "json-out": { type: "string" },
} as const;

type Flags = ReturnType<typeof parseFlags>;

function parseFlags(args: string[]) {
  return parseArgs({ args, options: FLAGS, strict: true, allowPositionals: false }).values;
}

function intFlag(
  flags: Flags,
  name: "think-ms" | "console-port" | "ipc-port" | "days" | "ticks" | "speed" | "max-wall-ms",
): number | undefined {
  const raw = flags[name];
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(`--${name} expects a non-negative integer, got "${raw}"`);
  }
  return n;
}

function logConsoleUrls(host: string, port: number, token?: string): void {
  const displayHost = host.includes(":") ? "[" + host + "]" : host;
  const tokenHint = token ? " (token auth enabled)" : "";
  if (host === "0.0.0.0" || host === "::") {
    console.log(`Stream console (local): http://127.0.0.1:${port}/${tokenHint}`);
    for (const addrs of Object.values(os.networkInterfaces())) {
      for (const addr of addrs ?? []) {
        if (addr.family === "IPv4" && !addr.internal) {
          console.log(`Stream console (LAN):   http://${addr.address}:${port}/`);
        }
      }
    }
  } else {
    console.log(`Stream console: http://${displayHost}:${port}/${tokenHint}`);
  }
  const overlayQs = token ? "?token=<your-token>" : "";
  const primaryHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : displayHost;
  console.log(`Optional OBS overlay: http://${primaryHost}:${port}/overlay${overlayQs}`);
}

function buildConfigFromFlags(flags: Flags): AppConfig {
  const consolePort = intFlag(flags, "console-port");
  const ipcPort = intFlag(flags, "ipc-port");
  const tokenRaw = flags["console-token"]?.trim();
  return loadConfig({
    ...(flags.scenario ? { defaultScenario: flags.scenario } : {}),
    ...(flags.sdk ? { neuroSdkWsUrl: flags.sdk } : {}),
    ...(flags["console-host"] ? { consoleHost: flags["console-host"].trim() } : {}),
    ...(consolePort ? { consolePort } : {}),
    ...(tokenRaw ? { consoleToken: tokenRaw } : {}),
    ...(ipcPort ? { ipcPort } : {}),
    ...(flags["motor-speed"] !== undefined
      ? { motorSpeed: parseMotorSpeedText(flags["motor-speed"], "--motor-speed") }
      : {}),
  });
}

async function runConsoleCommand(flags: Flags, config = buildConfigFromFlags(flags)): Promise<string> {
  const headless = flags.headless ?? false;
  const thinkMs = intFlag(flags, "think-ms") ?? (headless ? 200 : 2200);
  const ipcPort = intFlag(flags, "ipc-port");
  const versus = Boolean(flags.versus || flags["evil-sdk"] || flags["mock-evil"]);
  const coasterDemo = flags["coaster-demo"] ?? false;
  const mock = flags.mock ?? !flags.sdk;
  const mockEvil = Boolean(flags["mock-evil"] || (mock && !flags["evil-sdk"]));

  let shuttingDown = false;
  const manager = new StreamManager({
    config,
    attachOnly: flags.attach ?? false,
    ...(ipcPort !== undefined ? { ipcPort } : {}),
    agentId: flags["agent-id"]?.trim() || "neuro",
    agentName: flags["agent-name"]?.trim() || "Neuro",
    initialConfig: {
      scenarioPath: config.defaultScenario,
      headless,
      versus,
      mock,
      mockPlaybook: coasterDemo ? "coaster_demo" : "balanced",
      mockEvil,
      neuroWsUrl: config.neuroSdkWsUrl,
      evilWsUrl: flags["evil-sdk"] ?? "ws://127.0.0.1:8001",
      thinkMs,
      chaosEnabled: flags.chaos ?? false,
      hudVisible: !flags["no-hud"],
      autoCamera: !flags["no-auto-camera"],
      autoPauseOnModal: flags["auto-pause"] ?? false,
      motorSpeed: config.motorSpeed,
      gameSpeed: 1,
    },
    onLog: (scope, message) => console.log(`[${scope}] ${message}`),
  });

  const consoleServer = new ConsoleServer({
    host: config.consoleHost,
    port: config.consolePort,
    controller: manager,
    ...(config.consoleToken ? { authToken: config.consoleToken } : {}),
  });

  const shutdown = async (exitCode: number): Promise<never> => {
    if (!shuttingDown) {
      shuttingDown = true;
      await consoleServer.close().catch(() => {});
      await manager.stopGame().catch(() => {});
      manager.dispose();
    }
    process.exit(exitCode);
  };

  try {
    await consoleServer.start();
  } catch (error) {
    manager.dispose();
    throw error;
  }
  process.on("SIGINT", () => void shutdown(0));
  process.on("SIGTERM", () => void shutdown(0));
  logConsoleUrls(config.consoleHost, consoleServer.getPort(), config.consoleToken);

  if (flags.autostart) {
    const started = await manager.startGame();
    if (!started.ok) {
      console.error(`Failed to auto-start game: ${started.message}`);
    }
  } else {
    console.log("Stream Console standing by. Open the URL above and click Start Game to launch OpenRCT2.");
  }
  return consoleServer.getUrl();
}

async function runSetup(flags: Flags) {
  const config = buildConfigFromFlags(flags);
  const setup = await startSetup(config, async choice => {
    return runConsoleCommand({ mock: choice.player === "demo", autostart: true }, {
      ...config, consoleHost: "127.0.0.1",
      rct2DataPath: choice.assets, defaultScenario: choice.park,
      neuroSdkWsUrl: choice.sdk || config.neuroSdkWsUrl,
    });
  });
  console.log("Local setup " + setup.url);
  if (!flags["no-browser"]) openBrowser(setup.url);
}

async function runSession(headless: boolean, flags: Flags): Promise<void> {
  const ipcPort = intFlag(flags, "ipc-port");
  const thinkMs = intFlag(flags, "think-ms") ?? (headless ? 200 : 2200);
  const attachOnly = flags.attach ?? false;
  const versus = Boolean(flags.versus || flags["evil-sdk"] || flags["mock-evil"]);
  const coasterDemo = flags["coaster-demo"] ?? false;
  const mock = flags.mock ?? (coasterDemo && !flags.sdk);
  const mockEvil = Boolean(flags["mock-evil"] || (mock && !flags["evil-sdk"]));
  const config = buildConfigFromFlags(flags);

  let shuttingDown = false;
  let consoleServer: ConsoleServer | null = null;
  let manager: StreamManager | null = null;

  const shutdown = async (exitCode: number): Promise<never> => {
    if (!shuttingDown) {
      shuttingDown = true;
      await consoleServer?.close().catch(() => {});
      await manager?.stopGame().catch(() => {});
      manager?.dispose();
    }
    process.exit(exitCode);
  };

  manager = new StreamManager({
    config,
    attachOnly,
    ...(ipcPort !== undefined ? { ipcPort } : {}),
    agentId: flags["agent-id"]?.trim() || "neuro",
    agentName: flags["agent-name"]?.trim() || "Neuro",
    initialConfig: {
      scenarioPath: config.defaultScenario,
      headless,
      versus,
      mock,
      mockPlaybook: coasterDemo ? "coaster_demo" : "balanced",
      mockEvil,
      neuroWsUrl: config.neuroSdkWsUrl,
      evilWsUrl: flags["evil-sdk"] ?? "ws://127.0.0.1:8001",
      thinkMs,
      chaosEnabled: flags.chaos ?? false,
      hudVisible: !flags["no-hud"],
      autoCamera: !flags["no-auto-camera"],
      autoPauseOnModal: flags["auto-pause"] ?? false,
      motorSpeed: config.motorSpeed,
      gameSpeed: 1,
    },
    onLog: (scope, message) => console.log(`[${scope}] ${message}`),
    onUnexpectedExit: (code) => {
      if (shuttingDown) return;
      if (code !== null && code !== 0) {
        console.error(`OpenRCT2 exited with code ${code}`);
      }
      void shutdown(code ?? 0);
    },
    onShutdownRequested: () => void shutdown(0),
  });

  consoleServer = new ConsoleServer({
    host: config.consoleHost,
    port: config.consolePort,
    controller: manager,
    ...(config.consoleToken ? { authToken: config.consoleToken } : {}),
  });

  process.on("SIGINT", () => void shutdown(0));
  process.on("SIGTERM", () => void shutdown(0));

  await consoleServer.start();
  logConsoleUrls(config.consoleHost, consoleServer.getPort(), config.consoleToken);

  const started = await manager.startGame();
  if (!started.ok) {
    console.error(started.message);
    return shutdown(1);
  }

  console.log(
    headless
      ? "Headless session running. Press Ctrl+C to stop."
      : "OpenRCT2 window active. Press Ctrl+C or close the window to exit.",
  );
}

async function runBenchCommand(flags: Flags): Promise<void> {
  const speed = intFlag(flags, "speed") ?? 4;
  if (!isGameSpeed(speed)) {
    throw new Error(`--speed expects 1..4, got ${speed}`);
  }
  const scorecard = await runBenchmark({
    scenarioPath: flags.scenario,
    targetDays: intFlag(flags, "days"),
    targetTicks: intFlag(flags, "ticks"),
    maxWallMs: intFlag(flags, "max-wall-ms"),
    speed,
    thinkMs: intFlag(flags, "think-ms"),
    jsonOutPath: flags["json-out"],
  });
  console.log(formatScorecard(scorecard));
  if (!scorecard.passed) {
    process.exit(1);
  }
}

async function main(): Promise<void> {
  const [, , cmd = "help", ...rest] = process.argv;
  switch (cmd) {
    case "help":
    case "--help":
    case "-h":
      console.log(HELP);
      return;
    case "setup":
      return runSetup(parseFlags(rest));
    case "console":
      await runConsoleCommand(parseFlags(rest));
      return;
    case "headless":
      return runSession(true, parseFlags(rest));
    case "watch":
      return runSession(false, parseFlags(rest));
    case "bench":
      return runBenchCommand(parseFlags(rest));
    default:
      console.error(`Unknown command: ${cmd}\n`);
      console.log(HELP);
      process.exit(1);
  }
}

main().catch((err) => {
  console.error(errorText(err));
  process.exit(1);
});
