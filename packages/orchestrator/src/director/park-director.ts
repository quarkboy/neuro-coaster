import { presentDraft, presentCoasterMessage } from "../coaster/guidance.ts";
import type { RideDraftView } from "./live/ride-draft.ts";
import { manhattan, type IpcEvent, type ParkSnapshot } from "@neuro-coaster/protocol";
import { isRaining, kioskPrices, RAIN_UMBRELLA_PRICE } from "./umbrella-prices.ts";
import type { CoasterBuilderView } from "../coaster/session.ts";
import type { NeuroClient } from "../neuro/client.ts";
import type { NeuroActionCall, NeuroActionDef, NeuroForcePriority } from "../neuro/types.ts";
import { errorText } from "../errors.ts";
import { SettingsStore, type SessionSettings } from "../settings.ts";
import {
  ACTION_HANDLERS,
  NO_COASTER_MESSAGE,
  NO_MENU_MESSAGE,
  type ActionHandler,
  type DirectorOps,
  type PreparedAction,
} from "./action-handlers.ts";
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
  formatCoasterBuilderState,
  formatCrisisPrompt,
  formatDollars,
  formatParkBrief,
  formatDate,
  objectiveProgress,
  ratingAdvice,
  requiredRating,
  formatPlacementMenu,
} from "./presenter.ts";
import type { DirectorWorldView } from "../world/world-view.ts";
import { getStableActions, type BuildCategory, type DirectorMode } from "./schemas.ts";
import { validateArgs } from "./validate.ts";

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
  /** Game days between silent park-brief refreshes while idle (`0` disables periodic refreshes). */
  briefRefreshDays?: number;
  onLog?: (msg: string) => void;
}

/** What the director is doing, with the data that only exists in that mode. */
type ModeState =
  | { mode: "PARK_DIRECTOR" }
  | { mode: "PLACEMENT_MODE"; menu: PlacementMenu }
  | { mode: "RIDE_BUILDER"; draft: RideDraftView }
  | { mode: "COASTER_BUILDER"; draft: CoasterBuilderView };

type CrisisTrigger = Omit<CrisisEvent, "eventId"> & { cooldownKey: string };

const BUILD_IN_PROGRESS_MESSAGE =
  "Ride construction is currently in progress; wait until building completes.";
const TOAST_MS = 4200;
const FEED_LINES = 8;
const HUD_FEED_LINES = 6;
const ACTIVITY_LIMIT = 100;

/** Park rating below which the "low rating" event fires. */
const LOW_RATING_THRESHOLD = 450;
/** Cash below which the "low cash" event fires (tenths of a dollar). */
const LOW_CASH_THRESHOLD = 2000;
/** Loan headroom the "low cash" event needs to offer borrowing (tenths of a dollar). */
const LOW_CASH_LOAN = 20_000;

const CRISIS_PRIORITY: Record<CrisisEvent["kind"], NeuroForcePriority> = {
  vehicle_crash: "high",
  ride_breakdown: "high",
  rain: "medium",
  rain_ended: "medium",
  low_rating: "low",
  low_cash: "low",
  transport_opportunity: "low",
};

/**
 * Turns Neuro's actions into park management.
 *
 * Each incoming action is validated and answered immediately (Neuro waits on
 * `action/result`). Writers, operator overrides and event timeouts share
 * one queue. Reports and cooperative stop requests bypass it. What each action does lives in `action-handlers.ts`; this class
 * owns the mode, the queueing, events, and what gets shown where.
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
  private readonly briefRefreshDays: number;
  private readonly log: (msg: string) => void;
  private readonly handlers = new Map<string, ActionHandler>(ACTION_HANDLERS.map((h) => [h.def.name, h]));
  private registeredDefs = new Map<string, NeuroActionDef>();
  private readonly ops: DirectorOps;

  private state: ModeState = { mode: "PARK_DIRECTOR" };
  private building = false;
  private world: DirectorWorldView | null = null;
  private activeCrisis: CrisisEvent | null = null;
  private nextMenuId = 1;
  private nextEventId = 1;
  private daysSinceBrief = 0;
  private lastBrief?: Pick<ParkSnapshot, "rating" | "guests">;
  private lastPersistentLitter = 0;
  private lastObjective?: ParkSnapshot;
  private readonly previousUmbrellaPrices = new Map<string, number>();
  private crisisCooldowns = new Map<string, number>();
  private recentExternalEditNotes = new Map<string, number>();
  private ownedRideIds = new Set<number>();
  private recentFeed: string[] = [];
  private activityLog: ActivityEntry[] = [];
  private activityListeners = new Set<(entry: ActivityEntry) => void>();
  private subscriptions: Array<() => void> = [];
  private pausedByModal = false;
  private lastHudStatus = "Ready";
  private pendingRefresh: Promise<DirectorWorldView> | null = null;
  private stopped = false;
  private abort = new AbortController();

  /** Serializes validation + `action/result`, so results go out in arrival order. */
  private ackChain: Promise<unknown> = Promise.resolve();
  /** Serializes everything that touches the game. */
  private execChain: Promise<unknown> = Promise.resolve();
  private pendingActions = 0;
  private readonly reports = new Set<Promise<void>>();

  constructor(neuro: NeuroClient, engine: DirectorEngine, options: ParkDirectorOptions = {}) {
    this.neuro = neuro;
    this.engine = engine;
    if (engine.work) engine.work.notify = message => {
      if (this.stopped) return;
      this.emitActivity("engine", message);
      this.neuro.sendContext(message, true);
    };
    this.settings = options.settings ?? new SettingsStore();
    if (engine.work) engine.work.slow = () => this.settings.get().slowMaintenance;
    this.agentId = options.agentId ?? "neuro";
    this.agentName = options.agentName ?? "Neuro";
    this.hudEnabled = options.hudEnabled ?? true;
    this.crisisTimeoutMs = options.crisisTimeoutMs ?? 15_000;
    this.crisisCooldownMs = options.crisisCooldownMs ?? 60_000;
    this.maxPendingActions = options.maxPendingActions ?? 4;
    this.briefRefreshDays = options.briefRefreshDays ?? 14;
    this.log = options.onLog ?? (() => {});

    this.ops = {
      engine,
      chaosEnabled: () => this.settings.get().chaosEnabled,
      world: async () => this.world ?? (await this.refreshWorldSafe()),
      refreshWorld: () => this.refreshWorldSafe(),
      menu: () => this.getActiveMenu(),
      editRide: (id, piece, name) => this.editRide(id,piece,name),
      coasterDraft: () => {
        const draft = this.getActiveCoasterDraft();
        return draft && presentDraft(draft, this.settings.get().coasterMode);
      },
      crisis: () => this.activeCrisis,
      note: (summary) => this.emitActivity("neuro_out", summary),
      tell: (message) => this.neuro.sendContext(message, true),
      report: (feedback) => this.report(feedback.message),
      applyCoasterResult: (feedback, kind) => this.applyCoasterResult(feedback, kind),
      toast: (message, title) => this.showToast(message, title),
      openMenu: (category, itemName, proposals) => this.openMenu(category, itemName, proposals),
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
    return this.state.mode;
  }

  getWorldView(): DirectorWorldView | null {
    return this.world;
  }

  getActiveMenu(): PlacementMenu | null {
    return this.state.mode === "PLACEMENT_MODE" ? this.state.menu : null;
  }

  getActiveRideDraft(): RideDraftView | null {
    return this.state.mode === "RIDE_BUILDER" ? this.state.draft : null;
  }

  getActiveCoasterDraft(): CoasterBuilderView | null {
    return this.state.mode === "COASTER_BUILDER" ? this.state.draft : null;
  }

  getActiveCrisis(): CrisisEvent | null {
    return this.activeCrisis;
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
    this.lastBrief = undefined;
    this.lastObjective = undefined;
    this.watchObjective(this.world);
    this.subscriptions.push(
      this.neuro.onAction((call) => this.handleActionCall(call)),
      this.neuro.onReconnect(() => {
        void this.onNeuroReconnected();
      }),
      this.settings.subscribe((_next, changed) => this.onSettingsChanged(changed)),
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
    this.engine.work?.stop();
    this.activeCrisis = null;
    this.abort.abort(new Error("Director stopped"));
    this.neuro.clearForce();
    for (const unsubscribe of this.subscriptions.splice(0)) {
      unsubscribe();
    }
  }

  /** Resolves once everything accepted so far has finished. */
  async idle(): Promise<void> {
    await this.ackChain;
    await Promise.all([this.execChain, ...this.reports]);
  }

  private sendParkBrief(world: DirectorWorldView, silent: boolean, reason: string): void {
    this.daysSinceBrief = 0;
    this.emitActivity("neuro_out", `${reason} (${world.snapshot.parkName})`);
    this.neuro.sendContext(formatParkBrief(world, this.lastBrief), silent);
    this.lastBrief = { rating: world.snapshot.rating, guests: world.snapshot.guests };
  }

  private async onNeuroReconnected(): Promise<void> {
    if (this.stopped) return;
    try {
      const world = await this.refreshWorldSafe();
      if (this.stopped) return;
      const silent = this.state.mode !== "PARK_DIRECTOR" || this.neuro.hasActiveForce();
      this.sendParkBrief(world, silent, "Reconnected brief sent");
      await this.syncHud();
    } catch (err) {
      this.log(`Reconnect brief failed: ${errorText(err)}`);
    }
  }

  private registerActions(): void {
    const actions = getStableActions({
      chaosEnabled: this.settings.get().chaosEnabled,
      sceneryStyles: this.world?.availableSceneryStyles,
    });
    this.registeredDefs = new Map(actions.map((a) => [a.name, a]));
    this.neuro.setActions(actions);
  }

  private async onSettingsChanged(changed: ReadonlySet<keyof SessionSettings>): Promise<void> {
    const s = this.settings.get();
    if (changed.has("coasterMode")) {
      const draft = this.getActiveCoasterDraft();
      if (draft && this.neuro.hasActiveForce()) this.forceCoasterChoice(draft);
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
    if (this.building && call.name !== "inspect_park" && call.name !== "stop_work") {
      // Answer at once rather than behind whatever is still being validated.
      this.neuro.sendActionResult(call.id, false, BUILD_IN_PROGRESS_MESSAGE);
      return Promise.resolve();
    }
    const acked = this.ackChain.then(() => this.acknowledge(call));
    this.ackChain = acked.then(noop, noop);
    return acked.then((accepted) => accepted.done);
  }

  private async acknowledge(call: NeuroActionCall): Promise<{ done?: Promise<void> }> {
    const reject = (message: string): { done?: Promise<void> } => {
      this.neuro.sendActionResult(call.id, false, message);
      return {};
    };

    if (this.stopped) return reject("Director is stopped.");
    this.emitActivity("neuro_in", `${call.name}(${JSON.stringify(call.rawArgs)})`);

    const handler = this.handlers.get(call.name);
    if (!handler) return reject(`Unknown or unavailable action ${call.name}.`);
    const immediate = call.name === "inspect_park" || call.name === "stop_work";
    if (this.building && !immediate) return reject(BUILD_IN_PROGRESS_MESSAGE);
    if (!handler.modes.includes(this.state.mode)) return reject(this.wrongModeMessage(handler));
    if (call.name === "inspect_park" && this.reports.size >= 4) return reject("Wait for the pending reports.");
    if (!immediate && this.pendingActions >= this.maxPendingActions) {
      return reject("Earlier actions are still in progress; wait for their results before sending more.");
    }

    const schema = this.registeredDefs.get(call.name)?.schema ?? handler.def.schema;
    const valid = validateArgs(schema, call.rawArgs);
    if (!valid.ok) return reject(valid.message);

    let prepared: PreparedAction;
    try {
      prepared = await handler.prepare(this.ops, valid.args);
    } catch (err) {
      this.log(`${call.name} failed while preparing: ${errorText(err)}`);
      return reject(`${call.name} could not be started: ${errorText(err)}`);
    }

    this.neuro.sendActionResult(call.id, prepared.ok, prepared.message);
    if (!prepared.ok) {
      if (prepared.context) this.neuro.sendContext(prepared.context, true);
      return {};
    }
    if (!prepared.run) return {};

    const run = prepared.run;
    const execute = async () => {
      try {
        await run();
      } catch (err) {
        const message = `Failed to complete ${call.name}: ${errorText(err)}`;
        this.log(message);
        if (this.stopped) return;
        if (immediate) this.neuro.sendContext(message, true);
        else await this.report(message);
      }
    };
    if (!immediate) return { done: this.enqueue(execute) };
    const done = execute().finally(() => this.reports.delete(done));
    this.reports.add(done);
    return { done };
  }

  private wrongModeMessage(handler: ActionHandler): string {
    if (this.state.mode === "RIDE_BUILDER") return `Use edit_ride with step_id=${this.state.draft.stepId}.`;
    if (handler.modes.includes("RIDE_BUILDER")) return 'Start a custom_ride with design="draft" and choose a site first.';
    if (this.state.mode === "PLACEMENT_MODE") {
      const { menu } = this.state;
      return `Placement menu #${menu.menuId} for ${menu.itemName} is open. Call choose_site, preview_site, or cancel_build first.`;
    }
    if (this.state.mode === "COASTER_BUILDER") {
      const { draft } = this.state;
      return `Coaster builder is active for "${draft.rideName}" (step_id=${draft.stepId}). Call add_element, undo_elements, tune_coaster, apply_fix, finish_coaster, or scrap_coaster.`;
    }
    if (handler.modes.includes("PLACEMENT_MODE")) return NO_MENU_MESSAGE;
    if (handler.modes.includes("COASTER_BUILDER")) return NO_COASTER_MESSAGE;
    return `${handler.def.name} is not available right now.`;
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    this.pendingActions++;
    const run = this.execChain.then(task).finally(() => {
      this.pendingActions--;
    });
    this.execChain = run.then(noop, noop);
    return run;
  }

  // ---- Mode transitions ------------------------------------------------

  /** The only place the mode changes. Leaving placement or coaster-builder mode drops its force. */
  private transition(next: ModeState): void {
    const prev = this.state;
    this.state = next;
    if (next.mode !== "PARK_DIRECTOR" && this.activeCrisis) {
      this.emitActivity(
        "engine",
        `Dismissed unanswered event #${this.activeCrisis.eventId} (superseded by ${next.mode})`,
      );
      this.activeCrisis = null;
    }
    if (
      (prev.mode === "PLACEMENT_MODE" && next.mode !== "PLACEMENT_MODE") ||
      (prev.mode === "RIDE_BUILDER" && next.mode !== "RIDE_BUILDER") ||
      (prev.mode === "COASTER_BUILDER" && next.mode !== "COASTER_BUILDER")
    ) {
      this.neuro.clearForce();
    }
  }

  private async openMenu(category: BuildCategory, itemName: string, proposals: SiteProposal[]): Promise<void> {
    const menu: PlacementMenu = { menuId: this.nextMenuId++, category, itemName, proposals };
    this.transition({ mode: "PLACEMENT_MODE", menu });
    await this.enterModalPause();

    this.emitActivity("neuro_out", `PLACEMENT_MODE for ${itemName} (${proposals.length} sites)`);
    this.neuro.forceActions({
      actionNames: ["choose_site", "preview_site", "cancel_build"],
      state: formatPlacementMenu(menu.menuId, itemName, proposals),
      query: `Choose a site for ${itemName} (menu_id=${menu.menuId}), preview one, or cancel.`,
      ephemeralContext: true,
      priority: "medium",
    });
    this.pushFeed(`Placing ${itemName} (${proposals.length} sites)`);
    await this.syncHud(`Choosing site: ${itemName}`, `Previewing ${itemName} (${proposals.length} sites)`);
  }

  /** Tidies up what an open menu put in place: stage highlight and the modal pause. */
  private async afterMenuClosed(): Promise<void> {
    await this.engine.endPlacement();
    await this.releaseModalPause();
  }

  private async releaseModalPause(): Promise<void> {
    if (this.pausedByModal) {
      this.pausedByModal = false;
      await this.engine.setPaused(false);
      await this.refreshWorldSafe();
    }
  }

  private async enterModalPause(): Promise<void> {
    if (!this.settings.get().autoPauseOnModal || this.pausedByModal || this.world?.snapshot.paused) {
      return;
    }
    const res = await this.engine.setPaused(true);
    if (res.ok) {
      this.pausedByModal = true;
      await this.refreshWorldSafe();
    }
  }

  private beginCancel(
    _menu: PlacementMenu,
    message: string,
    source: ActivityEntry["source"],
    tellNeuro = false,
  ): () => Promise<void> {
    this.transition({ mode: "PARK_DIRECTOR" });
    return async () => {
      await this.afterMenuClosed();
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
    this.transition({ mode: "PARK_DIRECTOR" });
    return async () => {
      try {
        await this.afterMenuClosed();
        await this.syncHud(
          `Building: ${menu.itemName}`,
          `Building ${menu.itemName} at Site #${proposal.choice}...`,
        );
        const res = await this.engine.commitSite(menu, proposal, { ...opts, signal: this.abort.signal });
        this.building = false;
        if (res.ok && res.rideId !== undefined) {
          this.ownedRideIds.add(res.rideId);
        }
        if (res.rideDraft) {
          await this.showRideDraft(res.rideDraft, res.message);
          return res;
        }
        if (res.ok && res.coasterDraft) {
          await this.enterCoasterBuilder(res.coasterDraft, res.message, source);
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

  private async showRideDraft(draft: RideDraftView, message: string): Promise<void> {
    this.transition({mode:"RIDE_BUILDER",draft});
    await this.enterModalPause();
    this.pushFeed(message);
    this.emitActivity("engine", message);
    this.neuro.sendContext(message,true);
    this.neuro.forceActions({
      actionNames: ["edit_ride"],
      state: [
        `RIDE_BUILDER: ${draft.name} #${draft.rideId}, step_id=${draft.stepId}`,
        message, draft.position,
        `Recent pieces: ${draft.history.slice(-16).join(" ") || "(start)"}`,
        `Choices: ${draft.choices.join(" ")}`,
      ].join("\n"),
      query: `Call edit_ride(step_id=${draft.stepId}, piece=one choice). auto attempts a return and opens the ride. scrap removes the draft.`,
      ephemeralContext:true, priority:"medium",
    });
    await this.syncHud(`Ride Builder: ${draft.name}`,message);
  }

  private editRide(stepId: number, piece: string, name?: string): PreparedAction {
    const draft = this.getActiveRideDraft();
    if (!draft || !this.engine.editRideDraft) return {ok:false,message:"No active ride draft."};
    if (stepId !== draft.stepId) return {ok:false,message:`Stale step_id (expected ${draft.stepId}).`};
    if (name !== undefined && piece !== "finish" && piece !== "auto") {
      return {ok:false,message:"Set the ride name with finish or auto."};
    }
    if (!draft.choices.includes(piece)) return {ok:false,message:`Choose one of: ${draft.choices.join(" ")}`};
    this.building = true;
    return {
      ok:true, message:`Editing ${draft.name}: ${piece}.`,
      run: async () => {
        try {
          await this.releaseModalPause();
          const result = await this.engine.editRideDraft!(stepId,piece,name);
          this.building = false;
          if (result.rideDraft) return await this.showRideDraft(result.rideDraft,result.message);
          this.transition({mode:"PARK_DIRECTOR"});
          if (result.rideId !== undefined) this.ownedRideIds.add(result.rideId);
          await this.report(result.message);
        } finally {
          this.building = false;
        }
      },
    };
  }

  private async enterCoasterBuilder(
    draft: CoasterBuilderView,
    message: string,
    source: ActivityEntry["source"],
  ): Promise<void> {
    this.transition({ mode: "COASTER_BUILDER", draft });
    await this.enterModalPause();
    await this.pushCoasterForce(draft, message, source, true);
  }

  private async pushCoasterForce(
    draft: CoasterBuilderView,
    message: string,
    source: ActivityEntry["source"],
    sendContext: boolean,
  ): Promise<void> {
    this.pushFeed(message);
    this.emitActivity(source, message);
    if (sendContext) {
      this.neuro.sendContext(() => presentCoasterMessage(message, this.settings.get().coasterMode));
    }
    this.forceCoasterChoice(draft);
    await this.syncHud(`Coaster Builder: ${draft.rideName}`, message);
  }

  private forceCoasterChoice(draft: CoasterBuilderView): void {
    this.neuro.forceActions({
      actionNames: [
        "add_element",
        "undo_elements",
        "tune_coaster",
        "apply_fix",
        "finish_coaster",
        "scrap_coaster",
      ],
      state: formatCoasterBuilderState(draft, this.settings.get().coasterMode),
      query: draft.isClosed
        ? `${draft.isShuttle ? "Shuttle complete" : "Circuit closed"} for "${draft.rideName}" (step_id=${draft.stepId}). Tune/fix or call finish_coaster.`
        : `Add next element to "${draft.rideName}" (step_id=${draft.stepId}, sections=${draft.sectionCount}).`,
      ephemeralContext: true,
      priority: "medium",
    });
  }

  private async applyCoasterResult(
    feedback: CoasterDraftFeedback,
    kind: "update" | "finish",
  ): Promise<void> {
    const message = () => presentCoasterMessage(feedback.message, this.settings.get().coasterMode);
    if (kind === "finish" && feedback.ok && !feedback.draft) {
      if (feedback.rideId !== undefined) {
        this.ownedRideIds.add(feedback.rideId);
      }
      this.transition({ mode: "PARK_DIRECTOR" });
      await this.releaseModalPause();
      await this.report(message);
      return;
    }
    if (feedback.draft) {
      this.state = { mode: "COASTER_BUILDER", draft: feedback.draft };
      await this.pushCoasterForce(feedback.draft, message(), "engine", true);
      return;
    }
    if (!feedback.ok && this.state.mode === "COASTER_BUILDER") {
      await this.pushCoasterForce(this.state.draft, message(), "engine", true);
      return;
    }
    this.transition({ mode: "PARK_DIRECTOR" });
    await this.releaseModalPause();
    await this.report(message);
  }

  private beginScrapCoaster(source: ActivityEntry["source"], tellNeuro: boolean): () => Promise<void> {
    const draftName = this.state.mode === "COASTER_BUILDER" ? this.state.draft.rideName : "Coaster Draft";
    this.transition({ mode: "PARK_DIRECTOR" });
    return async () => {
      const res = await this.engine.scrapCoaster();
      await this.releaseModalPause();
      await this.refreshWorldSafe();
      const msg = res.message || `Scrapped ${draftName}.`;
      this.pushFeed(msg);
      this.emitActivity(source, msg);
      if (tellNeuro || source === "engine") {
        this.neuro.sendContext(msg, true);
      }
      await this.syncHud(msg, msg);
    };
  }

  // ---- Reporting -------------------------------------------------------

  /** Reports an outcome everywhere it is shown: feed, activity log, Neuro, HUD. */
  private async report(outcome: string | (() => string)): Promise<void> {
    await this.refreshWorldSafe();
    const message = typeof outcome === "string" ? outcome : outcome();
    this.pushFeed(message);
    this.emitActivity("engine", message);
    this.neuro.sendContext(outcome, true);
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

  private menuLines(): string[] | undefined {
    if (this.activeCrisis) {
      return [
        `EVENT #${this.activeCrisis.eventId}: ${this.activeCrisis.summary}`,
        ...this.activeCrisis.options.map((o) => `${o.choice}. ${o.label}`),
      ];
    }
    const ride = this.getActiveRideDraft();
    if (ride) return [`${ride.name} (step ${ride.stepId})`, ride.position, ride.choices.join(" ")];
    const raw = this.getActiveCoasterDraft();
    if (raw) {
      const draft = presentDraft(raw, this.settings.get().coasterMode);
      const rating = "sim" in draft && draft.sim.ratings
        ? ` | E:${(draft.sim.ratings.excitement / 100).toFixed(1)} I:${(draft.sim.ratings.intensity / 100).toFixed(1)} N:${(draft.sim.ratings.nausea / 100).toFixed(1)}`
        : "";
      const lines = [
        `Draft: ${draft.rideName} (step ${draft.stepId}, ${draft.isClosed ? "CLOSED" : "OPEN"})`,
        "sim" in draft ? `Spd: ${draft.headSpeedMph}mph (max ${draft.sim.maxSpeedMph}) | LatG: ${draft.sim.maxLateralG.toFixed(1)}${rating}` : `Assisted | ${draft.sectionCount} sections`,
      ];
      if (draft.diagnostics[0]) {
        lines.push(`! ${draft.diagnostics[0].message}`);
      }
      for (const o of draft.options.slice(0, 3)) {
        lines.push(`${o.choice}. ${o.label}`);
      }
      return lines;
    }
    const menu = this.getActiveMenu();
    return menu
      ? [`Build ${menu.itemName} (menu ${menu.menuId}):`, ...menu.proposals.map((p) => `${p.choice}. ${p.summary}`)]
      : undefined;
  }

  /** Pushes the current state to the in-window HUD. Best-effort. */
  async syncHud(status = this.lastHudStatus, toastMessage?: string, toastTitle = "Neuro-Coaster"): Promise<void> {
    this.lastHudStatus = status;
    if (!this.hudEnabled || !this.world || this.stopped) return;
    const snap = this.world.snapshot;
    try {
      await this.engine.updateHud({
        mode: this.state.mode,
        status,
        kpiLine: `${snap.parkName} | ${formatDollars(snap.cash)} | G:${snap.guests} | R:${snap.rating}`,
        lines: this.recentFeed.slice(0, HUD_FEED_LINES),
        menuLines: this.menuLines(),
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
    return this.enqueue(async () => {
      const res = await task(this.engine, this.world ?? (await this.refreshWorldSafe()));
      await this.refreshWorldSafe();
      this.emitActivity("operator", `${label}: ${res.message}`);
      await this.syncHud();
      return res;
    });
  }

  async forceScrapRide(): Promise<ActionExecutionFeedback> {
    const draft = this.getActiveRideDraft();
    if (!draft || this.building) return {ok:false,message:"No idle ride draft to scrap."};
    const edit = this.editRide(draft.stepId,"scrap");
    if (!edit.ok || !edit.run) return edit;
    await this.enqueue(edit.run);
    return this.getActiveRideDraft() ? {ok:false,message:"Scrap refused."} : {ok:true,message:"Ride draft scrapped."};
  }

  async forceCancelPlacement(): Promise<ActionExecutionFeedback> {
    const menu = this.getActiveMenu();
    if (!menu) {
      return { ok: false, message: "No active placement menu to cancel." };
    }
    const message = `Operator cancelled placing ${menu.itemName}.`;
    await this.enqueue(this.beginCancel(menu, message, "operator", true));
    return { ok: true, message };
  }

  async forceScrapCoaster(): Promise<ActionExecutionFeedback> {
    const draft = this.getActiveCoasterDraft();
    if (!draft) {
      return { ok: false, message: "No active custom coaster draft to scrap." };
    }
    await this.enqueue(this.beginScrapCoaster("operator", true));
    return { ok: true, message: `Operator scrapped custom coaster draft "${draft.rideName}".` };
  }

  forceChooseSite(choice: number): Promise<ActionExecutionFeedback> {
    const menu = this.getActiveMenu();
    if (!menu) {
      return Promise.resolve({ ok: false, message: "No active placement menu." });
    }
    const proposal = menu.proposals.find((p) => p.choice === choice);
    if (!proposal) {
      return Promise.resolve({ ok: false, message: `Invalid site choice #${choice}.` });
    }
    return this.enqueue(this.beginBuild(menu, proposal, {}, "operator"));
  }

  // ---- Park events -----------------------------------------------------

  async handlePluginEvent(evt: IpcEvent): Promise<void> {
    if (this.stopped) return;
    switch (evt.event) {
      case "ride_breakdown": {
        const { rideId } = evt.payload;
        this.triggerCrisis({
          kind: "ride_breakdown",
          cooldownKey: `breakdown:${rideId}`,
          summary: `Ride #${rideId} broke down!`,
          rideId,
          options: [
            { choice: 1, label: "Send/hire a mechanic and focus camera" },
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
        this.daysSinceBrief++;
        await this.checkWorldTriggers();
        if (
          this.briefRefreshDays > 0 &&
          this.daysSinceBrief >= this.briefRefreshDays &&
          this.state.mode === "PARK_DIRECTOR" &&
          !this.building &&
          !this.activeCrisis &&
          !this.neuro.hasActiveForce() &&
          this.pendingActions === 0 &&
          this.world
        ) {
          this.sendParkBrief(this.world, true, "Periodic brief sent");
        }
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

  /** Send changes even while the motor is busy, without replacing a pending choice. */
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
      if (previousLitter <= 40 && this.lastPersistentLitter > 40) {
        notices.push("Persistent litter exceeded 40 items. Inspect staff for cleanup targets.");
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
    this.neuro.sendContext(message, false);
    this.emitActivity("neuro_out", message);
  }

  /** Raises an event for conditions that are read off the park state rather than pushed by the game. */
  async checkWorldTriggers(): Promise<void> {
    if (this.stopped) return;
    const world = await this.refreshWorldSafe();
    if (this.stopped) return;
    this.watchObjective(world);
    if (this.activeCrisis || world.snapshot.scenario.status !== "inProgress") return;
    const { snapshot, guests, rides, research, analysis } = world;
    const o = snapshot.scenario;
    const minimum = requiredRating(o.objectiveType);
    // A fresh guestsBy park can open at 500. Avoid emergency hiring during setup.
    const openingMonth = snapshot.date.year === 1 && snapshot.date.month === 0;
    const atRisk = minimum !== undefined && snapshot.rating < minimum &&
      (!openingMonth || o.objectiveType === "guestsAndRating" ||
        snapshot.guests >= o.objectiveGuests || snapshot.date.year >= o.objectiveYear);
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
    if (snapshot.parkOpen && (atRisk || snapshot.rating < LOW_RATING_THRESHOLD) &&
      Date.now() - (this.crisisCooldowns.get("low_rating") ?? -Infinity) >= this.crisisCooldownMs) {
      const goal = minimum === undefined ? "" : ` The objective requires at least ${minimum}.`;
      this.triggerCrisis({
        kind: "low_rating",
        cooldownKey: "low_rating",
        summary: `Park rating is ${snapshot.rating}.${goal} ${ratingAdvice(world)}`,
        options: options("Hire an extra handyman", "Inspect guest complaints first"),
        defaultChoice: 2,
      });
    } else if (!wet && previous.size) {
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
    } else if (wet && !previous.size) {
      this.triggerCrisis({
        kind: "rain",
        cooldownKey: "rain",
        summary: `It started raining (${weather})! Guests want umbrellas.`,
        options: options("Jack up umbrella prices to $20 at Information Kiosks", "Keep current prices"),
        defaultChoice: 1,
      });
    } else if (
      snapshot.cash < LOW_CASH_THRESHOLD &&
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
      if (hasTransportAvailable && !hasBuiltTransport && snapshot.parkOpen) {
        const manyTired = guests.totalInPark >= 20 && guests.tiredCount / guests.totalInPark >= 0.25;
        const primaryZone = analysis.zones[0];
        const farQuietZone =
          rides.length >= 2 && primaryZone && analysis.zones.length >= 2
            ? analysis.zones
                .slice(1)
                .find(
                  (z) =>
                    manhattan({ x: primaryZone.centerX, y: primaryZone.centerY }, { x: z.centerX, y: z.centerY }) >=
                      18 &&
                    z.trafficScore <= Math.floor(primaryZone.trafficScore * 0.25) &&
                    (z.rideIds.length > 0 || z.buildableTiles >= 12),
                )
            : undefined;
        if (manyTired || farQuietZone) {
          const reason = manyTired
            ? `${guests.tiredCount}/${guests.totalInPark} guests have low energy.`
            : `${farQuietZone!.name} is far from ${primaryZone!.name} with low foot traffic (${farQuietZone!.trafficScore} vs ${primaryZone!.trafficScore}).`;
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
    if (
      this.activeCrisis ||
      this.building ||
      this.state.mode !== "PARK_DIRECTOR" ||
      this.pendingActions > 0 ||
      this.neuro.hasActiveForce()
    ) {
      if (input.kind === "ride_breakdown" || input.kind === "vehicle_crash") {
        this.neuro.sendContext(input.summary + " Inspect rides when free.", false);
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
    this.activeCrisis = crisis;
    this.emitActivity("neuro_out", `Crisis force #${crisis.eventId}: ${crisis.summary}`);
    this.lastHudStatus = `Event #${crisis.eventId}`;

    this.neuro.forceActions({
      actionNames: ["resolve_event"],
      state: formatCrisisPrompt(crisis),
      query: `Respond to event #${crisis.eventId} by calling resolve_event.`,
      ephemeralContext: true,
      priority: CRISIS_PRIORITY[crisis.kind],
      timeoutMs: this.crisisTimeoutMs,
      onTimeout: async () => {
        if (this.activeCrisis !== crisis || this.stopped) return;
        await this.enqueue(this.beginCrisisResolution(crisis, crisis.defaultChoice, true));
      },
    });
  }

  private beginCrisisResolution(crisis: CrisisEvent, choice: number, timedOut: boolean): () => Promise<void> {
    this.activeCrisis = null;
    if (this.state.mode === "PARK_DIRECTOR") {
      this.neuro.clearForce();
    }
    return async () => {
      const weatherEvent = crisis.kind === "rain" || crisis.kind === "rain_ended";
      const world = weatherEvent || crisis.kind === "low_rating" || !this.world
        ? await this.refreshWorldSafe() : this.world;
      if (crisis.kind === "low_rating" && choice === 1) {
        const { scenario, rating } = world.snapshot;
        if (scenario.status !== "inProgress" || rating >= (requiredRating(scenario.objectiveType) ?? LOW_RATING_THRESHOLD)) {
          await this.report(`Rating alert cleared (rating ${rating}, scenario ${scenario.status}). No hire needed.`);
          return;
        }
      }
      if (weatherEvent && isRaining(world.snapshot.weather.current) !== (crisis.kind === "rain")) {
        await this.report("Weather changed while waiting for a decision. Left umbrella prices alone.");
        return;
      }
      if (crisis.kind === "transport_opportunity" && choice === 1) {
        const catalog = await this.engine.listBuildCatalog("transport_ride", world);
        if (catalog.length > 0) {
          const { itemName, proposals } = await this.engine.proposeSites("transport_ride", catalog[0]!, world);
          if (proposals.length > 0) {
            await this.openMenu("transport_ride", itemName, proposals);
            return;
          }
        }
        await this.report(crisisMessages.noTransportRoutes());
        return;
      }
      const before = crisis.kind === "rain" && choice === 1 ? kioskPrices(world.rides) : undefined;
      const feedback = await this.engine.resolveCrisis(crisis, choice, world);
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
      await this.syncHud(feedback.message, feedback.message);
    };
  }
}

function noop(): void {}

