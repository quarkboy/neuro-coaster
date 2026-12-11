import { parseArgs } from "node:util";
import { isGameSpeed, type PingResult } from "@neuro-coaster/protocol";
import { formatScorecard, runBenchmark } from "./bench/runner.ts";
import { loadConfig, parseMotorSpeedText } from "./config.ts";
import { ConsoleServer } from "./console/server.ts";
import { errorText } from "./errors.ts";
import { MockDirector } from "./director/mock.ts";
import { createMultiAgentSession } from "./session/multi-session.ts";
import { createSession } from "./session/session.ts";

const HELP = `neuro-coaster CLI

Usage:
  npm start -- <command> [options]

Commands:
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
  --agent-id=<id>         Agent ID when running single/attached instance (default "neuro")
  --agent-name=<name>     Agent display name (default "Neuro")
  --attach                Connect to an already-running OpenRCT2 plugin instead of launching OpenRCT2
  --ipc-port=<port>       Plugin TCP IPC port (default 11753)
  --think-ms=<ms>         Simulated decision delay for MockDirector (default 0 in bench, 2200 in watch)
  --console-port=<port>   Streamer web console port (default 4185)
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
  scenario: { type: "string" },
  sdk: { type: "string" },
  "evil-sdk": { type: "string" },
  versus: { type: "boolean" },
  mock: { type: "boolean" },
  "mock-evil": { type: "boolean" },
  "agent-id": { type: "string" },
  "agent-name": { type: "string" },
  attach: { type: "boolean" },
  "ipc-port": { type: "string" },
  "think-ms": { type: "string" },
  "console-port": { type: "string" },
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

async function runSession(headless: boolean, flags: Flags): Promise<void> {
  const consolePort = intFlag(flags, "console-port");
  const ipcPort = intFlag(flags, "ipc-port");
  const thinkMs = intFlag(flags, "think-ms") ?? (headless ? 200 : 2200);
  const attachOnly = flags.attach ?? false;
  const versus = Boolean(flags.versus || flags["evil-sdk"] || flags["mock-evil"]);
  const config = loadConfig({
    ...(flags.scenario ? { defaultScenario: flags.scenario } : {}),
    ...(flags.sdk ? { neuroSdkWsUrl: flags.sdk } : {}),
    ...(consolePort ? { consolePort } : {}),
    ...(ipcPort ? { ipcPort } : {}),
    ...(flags["motor-speed"] !== undefined
      ? { motorSpeed: parseMotorSpeedText(flags["motor-speed"], "--motor-speed") }
      : {}),
  });

  const mocks: MockDirector[] = [];
  let neuroMock: MockDirector | null = null;
  let evilMock: MockDirector | null = null;
  if (flags.mock) {
    neuroMock = new MockDirector({ port: 0, thinkMs, stepIntervalMs: headless ? 400 : 2400, loop: true });
    await neuroMock.start();
    mocks.push(neuroMock);
  }
  if (versus && (flags["mock-evil"] || (flags.mock && !flags["evil-sdk"]))) {
    evilMock = new MockDirector({ port: 0, thinkMs, stepIntervalMs: headless ? 500 : 2700, loop: true });
    await evilMock.start();
    mocks.push(evilMock);
  }

  const neuroWsUrl = neuroMock?.getWsUrl() ?? config.neuroSdkWsUrl;
  const evilWsUrl = evilMock?.getWsUrl() ?? flags["evil-sdk"] ?? "ws://127.0.0.1:8001";

  const baseSettings = {
    chaosEnabled: flags.chaos ?? false,
    hudVisible: !flags["no-hud"],
    autoCamera: !flags["no-auto-camera"],
    autoPauseOnModal: flags["auto-pause"] ?? false,
    motorSpeed: config.motorSpeed,
  };

  let shuttingDown = false;
  const closeAllMocks = async (): Promise<void> => {
    await Promise.all(mocks.map((m) => m.close().catch(() => {})));
  };

  const session = versus
    ? createMultiAgentSession({
        config,
        headless,
        attachOnly,
        settings: baseSettings,
        agents: [
          { id: "neuro", name: "Neuro", accent: "#ff5ca8", neuroWsUrl },
          { id: "evil", name: "Evil", accent: "#a855f7", neuroWsUrl: evilWsUrl },
        ],
        onLog: (scope, agentId, message) => console.log(`[${agentId}:${scope}] ${message}`),
      })
    : createSession({
        config,
        headless,
        neuroWsUrl,
        attachOnly,
        agent: {
          id: flags["agent-id"]?.trim() || "neuro",
          name: flags["agent-name"]?.trim() || "Neuro",
        },
        settings: baseSettings,
        onLog: (scope, message) => console.log(`[${scope}] ${message}`),
        onShutdownRequested: () => {
          console.log("Neuro requested a graceful shutdown.");
          void shutdown(0);
        },
      });

  const consoleServer = new ConsoleServer({
    host: "127.0.0.1",
    port: config.consolePort,
    controller: session.controller,
  });

  const shutdown = async (exitCode: number): Promise<never> => {
    if (!shuttingDown) {
      shuttingDown = true;
      await consoleServer.close().catch(() => {});
      await session.close().catch(() => {});
      await closeAllMocks();
    }
    process.exit(exitCode);
  };

  process.on("SIGINT", () => void shutdown(0));
  process.on("SIGTERM", () => void shutdown(0));

  let ping: PingResult;
  try {
    const connecting = session.connect();
    if (!attachOnly) {
      session.launcher.onExit((code) => {
        if (shuttingDown) return;
        if (code !== null && code !== 0) {
          console.error(`OpenRCT2 exited with code ${code}`);
        }
        void shutdown(code ?? 0);
      });
    }
    ping = await connecting;
  } catch (err) {
    const logs = session.launcher.getRecentLogs();
    if (logs.length > 0) {
      console.error(`--- last OpenRCT2 output ---\n${logs.slice(-30).join("\n")}\n----------------------------`);
    }
    console.error(errorText(err));
    return shutdown(1);
  }
  console.log(`Connected to OpenRCT2 (api=${ping.apiVersion}, hasUi=${ping.hasUi}, park="${ping.parkName}")`);

  await consoleServer.start();
  console.log(`Stream console: ${consoleServer.getUrl()}`);
  console.log(`Optional OBS overlay: ${consoleServer.getUrl()}overlay`);
  if (versus) {
    console.log(`Versus mode active: Neuro (${neuroWsUrl}) vs Evil (${evilWsUrl})`);
  } else {
    console.log(neuroMock ? `Director: built-in MockDirector (thinkMs=${thinkMs})` : `Neuro SDK target: ${neuroWsUrl}`);
  }

  await session.startDirector({ waitForNeuro: mocks.length > 0 });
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
