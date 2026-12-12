import path from "node:path";
import { PROTOCOL_VERSION, type PingResult } from "@neuro-coaster/protocol";
import { IpcClient } from "../bridge/ipc-client.ts";
import { OpenRct2Launcher, type LaunchOptions } from "../bridge/launcher.ts";
import type { AppConfig } from "../config.ts";
import { errorText } from "../errors.ts";
import { SessionController } from "../console/controller.ts";
import { CameraDirector } from "../director/camera-director.ts";
import { PresenceDirector } from "../director/presence-director.ts";
import { LiveDirectorEngine } from "../director/live-engine.ts";
import { ParkDirector, type ParkDirectorOptions } from "../director/park-director.ts";
import { MotorEngine } from "../motor/engine.ts";
import { MotorStage } from "../motor/motor-stage.ts";
import { NeuroClient } from "../neuro/client.ts";
import { HeadlessStage, type Stage } from "../stage/stage.ts";
import { WorldModel } from "../world/world-model.ts";
import { SettingsStore, type SessionSettings } from "../settings.ts";

export interface SessionOptions {
  config: AppConfig;
  /** Headless sessions run `openrct2-cli` and use a stage that draws and waits for nothing. */
  headless: boolean;
  neuroWsUrl: string;
  /** Agent identity registered with the plugin for edit attribution & site reservations. */
  agent?: { id: string; name: string };
  /** Connect to an already-running OpenRCT2 plugin instead of spawning OpenRCT2. */
  attachOnly?: boolean;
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
  /** Virtual cursor and camera glides; inert until `connect()` finds a patched GUI build. */
  readonly motor: MotorEngine;
  readonly neuro: NeuroClient;
  readonly engine: LiveDirectorEngine;
  readonly settings: SettingsStore;
  readonly director: ParkDirector;
  readonly camera: CameraDirector;
  /** Idle cursor behaviour while nothing is being done. */
  readonly presence: PresenceDirector;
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
  const agentId = options.agent?.id ?? "neuro";
  const agentName = options.agent?.name ?? "Neuro";
  const attachOnly = options.attachOnly ?? false;

  const settings = new SettingsStore(options.settings);
  const launcher = new OpenRct2Launcher(config);
  const ipc = new IpcClient({
    host: config.ipcHost,
    port: options.launch?.ipcPort ?? config.ipcPort,
    ...(options.ipcRequestTimeoutMs ? { requestTimeoutMs: options.ipcRequestTimeoutMs } : {}),
  });
  const world = new WorldModel(ipc);
  const motor = new MotorEngine({ client: ipc, getSpeed: () => settings.get().motorSpeed });
  // MotorStage behaves like the viewport stage until `connect()` finds a motor.
  const stage: Stage = headless
    ? new HeadlessStage()
    : new MotorStage(ipc, motor, {
        getParkBounds: () => world.peekGrid()?.getOwnedBounds() ?? null,
        onNote: (m) => log("session", m),
      });
  const engine = new LiveDirectorEngine({
    client: ipc,
    world,
    stage,
    tracksDir: path.join(config.rct2DataPath, "Tracks"),
    savedTracksDir: path.join(options.launch?.userDataPath ?? config.userDataPath, "track"),
    agentId,
    agentName,
  });

  let closed = false;
  let refreshTimer: NodeJS.Timeout | null = null;
  let players: Array<{ id: number; name: string }> = [];
  const subscriptions: Array<() => void> = [];

  const neuro = new NeuroClient({
    wsUrl: options.neuroWsUrl,
    onLog: (m) => log("neuro", m),
    onShutdownGraceful: (wantsShutdown) => {
      if (!wantsShutdown || closed) return;
      // Reach a clean point first: no menu or coaster draft open, nothing half-built.
      void (async () => {
        await director.forceCancelPlacement();
        await director.forceScrapCoaster();
        await director.idle();
        neuro.sendShutdownReady();
        options.onShutdownRequested?.();
      })().catch((err) => log("session", `Graceful shutdown failed: ${errorText(err)}`));
    },
  });
  const director = new ParkDirector(neuro, engine, {
    ...options.director,
    settings,
    agentId,
    agentName,
    onLog: (m) => log("director", m),
  });
  const controller = new SessionController({
    director,
    settings,
    neuro,
    getPlayers: () => players,
    getMotorStatus: () => {
      if (!motor.available) return { state: "off", reason: motor.unavailableReason ?? "unknown" };
      const detail = { version: motor.version, management: motor.canOperate };
      if (motor.speed === 0) return { state: "instant", ...detail };
      return { state: motor.busy ? "working" : "ready", ...detail };
    },
  });
  const camera = new CameraDirector({
    stage,
    getWorld: () => director.getWorldView(),
    enabled: () => !headless && settings.get().autoCamera,
    onPan: (target) => {
      controller.broadcastState();
      void director.showToast(`Watching ${target.label}`, "Auto-Camera");
    },
  });

  const presence = new PresenceDirector({
    stage,
    motor,
    getWorld: () => director.getWorldView(),
    enabled: () => !headless,
  });

  return {
    config,
    launcher,
    ipc,
    world,
    stage,
    motor,
    neuro,
    engine,
    settings,
    director,
    camera,
    presence,
    controller,

    async connect(): Promise<PingResult> {
      if (!attachOnly) {
        launcher.start({ ...options.launch, headless });
      }
      await ipc.connect();
      const ping = await ipc.ping();
      if (ping.protocolVersion !== PROTOCOL_VERSION) {
        throw new Error(
          `Plugin speaks IPC protocol v${ping.protocolVersion}, orchestrator expects v${PROTOCOL_VERSION}. Run "npm run build:plugin".`,
        );
      }
      players = ping.players ?? [];
      await ipc.registerAgent({ agentId, agentName });
      world.attach();
      if (!headless) {
        const capabilities = await motor.init();
        log(
          "session",
          capabilities.available
            ? `Motor available (neuroMotor v${capabilities.version})`
            : `No motor (${capabilities.reason ?? "unknown"}); using the plain viewport stage`,
        );
      }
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
      await stage.dismissStartupWindows?.();
      await director.start(opts);
      camera.start();
      if (!headless) presence.start();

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
      presence.stop();
      director.stop();
      motor.dispose();
      neuro.close();
      controller.dispose();
      world.dispose();
      ipc.close();
      if (!attachOnly) {
        await launcher.stop();
      }
    },
  };
}

