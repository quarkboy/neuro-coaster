import path from "node:path";
import { PROTOCOL_VERSION, type PingResult } from "@neuro-coaster/protocol";
import { IpcClient } from "../bridge/ipc-client.ts";
import { OpenRct2Launcher, type LaunchOptions } from "../bridge/launcher.ts";
import type { AppConfig } from "../config.ts";
import { SessionController } from "../console/controller.ts";
import { CameraDirector } from "../director/camera-director.ts";
import { LiveDirectorEngine } from "../director/live-engine.ts";
import { ParkDirector, type ParkDirectorOptions } from "../director/park-director.ts";
import { NeuroClient } from "../neuro/client.ts";
import { HeadlessStage, type Stage } from "../stage/stage.ts";
import { ViewportStage } from "../stage/viewport-stage.ts";
import { WorldModel } from "../world/world-model.ts";
import { SettingsStore, type SessionSettings } from "./settings.ts";

export interface SessionOptions {
  config: AppConfig;
  /** Headless sessions run `openrct2-cli` and use a stage that draws and waits for nothing. */
  headless: boolean;
  neuroWsUrl: string;
  settings?: Partial<SessionSettings>;
  /** Overrides for running beside another instance (tests, bench): ports, user dir, scenario. */
  launch?: Omit<LaunchOptions, "headless">;
  ipcRequestTimeoutMs?: number;
  director?: Pick<ParkDirectorOptions, "crisisTimeoutMs" | "crisisCooldownMs" | "maxPendingActions">;
  /** How often the cached park state, console and HUD are refreshed while idle. */
  refreshIntervalMs?: number;
  onLog?: (scope: "neuro" | "director" | "session", message: string) => void;
  /** Called after Neuro asked for a graceful shutdown and the session has wound down its work. */
  onShutdownRequested?: () => void;
}

/**
 * One running game with everything attached to it. `createSession` is the only
 * place these parts are constructed and wired together; the CLI, the benchmark
 * and the live tests all start from it.
 */
export interface Session {
  readonly config: AppConfig;
  readonly launcher: OpenRct2Launcher;
  readonly ipc: IpcClient;
  readonly world: WorldModel;
  readonly stage: Stage;
  readonly neuro: NeuroClient;
  readonly engine: LiveDirectorEngine;
  readonly settings: SettingsStore;
  readonly director: ParkDirector;
  readonly camera: CameraDirector;
  readonly controller: SessionController;
  /** Launches OpenRCT2 and connects to the plugin. */
  connect(): Promise<PingResult>;
  /** Starts the director, auto-camera and periodic refresh. Requires `connect()`. */
  startDirector(opts?: { waitForNeuro?: boolean }): Promise<void>;
  /** Stops everything, including the game. Safe to call more than once. */
  close(): Promise<void>;
}

export function createSession(options: SessionOptions): Session {
  const { config, headless } = options;
  const log = options.onLog ?? (() => {});

  const settings = new SettingsStore(options.settings);
  const launcher = new OpenRct2Launcher(config);
  const ipc = new IpcClient({
    host: config.ipcHost,
    port: options.launch?.ipcPort ?? config.ipcPort,
    ...(options.ipcRequestTimeoutMs ? { requestTimeoutMs: options.ipcRequestTimeoutMs } : {}),
  });
  const world = new WorldModel(ipc);
  const stage: Stage = headless
    ? new HeadlessStage()
    : new ViewportStage(ipc, { getParkBounds: () => world.peekGrid()?.getOwnedBounds() ?? null });
  const engine = new LiveDirectorEngine({
    client: ipc,
    world,
    stage,
    tracksDir: path.join(config.rct2DataPath, "Tracks"),
  });

  let closed = false;
  let refreshTimer: NodeJS.Timeout | null = null;
  const subscriptions: Array<() => void> = [];

  const neuro = new NeuroClient({
    wsUrl: options.neuroWsUrl,
    onLog: (m) => log("neuro", m),
    onShutdownGraceful: (wantsShutdown) => {
      if (!wantsShutdown || closed) return;
      // Reach a clean point first: no menu open, nothing half-built.
      void (async () => {
        await director.forceCancelPlacement();
        await director.idle();
        neuro.sendShutdownReady();
        options.onShutdownRequested?.();
      })().catch((err) => log("session", `Graceful shutdown failed: ${errorText(err)}`));
    },
  });
  const director = new ParkDirector(neuro, engine, {
    ...options.director,
    settings,
    onLog: (m) => log("director", m),
  });
  const controller = new SessionController({ director, settings, neuro });
  const camera = new CameraDirector({
    stage,
    getWorld: () => director.getWorldView(),
    enabled: () => !headless && settings.get().autoCamera,
    onPan: (target) => {
      controller.broadcastState();
      void director.showToast(`Watching ${target.label}`, "Auto-Camera");
    },
  });

  return {
    config,
    launcher,
    ipc,
    world,
    stage,
    neuro,
    engine,
    settings,
    director,
    camera,
    controller,

    async connect(): Promise<PingResult> {
      launcher.start({ ...options.launch, headless });
      await ipc.connect();
      const ping = await ipc.ping();
      if (ping.protocolVersion !== PROTOCOL_VERSION) {
        throw new Error(
          `Plugin speaks IPC protocol v${ping.protocolVersion}, orchestrator expects v${PROTOCOL_VERSION}. Run "npm run build:plugin".`,
        );
      }
      world.attach();
      return ping;
    },

    async startDirector(opts = {}): Promise<void> {
      subscriptions.push(
        ipc.onEvent((evt) => {
          void director
            .handlePluginEvent(evt)
            .catch((err) => log("session", `Event ${evt.event} failed: ${errorText(err)}`));
        }),
      );
      await director.start(opts);
      camera.start();

      refreshTimer = setInterval(() => {
        void director
          .refreshWorldSafe()
          .then(() => {
            controller.broadcastState();
            return director.syncHud();
          })
          .catch((err) => log("session", `Refresh failed: ${errorText(err)}`));
      }, options.refreshIntervalMs ?? 4000);
      refreshTimer.unref();
    },

    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      if (refreshTimer) clearInterval(refreshTimer);
      for (const unsubscribe of subscriptions.splice(0)) {
        unsubscribe();
      }
      camera.stop();
      director.stop();
      neuro.close();
      controller.dispose();
      world.dispose();
      ipc.close();
      await launcher.stop();
    },
  };
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
