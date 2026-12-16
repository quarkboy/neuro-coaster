import { presentDraft } from "../coaster/guidance.ts";
import { isGameSpeed, type GameSpeed } from "@neuro-coaster/protocol";
import type { CoasterBuilderView } from "../coaster/session.ts";
import type { ActionExecutionFeedback, PlacementMenu } from "../director/engine.ts";
import type { ActivityEntry, ParkDirector } from "../director/park-director.ts";
import { formatDate, formatDollars } from "../director/presenter.ts";
import type { DirectorWorldView } from "../world/world-view.ts";
import type { MockPlaybook } from "../director/mock.ts";
import type { NeuroClient } from "../neuro/client.ts";
import { parseMotorSpeed, type SessionSettings, type SettingsStore } from "../settings.ts";

/** What the on-screen cursor is doing, for the console's indicator. */
export interface MotorStatus {
  /**
   * `off`: this game has no cursor (see `reason`). `instant`: it has, but the speed is 0, so
   * everything is applied at once. `working`: a build or a window is being operated.
   * `ready`: waiting, possibly drifting.
   */
  state: "off" | "instant" | "working" | "ready";
  /** Why it is off: `headless`, `unpatched`, or an unsupported version. */
  reason?: string;
  /** `neuroMotor` API version of the running game. */
  version?: number;
  /** False on an older patched build that can build through windows but not manage through them. */
  management?: boolean;
}

export interface AgentActiveMenuSnapshot {
  menuId: number;
  itemName: string;
  proposals: Array<{ choice: number; summary: string }>;
}

export type AgentCoasterDraftSnapshot = Pick<
  CoasterBuilderView,
  | "stepId"
  | "rideId"
  | "rideName"
  | "rideTypeName"
  | "sectionCount"
  | "isClosed"
  | "headHeightFt"
  | "fixes"
  | "options"
> & { diagnostics: ReturnType<typeof presentDraft>["diagnostics"] } & Partial<Pick<CoasterBuilderView, "headSpeedMph" | "sim">>;

export interface AgentCrisisSnapshot {
  eventId: number;
  summary: string;
  options: Array<{ choice: number; label: string }>;
}

export interface AgentConsoleState {
  actionTimings: ReturnType<ParkDirector["getActionTimings"]>;
  tokenUsage: ReturnType<ParkDirector["getTokenUsage"]>;
  id: string;
  name: string;
  accent: string;
  connected: boolean;
  mode: string;
  chaosEnabled: boolean;
  autoPauseOnModal: boolean;
  hasSpotlight: boolean;
  ridesOwned: number;
  totalCustomers: number;
  totalProfitTenths: number;
  totalProfitFormatted: string;
  activeMenu: AgentActiveMenuSnapshot | null;
  activeRideDraft?: import("../director/live/ride-draft.ts").RideDraftView | null;
  activeCoasterDraft: AgentCoasterDraftSnapshot | null;
  activeCrisis: AgentCrisisSnapshot | null;
}

export interface ReservationConsoleSummary {
  reservationId: string;
  agentId: string;
  agentName: string;
  tileCount: number;
  label?: string;
  expiresInSec: number;
}

export type StreamPhase = "stopped" | "starting" | "running" | "stopping" | "error";

export interface StreamLaunchConfig {
  scenarioPath: string;
  headless: boolean;
  versus: boolean;
  mock: boolean;
  mockPlaybook: MockPlaybook;
  mockEvil: boolean;
  neuroWsUrl: string;
  evilWsUrl: string;
  thinkMs: number;
  chaosEnabled: boolean;
  hudVisible: boolean;
  autoCamera: boolean;
  autoPauseOnModal: boolean;
  slowMaintenance: boolean;
  allowParkOpening: boolean;
  coasterMode: SessionSettings["coasterMode"];
  motorSpeed: number;
  gameSpeed: GameSpeed;
}

export interface StreamScenarioOption {
  name: string;
  path: string;
}

export interface StreamLifecycleSnapshot {
  phase: StreamPhase;
  canControlLifecycle: boolean;
  startedAt: number | null;
  lastError: string | null;
  config: StreamLaunchConfig;
  scenarios: StreamScenarioOption[];
}

export interface ConsoleStateSnapshot {
  multiAgent: boolean;
  cameraFocus: string;
  spotlightAgentId: string | null;
  neuroConnected: boolean;
  motor: MotorStatus;
  mode: string;
  settings: SessionSettings;
  stream?: StreamLifecycleSnapshot;
  agents: AgentConsoleState[];
  players: Array<{ id: number; name: string }>;
  reservations: ReservationConsoleSummary[];
  park: {
    name: string;
    open: boolean;
    date: string;
    cashFormatted: string;
    loanFormatted: string;
    guests: number;
    rating: number;
    weather: string;
    paused: boolean;
    gameSpeed: number;
    scenarioStatus: string;
  } | null;
  rides: Array<{
    id: number;
    name: string;
    classification: string;
    status: string;
    customers: number;
    profitFormatted: string;
    owner?: string;
    ownerId?: string;
  }>;
  activeMenu: AgentActiveMenuSnapshot | null;
  activeRideDraft?: import("../director/live/ride-draft.ts").RideDraftView | null;
  activeCoasterDraft: AgentCoasterDraftSnapshot | null;
  activeCrisis: AgentCrisisSnapshot | null;
  activity: ActivityEntry[];
}

export type OverrideCommand =
  | { type: "cancel_build"; agentId?: string }
  | { type: "scrap_ride"; agentId?: string }
  | { type: "scrap_coaster"; agentId?: string }
  | { type: "choose_site"; choice: number; agentId?: string }
  | { type: "focus_ride"; rideId: number; agentId?: string }
  | { type: "toggle_ride_status"; rideId: number; status: "open" | "close"; agentId?: string }
  | { type: "hire_handyman"; agentId?: string }
  | { type: "hire_mechanic"; agentId?: string }
  | { type: "open_park"; agentId?: string }
  | { type: "toggle_pause"; agentId?: string }
  | { type: "set_paused"; paused: boolean; agentId?: string }
  | { type: "set_speed"; speed: GameSpeed; agentId?: string }
  | { type: "focus_agent"; agentId: string }
  | { type: "cycle_spotlight" };

export interface ConsoleBackend {
  getStateSnapshot(): ConsoleStateSnapshot;
  onStateChange(listener: (state: ConsoleStateSnapshot) => void): () => void;
  updateSettings(
    patch: Partial<Record<keyof SessionSettings, unknown>> & { cameraFocus?: unknown },
    agentId?: string,
  ): Promise<ConsoleStateSnapshot>;
  sendNudge(message: string, agentId?: string): { ok: boolean };
  runOverride(cmd: OverrideCommand): Promise<ActionExecutionFeedback>;
  startGame?(patch?: Partial<StreamLaunchConfig>): Promise<ActionExecutionFeedback>;
  stopGame?(): Promise<ActionExecutionFeedback>;
  restartGame?(patch?: Partial<StreamLaunchConfig>): Promise<ActionExecutionFeedback>;
  dispose?(): void;
}

export interface ManagedAgent {
  id: string;
  name: string;
  accent?: string;
  director: ParkDirector;
  settings: SettingsStore;
  neuro: NeuroClient;
}

export interface SessionControllerOptions {
  director: ParkDirector;
  settings: SettingsStore;
  neuro: NeuroClient;
  /** Optional list of agents when running multi-agent ("Neuro vs. Evil"). */
  agents?: ManagedAgent[];
  /** Shared camera focus controller for multi-agent spotlight switching. */
  cameraFocus?: {
    get(): string;
    set(target: string): void;
    getActiveHolder?(): string | null;
  };
  /** Live soft-reservation readout for the console. */
  getReservations?: () => ReservationConsoleSummary[];
  /** Connected OpenRCT2 multiplayer players from plugin ping/network. */
  getPlayers?: () => Array<{ id: number; name: string }>;
  /** Left out by sessions with no motor at all (tests); the console then shows it as off. */
  getMotorStatus?: () => MotorStatus;
}

const DEFAULT_ACCENTS = ["#ff5ca8", "#a855f7", "#38bdf8", "#f59e0b"];

/** How often the motor is looked at for a change of state worth pushing to the console. */
const MOTOR_WATCH_MS = 300;

function toDraftSnapshot(raw: CoasterBuilderView | null, mode: SessionSettings["coasterMode"]): AgentCoasterDraftSnapshot | null {
  if (!raw) return null;
  const coasterDraft = presentDraft(raw, mode);
  return {
    stepId: coasterDraft.stepId,
    rideId: coasterDraft.rideId,
    rideName: coasterDraft.rideName,
    rideTypeName: coasterDraft.rideTypeName,
    sectionCount: coasterDraft.sectionCount,
    isClosed: coasterDraft.isClosed,
    ...("sim" in coasterDraft ? { sim: coasterDraft.sim, headSpeedMph: coasterDraft.headSpeedMph } : {}),
    headHeightFt: coasterDraft.headHeightFt,
    diagnostics: coasterDraft.diagnostics,
    fixes: coasterDraft.fixes,
    options: coasterDraft.options,
  };
}

function toMenuSnapshot(menu: PlacementMenu | null): AgentActiveMenuSnapshot | null {
  if (!menu) return null;
  return {
    menuId: menu.menuId,
    itemName: menu.itemName,
    proposals: menu.proposals.map((p) => ({ choice: p.choice, summary: p.summary })),
  };
}

/**
 * The operator's view of a session, behind the web console: a state snapshot
 * to render, settings to change, and overrides to run. Overrides go through
 * the director so they take their turn with Neuro's actions.
 */
export class SessionController implements ConsoleBackend {
  private readonly director: ParkDirector;
  private readonly settings: SettingsStore;
  private readonly agents: Array<Required<ManagedAgent>>;
  private readonly cameraFocusControl: {
    get(): string;
    set(target: string): void;
    getActiveHolder?: () => string | null;
  };
  private readonly getReservations: () => ReservationConsoleSummary[];
  private readonly getPlayers: () => Array<{ id: number; name: string }>;
  private listeners = new Set<(state: ConsoleStateSnapshot) => void>();
  private subscriptions: Array<() => void>;
  private readonly getMotorStatus: () => MotorStatus;
  private motorWatch: NodeJS.Timeout | null = null;
  private lastMotorState = "";

  constructor(options: SessionControllerOptions) {
    this.director = options.director;
    this.settings = options.settings;
    const rawAgents: ManagedAgent[] =
      options.agents && options.agents.length > 0
        ? options.agents
        : [
            {
              id: options.director.getAgentId(),
              name: options.director.getAgentName(),
              director: options.director,
              settings: options.settings,
              neuro: options.neuro,
            },
          ];
    this.agents = rawAgents.map((a, idx) => ({
      ...a,
      accent: a.accent ?? DEFAULT_ACCENTS[idx % DEFAULT_ACCENTS.length]!,
    }));
    let fallbackFocus = "auto";
    this.cameraFocusControl = options.cameraFocus ?? {
      get: () => fallbackFocus,
      set: (target: string) => {
        fallbackFocus = target;
      },
    };
    this.getReservations = options.getReservations ?? (() => []);
    this.getPlayers = options.getPlayers ?? (() => []);
    this.getMotorStatus = options.getMotorStatus ?? (() => ({ state: "off", reason: "headless" }));
    this.subscriptions = this.agents.map((a) => a.director.onActivity(() => this.broadcastState()));
  }

  dispose(): void {
    this.watchMotor(false);
    for (const unsubscribe of this.subscriptions.splice(0)) {
      unsubscribe();
    }
    this.listeners.clear();
  }

  onStateChange(listener: (state: ConsoleStateSnapshot) => void): () => void {
    this.listeners.add(listener);
    this.watchMotor(true);
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) this.watchMotor(false);
    };
  }

  /** The motor starts and stops work many times between two state refreshes; push those changes as they happen. */
  private watchMotor(on: boolean): void {
    if (!on) {
      if (this.motorWatch) clearInterval(this.motorWatch);
      this.motorWatch = null;
      return;
    }
    if (this.motorWatch) return;
    this.lastMotorState = this.getMotorStatus().state;
    this.motorWatch = setInterval(() => {
      const state = this.getMotorStatus().state;
      if (state === this.lastMotorState) return;
      this.lastMotorState = state;
      this.broadcastState();
    }, MOTOR_WATCH_MS);
    this.motorWatch.unref();
  }

  broadcastState(): void {
    if (this.listeners.size === 0) return;
    const snap = this.getStateSnapshot();
    for (const l of this.listeners) {
      l(snap);
    }
  }

  private resolveAgent(agentId?: string): Required<ManagedAgent> | undefined {
    if (!agentId) return undefined;
    return this.agents.find((a) => a.id === agentId);
  }

  private resolvePrimaryAgent(): Required<ManagedAgent> {
    const focus = this.cameraFocusControl.get();
    if (focus && focus !== "auto") {
      const focused = this.resolveAgent(focus);
      if (focused) return focused;
    }
    return this.agents[0]!;
  }

  getStateSnapshot(): ConsoleStateSnapshot {
    const primary = this.resolvePrimaryAgent();
    const world: DirectorWorldView | null =
      primary.director.getWorldView() ??
      this.agents.map((a) => a.director.getWorldView()).find((w): w is DirectorWorldView => w !== null) ??
      null;
    const settings = this.settings.get();
    // The game is the authority on its speed (it can be changed from the GUI too).
    const liveSpeed = world?.snapshot.gameSpeed;
    const gameSpeed: GameSpeed = isGameSpeed(liveSpeed) ? liveSpeed : settings.gameSpeed;

    const rideRows = (world?.rides ?? []).map((r) => {
      const ownerAgent =
        (r.owner?.kind === "agent" ? this.resolveAgent(r.owner.id) : undefined) ??
        this.agents.find((a) => a.director.getOwnedRideIds().has(r.id));
      const ownerId = ownerAgent?.id ?? r.owner?.id;
      const owner = ownerAgent?.name ?? r.owner?.name;
      return {
        id: r.id,
        name: r.name,
        classification: r.classification,
        status: r.status,
        customers: r.totalCustomers,
        profitTenths: r.totalProfit,
        profitFormatted: formatDollars(r.totalProfit),
        ...(owner ? { owner } : {}),
        ...(ownerId ? { ownerId } : {}),
      };
    });

    const focus = this.cameraFocusControl.get();
    const activeHolder = focus !== "auto" ? focus : (this.cameraFocusControl.getActiveHolder?.() ?? null);
    const singleAgent = this.agents.length === 1;

    const agentStates: AgentConsoleState[] = this.agents.map((agent) => {
      const agentSettings = agent.settings.get();
      const menu = toMenuSnapshot(agent.director.getActiveMenu());
      const draft = toDraftSnapshot(agent.director.getActiveCoasterDraft(), agent.settings.get().coasterMode);
      const crisis = agent.director.getActiveCrisis();
      const ownedRides = rideRows.filter((r) => r.ownerId === agent.id);
      const totalCustomers = ownedRides.reduce((sum, r) => sum + r.customers, 0);
      const totalProfitTenths = ownedRides.reduce((sum, r) => sum + r.profitTenths, 0);
      return {
        id: agent.id,
        name: agent.name,
        accent: agent.accent,
        connected: agent.neuro.isConnected(),
        actionTimings: agent.director.getActionTimings().slice(0, 16),
        tokenUsage: agent.director.getTokenUsage(),
        mode: agent.director.getMode(),
        chaosEnabled: agentSettings.chaosEnabled,
        autoPauseOnModal: agentSettings.autoPauseOnModal,
        hasSpotlight: singleAgent || activeHolder === agent.id,
        ridesOwned: ownedRides.length,
        totalCustomers,
        totalProfitTenths,
        totalProfitFormatted: formatDollars(totalProfitTenths),
        activeMenu: menu,
        activeRideDraft: agent.director.getActiveRideDraft(),
        activeCoasterDraft: draft,
        activeCrisis: crisis
          ? { eventId: crisis.eventId, summary: crisis.summary, options: crisis.options }
          : null,
      };
    });

    const primaryState = agentStates.find((a) => a.id === primary.id) ?? agentStates[0]!;
    const mergedActivity =
      this.agents.length === 1
        ? this.director.getRecentActivity(40)
        : this.agents
            .flatMap((a) => a.director.getRecentActivity(40))
            .sort((a, b) => b.ts - a.ts)
            .slice(0, 60);

    return {
      multiAgent: this.agents.length > 1,
      cameraFocus: focus,
      spotlightAgentId: this.agents.length > 1 ? activeHolder : (this.agents[0]?.id ?? null),
      neuroConnected: primaryState.connected,
      motor: this.getMotorStatus(),
      mode: primaryState.mode,
      settings: { ...settings, gameSpeed },
      agents: agentStates,
      players: this.getPlayers(),
      reservations: this.getReservations(),
      park: world
        ? {
            name: world.snapshot.parkName,
            open: world.snapshot.parkOpen,
            date: formatDate(world.snapshot.date),
            cashFormatted: formatDollars(world.snapshot.cash),
            loanFormatted: formatDollars(world.snapshot.bankLoan),
            guests: world.snapshot.guests,
            rating: world.snapshot.rating,
            weather: world.snapshot.weather.current,
            paused: world.snapshot.paused,
            gameSpeed,
            scenarioStatus: world.snapshot.scenario.status,
          }
        : null,
      rides: rideRows.map(({ profitTenths: _pt, ...rest }) => rest),
      activeMenu: primaryState.activeMenu,
      activeRideDraft: primaryState.activeRideDraft,
      activeCoasterDraft: primaryState.activeCoasterDraft,
      activeCrisis: primaryState.activeCrisis,
      activity: mergedActivity,
    };
  }

  /** Applies the well-formed fields of an untrusted patch (it arrives over HTTP). */
  async updateSettings(
    patch: Partial<Record<keyof SessionSettings, unknown>> & { cameraFocus?: unknown },
    agentId?: string,
  ): Promise<ConsoleStateSnapshot> {
    if (typeof patch.cameraFocus === "string") {
      if (patch.cameraFocus === "auto" || this.resolveAgent(patch.cameraFocus)) {
        this.cameraFocusControl.set(patch.cameraFocus);
      }
    }

    if (agentId) {
      const target = this.resolveAgent(agentId);
      if (target) {
        const cleanAgent: Partial<SessionSettings> = {};
        for (const key of ["chaosEnabled", "autoPauseOnModal"] as const) {
          const value = patch[key];
          if (typeof value === "boolean") cleanAgent[key] = value;
        }
        await target.settings.update(cleanAgent);
        if (target.settings === this.settings) {
          // Single-agent mode shares one store.
        }
      }
      this.broadcastState();
      return this.getStateSnapshot();
    }

    const clean: Partial<SessionSettings> = {};
    for (const key of ["chaosEnabled", "autoCamera", "hudVisible", "autoPauseOnModal", "slowMaintenance", "allowParkOpening"] as const) {
      const value = patch[key];
      if (typeof value === "boolean") clean[key] = value;
    }
    if (isGameSpeed(patch.gameSpeed)) clean.gameSpeed = patch.gameSpeed;
    if (patch.coasterMode === "engineering" || patch.coasterMode === "assisted") clean.coasterMode = patch.coasterMode;
    const motorSpeed = parseMotorSpeed(patch.motorSpeed);
    if (motorSpeed !== undefined) clean.motorSpeed = motorSpeed;

    await this.settings.update(clean);
    if (this.agents.length > 1) {
      const agentPatch: Partial<SessionSettings> = {};
      if (clean.chaosEnabled !== undefined) agentPatch.chaosEnabled = clean.chaosEnabled;
      if (clean.coasterMode) agentPatch.coasterMode = clean.coasterMode;
      if (clean.allowParkOpening !== undefined) agentPatch.allowParkOpening = clean.allowParkOpening;
      if (clean.slowMaintenance !== undefined) agentPatch.slowMaintenance = clean.slowMaintenance;
      if (clean.autoPauseOnModal !== undefined) agentPatch.autoPauseOnModal = clean.autoPauseOnModal;
      if (Object.keys(agentPatch).length > 0) {
        await Promise.all(this.agents.map((a) => a.settings.update(agentPatch)));
      }
    }
    this.broadcastState();
    return this.getStateSnapshot();
  }

  sendNudge(message: string, agentId?: string): { ok: boolean } {
    const trimmed = message.trim();
    if (!trimmed) return { ok: false };
    if (agentId === "all") {
      for (const agent of this.agents) {
        agent.director.nudge(trimmed);
      }
    } else {
      const target = this.resolveAgent(agentId) ?? this.resolvePrimaryAgent();
      target.director.nudge(trimmed);
    }
    this.broadcastState();
    return { ok: true };
  }

  async runOverride(cmd: OverrideCommand): Promise<ActionExecutionFeedback> {
    const result = await this.dispatchOverride(cmd);
    this.broadcastState();
    return result;
  }

  private async dispatchOverride(cmd: OverrideCommand): Promise<ActionExecutionFeedback> {
    if (cmd.type === "cycle_spotlight") {
      if (this.agents.length === 0) {
        return { ok: false, message: "No agents available." };
      }
      const focus = this.cameraFocusControl.get();
      const current = focus !== "auto" ? focus : (this.cameraFocusControl.getActiveHolder?.() ?? null);
      const idx = this.agents.findIndex((a) => a.id === current);
      const next = this.agents[(idx + 1) % this.agents.length]!;
      return this.dispatchOverride({ type: "focus_agent", agentId: next.id });
    }

    if (cmd.type === "focus_agent") {
      if (cmd.agentId === "auto") {
        this.cameraFocusControl.set("auto");
        return { ok: true, message: "Camera spotlight set to auto." };
      }
      const target = this.resolveAgent(cmd.agentId);
      if (!target) {
        return { ok: false, message: `Unknown agent "${cmd.agentId}".` };
      }
      this.cameraFocusControl.set(target.id);
      const draftRideId = target.director.getActiveRideDraft()?.rideId ?? target.director.getActiveCoasterDraft()?.rideId;
      const worldRides = target.director.getWorldView()?.rides ?? [];
      const owned = target.director.getOwnedRideIds();
      const latestOwnedWorldRideId = worldRides
        .filter((r) => (r.owner?.kind === "agent" && r.owner.id === target.id) || owned.has(r.id))
        .at(-1)?.id;
      const focusRideId = draftRideId ?? latestOwnedWorldRideId ?? [...owned].at(-1);
      if (focusRideId !== undefined) {
        return target.director.runOperatorAction(`Spotlight ${target.name}`, (engine, world) =>
          engine.focusCamera({ targetType: "ride", targetId: focusRideId, world }),
        );
      }
      return { ok: true, message: `Spotlight locked on ${target.name}.` };
    }

    const target = this.resolveAgent(cmd.agentId) ?? this.resolvePrimaryAgent();
    const { director } = target;
    switch (cmd.type) {
      case "cancel_build":
        return director.forceCancelPlacement();
      case "scrap_ride":
        return director.forceScrapRide();
      case "scrap_coaster":
        return director.forceScrapCoaster();
      case "choose_site":
        return director.forceChooseSite(cmd.choice);
      case "focus_ride":
        return director.runOperatorAction("Focus ride", (engine, world) =>
          engine.focusCamera({ targetType: "ride", targetId: cmd.rideId, world }),
        );
      case "toggle_ride_status":
        return director.runOperatorAction("Ride status", (engine) =>
          engine.updateRide({ rideId: cmd.rideId, status: cmd.status }),
        );
      case "hire_handyman":
      case "hire_mechanic":
        return director.runOperatorAction("Hire staff", (engine) => engine.manageStaff({ action: cmd.type }));
      case "open_park":
        return director.runOperatorAction("Open park", (engine) => engine.setParkOpen(true));
      case "toggle_pause":
        return director.operatorPause();
      case "set_paused":
        return director.operatorPause(Boolean(cmd.paused));
      case "set_speed": {
        if (!isGameSpeed(cmd.speed)) {
          return { ok: false, message: "Invalid game speed (expected 1..4)." };
        }
        const result = await director.runOperatorAction("Game speed", engine => engine.setGameSpeed(cmd.speed));
        if (result.ok) await this.settings.update({ gameSpeed: cmd.speed }, "speed_override");
        return result;
      }
      default:
        return { ok: false, message: "Unknown override command." };
    }
  }
}
