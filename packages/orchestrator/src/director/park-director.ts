import { manhattan, type IpcEvent } from "@neuro-coaster/protocol";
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
  low_rating: "low",
  low_cash: "low",
  transport_opportunity: "low",
};

/**
 * Turns Neuro's actions into park management.
 *
 * Each incoming action is validated and answered immediately (Neuro waits on
 * `action/result`), then its slow part runs on a single queue so the game only
 * ever does one thing at a time. Operator overrides and event timeouts use the
 * same queue. What each action does lives in `action-handlers.ts`; this class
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

  constructor(neuro: NeuroClient, engine: DirectorEngine, options: ParkDirectorOptions = {}) {
    this.neuro = neuro;
    this.engine = engine;
    this.settings = options.settings ?? new SettingsStore();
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
      coasterDraft: () => this.getActiveCoasterDraft(),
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
    await this.execChain;
  }

  private sendParkBrief(world: DirectorWorldView, silent: boolean, reason: string): void {
    this.daysSinceBrief = 0;
    this.emitActivity("neuro_out", `${reason} (${world.snapshot.parkName})`);
    this.neuro.sendContext(formatParkBrief(world), silent);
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
    if (this.building) {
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
    if (this.building) return reject(BUILD_IN_PROGRESS_MESSAGE);
    if (!handler.modes.includes(this.state.mode)) return reject(this.wrongModeMessage(handler));
    if (this.pendingActions >= this.maxPendingActions) {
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
    return {
      done: this.enqueue(async () => {
        try {
          await run();
        } catch (err) {
          // The result already said "ok"; make sure Neuro hears that it did not work out.
          this.log(`${call.name} failed: ${errorText(err)}`);
          if (!this.stopped) {
            await this.report(`Failed to complete ${call.name}: ${errorText(err)}`);
          }
        }
      }),
    };
  }

  private wrongModeMessage(handler: ActionHandler): string {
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
      this.neuro.sendContext(message, true);
    }
    this.neuro.forceActions({
      actionNames: [
        "add_element",
        "undo_elements",
        "tune_coaster",
        "apply_fix",
        "finish_coaster",
        "scrap_coaster",
      ],
      state: formatCoasterBuilderState(draft),
      query: draft.isClosed
        ? `Circuit closed for "${draft.rideName}" (step_id=${draft.stepId}). Tune/fix or call finish_coaster.`
        : `Add next element to "${draft.rideName}" (step_id=${draft.stepId}, sections=${draft.sectionCount}).`,
      ephemeralContext: true,
      priority: "medium",
    });
    await this.syncHud(`Coaster Builder: ${draft.rideName}`, message);
  }

  private async applyCoasterResult(
    feedback: CoasterDraftFeedback,
    kind: "update" | "finish",
  ): Promise<void> {
    if (kind === "finish" && feedback.ok && !feedback.draft) {
      if (feedback.rideId !== undefined) {
        this.ownedRideIds.add(feedback.rideId);
      }
      this.transition({ mode: "PARK_DIRECTOR" });
      await this.releaseModalPause();
      await this.report(feedback.message);
      return;
    }
    if (feedback.draft) {
      this.state = { mode: "COASTER_BUILDER", draft: feedback.draft };
      await this.pushCoasterForce(feedback.draft, feedback.message, "engine", true);
      return;
    }
    if (!feedback.ok && this.state.mode === "COASTER_BUILDER") {
      await this.pushCoasterForce(this.state.draft, feedback.message, "engine", true);
      return;
    }
    this.transition({ mode: "PARK_DIRECTOR" });
    await this.releaseModalPause();
    await this.report(feedback.message);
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
  private async report(message: string): Promise<void> {
    await this.refreshWorldSafe();
    this.pushFeed(message);
    this.emitActivity("engine", message);
    this.neuro.sendContext(message, true);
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
    const draft = this.getActiveCoasterDraft();
    if (draft) {
      const rating = draft.sim.ratings
        ? ` | E:${(draft.sim.ratings.excitement / 100).toFixed(1)} I:${(draft.sim.ratings.intensity / 100).toFixed(1)} N:${(draft.sim.ratings.nausea / 100).toFixed(1)}`
        : "";
      const lines = [
        `Draft: ${draft.rideName} (step ${draft.stepId}, ${draft.isClosed ? "CLOSED" : "OPEN"})`,
        `Spd: ${draft.headSpeedMph}mph (max ${draft.sim.maxSpeedMph}) | LatG: ${draft.sim.maxLateralG.toFixed(1)}${rating}`,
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
        this.world = w;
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
        const { rideId, breakdownReason } = evt.payload;
        this.triggerCrisis({
          kind: "ride_breakdown",
          cooldownKey: `breakdown:${rideId}`,
          summary: `Ride #${rideId} broke down (${breakdownReason || "mechanical fault"})!`,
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
        const { rideId, crashIntoType } = evt.payload;
        this.triggerCrisis({
          kind: "vehicle_crash",
          cooldownKey: rideId !== undefined ? `vehicle_crash:${rideId}` : "vehicle_crash",
          summary:
            rideId !== undefined
              ? `Ride #${rideId} vehicle crashed (${crashIntoType || "collision"})!`
              : `A ride vehicle crashed (${crashIntoType || "collision"})!`,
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

  /** Raises an event for conditions that are read off the park state rather than pushed by the game. */
  async checkWorldTriggers(): Promise<void> {
    if (this.stopped || this.activeCrisis) return;
    const world = await this.refreshWorldSafe();
    const { snapshot, guests, rides, research, analysis } = world;
    const weather = snapshot.weather.current;
    const options = (first: string, second: string): CrisisOption[] => [
      { choice: 1, label: first },
      { choice: 2, label: second },
    ];

    if (weather === "rain" || weather === "heavyRain" || weather === "thunder") {
      this.triggerCrisis({
        kind: "rain",
        cooldownKey: "rain",
        summary: `It started raining (${weather})! Guests want umbrellas.`,
        options: options("Jack up umbrella prices to $20 at Information Kiosks", "Keep current prices"),
        defaultChoice: 1,
      });
    } else if (snapshot.rating < LOW_RATING_THRESHOLD && snapshot.parkOpen) {
      this.triggerCrisis({
        kind: "low_rating",
        cooldownKey: "low_rating",
        summary: `Park rating dropped to ${snapshot.rating}!`,
        options: options("Hire an extra handyman", "Inspect guest complaints first"),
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
            ? `${guests.tiredCount}/${guests.totalInPark} guests are tired from walking.`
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
      const world = this.world ?? (await this.refreshWorldSafe());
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
      const feedback = await this.engine.resolveCrisis(crisis, choice, world);
      const prefix = timedOut ? `[Event #${crisis.eventId} timed out -> default #${choice}] ` : "";
      await this.refreshWorldSafe();
      this.pushFeed(`${prefix}${feedback.message}`);
      this.emitActivity("engine", `${prefix}${feedback.message}`);
      this.neuro.sendContext(`${prefix}${feedback.message}`, true);
      await this.syncHud(feedback.message, feedback.message);
    };
  }
}

function noop(): void {}

