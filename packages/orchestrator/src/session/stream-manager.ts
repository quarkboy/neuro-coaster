import { gameEntry } from "../game-files.ts";
import fs from "node:fs";
import path from "node:path";
import { isGameSpeed } from "@neuro-coaster/protocol";
import { parseMotorSpeedText, type AppConfig } from "../config.ts";
import type {
  ConsoleBackend,
  ConsoleStateSnapshot,
  OverrideCommand,
  StreamLaunchConfig,
  StreamLifecycleSnapshot,
  StreamPhase,
  StreamScenarioOption,
} from "../console/controller.ts";
import type { ActionExecutionFeedback } from "../director/engine.ts";
import { MockDirector } from "../director/mock.ts";
import { errorText } from "../errors.ts";
import type { SessionSettings } from "../settings.ts";
import { createMultiAgentSession } from "./multi-session.ts";
import { createSession } from "./session.ts";

export interface ManagedRuntime {
  readonly controller: ConsoleBackend;
  stop(): Promise<void>;
  onUnexpectedExit?(listener: (code: number | null) => void): void;
}

export interface StreamManagerOptions {
  config: AppConfig;
  initialConfig?: Partial<StreamLaunchConfig>;
  attachOnly?: boolean;
  ipcPort?: number;
  agentId?: string;
  agentName?: string;
  onLog?: (scope: string, message: string) => void;
  onUnexpectedExit?: (code: number | null) => void;
  onShutdownRequested?: () => void;
  createRuntime?: (launchConfig: StreamLaunchConfig) => Promise<ManagedRuntime>;
}

const SCENARIO_EXTENSIONS = new Set([".sc6", ".park", ".sv6"]);

function isWithinDir(baseDir: string, candidatePath: string): boolean {
  const rel = path.relative(path.resolve(baseDir), path.resolve(candidatePath));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/** Discovers `.sc6`, `.sv6` and `.park` scenario files available under `config.rct2DataPath/Scenarios`. */
export function listScenarios(config: Pick<AppConfig, "rct2DataPath" | "defaultScenario">): StreamScenarioOption[] {
  const out: StreamScenarioOption[] = [];
  const seen = new Set<string>();

  const addFile = (filePath: string): void => {
    const resolved = path.resolve(filePath);
    const ext = path.extname(resolved).toLowerCase();
    if (!SCENARIO_EXTENSIONS.has(ext) || seen.has(resolved) || !fs.existsSync(resolved)) return;
    seen.add(resolved);
    out.push({
      name: path.basename(resolved, path.extname(resolved)),
      path: resolved,
    });
  };

  addFile(config.defaultScenario);

  const scenariosDir = gameEntry(config.rct2DataPath, "Scenarios");
  if (fs.existsSync(scenariosDir)) {
    const walk = (dir: string, depth: number): void => {
      if (depth > 2) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full, depth + 1);
        } else if (entry.isFile()) {
          addFile(full);
        }
      }
    };
    try {
      walk(scenariosDir, 0);
    } catch {
      // Ignore unreadable directories when listing scenarios.
    }
  }

  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

function defaultLaunchConfig(config: AppConfig, overrides: Partial<StreamLaunchConfig> = {}): StreamLaunchConfig {
  return {
    scenarioPath: overrides.scenarioPath ?? config.defaultScenario,
    headless: overrides.headless ?? false,
    versus: overrides.versus ?? false,
    mock: overrides.mock ?? true,
    mockPlaybook: overrides.mockPlaybook ?? "balanced",
    mockEvil: overrides.mockEvil ?? overrides.mock ?? true,
    neuroWsUrl: overrides.neuroWsUrl ?? config.neuroSdkWsUrl,
    evilWsUrl: overrides.evilWsUrl ?? "ws://127.0.0.1:8001",
    thinkMs: overrides.thinkMs ?? ((overrides.headless ?? false) ? 200 : 2200),
    chaosEnabled: overrides.chaosEnabled ?? false,
    hudVisible: overrides.hudVisible ?? true,
    autoCamera: overrides.autoCamera ?? true,
    autoPauseOnModal: overrides.autoPauseOnModal ?? false,
    coasterMode: overrides.coasterMode ?? "engineering",
    allowParkOpening: overrides.allowParkOpening ?? true,
    slowMaintenance: overrides.slowMaintenance ?? false,
    motorSpeed: overrides.motorSpeed ?? config.motorSpeed,
    gameSpeed: overrides.gameSpeed ?? 1,
  };
}

/**
 * Owns the lifecycle of an OpenRCT2 stream session (`startGame`, `stopGame`,
 * `restartGame`) while keeping `ConsoleServer` alive across restarts and standby.
 */
export class StreamManager implements ConsoleBackend {
  private readonly config: AppConfig;
  private readonly attachOnly: boolean;
  private readonly ipcPort: number | undefined;
  private readonly agentId: string;
  private readonly agentName: string;
  private readonly log: (scope: string, message: string) => void;
  private readonly onUnexpectedExit: ((code: number | null) => void) | undefined;
  private readonly onShutdownRequested: (() => void) | undefined;
  private readonly customCreateRuntime:
    | ((launchConfig: StreamLaunchConfig) => Promise<ManagedRuntime>)
    | undefined;

  private launchConfig: StreamLaunchConfig;
  private phase: StreamPhase = "stopped";
  private startedAt: number | null = null;
  private lastError: string | null = null;
  private runtime: ManagedRuntime | null = null;
  private unsubscribeRuntime: (() => void) | null = null;
  private stopping = false;
  private readonly listeners = new Set<(state: ConsoleStateSnapshot) => void>();

  constructor(options: StreamManagerOptions) {
    this.config = options.config;
    this.attachOnly = options.attachOnly ?? false;
    this.ipcPort = options.ipcPort;
    this.agentId = options.agentId ?? "neuro";
    this.agentName = options.agentName ?? "Neuro";
    this.log = options.onLog ?? (() => {});
    this.onUnexpectedExit = options.onUnexpectedExit;
    this.onShutdownRequested = options.onShutdownRequested;
    this.customCreateRuntime = options.createRuntime;
    this.launchConfig = defaultLaunchConfig(this.config, options.initialConfig);
  }

  getLaunchConfig(): Readonly<StreamLaunchConfig> {
    return { ...this.launchConfig };
  }

  getPhase(): StreamPhase {
    return this.phase;
  }

  private getLifecycleSnapshot(): StreamLifecycleSnapshot {
    return {
      phase: this.phase,
      canControlLifecycle: true,
      startedAt: this.startedAt,
      lastError: this.lastError,
      config: { ...this.launchConfig },
      scenarios: listScenarios(this.config),
    };
  }

  onStateChange(listener: (state: ConsoleStateSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private broadcast(): void {
    if (this.listeners.size === 0) return;
    const snap = this.getStateSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }

  getStateSnapshot(): ConsoleStateSnapshot {
    const stream = this.getLifecycleSnapshot();
    if (this.runtime) {
      return {
        ...this.runtime.controller.getStateSnapshot(),
        stream,
      };
    }

    const mode =
      this.phase === "starting"
        ? "STARTING"
        : this.phase === "stopping"
          ? "STOPPING"
          : this.phase === "error"
            ? "ERROR"
            : "STANDBY";
    return {
      multiAgent: this.launchConfig.versus,
      cameraFocus: "auto",
      spotlightAgentId: null,
      neuroConnected: false,
      motor: { state: "off", reason: this.phase },
      mode,
      settings: {
        chaosEnabled: this.launchConfig.chaosEnabled,
        autoCamera: this.launchConfig.autoCamera,
        hudVisible: this.launchConfig.hudVisible,
        autoPauseOnModal: this.launchConfig.autoPauseOnModal,
        coasterMode: this.launchConfig.coasterMode,
        allowParkOpening: this.launchConfig.allowParkOpening,
        slowMaintenance: this.launchConfig.slowMaintenance,
        motorSpeed: this.launchConfig.motorSpeed,
        gameSpeed: this.launchConfig.gameSpeed,
      },
      stream,
      agents: [],
      players: [],
      reservations: [],
      park: null,
      rides: [],
      activeMenu: null,
      activeCoasterDraft: null,
      activeCrisis: null,
      activity: [],
    };
  }

  private sanitizePatch(patch: Partial<StreamLaunchConfig> | undefined): StreamLaunchConfig {
    const next = { ...this.launchConfig };
    if (!patch) return next;

    if (typeof patch.scenarioPath === "string" && patch.scenarioPath.trim()) {
      const resolved = path.resolve(patch.scenarioPath.trim());
      const ext = path.extname(resolved).toLowerCase();
      const allowed =
        SCENARIO_EXTENSIONS.has(ext) &&
        fs.existsSync(resolved) &&
        (resolved === path.resolve(this.config.defaultScenario) ||
          listScenarios(this.config).some((s) => s.path === resolved) ||
          isWithinDir(this.config.rct2DataPath, resolved) ||
          isWithinDir(this.config.rootDir, resolved));
      if (!allowed) {
        throw new Error(`Invalid or missing scenario file: "${patch.scenarioPath}"`);
      }
      next.scenarioPath = resolved;
    }

    for (const key of [
      "headless",
      "versus",
      "mock",
      "mockEvil",
      "chaosEnabled",
      "hudVisible",
      "autoCamera",
      "autoPauseOnModal",
      "allowParkOpening",
      "slowMaintenance",
    ] as const) {
      if (typeof patch[key] === "boolean") next[key] = patch[key];
    }

    if (typeof patch.neuroWsUrl === "string" && patch.neuroWsUrl.trim()) {
      next.neuroWsUrl = patch.neuroWsUrl.trim();
    }
    if (typeof patch.evilWsUrl === "string" && patch.evilWsUrl.trim()) {
      next.evilWsUrl = patch.evilWsUrl.trim();
    }
    if (typeof patch.thinkMs === "number" && Number.isFinite(patch.thinkMs) && patch.thinkMs >= 0) {
      next.thinkMs = Math.round(patch.thinkMs);
    }
    if (patch.coasterMode === "engineering" || patch.coasterMode === "assisted") next.coasterMode = patch.coasterMode;
    if (patch.motorSpeed !== undefined) {
      next.motorSpeed = parseMotorSpeedText(String(patch.motorSpeed), "motorSpeed");
    }
    if (isGameSpeed(patch.gameSpeed)) {
      next.gameSpeed = patch.gameSpeed;
    }
    if (patch.mockPlaybook === "balanced" || patch.mockPlaybook === "coaster_demo") {
      next.mockPlaybook = patch.mockPlaybook;
    }

    return next;
  }

  async startGame(patch?: Partial<StreamLaunchConfig>): Promise<ActionExecutionFeedback> {
    if (this.phase === "starting" || this.phase === "stopping") {
      return { ok: false, message: `Cannot start while game is ${this.phase}.` };
    }
    if (this.phase === "running" && this.runtime) {
      return { ok: false, message: "Game is already running." };
    }

    let nextConfig: StreamLaunchConfig;
    try {
      nextConfig = this.sanitizePatch(patch);
    } catch (err) {
      return { ok: false, message: errorText(err) };
    }

    this.launchConfig = nextConfig;
    this.phase = "starting";
    this.lastError = null;
    this.stopping = false;
    this.broadcast();

    try {
      const runtime = this.customCreateRuntime
        ? await this.customCreateRuntime(nextConfig)
        : await this.defaultCreateRuntime(nextConfig);

      this.runtime = runtime;
      this.unsubscribeRuntime = runtime.controller.onStateChange(() => {
        this.broadcast();
      });
      runtime.onUnexpectedExit?.((code) => {
        if (this.stopping || this.runtime !== runtime) return;
        this.log("session", `OpenRCT2 exited unexpectedly (code ${code ?? "unknown"})`);
        void this.handleUnexpectedExit(runtime, code);
      });

      this.phase = "running";
      this.startedAt = Date.now();
      this.broadcast();
      return { ok: true, message: "Game started." };
    } catch (err) {
      this.lastError = errorText(err);
      this.phase = "error";
      this.startedAt = null;
      this.unsubscribeRuntime?.();
      this.unsubscribeRuntime = null;
      this.runtime = null;
      this.broadcast();
      return { ok: false, message: this.lastError };
    }
  }

  private async handleUnexpectedExit(runtime: ManagedRuntime, code: number | null): Promise<void> {
    this.unsubscribeRuntime?.();
    this.unsubscribeRuntime = null;
    if (this.runtime === runtime) {
      this.runtime = null;
    }
    await runtime.stop().catch(() => {});
    this.startedAt = null;
    if (code !== null && code !== 0) {
      this.phase = "error";
      this.lastError = `OpenRCT2 exited with code ${code}`;
    } else {
      this.phase = "stopped";
      this.lastError = null;
    }
    this.broadcast();
    this.onUnexpectedExit?.(code);
  }

  async stopGame(): Promise<ActionExecutionFeedback> {
    if (this.phase === "starting" || this.phase === "stopping") {
      return { ok: false, message: `Cannot stop while game is ${this.phase}.` };
    }
    if (!this.runtime) {
      this.phase = "stopped";
      this.startedAt = null;
      this.lastError = null;
      this.broadcast();
      return { ok: true, message: "Game is already stopped." };
    }

    const runtime = this.runtime;
    this.phase = "stopping";
    this.stopping = true;
    this.broadcast();

    this.unsubscribeRuntime?.();
    this.unsubscribeRuntime = null;
    this.runtime = null;

    await runtime.stop().catch((err) => {
      this.log("session", `Stop warning: ${errorText(err)}`);
    });

    this.stopping = false;
    this.phase = "stopped";
    this.startedAt = null;
    this.lastError = null;
    this.broadcast();
    return { ok: true, message: "Game stopped." };
  }

  async restartGame(patch?: Partial<StreamLaunchConfig>): Promise<ActionExecutionFeedback> {
    if (this.phase === "starting" || this.phase === "stopping") {
      return { ok: false, message: `Cannot restart while game is ${this.phase}.` };
    }
    if (this.runtime || this.phase === "running") {
      const stopped = await this.stopGame();
      if (!stopped.ok) return stopped;
    }
    return this.startGame(patch);
  }

  async updateSettings(
    patch: Partial<Record<keyof SessionSettings, unknown>> & { cameraFocus?: unknown },
    agentId?: string,
  ): Promise<ConsoleStateSnapshot> {
    if (!agentId) {
      if (typeof patch.chaosEnabled === "boolean") this.launchConfig.chaosEnabled = patch.chaosEnabled;
      if (typeof patch.autoCamera === "boolean") this.launchConfig.autoCamera = patch.autoCamera;
      if (typeof patch.hudVisible === "boolean") this.launchConfig.hudVisible = patch.hudVisible;
      if (typeof patch.autoPauseOnModal === "boolean") this.launchConfig.autoPauseOnModal = patch.autoPauseOnModal;
      if (patch.coasterMode === "engineering" || patch.coasterMode === "assisted") this.launchConfig.coasterMode = patch.coasterMode;
      if (typeof patch.allowParkOpening === "boolean") this.launchConfig.allowParkOpening = patch.allowParkOpening;
      if (typeof patch.slowMaintenance === "boolean") this.launchConfig.slowMaintenance = patch.slowMaintenance;
      if (isGameSpeed(patch.gameSpeed)) this.launchConfig.gameSpeed = patch.gameSpeed;
      if (typeof patch.motorSpeed === "number" && Number.isFinite(patch.motorSpeed) && patch.motorSpeed >= 0) {
        this.launchConfig.motorSpeed = Math.min(4, patch.motorSpeed);
      }
    }

    if (this.runtime) {
      const snap = await this.runtime.controller.updateSettings(patch, agentId);
      const out: ConsoleStateSnapshot = { ...snap, stream: this.getLifecycleSnapshot() };
      this.broadcast();
      return out;
    }

    this.broadcast();
    return this.getStateSnapshot();
  }

  sendNudge(message: string, agentId?: string): { ok: boolean } {
    if (!this.runtime) return { ok: false };
    return this.runtime.controller.sendNudge(message, agentId);
  }

  async runOverride(cmd: OverrideCommand): Promise<ActionExecutionFeedback> {
    if (!this.runtime) {
      return { ok: false, message: "Game is not running." };
    }
    const res = await this.runtime.controller.runOverride(cmd);
    if (cmd.type === "set_speed" && res.ok && isGameSpeed(cmd.speed)) {
      this.launchConfig.gameSpeed = cmd.speed;
    }
    this.broadcast();
    return res;
  }

  dispose(): void {
    this.stopping = true;
    this.unsubscribeRuntime?.();
    this.unsubscribeRuntime = null;
    const rt = this.runtime;
    this.runtime = null;
    if (rt) {
      void rt.stop().catch(() => {});
    }
    this.listeners.clear();
  }

  private async defaultCreateRuntime(launchCfg: StreamLaunchConfig): Promise<ManagedRuntime> {
    const mocks: MockDirector[] = [];
    let neuroMock: MockDirector | null = null;
    let evilMock: MockDirector | null = null;

    const cleanupMocks = async (): Promise<void> => {
      await Promise.all(mocks.map((m) => m.close().catch(() => {})));
    };

    try {
      if (launchCfg.mock) {
        neuroMock = new MockDirector({
          port: 0,
          thinkMs: launchCfg.thinkMs,
          stepIntervalMs: launchCfg.headless ? 400 : 2400,
          loop: true,
          playbook: launchCfg.mockPlaybook,
          customCoaster: launchCfg.mockPlaybook === "coaster_demo",
        });
        await neuroMock.start();
        mocks.push(neuroMock);
      }

      if (launchCfg.versus && (launchCfg.mockEvil || (launchCfg.mock && !launchCfg.evilWsUrl))) {
        evilMock = new MockDirector({
          port: 0,
          thinkMs: launchCfg.thinkMs,
          stepIntervalMs: launchCfg.headless ? 500 : 2700,
          loop: true,
          playbook: launchCfg.mockPlaybook,
          customCoaster: launchCfg.mockPlaybook === "coaster_demo",
        });
        await evilMock.start();
        mocks.push(evilMock);
      }

      const neuroWsUrl = neuroMock?.getWsUrl() ?? launchCfg.neuroWsUrl;
      const evilWsUrl = evilMock?.getWsUrl() ?? launchCfg.evilWsUrl;

      const baseSettings: SessionSettings = {
        chaosEnabled: launchCfg.chaosEnabled,
        hudVisible: launchCfg.hudVisible,
        autoCamera: launchCfg.autoCamera,
        autoPauseOnModal: launchCfg.autoPauseOnModal,
        coasterMode: launchCfg.coasterMode,
        allowParkOpening: launchCfg.allowParkOpening,
        slowMaintenance: launchCfg.slowMaintenance,
        motorSpeed: launchCfg.motorSpeed,
        gameSpeed: launchCfg.gameSpeed,
      };

      const launchOpts = {
        scenarioPath: launchCfg.scenarioPath,
        ...(this.ipcPort ? { ipcPort: this.ipcPort } : {}),
      };

      if (launchCfg.versus) {
        const session = createMultiAgentSession({
          config: this.config,
          headless: launchCfg.headless,
          attachOnly: this.attachOnly,
          launch: launchOpts,
          settings: baseSettings,
          agents: [
            { id: "neuro", name: "Neuro", accent: "#ff5ca8", neuroWsUrl },
            { id: "evil", name: "Evil", accent: "#a855f7", neuroWsUrl: evilWsUrl },
          ],
          onLog: (scope, agentId, message) => this.log(`${agentId}:${scope}`, message),
        });

        try {
          const ping = await session.connect();
          this.log("session", `Connected to OpenRCT2 (api=${ping.apiVersion}, hasUi=${ping.hasUi}, park="${ping.parkName}")`);
          await session.startDirector({ waitForNeuro: mocks.length > 0 });
          if (launchCfg.gameSpeed !== 1 && session.agents[0]) {
            await session.agents[0].director.runOperatorAction("Game speed", (eng) =>
              eng.setGameSpeed(launchCfg.gameSpeed),
            );
          }
        } catch (err) {
          await session.close().catch(() => {});
          throw err;
        }

        return {
          controller: session.controller,
          stop: async () => {
            await session.close().catch(() => {});
            await cleanupMocks();
          },
          onUnexpectedExit: (cb) => {
            if (!this.attachOnly) {
              session.launcher.onExit(cb);
            }
          },
        };
      }

      const session = createSession({
        config: this.config,
        headless: launchCfg.headless,
        neuroWsUrl,
        attachOnly: this.attachOnly,
        launch: launchOpts,
        agent: { id: this.agentId, name: this.agentName },
        settings: baseSettings,
        onLog: (scope, message) => this.log(scope, message),
        onShutdownRequested: () => {
          this.log("session", "Neuro requested a graceful shutdown.");
          this.onShutdownRequested?.();
        },
      });

      try {
        const ping = await session.connect();
        this.log("session", `Connected to OpenRCT2 (api=${ping.apiVersion}, hasUi=${ping.hasUi}, park="${ping.parkName}")`);
        await session.startDirector({ waitForNeuro: mocks.length > 0 });
        if (launchCfg.gameSpeed !== 1) {
          await session.director.runOperatorAction("Game speed", (eng) => eng.setGameSpeed(launchCfg.gameSpeed));
        }
      } catch (err) {
        await session.close().catch(() => {});
        throw err;
      }

      return {
        controller: session.controller,
        stop: async () => {
          await session.close().catch(() => {});
          await cleanupMocks();
        },
        onUnexpectedExit: (cb) => {
          if (!this.attachOnly) {
            session.launcher.onExit(cb);
          }
        },
      };
    } catch (err) {
      await cleanupMocks();
      throw err;
    }
  }
}
