import { AgentClock } from "./clock.ts";
import { ActionTimings, markAction, type ActionTiming } from "./action-timing.ts";
import { Maintenance } from "./maintenance.ts";
import { coveringMechanics, mechanicHint } from "../solver/ride-operations.ts";
import { ActionQueue, MOTOR_READY, writeGroup } from "./action-queue.ts";
import { DirectorMenus } from "./menus.ts";
import { LITTER_WARNING, litterBrief } from "./sanitation.ts";
import { briefState, type BriefState } from "./brief.ts";
import { ledger, pace } from "./scenario.ts";
import { presentDraft, presentCoasterMessage } from "../coaster/guidance.ts";
import type { RideDraftView } from "./live/ride-draft.ts";
import { manhattan, type IpcEvent, type ParkSnapshot } from "@neuro-coaster/protocol";
import { isRaining, kioskPrices, RAIN_UMBRELLA_PRICE } from "./umbrella-prices.ts";
import type { CoasterBuilderView } from "../coaster/session.ts";
import type { NeuroClient } from "../neuro/client.ts";
import type { NeuroActionCall, NeuroActionDef } from "../neuro/types.ts";
import { errorText } from "../errors.ts";
import { SettingsStore, type SessionSettings } from "../settings.ts";
import { ACTION_HANDLERS, type ActionHandler, type DirectorOps, type PreparedAction } from "./action-handlers.ts";
import type {
  ActionExecutionFeedback,
  CoasterDraftFeedback,
  CommitSiteOptions,
  CrisisEvent,
  CrisisOption,
  DirectorEngine,
  PlacementMenu,
  SiteProposal,
} from "./engine.ts";
import { crisisMessages } from "./messages.ts";
import {
  formatDollars,
  formatParkBrief,
  formatDate,
  objectiveProgress,
  ratingAdvice,
  requiredRating,
} from "./presenter.ts";
import type { DirectorWorldView } from "../world/world-view.ts";
import { catalogFor, registeredActions } from "./action-catalog.ts";
import type { DirectorMode } from "./schemas.ts";
import { normalizeAction, validateArgs } from "./validate.ts";

export interface ActivityEntry {
  ts: number;
  source: "neuro_in" | "neuro_out" | "engine" | "operator";
  summary: string;
  agentId?: string;
  agentName?: string;
}

export interface ParkDirectorOptions {
  /** Shared session settings; a private store with defaults is used when omitted. */
  settings?: SettingsStore;
  /** Multi-agent identity for attribution, activity tags, and ride ownership. */
  agentId?: string;
  agentName?: string;
  /** Disable direct in-window HUD pushes (when a multi-agent coordinator owns the HUD). */
  hudEnabled?: boolean;
  crisisTimeoutMs?: number;
  crisisCooldownMs?: number;
  /** Accepted actions that may be waiting or running at once before new ones are refused. */
  maxPendingActions?: number;
  motor?: { readonly busy: boolean; whenIdle(): Promise<void> };
  /** Estimated new SDK history tokens between silent park briefs (`0` disables periodic refreshes). */
  briefRefreshTokens?: number;
  onLog?: (msg: string) => void;
}

type CrisisTrigger = Omit<CrisisEvent, "eventId"> & { cooldownKey: string };

const BUILD_IN_PROGRESS_MESSAGE =
  "Construction is currently in progress; wait until building completes.";
const BUSY_MESSAGE =
  "Earlier work is still in progress. Wait for its result and use the latest choices before retrying.";
const TOAST_MS = 4200;
const FEED_LINES = 8;
const HUD_FEED_LINES = 6;
const ACTIVITY_LIMIT = 100;

/** Park rating below which the "low rating" event fires. */
const LOW_RATING_THRESHOLD = 450;

function ratingAtRisk(snapshot: ParkSnapshot) {
  const o = snapshot.scenario;
  const minimum = requiredRating(o.objectiveType);
  // A fresh guestsBy park can open at 500. Avoid emergency hiring during setup.
  const openingMonth = snapshot.date.year === 1 && snapshot.date.month === 0;
  const atRisk = minimum !== undefined && snapshot.rating < minimum &&
    (!openingMonth || o.objectiveType === "guestsAndRating" ||
      snapshot.guests >= o.objectiveGuests || snapshot.date.year >= o.objectiveYear);
  return snapshot.parkOpen && snapshot.scenario.status === "inProgress" &&
    (atRisk || snapshot.rating < LOW_RATING_THRESHOLD);
}

function needsPatrolHelp({ sanitation }: DirectorWorldView) {
  return !!sanitation && sanitation.persistent > LITTER_WARNING && sanitation.unassigned > 0;
}

function canRaiseUmbrellas(world: DirectorWorldView) {
  return !world.snapshot.attendance?.noMoney &&
    [...kioskPrices(world.rides).values()].some(price => price < RAIN_UMBRELLA_PRICE);
}

/** Cash below which the "low cash" event fires (tenths of a dollar). */
const LOW_CASH_THRESHOLD = 2000;
/** Loan headroom the "low cash" event needs to offer borrowing (tenths of a dollar). */
const LOW_CASH_LOAN = 20_000;

/**
 * Turns Neuro's actions into park management.
 *
 * Each incoming action is validated and answered immediately (Neuro waits on
 * `action/result`). Writers, operator overrides and event timeouts share
 * one queue. Reports and cooperative stop requests bypass it. What each action does lives in `action-handlers.ts`; this class
 * coordinates events, validation and reporting with DirectorMenus and ActionQueue.
 */
export class ParkDirector {
  private readonly neuro: NeuroClient;
  private readonly engine: DirectorEngine;
  private readonly settings: SettingsStore;
  private readonly agentId: string;
  private readonly agentName: string;
  private readonly hudEnabled: boolean;
  private readonly crisisTimeoutMs: number;
  private readonly crisisCooldownMs: number;
  private readonly maxPendingActions: number;
  private readonly briefRefreshTokens: number;
  private readonly log: (msg: string) => void;
  private readonly handlers = new Map<string, ActionHandler>(ACTION_HANDLERS.map((h) => [h.def.name, h]));
  private registeredDefs = new Map<string, NeuroActionDef>();
  private readonly ops: DirectorOps;

  private readonly menus: DirectorMenus;
  private readonly queue: ActionQueue;
  private readonly maintenance: Maintenance;
  private readonly clock: AgentClock;
  private readonly timings = new ActionTimings();

  getActionTimings() { return this.timings.snapshot(); }
  private readonly motor: ParkDirectorOptions["motor"];
  private drainId = 0;
  private building = false;
  private world: DirectorWorldView | null = null;
  private nextEventId = 1;
  private briefBaseline?: number;
  private briefCheck?: NodeJS.Immediate;
  private lastBrief?: BriefState;
  private lastPersistentLitter = 0;
  private lastObjective?: ParkSnapshot;
  private readonly previousUmbrellaPrices = new Map<string, number>();
  private lastReadyAt = -Infinity;
  private crisisCooldowns = new Map<string, number>();
  private recentExternalEditNotes = new Map<string, number>();
  private ownedRideIds = new Set<number>();
  private recentFeed: string[] = [];
  private activityLog: ActivityEntry[] = [];
  private activityListeners = new Set<(entry: ActivityEntry) => void>();
  private subscriptions: Array<() => void> = [];
  private lastHudStatus = "Ready";
  private pendingRefresh: Promise<DirectorWorldView> | null = null;
  private stopped = false;
  private abort = new AbortController();

  private lastOverdue = new Set<number>();

  constructor(neuro: NeuroClient, engine: DirectorEngine, options: ParkDirectorOptions = {}) {
    this.neuro = neuro;
    this.motor = options.motor;
    this.queue = new ActionQueue(() => {
      void this.notifyReady(++this.drainId);
    });
    this.engine = engine;
    if (engine.work) engine.work.notify = message => {
      if (this.stopped) return;
      this.emitActivity("engine", message);
      // Reconnect sends the latest checkpoint. Don't replay obsolete progress.
      if (this.neuro.isConnected() || !engine.work?.status) this.neuro.sendContext(message, true);
    };
    this.settings = options.settings ?? new SettingsStore();
    if (engine.work) engine.work.slow = () => this.settings.get().slowMaintenance;
    this.agentId = options.agentId ?? "neuro";
    this.agentName = options.agentName ?? "Neuro";
    this.hudEnabled = options.hudEnabled ?? true;
    this.crisisTimeoutMs = options.crisisTimeoutMs ?? 15_000;
    this.crisisCooldownMs = options.crisisCooldownMs ?? 60_000;
    this.maxPendingActions = options.maxPendingActions ?? 4;
    this.briefRefreshTokens = options.briefRefreshTokens ?? 4_000;
    this.log = options.onLog ?? (() => {});
    this.clock = new AgentClock(engine, () => this.refreshWorldSafe(), this.settings);
    this.menus = new DirectorMenus({
      onModeChanged: (previous, next) => {
        if (next !== "PARK_DIRECTOR") this.clock.reminders.observe(false, false);
        if (catalogFor(previous) !== catalogFor(next)) this.registerActions();
      },
      isStopped: () => this.stopped,
      neuro, engine, settings: this.settings,
      world: () => this.world,
      refreshWorld: () => this.refreshWorldSafe(),
      emitActivity: (source, summary) => this.emitActivity(source, summary),
      pushFeed: line => this.pushFeed(line),
      syncHud: (status, message) => this.syncHud(status, message),
    });

    this.maintenance = new Maintenance(engine, this.queue, () => this.world,
      () => this.decisionPending() || !this.neuro.isConnected(),
      message => {
        this.emitActivity("engine", message);
        this.neuro.sendContext(message, true);
      });

    this.ops = {
      engine,
      setSpeed: speed => this.clock.setSpeed(speed),
      allowParkOpening: () => this.settings.get().allowParkOpening,
      chaosEnabled: () => this.settings.get().chaosEnabled,
      world: async () => this.world ?? (await this.refreshWorldSafe()),
      refreshWorld: () => this.refreshWorldSafe(),
      menu: () => this.getActiveMenu(),
      editRide: (id, piece, name) => this.editRide(id,piece,name),
      coasterDraft: () => {
        const draft = this.getActiveCoasterDraft();
        return draft && presentDraft(draft, this.settings.get().coasterMode);
      },
      crisis: () => this.menus.crisis,
      note: (summary) => this.emitActivity("neuro_out", summary),
      tell: (message) => {
        this.neuro.sendContext(message, true);
        markAction("reported");
      },
      report: (feedback) => {
        if (feedback.ok) markAction("confirmed");
        return this.report(feedback.message);
      },
      applyCoasterResult: (feedback, kind) => this.applyCoasterResult(feedback, kind),
      toast: (message, title) => this.showToast(message, title),
      openMenu: (...args) => this.menus.openMenu(...args),
      beginCancel: (menu) => this.beginCancel(menu, `Cancelled ${menu.itemName}`, "engine"),
      beginBuild: (menu, proposal, opts) => {
        const build = this.beginBuild(menu, proposal, opts, "engine");
        return async () => {
          await build();
        };
      },
      beginScrapCoaster: () => this.beginScrapCoaster("engine", false),
      beginCrisisResolution: (crisis, choice) => this.beginCrisisResolution(crisis, choice, false),
    };
  }

  // ---- Read-only state -------------------------------------------------

  getAgentId(): string {
    return this.agentId;
  }

  getAgentName(): string {
    return this.agentName;
  }

  getOwnedRideIds(): ReadonlySet<number> {
    return this.ownedRideIds;
  }

  getMode(): DirectorMode {
    return this.menus.mode;
  }

  getWorldView(): DirectorWorldView | null {
    return this.world;
  }

  getActiveMenu(): PlacementMenu | null {
    return this.menus.getActiveMenu();
  }

  getActiveRideDraft(): RideDraftView | null {
    return this.menus.getActiveRideDraft();
  }

  getActiveCoasterDraft(): CoasterBuilderView | null {
    return this.menus.getActiveCoasterDraft();
  }

  getActiveCrisis(): CrisisEvent | null {
    return this.menus.crisis;
  }

  isBuildingRide(): boolean {
    return this.building;
  }

  getRecentActivity(limit = 50): ActivityEntry[] {
    return this.activityLog.slice(0, limit);
  }

  onActivity(listener: (entry: ActivityEntry) => void): () => void {
    this.activityListeners.add(listener);
    return () => {
      this.activityListeners.delete(listener);
    };
  }

  // ---- Lifecycle -------------------------------------------------------

  async start(opts: { waitForNeuro?: boolean } = {}): Promise<void> {
    this.stopped = false;
    this.abort = new AbortController();
    this.world = await this.engine.refreshWorld();
    this.maintenance.start();
    this.observeClock(this.world.snapshot);
    this.lastBrief = undefined;
    this.briefBaseline = undefined;
    this.lastObjective = undefined;
    this.watchObjective(this.world);
    this.subscriptions.push(
      this.neuro.tokens.onHistory(() => this.scheduleBrief()),
      this.neuro.onAction((call) => this.handleActionCall(call)),
      this.neuro.onReconnect(() => {
        void this.onNeuroReconnected();
      }),
      this.settings.subscribe((_next, changed, source) => source === "speed_override" ? undefined : this.onSettingsChanged(changed)),
    );
    this.registerActions();

    const onConnected = async (): Promise<void> => {
      if (this.stopped || !this.world) return;
      this.registerActions();
      this.sendParkBrief(this.world, false, "Startup brief sent");
      await this.syncHud("Connected to Neuro");
    };

    if (opts.waitForNeuro === false) {
      await this.syncHud("Waiting for Neuro SDK...");
      void this.neuro
        .connect()
        .then(onConnected)
        .catch((err) => this.log(`Neuro connection failed: ${errorText(err)}`));
      return;
    }
    await this.neuro.connect();
    await onConnected();
  }

  /** Stops accepting work and aborts a build in progress (it is rolled back). */
  stop(): void {
    this.stopped = true;
    clearImmediate(this.briefCheck);
    this.briefCheck = undefined;
    this.maintenance.stop();
    this.engine.work?.stop();
    this.menus.stop();
    this.abort.abort(new Error("Director stopped"));
    for (const unsubscribe of this.subscriptions.splice(0)) {
      unsubscribe();
    }
  }

  /** Resolves once everything accepted so far has finished. */
  async idle(): Promise<void> {
    await this.queue.idle();
  }

  /** A menu already prompts the next decision. Never replay stale readiness on reconnect. */
  private async notifyReady(id: number): Promise<void> {
    while (this.motor?.busy) await this.motor.whenIdle();
    if (id !== this.drainId || this.stopped || this.building || this.queue.busy || this.queue.reporting ||
        this.menus.crisis || !this.neuro.isConnected()) return;
    this.timings.drained();
    if (this.menus.mode === "PLACEMENT_MODE") return this.menus.promptPlacement();
    if (this.menus.mode === "COASTER_BUILDER") return this.menus.promptCoaster();
    if (this.menus.mode !== "PARK_DIRECTOR") return;
    const repair = !this.neuro.hasActiveForce() && this.engine.repairPrompt?.();
    if (repair) {
      this.timings.prompted();
      this.neuro.forceActions({
        actionNames: ["manage_paths"], state: repair,
        query: "Reconnect the disconnected guest paths using the repair ID.",
        ephemeralContext: true, priority: "high",
      });
      return;
    }
    this.refreshBriefIfDue();
    this.lastReadyAt = Date.now();
    this.neuro.sendContext(MOTOR_READY + this.maintenance.decisionNote(), false);
    this.timings.prompted();
    this.maintenance.afterDecision();
  }

  getTokenUsage() {
    return {
      ...this.neuro.tokens.snapshot(),
      sinceBrief: this.briefBaseline === undefined ? 0 : this.neuro.tokens.historyTokens - this.briefBaseline,
      briefRefreshTokens: this.briefRefreshTokens,
    };
  }

  private briefDue(): boolean {
    return !this.stopped && this.briefRefreshTokens > 0 && this.briefBaseline !== undefined &&
      this.neuro.tokens.historyTokens - this.briefBaseline >= this.briefRefreshTokens;
  }

  // Defer until the originating SDK frame, acknowledgement or menu transition is complete.
  private scheduleBrief(): void {
    if (!this.briefDue() || this.briefCheck) return;
    this.briefCheck = setImmediate(() => {
      this.briefCheck = undefined;
      this.refreshBriefIfDue();
    });
  }

  private refreshBriefIfDue(): void {
    if (!this.briefDue() || !this.world || !this.neuro.isConnected() || this.decisionPending()) return;
    this.sendParkBrief(this.world, true, "Periodic brief sent");
  }

  private sendParkBrief(world: DirectorWorldView, silent: boolean, reason: string): void {
    this.briefBaseline = undefined;
    this.emitActivity("neuro_out", `${reason} (${world.snapshot.parkName})`);
    const current = briefState(world);
    this.neuro.sendContext(formatParkBrief(world, this.lastBrief, current), silent);
    this.briefBaseline = this.neuro.tokens.historyTokens;
    this.lastBrief = current;
  }

  private async onNeuroReconnected(): Promise<void> {
    this.briefBaseline = undefined;
    if (this.stopped) return;
    try {
      const world = await this.refreshWorldSafe();
      if (this.stopped) return;
      const silent = this.decisionPending();
      this.lastBrief = undefined;
      this.sendParkBrief(world, silent, "Reconnected brief sent");
      if (this.queue.inMaintenance) this.queue.requestDecision();
      else this.engine.work?.onReconnect();
      if (!silent) this.maintenance.afterDecision();
      await this.syncHud();
    } catch (err) {
      this.log(`Reconnect brief failed: ${errorText(err)}`);
    }
  }

  private registerActions(): void {
    const actions = registeredActions(this.menus.mode, {
      rules: this.world?.snapshot.rules,
      chaosEnabled: this.settings.get().chaosEnabled,
      sceneryStyles: this.world?.availableSceneryStyles,
    });
    this.registeredDefs = new Map(actions.map((a) => [a.name, a]));
    this.neuro.setActions(actions);
  }

  private async onSettingsChanged(changed: ReadonlySet<keyof SessionSettings>): Promise<void> {
    const s = this.settings.get();
    if (changed.has("coasterMode")) {
      this.menus.refreshCoasterForce();
      await this.syncHud();
    }
    if (changed.has("chaosEnabled")) {
      this.registerActions();
      this.emitActivity("operator", `Chaos mode ${s.chaosEnabled ? "enabled" : "disabled"}`);
    }
    if (changed.has("hudVisible")) {
      this.emitActivity("operator", `In-window HUD ${s.hudVisible ? "shown" : "hidden"}`);
    }
    if (changed.has("autoPauseOnModal")) {
      this.emitActivity("operator", `Auto-pause on placement ${s.autoPauseOnModal ? "enabled" : "disabled"}`);
    }
    if (changed.has("chaosEnabled") || changed.has("hudVisible")) {
      await this.syncHud();
    }
    if (changed.has("gameSpeed")) {
      await this.runOperatorAction("Game speed", (engine) => engine.setGameSpeed(s.gameSpeed));
    }
  }

  // ---- Neuro actions ---------------------------------------------------

  /** Resolves when the action has been answered and, if accepted, fully carried out. */
  handleActionCall(call: NeuroActionCall): Promise<void> {
    const timing = this.timings.begin(call);
    if (this.building && call.name !== "inspect_park" && call.name !== "stop_work") {
      this.emitActivity("neuro_in", `${call.name}(${JSON.stringify(call.rawArgs)})`);
      this.neuro.sendActionResult(call.id, false, BUILD_IN_PROGRESS_MESSAGE);
      timing.acknowledged = Date.now();
      timing.accepted = false;
      return Promise.resolve();
    }
    return this.queue.accept(() => this.acknowledge(call, timing));
  }

  private async acknowledge(call: NeuroActionCall, timing: ActionTiming): Promise<{ done?: Promise<void> }> {
    const reject = (message: string): { done?: Promise<void> } => {
      this.neuro.sendActionResult(call.id, false, message);
      timing.acknowledged = Date.now();
      timing.accepted = false;
      return {};
    };

    if (this.stopped) return reject("Director is stopped.");
    this.emitActivity("neuro_in", `${call.name}(${JSON.stringify(call.rawArgs)})`);

    const handler = this.handlers.get(call.name);
    if (!handler) return reject(`Unknown or unavailable action ${call.name}.`);
    const immediate = call.name === "inspect_park" || call.name === "stop_work";
    if (this.building && !immediate) return reject(BUILD_IN_PROGRESS_MESSAGE);
    if (!handler.modes.includes(this.menus.mode)) return reject(this.menus.wrongModeMessage(handler));
    if (call.name === "inspect_park" && this.queue.reporting >= 4) return reject("Wait for the pending reports.");
    const schema = this.registeredDefs.get(call.name)?.schema ?? handler.def.schema;
    const valid = validateArgs(schema, normalizeAction(call.name, call.rawArgs));
    const group = writeGroup(handler.queueGroup, valid.ok ? valid.args.action : undefined);
    // One reserved reply can follow even an exclusive edit or a full queue.
    // Preparation validates the event and consumes it synchronously, cancelling
    // its default. Execution still takes the exclusive lane in arrival order.
    const answeringEvent = call.name === "resolve_event" && this.menus.crisis;
    // One urgent staff operation may take over at a maintenance checkpoint.
    // Keep the current writer until its tool and any held peep are released.
    const urgent = call.name === "manage_staff" && valid.ok &&
      ["clean_litter", "hire_cleanup", "dispatch_mechanic"].includes(String(valid.args.action)) &&
      this.engine.work?.status && !this.engine.work.yieldRequested && this.queue.pending === 1;
    if (!immediate && !answeringEvent && !urgent &&
        (this.queue.pending >= this.maxPendingActions || !this.queue.canSchedule(group))) {
      return reject(BUSY_MESSAGE);
    }

    if (!valid.ok) return reject(valid.message);

    const recheck = group && this.queue.pending > 0;
    let prepared: PreparedAction;
    try {
      prepared = await handler.prepare(this.ops, valid.args);
    } catch (err) {
      this.log(`${call.name} failed while preparing: ${errorText(err)}`);
      return reject(`${call.name} could not be started: ${errorText(err)}`);
    }

    // The SDK requires a prompt acknowledgement. Tag multi-step park work
    // separately so an accepted request cannot be mistaken for its outcome.
    const track = prepared.ok && prepared.run && !immediate &&
      (handler.queueGroup || ["terraform_zone", "manage_paths", "furnish_area", "decorate_area",
        "demolish_ride", "manage_land"].includes(call.name));
    const receipt = track ? ` Queued (${this.queue.pending + 1}/${this.maxPendingActions}). Wait for done #${call.id} before sending more.` : "";
    this.neuro.sendActionResult(call.id, prepared.ok, prepared.message + receipt);
    timing.acknowledged = Date.now();
    timing.accepted = prepared.ok;
    if (urgent && prepared.ok && prepared.run) this.engine.work?.stop();
    if (call.name === "stop_work" && prepared.ok && this.queue.inMaintenance) this.queue.requestDecision();
    if (!prepared.ok) {
      if (prepared.context) this.neuro.sendContext(prepared.context, true);
      return {};
    }
    if (!prepared.run) {
      timing.reported = timing.completed = timing.acknowledged;
      return {};
    }

    const run = (work: () => Promise<void>) => !immediate && this.getActiveCoasterDraft()
      ? this.menus.runDraftWork(work) : work();
    const accepted = prepared.run;
    const execute = () => this.timings.run(timing, async () => {
      try {
        if (recheck) {
          // An earlier writer may have refreshed the world or the operator may
          // have changed permissions. Only opt-in handlers are safe to prepare twice.
          if (this.stopped) return;
          const current = await handler.prepare(this.ops, valid.args);
          if (!current.ok) return await this.report(`Skipped ${call.name}: ${current.message}`);
          if (!current.run) return await this.report(current.message);
          return await run(current.run);
        }
        await run(accepted);
      } catch (err) {
        const message = `Failed to complete ${call.name}: ${errorText(err)}`;
        this.log(message);
        if (this.stopped) return;
        if (immediate) this.neuro.sendContext(message, true);
        else await this.report(message);
      }
    });
    if (!immediate) {
      const done = this.queue.enqueue(execute, group, () => {
        if (track && !this.stopped) {
          this.neuro.sendContext(`${call.name} done #${call.id}. ${this.queue.pending} queued or executing. Check the outcome above.`, true);
        }
      });
      return { done };
    }
    return { done: this.queue.immediate(execute) };
  }

  private beginCancel(
    _menu: PlacementMenu,
    message: string,
    source: ActivityEntry["source"],
    tellNeuro = false,
  ): () => Promise<void> {
    this.menus.close();
    return async () => {
      await this.menus.afterMenuClosed();
      this.pushFeed(message);
      this.emitActivity(source, message);
      if (tellNeuro) this.neuro.sendContext(message, true);
      await this.syncHud(message, message);
    };
  }

  /**
   * Closes the menu and locks out further actions straight away; the returned
   * work does the building. Used by Neuro's `choose_site` and the operator override.
   */
  private beginBuild(
    menu: PlacementMenu,
    proposal: SiteProposal,
    opts: CommitSiteOptions,
    source: ActivityEntry["source"],
  ): () => Promise<ActionExecutionFeedback> {
    this.building = true;
    this.menus.close();
    return async () => {
      try {
        await this.menus.afterMenuClosed();
        await this.clock.resumeForBuild();
        await this.syncHud(
          `Building: ${menu.itemName}`,
          `Building ${menu.itemName} at Site #${proposal.choice}...`,
        );
        const res = await this.engine.commitSite(menu, proposal, { ...opts, signal: this.abort.signal });
        this.building = false;
        if (res.ok) markAction("confirmed");
        if (res.ok && res.rideId !== undefined) {
          this.ownedRideIds.add(res.rideId);
        }
        if (res.rideDraft) {
          await this.menus.showRideDraft(res.rideDraft, res.message);
          return res;
        }
        if (res.ok && res.coasterDraft) {
          await this.menus.enterCoasterBuilder(res.coasterDraft, res.message, source);
          return res;
        }
        if (source === "operator") {
          await this.refreshWorldSafe();
          this.pushFeed(res.message);
          this.emitActivity("operator", `Override build #${proposal.choice}: ${res.message}`);
          this.neuro.sendContext(`Operator built ${menu.itemName}: ${res.message}`, true);
          await this.syncHud(res.message);
        } else {
          await this.report(res.message);
        }
        return res;
      } finally {
        this.building = false;
      }
    };
  }

  private editRide(stepId: number, piece: string, name?: string): PreparedAction {
    const draft = this.getActiveRideDraft();
    if (!draft || !this.engine.editRideDraft) return { ok: false, message: "No active ride draft." };
    if (stepId !== draft.stepId) return { ok: false, message: `Stale step_id (expected ${draft.stepId}).` };
    if (name !== undefined && piece !== "finish" && piece !== "auto") {
      return { ok: false, message: "Set the ride name with finish or auto." };
    }
    if (!draft.choices.includes(piece)) return { ok: false, message: `Choose one of: ${draft.choices.join(" ")}` };
    this.building = true;
    return {
      ok: true, message: `Editing ${draft.name}: ${piece}.`,
      run: async () => {
        try {
          await this.menus.releaseModalPause();
          const result = await this.engine.editRideDraft!(stepId, piece, name);
          this.building = false;
          if (result.ok) markAction("confirmed");
          if (result.rideDraft) return await this.menus.showRideDraft(result.rideDraft, result.message);
          this.menus.close();
          if (result.rideId !== undefined) this.ownedRideIds.add(result.rideId);
          await this.report(result.message);
        } finally {
          this.building = false;
        }
      },
    };
  }

  private async applyCoasterResult(
    feedback: CoasterDraftFeedback,
    kind: "update" | "finish",
  ): Promise<void> {
    if (feedback.ok) markAction("confirmed");
    const message = () => presentCoasterMessage(feedback.message, this.settings.get().coasterMode);
    if (kind === "finish" && feedback.ok && !feedback.draft && feedback.rideId !== undefined) {
      this.ownedRideIds.add(feedback.rideId);
    }
    const draft = feedback.draft ?? (!feedback.ok ? this.getActiveCoasterDraft() : null);
    if (draft) {
      await this.menus.enterCoasterBuilder(draft, message(), "engine");
      return;
    }
    this.menus.close();
    await this.menus.releaseModalPause();
    await this.report(message);
  }

  private beginScrapCoaster(source: ActivityEntry["source"], tellNeuro: boolean): () => Promise<void> {
    const draftName = this.getActiveCoasterDraft()?.rideName ?? "Coaster Draft";
    this.menus.close();
    return async () => {
      await this.menus.releaseModalPause();
      const res = await this.engine.scrapCoaster();
      if (res.ok) markAction("confirmed");
      await this.refreshWorldSafe();
      const msg = res.message || `Scrapped ${draftName}.`;
      this.pushFeed(msg);
      this.emitActivity(source, msg);
      if (tellNeuro || source === "engine") {
        this.neuro.sendContext(msg, true);
        markAction("reported");
      }
      await this.syncHud(msg, msg);
    };
  }

  // ---- Reporting -------------------------------------------------------

  /** Reports an outcome everywhere it is shown: feed, activity log, Neuro, HUD. */
  private async report(outcome: string | (() => string)): Promise<void> {
    const message = typeof outcome === "string" ? outcome : outcome();
    this.pushFeed(message);
    this.emitActivity("engine", message);
    this.neuro.sendContext(outcome, true);
    markAction("reported");
    // A follow-up read must never turn a confirmed edit into a reported failure.
    await this.refreshWorldSafe().catch(err => this.log("Post-action refresh failed: " + errorText(err)));
    await this.syncHud(message, message);
  }

  private pushFeed(line: string): void {
    this.recentFeed.unshift(line);
    this.recentFeed.length = Math.min(this.recentFeed.length, FEED_LINES);
  }

  private emitActivity(source: ActivityEntry["source"], summary: string): void {
    const entry: ActivityEntry = {
      ts: Date.now(),
      source,
      summary,
      agentId: this.agentId,
      agentName: this.agentName,
    };
    this.activityLog.unshift(entry);
    this.activityLog.length = Math.min(this.activityLog.length, ACTIVITY_LIMIT);
    for (const listener of this.activityListeners) {
      listener(entry);
    }
  }

  /** Pushes the current state to the in-window HUD. Best-effort. */
  async syncHud(status = this.lastHudStatus, toastMessage?: string, toastTitle = "Neuro-Coaster"): Promise<void> {
    this.lastHudStatus = status;
    if (!this.hudEnabled || !this.world || this.stopped) return;
    const snap = this.world.snapshot;
    try {
      await this.engine.updateHud({
        mode: this.menus.mode,
        status,
        kpiLine: `${snap.parkName} | ${formatDollars(snap.cash)} | G:${snap.guests} | R:${snap.rating}`,
        lines: this.recentFeed.slice(0, HUD_FEED_LINES),
        menuLines: this.menus.menuLines(),
        visible: this.settings.get().hudVisible,
        ...(toastMessage ? { toast: { title: toastTitle, message: toastMessage, durationMs: TOAST_MS } } : {}),
      });
    } catch {
      // The HUD is decoration; never let it fail an action.
    }
  }

  showToast(message: string, title?: string): Promise<void> {
    return this.syncHud(this.lastHudStatus, message, title);
  }

  /** Refreshes the cached world view; concurrent callers share one refresh. */
  refreshWorldSafe(): Promise<DirectorWorldView> {
    this.pendingRefresh ??= this.engine
      .refreshWorld()
      .then((w) => {
        const previousStyles = this.world?.availableSceneryStyles?.join(",");
        this.world = w;
        this.observeClock(w.snapshot);
        if (this.registeredDefs.size && previousStyles !== w.availableSceneryStyles?.join(",")) {
          this.registerActions();
        }
        const liveIds = new Set(w.rides.map((r) => r.id));
        for (const id of this.ownedRideIds) {
          if (!liveIds.has(id)) {
            this.ownedRideIds.delete(id);
          }
        }
        for (const ride of w.rides) {
          if (ride.owner?.kind === "agent" && ride.owner.id === this.agentId) {
            this.ownedRideIds.add(ride.id);
          }
        }
        return w;
      })
      .finally(() => {
        this.pendingRefresh = null;
      });
    return this.pendingRefresh;
  }

  private observeClock(snapshot: ParkSnapshot) {
    const reminder = this.clock.observe(snapshot, this.menus.mode === "PARK_DIRECTOR" && !this.building,
      !this.stopped && this.neuro.isConnected() && !this.decisionPending());
    if (reminder) {
      this.neuro.sendContext(reminder.message, reminder.silent);
      this.emitActivity("neuro_out", reminder.message);
    }
  }

  operatorPause(paused?: boolean) {
    return this.runOperatorAction(paused === false ? "Resume" : "Pause", async engine => {
      const target = paused ?? !(await this.refreshWorldSafe()).snapshot.paused;
      const result = await engine.setPaused(target);
      if (result.ok) {
        this.clock.relinquish();
        this.menus.operatorClockChanged();
      }
      return result;
    });
  }

  // ---- Operator --------------------------------------------------------

  nudge(message: string): void {
    const trimmed = message.trim();
    if (!trimmed) return;
    this.emitActivity("operator", `Nudge -> Neuro: ${trimmed}`);
    this.neuro.sendContext(`[Stream note]: ${trimmed}`, false);
  }

  /** Runs an operator-initiated engine call in turn with Neuro's actions. */
  runOperatorAction(
    label: string,
    task: (engine: DirectorEngine, world: DirectorWorldView) => Promise<ActionExecutionFeedback>,
  ): Promise<ActionExecutionFeedback> {
    return this.queue.operator(async () => {
      const res = await task(this.engine, this.world ?? (await this.refreshWorldSafe()));
      await this.refreshWorldSafe();
      this.emitActivity("operator", `${label}: ${res.message}`);
      await this.syncHud();
      return res;
    });
  }

  async forceScrapRide(): Promise<ActionExecutionFeedback> {
    if (this.queue.busy) return { ok: false, message: BUSY_MESSAGE };
    const draft = this.getActiveRideDraft();
    if (!draft || this.building) return { ok: false, message: "No idle ride draft to scrap." };
    const edit = this.editRide(draft.stepId,"scrap");
    if (!edit.ok || !edit.run) return edit;
    await this.queue.enqueue(edit.run);
    return this.getActiveRideDraft() ? {ok:false,message:"Scrap refused."} : {ok:true,message:"Ride draft scrapped."};
  }

  async forceCancelPlacement(): Promise<ActionExecutionFeedback> {
    if (this.queue.busy) return { ok: false, message: BUSY_MESSAGE };
    const menu = this.getActiveMenu();
    if (!menu) {
      return { ok: false, message: "No active placement menu to cancel." };
    }
    const message = `Operator cancelled placing ${menu.itemName}.`;
    await this.queue.enqueue(this.beginCancel(menu, message, "operator", true));
    return { ok: true, message };
  }

  async forceScrapCoaster(): Promise<ActionExecutionFeedback> {
    if (this.queue.busy) return { ok: false, message: BUSY_MESSAGE };
    const draft = this.getActiveCoasterDraft();
    if (!draft) {
      return { ok: false, message: "No active custom coaster draft to scrap." };
    }
    await this.queue.enqueue(this.beginScrapCoaster("operator", true));
    return { ok: true, message: `Operator scrapped custom coaster draft "${draft.rideName}".` };
  }

  async forceChooseSite(choice: number): Promise<ActionExecutionFeedback> {
    if (this.queue.busy) return { ok: false, message: BUSY_MESSAGE };
    const menu = this.getActiveMenu();
    if (!menu) {
      return { ok: false, message: "No active placement menu." };
    }
    const proposal = menu.proposals.find((p) => p.choice === choice);
    if (!proposal) {
      return { ok: false, message: `Invalid site choice #${choice}.` };
    }
    return this.queue.enqueue(this.beginBuild(menu, proposal, {}, "operator"));
  }

  // ---- Park events -----------------------------------------------------

  async handlePluginEvent(evt: IpcEvent): Promise<void> {
    if (this.stopped) return;
    switch (evt.event) {
      case "ride_breakdown": {
        const { rideId } = evt.payload;
        const ride = this.world?.rides.find(r => r.id === rideId);
        const coverage = ride && this.world ? coveringMechanics(ride, this.world.staff) : [];
        this.triggerCrisis({
          kind: "ride_breakdown",
          cooldownKey: `breakdown:${rideId}`,
          summary: `Ride #${rideId} broke down!` + (coverage.length ? " " + mechanicHint(coverage) + "." : ""),
          rideId,
          options: [
            { choice: 1, label: "Use existing mechanic coverage or hire if uncovered, and focus camera" },
            { choice: 2, label: "Close the ride for now" },
          ],
          defaultChoice: 1,
        });
        await this.syncHud();
        return;
      }
      case "vehicle_crash": {
        const { rideId } = evt.payload;
        this.triggerCrisis({
          kind: "vehicle_crash",
          cooldownKey: rideId !== undefined ? `vehicle_crash:${rideId}` : "vehicle_crash",
          summary:
            rideId !== undefined
              ? `Ride #${rideId} vehicle crashed!`
              : `A ride vehicle crashed!`,
          ...(rideId !== undefined ? { rideId } : {}),
          options: [
            { choice: 1, label: "Close and reset any crashed rides" },
            { choice: 2, label: "Leave as-is and inspect park" },
          ],
          defaultChoice: 1,
        });
        await this.syncHud();
        return;
      }
      case "day_changed":
        await this.checkWorldTriggers();
        await this.syncHud();
        return;
      case "map_dirty": {
        const actors = evt.payload.actors;
        if (actors && actors.length > 0) {
          const now = Date.now();
          for (const actor of actors) {
            if (actor.kind === "unknown") continue;
            if (actor.kind === "agent" && actor.id === this.agentId) continue;
            const key = `${actor.kind}:${actor.id}`;
            if (now - (this.recentExternalEditNotes.get(key) ?? 0) < 3_000) continue;
            this.recentExternalEditNotes.set(key, now);
            this.emitActivity("engine", `${actor.name} edited the park`);
          }
        }
        return;
      }
    }
  }

  /** Busy alerts inform the next decision. Only the drain or the current
   * menu should invite a response while a command is in flight. */
  private decisionPending(): boolean {
    return this.building || this.queue.busy || this.queue.reporting > 0 || !!this.motor?.busy ||
      this.menus.mode !== "PARK_DIRECTOR" || !!this.menus.crisis || this.neuro.hasActiveForce();
  }

  private watchObjective(world: DirectorWorldView): void {
    const { snapshot: s } = world;
    const old = this.lastObjective;
    const previousLitter = this.lastPersistentLitter;
    this.lastPersistentLitter = world.sanitation?.persistent ?? 0;
    this.lastObjective = { ...s, date: { ...s.date }, scenario: { ...s.scenario } };
    if (!old) return;
    const o = s.scenario;
    const minimum = requiredRating(o.objectiveType);
    const notices: string[] = [];
    if (o.status !== old.scenario.status) {
      notices.push(`Scenario ${o.status}.`);
    } else if (o.status === "inProgress") {
      const newlyOverdue = (world.overdueTests ?? []).filter(id => !this.lastOverdue.has(id));
      this.lastOverdue = new Set(world.overdueTests);
      if (newlyOverdue.length) {
        notices.push("Still unrated after a game month: " + newlyOverdue.map(id => "#" + id).join(", ") +
          ". Inspect operations and service_ride. Test distance is provisional.");
      }
      if (o.objectiveType.startsWith("10Rollercoasters") && old.rating >= 700 && s.rating < 700)
        notices.push("Park rating fell below 700. " + ratingAdvice(world));
      if (previousLitter <= LITTER_WARNING && this.lastPersistentLitter > LITTER_WARNING) {
        notices.push(`Persistent litter exceeded ${LITTER_WARNING} items. ${litterBrief(world)} Inspect staff for cleanup targets.`);
      }
      if (o.objectiveType === "guestsAndRating" && s.rules && old.rules) {
        const days = s.rules.warningDays;
        const previous = old.rules.warningDays;
        if ([1, 7, 14, 21, 26, 28].some(day => previous < day && days >= day)) notices.push(pace(s));
        if (previous > 0 && !days) notices.push("Rating countdown cleared.");
      }
      if (o.objectiveType.startsWith("monthly") && old.date.month !== s.date.month) {
        const lastMonth = ledger(s)[1];
        if (lastMonth) notices.push(lastMonth);
      }
      const timed = o.objectiveType === "guestsBy" || o.objectiveType === "parkValueBy";
      if (timed && s.date.year === o.objectiveYear && s.date.month === 7 && old.date.month !== 7) {
        notices.push("Final month. Check the targets before October ends.");
      }
      if (minimum !== undefined) {
        // A margin of 150 points is an advisory threshold, not a game rule.
        if (s.rating < minimum && old.rating >= minimum) {
          notices.push(`Rating fell below ${minimum}.`);
        } else if (s.rating < minimum + 150 && old.rating >= minimum + 150) {
          notices.push(`Rating is falling towards the ${minimum} minimum.`);
        }
        if (old.guests >= o.objectiveGuests && s.guests < o.objectiveGuests) {
          notices.push("Attendance fell below target. Inspect guest needs before advertising.");
        }
      }
    }
    if (!notices.length) return;
    const message = [formatDate(s.date), ...notices, objectiveProgress(s),
      ...(o.status === "inProgress" && minimum !== undefined && s.rating < minimum + 150 ? [ratingAdvice(world)] : [])].join(" ");
    this.neuro.sendContext(message, this.decisionPending());
    this.emitActivity("neuro_out", message);
  }

  /** Raises an event for conditions that are read off the park state rather than pushed by the game. */
  async checkWorldTriggers(): Promise<void> {
    if (this.stopped) return;
    const world = await this.refreshWorldSafe();
    if (this.stopped) return;
    this.watchObjective(world);
    this.maintenance.observe(world, ratingAtRisk(world.snapshot) ? "rating" :
      (world.sanitation?.persistent ?? 0) > LITTER_WARNING ? "litter" : undefined);
    if (this.menus.crisis || world.snapshot.scenario.status !== "inProgress") return;
    const { snapshot, guests, rides, research, analysis } = world;
    const minimum = requiredRating(snapshot.scenario.objectiveType);
    const weather = snapshot.weather.current;
    const options = (first: string, second: string): CrisisOption[] => [
      { choice: 1, label: first },
      { choice: 2, label: second },
    ];

    const wet = isRaining(weather);
    this.crisisCooldowns.delete(wet ? "rain_ended" : "rain");
    const previous = this.previousUmbrellaPrices;
    if (!wet && previous.size) {
      const current = kioskPrices(rides);
      for (const key of previous.keys()) {
        if (current.get(key) !== RAIN_UMBRELLA_PRICE) previous.delete(key);
      }
    }
    if (ratingAtRisk(snapshot) &&
      Date.now() - (this.crisisCooldowns.get("low_rating") ?? -Infinity) >= this.crisisCooldownMs) {
      const offerHandyman = needsPatrolHelp(world);
      const goal = minimum === undefined ? "" : ` The objective requires at least ${minimum}.`;
      this.triggerCrisis({
        kind: "low_rating",
        cooldownKey: "low_rating",
        summary: `Park rating is ${snapshot.rating}.${goal} ${ratingAdvice(world)}`,
        offerHandyman,
        options: options(offerHandyman ? "Hire a handyman for gaps in sweeping patrols" : "Continue without inspection",
          "Inspect guest complaints"),
        defaultChoice: 2,
      });
    } else if (!wet && previous.size && !snapshot.attendance?.noMoney) {
      const prices = [...new Set(previous.values())].map(formatDollars).join(", ");
      this.triggerCrisis({
        kind: "rain_ended",
        cooldownKey: "rain_ended",
        summary: `The rain stopped. Umbrellas are still $20 at ${previous.size} kiosk(s).`,
        options: [
          ...options(`Restore previous prices (${prices})`, "Keep umbrellas at $20"),
          { choice: 3, label: "Set a new umbrella price (include price_dollars from 0 to 20 in $0.10 steps)" },
        ],
        previousUmbrellaPrices: new Map(previous),
        defaultChoice: 1,
      });
    } else if (wet && !previous.size && canRaiseUmbrellas(world)) {
      this.triggerCrisis({
        kind: "rain",
        cooldownKey: "rain",
        summary: `It is raining (${weather}). Umbrellas are available below $20.`,
        options: options("Raise umbrella prices to $20 at Information Kiosks", "Keep current prices"),
        defaultChoice: 1,
      });
    } else if (
      !snapshot.attendance?.noMoney && snapshot.cash < LOW_CASH_THRESHOLD &&
      snapshot.maxBankLoan - snapshot.bankLoan >= LOW_CASH_LOAN
    ) {
      this.triggerCrisis({
        kind: "low_cash",
        cooldownKey: "low_cash",
        summary: `Cash is low (${formatDollars(snapshot.cash)}).`,
        options: options(`Borrow ${formatDollars(LOW_CASH_LOAN)} from bank loan`, "Hold off and save cash"),
        defaultChoice: 2,
      });
    } else {
      const transportTypes = new Set(
        research.inventedRides.filter((r) => r.category === "transport").map((r) => r.rideType),
      );
      const hasTransportAvailable = transportTypes.size > 0;
      const hasBuiltTransport = rides.some((r) => transportTypes.has(r.type));
      // Optional advice gets one interruption per park. Let the actor answer
      // a fresh ready signal before competing for its next decision.
      if (hasTransportAvailable && !hasBuiltTransport && snapshot.parkOpen &&
          !this.crisisCooldowns.has("transport_opportunity") && Date.now() - this.lastReadyAt >= 15_000) {
        const manyTired = guests.totalInPark >= 20 && guests.tiredCount / guests.totalInPark >= 0.25;
        const primaryZone = analysis.zones[0];
        const farQuietZone =
          rides.length >= 2 && primaryZone && primaryZone.trafficScore > 0 && analysis.zones.length >= 2
            ? analysis.zones
                .slice(1)
                .find(
                  (z) =>
                    manhattan({ x: primaryZone.centerX, y: primaryZone.centerY }, { x: z.centerX, y: z.centerY }) >=
                      18 &&
                    z.trafficScore <= Math.floor(primaryZone.trafficScore * 0.25) &&
                    z.rideIds.some(id => rides.some(ride => ride.id === id && ride.status === "open")),
                )
            : undefined;
        if (farQuietZone) {
          const reason = `${farQuietZone.name} is far from ${primaryZone.name} with low foot traffic` +
            (manyTired ? `. ${guests.tiredCount}/${guests.totalInPark} guests have low energy.` : ".");
          this.triggerCrisis({
            kind: "transport_opportunity",
            cooldownKey: "transport_opportunity",
            summary: `${reason} Consider a 2-station transport ride.`,
            options: options("Scan 2-station transport ride routes", "Skip for now"),
            defaultChoice: 2,
          });
        }
      }
    }
  }

  private triggerCrisis(input: CrisisTrigger): void {
    // Events only interrupt a quiet park: not a menu, a build, or work still queued.
    if (this.decisionPending()) {
      if (input.kind === "ride_breakdown" || input.kind === "vehicle_crash") {
        this.neuro.sendContext(input.summary + " Check current ride status when free.", true);
      }
      return;
    }
    const now = Date.now();
    if (now - (this.crisisCooldowns.get(input.cooldownKey) ?? -Infinity) < this.crisisCooldownMs) {
      return;
    }
    this.crisisCooldowns.set(input.cooldownKey, now);

    const { cooldownKey: _key, ...rest } = input;
    const crisis: CrisisEvent = { eventId: this.nextEventId++, ...rest };
    this.lastHudStatus = `Event #${crisis.eventId}`;
    this.menus.showCrisis(crisis, this.crisisTimeoutMs, async () => {
      if (!this.stopped) await this.queue.enqueue(this.beginCrisisResolution(crisis, crisis.defaultChoice, true));
    });
  }

  private beginCrisisResolution(crisis: CrisisEvent, choice: number, timedOut: boolean): () => Promise<void> {
    this.menus.dismissCrisis();
    return async () => {
      if (this.stopped) return;
      if (this.menus.mode !== "PARK_DIRECTOR") {
        await this.report(`Skipped event #${crisis.eventId} because ${this.menus.mode} opened first.`);
        return;
      }
      const weatherEvent = crisis.kind === "rain" || crisis.kind === "rain_ended";
      const world = weatherEvent || crisis.kind === "low_rating" || !this.world
        ? await this.refreshWorldSafe() : this.world;
      if (crisis.kind === "low_rating" && choice === 1) {
        if (!crisis.offerHandyman) {
          await this.report("Continued without inspecting guests.");
          return;
        }
        if (!ratingAtRisk(world.snapshot) || !needsPatrolHelp(world)) {
          await this.report("Rating or patrol conditions changed. No handyman hired.");
          return;
        }
      }
      if (crisis.kind === "rain" && choice === 1 && !canRaiseUmbrellas(world)) {
        await this.report("No eligible kiosks remain. Left umbrella prices alone.");
        return;
      }
      if (weatherEvent && (world.snapshot.attendance?.noMoney || world.snapshot.scenario.status !== "inProgress" ||
          isRaining(world.snapshot.weather.current) !== (crisis.kind === "rain"))) {
        await this.report("Park or weather conditions changed while waiting. Left umbrella prices alone.");
        return;
      }
      if (crisis.kind === "transport_opportunity" && choice === 1) {
        const catalog = await this.engine.listBuildCatalog("transport_ride", world);
        if (catalog.length > 0) {
          const { itemName, proposals } = await this.engine.proposeSites("transport_ride", catalog[0]!, world);
          if (proposals.length > 0) {
            await this.menus.openMenu("transport_ride", itemName, proposals);
            return;
          }
        }
        await this.report(crisisMessages.noTransportRoutes());
        return;
      }
      const before = crisis.kind === "rain" && choice === 1 ? kioskPrices(world.rides) : undefined;
      const feedback = await this.engine.resolveCrisis(crisis, choice, world);
      if (feedback.ok) markAction("confirmed");
      const prefix = timedOut ? `[Event #${crisis.eventId} timed out -> default #${choice}] ` : "";
      const after = await this.refreshWorldSafe();
      if (before) {
        // Read back actual changes, including partially successful batches.
        const current = kioskPrices(after.rides);
        for (const [key, price] of before) {
          if (price < RAIN_UMBRELLA_PRICE && current.get(key) === RAIN_UMBRELLA_PRICE) {
            this.previousUmbrellaPrices.set(key, price);
          }
        }
      } else if (crisis.kind === "rain_ended" && feedback.ok) {
        this.previousUmbrellaPrices.clear();
      }
      this.pushFeed(`${prefix}${feedback.message}`);
      this.emitActivity("engine", `${prefix}${feedback.message}`);
      this.neuro.sendContext(`${prefix}${feedback.message}`, true);
      markAction("reported");
      await this.syncHud(feedback.message, feedback.message);
    };
  }
}
