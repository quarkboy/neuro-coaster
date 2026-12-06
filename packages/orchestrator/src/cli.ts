import { formatScorecard, runBenchmark } from "./bench/runner.ts";
import { IpcClient } from "./bridge/ipc-client.ts";
import { OpenRct2Launcher } from "./bridge/launcher.ts";
import { loadConfig } from "./config.ts";
import { SessionController } from "./console/controller.ts";
import { ConsoleServer } from "./console/server.ts";
import { CameraDirector } from "./director/camera-director.ts";
import { LiveDirectorEngine } from "./director/live-engine.ts";
import { MockDirector } from "./director/mock.ts";
import { ParkDirector } from "./director/state-machine.ts";
import { NeuroClient } from "./neuro/client.ts";

function parseFlag(args: string[], name: string): string | undefined {
  const prefix = `--${name}=`;
  const hit = args.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

function parseIntFlag(args: string[], name: string): number | undefined {
  const raw = parseFlag(args, name);
  if (!raw) return undefined;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : undefined;
}

function hasFlag(args: string[], name: string): boolean {
  return args.includes(`--${name}`);
}

function printHelp(): void {
  console.log(`neuro-coaster CLI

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
  --mock                  Use built-in deterministic MockDirector instead of external Neuro SDK
  --think-ms=<ms>         Simulated decision delay for MockDirector (default 0 in bench, 1200 in watch)
  --console-port=<port>   Streamer web console port (default 4185)
  --chaos                 Enable optional chaos guest_action
  --no-hud                Start with in-window retro HUD hidden
  --no-auto-camera        Disable periodic auto-director camera panning
  --auto-pause            Auto-pause simulation while Neuro is in PLACEMENT_MODE

Bench options:
  --days=<n>              In-game days to simulate (default 5)
  --ticks=<n>             Exact ticks to simulate (overrides --days)
  --speed=<1..4>          Simulation speed (default 4)
  --max-wall-ms=<ms>      Wall-clock timeout (default 45000)
  --json-out=<path>       Write JSON scorecard to disk
`);
}

async function runSession(headless: boolean, args: string[]): Promise<void> {
  const scenario = parseFlag(args, "scenario");
  const sdkFlag = parseFlag(args, "sdk");
  const consolePort = parseIntFlag(args, "console-port");
  const useMock = hasFlag(args, "mock");
  const thinkMs = parseIntFlag(args, "think-ms") ?? (headless ? 200 : 2200);
  const stepIntervalMs = headless ? 400 : 2400;

  const config = loadConfig({
    ...(scenario ? { defaultScenario: scenario } : {}),
    ...(sdkFlag ? { neuroSdkWsUrl: sdkFlag } : {}),
    ...(consolePort ? { consolePort } : {}),
  });

  const chaosEnabled = hasFlag(args, "chaos");
  const hudVisible = !hasFlag(args, "no-hud");
  const autoCamera = !hasFlag(args, "no-auto-camera");
  const autoPauseOnModal = hasFlag(args, "auto-pause");

  let mockDirector: MockDirector | null = null;
  let wsUrl = config.neuroSdkWsUrl;
  if (useMock) {
    mockDirector = new MockDirector({
      port: 0,
      thinkMs,
      stepIntervalMs,
      loop: true,
    });
    await mockDirector.start();
    wsUrl = mockDirector.getWsUrl();
  }

  const launcher = new OpenRct2Launcher(config);
  const ipc = new IpcClient({ host: config.ipcHost, port: config.ipcPort });
  const neuro = new NeuroClient({
    wsUrl,
    onLog: (m) => console.log(`[neuro] ${m}`),
  });
  const engine = new LiveDirectorEngine(ipc, config.rct2DataPath, {
    animateBuilds: !headless,
  });

  let camera: CameraDirector | null = null;
  const director = new ParkDirector(neuro, engine, {
    chaosEnabled,
    hudVisible,
    autoPauseOnModal,
    onManualCamera: () => camera?.noteManualFocus(),
    onLog: (m) => console.log(`[director] ${m}`),
  });

  camera = new CameraDirector({
    enabled: autoCamera && !headless,
    getWorld: () => director.getWorldView(),
    focus: (target) => engine.previewCoordinates(target),
    canPan: () => !director.isCameraBusy(),
    onPan: (target) => {
      controller.broadcastState();
      void director.showToast(`Watching ${target.label}`, "Auto-Camera");
    },
  });

  const controller = new SessionController({
    director,
    camera,
    engine,
    neuro,
  });

  const consoleServer = new ConsoleServer({
    host: "127.0.0.1",
    port: config.consolePort,
    controller,
  });

  let shuttingDown = false;
  const shutdown = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    camera?.stop();
    director.stop();
    neuro.close();
    controller.dispose();
    await consoleServer.close();
    await mockDirector?.close();
    ipc.close();
    await launcher.stop();
  };

  process.on("SIGINT", () => {
    void shutdown().finally(() => process.exit(0));
  });
  process.on("SIGTERM", () => {
    void shutdown().finally(() => process.exit(0));
  });

  const child = launcher.start({ headless });
  child.once("exit", (code) => {
    if (!shuttingDown) {
      if (code !== null && code !== 0) {
        console.error(`OpenRCT2 exited with code ${code}`);
      }
      void shutdown().finally(() => process.exit(code ?? 0));
    }
  });

  await ipc.connect();
  const ping = await ipc.ping();
  console.log(
    `Connected to OpenRCT2 (api=${ping.apiVersion}, hasUi=${ping.hasUi}, park="${ping.parkName}")`,
  );

  await consoleServer.start();
  console.log(`Stream console: ${consoleServer.getUrl()}`);
  console.log(`Optional OBS overlay: ${consoleServer.getUrl()}overlay`);
  console.log(
    useMock
      ? `Director: built-in MockDirector (thinkMs=${thinkMs})`
      : `Neuro SDK target: ${wsUrl}`,
  );

  ipc.onEvent((evt) => {
    void director.handlePluginEvent(evt);
  });

  await director.start({ waitForNeuro: useMock });
  camera.start();

  const refreshTimer = setInterval(() => {
    void director
      .refreshWorldSafe()
      .then(() => {
        controller.broadcastState();
        return director.syncHud();
      })
      .catch((err) => {
        console.error(`[refresh] ${err instanceof Error ? err.message : String(err)}`);
      });
  }, 4000);
  refreshTimer.unref();

  console.log(
    headless
      ? "Headless session running. Press Ctrl+C to stop."
      : "OpenRCT2 window active. Press Ctrl+C or close the window to exit.",
  );
}

async function runBenchCommand(args: string[]): Promise<void> {
  const scenarioPath = parseFlag(args, "scenario");
  const targetDays = parseIntFlag(args, "days");
  const targetTicks = parseIntFlag(args, "ticks");
  const maxWallMs = parseIntFlag(args, "max-wall-ms");
  const thinkMs = parseIntFlag(args, "think-ms");
  const jsonOutPath = parseFlag(args, "json-out");
  const rawSpeed = parseIntFlag(args, "speed");
  const speed =
    rawSpeed === 1 || rawSpeed === 2 || rawSpeed === 3 || rawSpeed === 4
      ? rawSpeed
      : 4;

  const scorecard = await runBenchmark({
    scenarioPath,
    targetDays,
    targetTicks,
    maxWallMs,
    speed,
    thinkMs,
    jsonOutPath,
  });

  console.log(formatScorecard(scorecard));
  if (!scorecard.passed) {
    process.exit(1);
  }
}

async function main(): Promise<void> {
  const [, , cmd = "help", ...rest] = process.argv;
  if (cmd === "help" || cmd === "--help" || cmd === "-h") {
    printHelp();
    return;
  }
  if (cmd === "headless") {
    await runSession(true, rest);
    return;
  }
  if (cmd === "watch") {
    await runSession(false, rest);
    return;
  }
  if (cmd === "bench") {
    await runBenchCommand(rest);
    return;
  }
  console.error(`Unknown command: ${cmd}`);
  printHelp();
  process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
