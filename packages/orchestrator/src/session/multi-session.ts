import path from "node:path";
import {
  PROTOCOL_VERSION,
  type CameraFocusParams,
  type EngineActionCall,
  type ExecuteBatchResult,
  type PingResult,
  type TileXY,
} from "@neuro-coaster/protocol";
import { IpcClient } from "../bridge/ipc-client.ts";
import { OpenRct2Launcher, type LaunchOptions } from "../bridge/launcher.ts";
import type { AppConfig } from "../config.ts";
import {
  SessionController,
  type ReservationConsoleSummary,
} from "../console/controller.ts";
import { CameraDirector } from "../director/camera-director.ts";
import { LiveDirectorEngine } from "../director/live-engine.ts";
import { ParkDirector, type ParkDirectorOptions } from "../director/park-director.ts";
import { formatDollars } from "../director/presenter.ts";
import { PresenceDirector } from "../director/presence-director.ts";
import { errorText } from "../errors.ts";
import { MotorEngine } from "../motor/engine.ts";
import { MotorStage } from "../motor/motor-stage.ts";
import { NeuroClient } from "../neuro/client.ts";
import { SettingsStore, type SessionSettings } from "../settings.ts";
import type { BuildStep } from "../solver/build-plan.ts";
import {
  HeadlessStage,
  type BuildStepContext,
  type FocusSource,
  type HoldKind,
  type RideInspectPage,
  type Stage,
  type StagedBuild,
} from "../stage/stage.ts";
import { WorldModel } from "../world/world-model.ts";
import type { DirectorWorldView } from "../world/world-view.ts";

export interface AgentSpec {
  id: string;
  name: string;
  accent?: string;
  neuroWsUrl: string;
  settings?: Partial<Pick<SessionSettings, "chaosEnabled" | "autoPauseOnModal">>;
}

export interface MultiAgentSessionOptions {
  config: AppConfig;
  headless: boolean;
  agents: AgentSpec[];
  attachOnly?: boolean;
  settings?: Partial<SessionSettings>;
  launch?: Omit<LaunchOptions, "headless">;
  ipcRequestTimeoutMs?: number;
  director?: Pick<ParkDirectorOptions, "crisisTimeoutMs" | "crisisCooldownMs" | "maxPendingActions">;
  refreshIntervalMs?: number;
  onLog?: (scope: "neuro" | "director" | "session", agentId: string, message: string) => void;
}

export interface ManagedAgentHandle {
  readonly id: string;
  readonly name: string;
  readonly accent: string;
  readonly ipc: IpcClient;
  readonly world: WorldModel;
  readonly stage: Stage;
  readonly engine: LiveDirectorEngine;
  readonly neuro: NeuroClient;
  readonly settings: SettingsStore;
  readonly director: ParkDirector;
}

export interface MultiAgentSession {
  readonly config: AppConfig;
  readonly launcher: OpenRct2Launcher;
  readonly motor: MotorEngine;
  readonly sharedStage: Stage;
  readonly settings: SettingsStore;
  readonly agents: ManagedAgentHandle[];
  readonly controller: SessionController;
  readonly camera: CameraDirector;
  readonly presence: PresenceDirector;
  connect(): Promise<PingResult>;
  startDirector(opts?: { waitForNeuro?: boolean }): Promise<void>;
  getCameraFocus(): string;
  setCameraFocus(focus: string): void;
  close(): Promise<void>;
}

export interface SpotlightLease {
  getFocus(): string;
  getHolder(): string | null;
  acquire(agentId: string): () => void;
}

/**
 * Arbitrates access to the one shared GUI viewport / cursor / highlight surface
 * among multiple concurrent agents. Only the spotlighted agent drives the shared
 * cursor & viewport; non-spotlighted agents batch directly (`instant = true`).
 */
export class ScopedStage implements Stage {
  private readonly agentId: string;
  private readonly sharedStage: Stage;
  private readonly ipc: IpcClient;
  private readonly lease: SpotlightLease;
  private readonly holds = new Map<symbol, { kind: HoldKind; releaseShared?: () => void; releaseLease?: () => void }>();

  constructor(opts: {
    agentId: string;
    sharedStage: Stage;
    ipc: IpcClient;
    lease: SpotlightLease;
  }) {
    this.agentId = opts.agentId;
    this.sharedStage = opts.sharedStage;
    this.ipc = opts.ipc;
    this.lease = opts.lease;
  }

  private hasSpotlight(): boolean {
    if (this.sharedStage.instant) return false;
    const focus = this.lease.getFocus();
    if (focus === this.agentId) return true;
    if (focus !== "auto") return false;
    const holder = this.lease.getHolder();
    return holder === null || holder === this.agentId;
  }

  get instant(): boolean {
    return !this.hasSpotlight();
  }

  async focus(target: CameraFocusParams, source?: FocusSource): Promise<void> {
    if (!this.hasSpotlight()) return;
    await this.sharedStage.focus(target, source);
  }

  async setHighlight(tiles: TileXY[]): Promise<void> {
    if (!this.hasSpotlight()) return;
    await this.sharedStage.setHighlight(tiles);
  }

  async presentBuildStep(step: BuildStep, ctx: BuildStepContext): Promise<void> {
    if (!this.hasSpotlight()) return;
    await this.sharedStage.presentBuildStep(step, ctx);
  }

  async beginBuild(plan: Parameters<NonNullable<Stage["beginBuild"]>>[0], signal?: AbortSignal): Promise<StagedBuild | null> {
    if (!this.hasSpotlight() || !this.sharedStage.beginBuild) return null;
    return this.sharedStage.beginBuild(plan, signal);
  }

  performActions(calls: EngineActionCall[], stopOnError: boolean, signal?: AbortSignal, progress?: (detail: string) => void): Promise<ExecuteBatchResult> {
    if (this.hasSpotlight() && this.sharedStage.performActions) {
      return this.sharedStage.performActions(calls, stopOnError, signal, progress);
    }
    return this.ipc.executeBatch(calls, stopOnError);
  }

  performAreaSteps(
    steps: readonly BuildStep[],
    stopOnError: boolean,
    signal?: AbortSignal,
    checkpoint?: (index: number) => void,
  ): Promise<ExecuteBatchResult> {
    if (this.hasSpotlight() && this.sharedStage.performAreaSteps) {
      return this.sharedStage.performAreaSteps(steps, stopOnError, signal, checkpoint);
    }
    return this.ipc.executeBatch(
      steps.map((s) => s.call),
      stopOnError,
    );
  }

  async settle(): Promise<void> {
    if (!this.hasSpotlight()) return;
    await this.sharedStage.settle?.();
  }

  async inspectRide(rideId: number, page?: RideInspectPage, holdMs?: number, signal?: AbortSignal): Promise<void> {
    if (!this.hasSpotlight()) return;
    await this.sharedStage.inspectRide?.(rideId, page, holdMs, signal);
  }

  hold(reason: string, kind: HoldKind = "scripted"): () => void {
    const token = Symbol(reason);
    let releaseLease: (() => void) | undefined;
    let releaseShared: (() => void) | undefined;

    if (kind === "scripted" && this.hasSpotlight()) {
      releaseLease = this.lease.acquire(this.agentId);
      releaseShared = this.sharedStage.hold(`${this.agentId}:${reason}`, kind);
    }
    this.holds.set(token, { kind, releaseShared, releaseLease });
    return () => {
      const entry = this.holds.get(token);
      if (!entry) return;
      this.holds.delete(token);
      entry.releaseShared?.();
      entry.releaseLease?.();
    };
  }

  canAutoPan(): boolean {
    return this.sharedStage.canAutoPan();
  }

  canIdle(): boolean {
    return this.sharedStage.canIdle();
  }
}

const AGENT_ACCENTS = ["#ff5ca8", "#a855f7", "#38bdf8", "#f59e0b"];

export function createMultiAgentSession(options: MultiAgentSessionOptions): MultiAgentSession {
  if (options.agents.length === 0) {
    throw new Error("createMultiAgentSession requires at least one agent.");
  }

  const { config, headless } = options;
  const attachOnly = options.attachOnly ?? false;
  const log = options.onLog ?? (() => {});
  const ipcPort = options.launch?.ipcPort ?? config.ipcPort;

  const settings = new SettingsStore(options.settings);
  const launcher = new OpenRct2Launcher(config);
  const primaryIpc = new IpcClient({
    host: config.ipcHost,
    port: ipcPort,
    ...(options.ipcRequestTimeoutMs ? { requestTimeoutMs: options.ipcRequestTimeoutMs } : {}),
  });
  const motor = new MotorEngine({ client: primaryIpc, getSpeed: () => settings.get().motorSpeed });
  const sharedStage: Stage = headless
    ? new HeadlessStage()
    : new MotorStage(primaryIpc, motor, {
        getParkBounds: () => agents[0]?.world.peekGrid()?.getOwnedBounds() ?? null,
        onNote: (m) => log("session", "shared", m),
      });

  let cameraFocus = "auto";
  let spotlightHolder: string | null = null;
  let spotlightDepth = 0;
  let notifyLeaseChange = (): void => {};

  const lease: SpotlightLease = {
    getFocus: () => cameraFocus,
    getHolder: () => spotlightHolder,
    acquire: (agentId: string) => {
      const prevHolder = spotlightHolder;
      if (spotlightHolder === null || cameraFocus === agentId) {
        spotlightHolder = agentId;
        spotlightDepth = spotlightHolder === prevHolder ? spotlightDepth + 1 : 1;
      } else if (spotlightHolder === agentId) {
        spotlightDepth++;
      } else {
        return () => {};
      }
      if (spotlightHolder !== prevHolder) {
        notifyLeaseChange();
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        if (spotlightHolder === agentId) {
          spotlightDepth = Math.max(0, spotlightDepth - 1);
          if (spotlightDepth === 0) {
            spotlightHolder = null;
            notifyLeaseChange();
          }
        }
      };
    },
  };

  let closed = false;
  let refreshTimer: NodeJS.Timeout | null = null;
  const subscriptions: Array<() => void> = [];
  let cachedReservations: ReservationConsoleSummary[] = [];
  let cachedPlayers: Array<{ id: number; name: string }> = [];

  const savedTracksDir = path.join(options.launch?.userDataPath ?? config.userDataPath, "track");
  const tracksDir = path.join(config.rct2DataPath, "Tracks");

  const agents: ManagedAgentHandle[] = options.agents.map((spec, idx) => {
    const ipc =
      idx === 0
        ? primaryIpc
        : new IpcClient({
            host: config.ipcHost,
            port: ipcPort,
            ...(options.ipcRequestTimeoutMs ? { requestTimeoutMs: options.ipcRequestTimeoutMs } : {}),
          });
    const world = new WorldModel(ipc);
    const agentSettings = new SettingsStore({
      ...options.settings,
      ...spec.settings,
    });
    const stage = new ScopedStage({
      agentId: spec.id,
      sharedStage,
      ipc,
      lease,
    });
    const engine = new LiveDirectorEngine({
      client: ipc,
      world,
      stage,
      tracksDir,
      savedTracksDir,
      agentId: spec.id,
      agentName: spec.name,
    });
    const neuro = new NeuroClient({
      wsUrl: spec.neuroWsUrl,
      onLog: (m) => log("neuro", spec.id, m),
    });
    const director = new ParkDirector(neuro, engine, {
      ...options.director,
      settings: agentSettings,
      agentId: spec.id,
      agentName: spec.name,
      // Single shared in-window HUD is maintained by this multi-session coordinator.
      hudEnabled: false,
      onLog: (m) => log("director", spec.id, m),
    });

    return {
      id: spec.id,
      name: spec.name,
      accent: spec.accent ?? AGENT_ACCENTS[idx % AGENT_ACCENTS.length]!,
      ipc,
      world,
      stage,
      engine,
      neuro,
      settings: agentSettings,
      director,
    };
  });

  const controller = new SessionController({
    director: agents[0]!.director,
    settings,
    neuro: agents[0]!.neuro,
    agents: agents.map((a) => ({
      id: a.id,
      name: a.name,
      accent: a.accent,
      director: a.director,
      settings: a.settings,
      neuro: a.neuro,
    })),
    cameraFocus: {
      get: () => cameraFocus,
      getActiveHolder: () => spotlightHolder,
      set: (target: string) => {
        if (target === "auto" || agents.some((a) => a.id === target)) {
          cameraFocus = target;
          if (target !== "auto" && spotlightHolder !== null && spotlightHolder !== target) {
            spotlightHolder = null;
            spotlightDepth = 0;
          }
          notifyLeaseChange();
        }
      },
    },
    getReservations: () => cachedReservations,
    getPlayers: () => cachedPlayers,
    getMotorStatus: () => {
      if (!motor.available) return { state: "off", reason: motor.unavailableReason ?? "unknown" };
      const detail = { version: motor.version, management: motor.canOperate };
      if (motor.speed === 0) return { state: "instant", ...detail };
      return { state: motor.busy ? "working" : "ready", ...detail };
    },
  });

  const getCameraWorld = (): DirectorWorldView | null => {
    const base = agents[0]?.director.getWorldView() ?? null;
    if (!base) return null;
    if (cameraFocus === "auto") return base;
    const focused = agents.find((a) => a.id === cameraFocus);
    if (!focused) return base;
    const owned = focused.director.getOwnedRideIds();
    const filteredRides = base.rides.filter(
      (r) => (r.owner?.kind === "agent" && r.owner.id === focused.id) || owned.has(r.id),
    );
    return filteredRides.length > 0 ? { ...base, rides: filteredRides } : base;
  };

  const camera = new CameraDirector({
    stage: sharedStage,
    getWorld: getCameraWorld,
    enabled: () => !headless && settings.get().autoCamera,
    onPan: () => controller.broadcastState(),
  });

  const presence = new PresenceDirector({
    stage: sharedStage,
    motor,
    getWorld: getCameraWorld,
    enabled: () => !headless,
  });

  const syncSharedHud = async (): Promise<void> => {
    const world = agents[0]?.director.getWorldView();
    if (!world || closed) return;
    const snap = controller.getStateSnapshot();
    const spotlightLabel =
      snap.spotlightAgentId
        ? (snap.agents.find((a) => a.id === snap.spotlightAgentId)?.name ?? snap.spotlightAgentId)
        : "Auto";
    const scoreboardLines = snap.agents.map(
      (a) => `${a.hasSpotlight ? "* " : ""}${a.name} [${a.mode}] ${a.ridesOwned}R ${a.totalProfitFormatted}`,
    );
    const activityLines = snap.activity
      .slice(0, 4)
      .map((e) => `${e.agentName ? `[${e.agentName}] ` : ""}${e.summary}`);
    try {
      await primaryIpc.updateHud({
        mode: agents.find((a) => a.director.getMode() !== "PARK_DIRECTOR")?.director.getMode() ?? "PARK_DIRECTOR",
        status: `${snap.agents.map((a) => `${a.name}:${a.ridesOwned}R`).join(" vs ")} | Spotlight: ${spotlightLabel}`,
        kpiLine: `${world.snapshot.parkName} | ${formatDollars(world.snapshot.cash)} | G:${world.snapshot.guests} | R:${world.snapshot.rating}`,
        lines: [...scoreboardLines, "---", ...activityLines],
        visible: settings.get().hudVisible,
      });
    } catch {
      // HUD sync is best-effort.
    }
  };

  notifyLeaseChange = () => {
    if (closed) return;
    controller.broadcastState();
    void syncSharedHud();
  };

  const findEventOwnerAgent = (rideId: number | undefined): ManagedAgentHandle => {
    if (rideId !== undefined) {
      const world = agents[0]?.director.getWorldView();
      const ride = world?.rides.find((r) => r.id === rideId);
      if (ride?.owner?.kind === "agent") {
        const byPluginOwner = agents.find((a) => a.id === ride.owner!.id);
        if (byPluginOwner) return byPluginOwner;
      }
      const byTracked = agents.find((a) => a.director.getOwnedRideIds().has(rideId));
      if (byTracked) return byTracked;
    }
    return agents[0]!;
  };

  const refreshAll = async (): Promise<void> => {
    await Promise.all(agents.map((a) => a.director.refreshWorldSafe()));
    const res = await primaryIpc.listReservations(false).catch(() => ({ reservations: [] }));
    const now = Date.now();
    cachedReservations = res.reservations.map((r) => ({
      reservationId: r.reservationId,
      agentId: r.agentId,
      agentName: r.agentName,
      tileCount: r.tiles.length,
      ...(r.label ? { label: r.label } : {}),
      expiresInSec: Math.max(0, Math.round((r.expiresAt - now) / 1000)),
    }));
    await syncSharedHud();
    controller.broadcastState();
  };

  return {
    config,
    launcher,
    motor,
    sharedStage,
    settings,
    agents,
    controller,
    camera,
    presence,

    getCameraFocus(): string {
      return cameraFocus;
    },

    setCameraFocus(focus: string): void {
      if (focus === "auto" || agents.some((a) => a.id === focus)) {
        cameraFocus = focus;
        controller.broadcastState();
      }
    },

    async connect(): Promise<PingResult> {
      if (!attachOnly) {
        launcher.start({ ...options.launch, headless });
      }
      let primaryPing: PingResult | null = null;
      for (let i = 0; i < agents.length; i++) {
        const agent = agents[i]!;
        await agent.ipc.connect();
        const ping = await agent.ipc.ping();
        if (ping.protocolVersion !== PROTOCOL_VERSION) {
          throw new Error(
            `Plugin speaks IPC protocol v${ping.protocolVersion}, orchestrator expects v${PROTOCOL_VERSION}. Run "npm run build:plugin".`,
          );
        }
        await agent.ipc.registerAgent({ agentId: agent.id, agentName: agent.name });
        agent.world.attach();
        if (i === 0) {
          primaryPing = ping;
          cachedPlayers = ping.players ?? [];
        }
      }
      if (!headless) {
        const capabilities = await motor.init();
        log(
          "session",
          "shared",
          capabilities.available
            ? `Motor available (neuroMotor v${capabilities.version})`
            : `No motor (${capabilities.reason ?? "unknown"}); using plain viewport stage`,
        );
      }
      return primaryPing!;
    },

    async startDirector(opts = {}): Promise<void> {
      subscriptions.push(
        settings.subscribe((next, changed) => {
          if (changed.has("gameSpeed") && agents[0]) {
            void agents[0].director.runOperatorAction("Game speed", (eng) => eng.setGameSpeed(next.gameSpeed));
          }
          if (changed.has("hudVisible")) {
            void syncSharedHud();
          }
        }),
      );

      for (let i = 0; i < agents.length; i++) {
        const agent = agents[i]!;
        subscriptions.push(
          agent.ipc.onEvent((evt) => {
            if (evt.event === "ride_breakdown" || evt.event === "vehicle_crash") {
              if (i !== 0) return; // Route shared crises once from the primary socket to avoid duplicates.
              const owner = findEventOwnerAgent(evt.payload.rideId);
              void owner.director
                .handlePluginEvent(evt)
                .catch((err) => log("session", owner.id, `Event ${evt.event} failed: ${errorText(err)}`));
              return;
            }
            if (evt.event === "day_changed" || evt.event === "map_dirty") {
              void agent.director
                .handlePluginEvent(evt)
                .catch((err) => log("session", agent.id, `Event ${evt.event} failed: ${errorText(err)}`));
            }
          }),
        );
      }

      await sharedStage.dismissStartupWindows?.();
      await Promise.all(agents.map((agent) => agent.director.start(opts)));
      camera.start();
      if (!headless) presence.start();
      await syncSharedHud();

      refreshTimer = setInterval(() => {
        void refreshAll().catch((err) => log("session", "shared", `Refresh failed: ${errorText(err)}`));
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
      for (const agent of agents) {
        agent.director.stop();
        agent.neuro.close();
        agent.world.dispose();
        agent.ipc.close();
      }
      motor.dispose();
      controller.dispose();
      if (!attachOnly) {
        await launcher.stop();
      }
    },
  };
}
