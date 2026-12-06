import type {
  CameraFocusParams,
  EngineActionResult,
  HudStateParams,
  IpcEvent,
} from "@neuro-coaster/protocol";
import type { NeuroClient } from "../neuro/client.ts";
import type { NeuroActionCall } from "../neuro/types.ts";
import {
  formatBuildCatalog,
  formatCrisisPrompt,
  formatDollars,
  formatInspectReport,
  formatParkBrief,
  formatPlacementMenu,
  type BuildMenuOption,
  type DirectorWorldView,
} from "./presenter.ts";
import {
  getStableActions,
  isBuildCategory,
  isInspectTopic,
  isRecord,
  type BuildCategory,
  type DirectorMode,
} from "./schemas.ts";

export interface SiteProposal {
  choice: number;
  summary: string;
  cost: number;
  cameraTarget: CameraFocusParams;
  payload: unknown;
}

export interface PlacementMenu {
  menuId: number;
  category: BuildCategory;
  itemName: string;
  proposals: SiteProposal[];
}

export interface CrisisOption {
  choice: number;
  label: string;
}

export interface CrisisEvent {
  eventId: number;
  kind: "rain" | "ride_breakdown" | "vehicle_crash" | "low_rating" | "low_cash";
  summary: string;
  options: CrisisOption[];
  defaultChoice: number;
  rideId?: number;
}

export interface ActionExecutionFeedback {
  ok: boolean;
  message: string;
}

export interface ActivityEntry {
  ts: number;
  source: "neuro_in" | "neuro_out" | "engine" | "operator";
  summary: string;
}

export interface DirectorEngine {
  refreshWorld(): Promise<DirectorWorldView>;
  listBuildCatalog(category: BuildCategory, world: DirectorWorldView): Promise<BuildMenuOption[]>;
  proposeSites(
    category: BuildCategory,
    option: BuildMenuOption | null,
    world: DirectorWorldView,
  ): Promise<{ itemName: string; proposals: SiteProposal[] }>;
  commitSite(
    menu: PlacementMenu,
    proposal: SiteProposal,
    opts: { name?: string; priceTenths?: number },
  ): Promise<ActionExecutionFeedback>;
  updateRide(opts: {
    rideId: number;
    status?: "open" | "close" | "test";
    priceTenths?: number;
    name?: string;
  }): Promise<ActionExecutionFeedback>;
  demolishRide(rideId: number): Promise<ActionExecutionFeedback>;
  manageStaff(opts: {
    action: "hire_handyman" | "hire_mechanic" | "hire_security" | "hire_entertainer" | "fire";
    staffId?: number;
  }): Promise<ActionExecutionFeedback>;
  manageFinances(opts: {
    loanDeltaTenths?: number;
    parkEntryFeeTenths?: number;
    researchFocus?: string;
    adCampaign?: string;
  }): Promise<ActionExecutionFeedback>;
  focusCamera(opts: {
    targetType: "ride" | "zone" | "guest" | "entrance";
    targetId?: number;
    world: DirectorWorldView;
  }): Promise<ActionExecutionFeedback>;
  previewCoordinates(target: CameraFocusParams): Promise<void>;
  guestAction(opts: {
    guestId: number;
    action: "rename" | "drop_in_water";
    name?: string;
    world: DirectorWorldView;
  }): Promise<ActionExecutionFeedback>;
  resolveCrisis(crisis: CrisisEvent, choice: number, world: DirectorWorldView): Promise<ActionExecutionFeedback>;
  setGameSpeed(speed: 1 | 2 | 3 | 4): Promise<ActionExecutionFeedback>;
  setPaused(paused: boolean): Promise<ActionExecutionFeedback>;
  setParkOpen?(open: boolean): Promise<ActionExecutionFeedback>;
  updateHud(params: HudStateParams): Promise<void>;
}

export interface ParkDirectorOptions {
  chaosEnabled?: boolean;
  hudVisible?: boolean;
  autoPauseOnModal?: boolean;
  crisisTimeoutMs?: number;
  crisisCooldownMs?: number;
  onManualCamera?: () => void;
  onLog?: (msg: string) => void;
}

export class ParkDirector {
  private readonly neuro: NeuroClient;
  private readonly engine: DirectorEngine;
  private chaosEnabled: boolean;
  private hudVisible: boolean;
  private autoPauseOnModal: boolean;
  private readonly crisisTimeoutMs: number;
  private readonly crisisCooldownMs: number;
  private readonly onManualCamera?: () => void;
  private readonly log: (msg: string) => void;

  private mode: DirectorMode = "PARK_DIRECTOR";
  private world: DirectorWorldView | null = null;
  private activeMenu: PlacementMenu | null = null;
  private activeCrisis: CrisisEvent | null = null;
  private nextMenuId = 1;
  private nextEventId = 1;
  private crisisCooldowns = new Map<string, number>();
  private recentFeed: string[] = [];
  private activityLog: ActivityEntry[] = [];
  private activityListeners = new Set<(entry: ActivityEntry) => void>();
  private unsubscribeAction: (() => void) | null = null;
  private pausedByModal = false;
  private lastHudStatus = "Ready";
  private pendingRefresh: Promise<DirectorWorldView> | null = null;
  private isBuilding = false;
  private actionQueue: Promise<void> = Promise.resolve();
  private stopped = false;

  constructor(
    neuro: NeuroClient,
    engine: DirectorEngine,
    options: ParkDirectorOptions = {},
  ) {
    this.neuro = neuro;
    this.engine = engine;
    this.chaosEnabled = options.chaosEnabled ?? false;
    this.hudVisible = options.hudVisible ?? true;
    this.autoPauseOnModal = options.autoPauseOnModal ?? false;
    this.crisisTimeoutMs = options.crisisTimeoutMs ?? 15_000;
    this.crisisCooldownMs = options.crisisCooldownMs ?? 60_000;
    this.onManualCamera = options.onManualCamera;
    this.log = options.onLog ?? (() => {});
  }

  getMode(): DirectorMode {
    return this.mode;
  }

  getWorldView(): DirectorWorldView | null {
    return this.world;
  }

  getActiveMenu(): PlacementMenu | null {
    return this.activeMenu;
  }

  getActiveCrisis(): CrisisEvent | null {
    return this.activeCrisis;
  }

  getChaosEnabled(): boolean {
    return this.chaosEnabled;
  }

  getHudVisible(): boolean {
    return this.hudVisible;
  }

  getAutoPauseOnModal(): boolean {
    return this.autoPauseOnModal;
  }

  isBuildingRide(): boolean {
    return this.isBuilding;
  }

  isCameraBusy(): boolean {
    return this.isBuilding || this.mode === "PLACEMENT_MODE";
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

  private emitActivity(source: ActivityEntry["source"], summary: string): void {
    const entry: ActivityEntry = { ts: Date.now(), source, summary };
    this.activityLog.unshift(entry);
    if (this.activityLog.length > 100) {
      this.activityLog.pop();
    }
    for (const listener of this.activityListeners) {
      listener(entry);
    }
  }

  async setChaosEnabled(enabled: boolean): Promise<void> {
    if (this.chaosEnabled === enabled) return;
    this.chaosEnabled = enabled;
    this.syncRegisteredActions();
    this.emitActivity("operator", `Chaos mode ${enabled ? "enabled" : "disabled"}`);
    await this.syncHud(this.lastHudStatus);
  }

  async setHudVisible(visible: boolean): Promise<void> {
    this.hudVisible = visible;
    this.emitActivity("operator", `In-window HUD ${visible ? "shown" : "hidden"}`);
    await this.syncHud(this.lastHudStatus);
  }

  setAutoPauseOnModal(enabled: boolean): void {
    this.autoPauseOnModal = enabled;
    this.emitActivity("operator", `Auto-pause on placement ${enabled ? "enabled" : "disabled"}`);
  }

  nudge(message: string): void {
    const trimmed = message.trim();
    if (!trimmed) return;
    this.emitActivity("operator", `Nudge -> Neuro: ${trimmed}`);
    this.neuro.sendContext(`[Stream note]: ${trimmed}`, false);
  }

  async forceCancelPlacement(): Promise<ActionExecutionFeedback> {
    const menu = this.activeMenu;
    if (!menu) {
      return { ok: false, message: "No active placement menu to cancel." };
    }
    this.activeMenu = null;
    this.mode = "PARK_DIRECTOR";
    this.neuro.clearForce();
    await this.leaveModalPauseIfNeeded();
    const msg = `Operator cancelled placing ${menu.itemName}.`;
    this.pushFeed(msg);
    this.emitActivity("operator", msg);
    this.neuro.sendContext(msg, true);
    await this.syncHud(msg, undefined, []);
    return { ok: true, message: msg };
  }

  async forceChooseSite(choice: number): Promise<ActionExecutionFeedback> {
    const menu = this.activeMenu;
    if (!menu) {
      return { ok: false, message: "No active placement menu." };
    }
    const proposal = menu.proposals.find((p) => p.choice === choice);
    if (!proposal) {
      return { ok: false, message: `Invalid site choice #${choice}.` };
    }
    this.isBuilding = true;
    this.activeMenu = null;
    this.mode = "PARK_DIRECTOR";
    this.neuro.clearForce();
    await this.leaveModalPauseIfNeeded();
    this.onManualCamera?.();

    let res: ActionExecutionFeedback;
    try {
      res = await this.engine.commitSite(menu, proposal, {});
      await this.refreshWorldSafe();
    } finally {
      this.isBuilding = false;
      this.onManualCamera?.();
    }
    this.pushFeed(res.message);
    this.emitActivity("operator", `Override build #${choice}: ${res.message}`);
    this.neuro.sendContext(`Operator built ${menu.itemName}: ${res.message}`, true);
    await this.syncHud(res.message);
    return res;
  }

  async start(opts: { waitForNeuro?: boolean } = {}): Promise<void> {
    this.stopped = false;
    this.world = await this.engine.refreshWorld();
    this.unsubscribeAction = this.neuro.onAction((call) => this.handleActionCall(call));
    this.syncRegisteredActions();

    const onConnected = async (): Promise<void> => {
      if (this.stopped || !this.world) return;
      this.syncRegisteredActions();
      const brief = formatParkBrief(this.world);
      this.emitActivity("neuro_out", `Startup brief sent (${this.world.snapshot.parkName})`);
      this.neuro.sendContext(brief, false);
      await this.syncHud("Connected to Neuro");
    };

    if (opts.waitForNeuro === false) {
      await this.syncHud("Waiting for Neuro SDK...");
      void this.neuro.connect().then(() => onConnected());
      return;
    }

    await this.neuro.connect();
    await onConnected();
  }

  stop(): void {
    this.stopped = true;
    this.neuro.clearForce();
    if (this.unsubscribeAction) {
      this.unsubscribeAction();
      this.unsubscribeAction = null;
    }
  }

  private syncRegisteredActions(): void {
    this.neuro.setActions(getStableActions({ chaosEnabled: this.chaosEnabled }));
  }

  private pushFeed(line: string): void {
    this.recentFeed.unshift(line);
    if (this.recentFeed.length > 8) {
      this.recentFeed.pop();
    }
  }

  private async enterModalPauseIfNeeded(): Promise<void> {
    if (!this.autoPauseOnModal || this.pausedByModal) return;
    if (!this.world?.snapshot.paused) {
      const res = await this.engine.setPaused(true);
      if (res.ok) {
        this.pausedByModal = true;
        await this.refreshWorldSafe();
      }
    }
  }

  private async leaveModalPauseIfNeeded(): Promise<void> {
    if (!this.pausedByModal) return;
    this.pausedByModal = false;
    await this.engine.setPaused(false);
    await this.refreshWorldSafe();
  }

  private getActiveMenuHighlightTiles(): Array<{ x: number; y: number }> | undefined {
    if (!this.activeMenu) return undefined;
    const seen = new Set<string>();
    const out: Array<{ x: number; y: number }> = [];
    for (const p of this.activeMenu.proposals) {
      for (const t of p.cameraTarget.highlightTiles ?? []) {
        const k = `${t.x},${t.y}`;
        if (!seen.has(k)) {
          seen.add(k);
          out.push(t);
        }
      }
    }
    return out.length > 0 ? out : undefined;
  }

  async syncHud(
    status = this.lastHudStatus,
    toastMessage?: string,
    highlightOverride?: Array<{ x: number; y: number }>,
  ): Promise<void> {
    this.lastHudStatus = status;
    if (!this.world || this.stopped) return;
    const snap = this.world.snapshot;
    const kpiLine = `${snap.parkName} | ${formatDollars(snap.cash)} | G:${snap.guests} | R:${snap.rating}`;
    const menuLines = this.activeCrisis
      ? [
          `EVENT #${this.activeCrisis.eventId}: ${this.activeCrisis.summary}`,
          ...this.activeCrisis.options.map((o) => `${o.choice}. ${o.label}`),
        ]
      : this.activeMenu
        ? [
            `Build ${this.activeMenu.itemName} (menu ${this.activeMenu.menuId}):`,
            ...this.activeMenu.proposals.map((p) => `${p.choice}. ${p.summary}`),
          ]
        : undefined;
    const highlightTiles = highlightOverride ?? this.getActiveMenuHighlightTiles();

    try {
      await this.engine.updateHud({
        mode: this.mode,
        status,
        kpiLine,
        lines: this.recentFeed.slice(0, 6),
        menuLines,
        visible: this.hudVisible,
        ...(highlightTiles !== undefined ? { highlightTiles } : {}),
        ...(toastMessage
          ? { toast: { title: "Neuro-Coaster", message: toastMessage, durationMs: 4200 } }
          : {}),
      });
    } catch {
      // HUD updates are best-effort.
    }
  }

  async showToast(message: string, title = "Neuro-Coaster"): Promise<void> {
    if (!this.world || this.stopped) return;
    const snap = this.world.snapshot;
    const kpiLine = `${snap.parkName} | ${formatDollars(snap.cash)} | G:${snap.guests} | R:${snap.rating}`;
    try {
      await this.engine.updateHud({
        mode: this.mode,
        status: this.lastHudStatus,
        kpiLine,
        lines: this.recentFeed.slice(0, 6),
        visible: this.hudVisible,
        toast: { title, message, durationMs: 4200 },
      });
    } catch {
      // Best-effort visual toast.
    }
  }

  async refreshWorldSafe(): Promise<DirectorWorldView> {
    if (!this.pendingRefresh) {
      this.pendingRefresh = this.engine
        .refreshWorld()
        .then((w) => {
          this.world = w;
          return w;
        })
        .finally(() => {
          this.pendingRefresh = null;
        });
    }
    return this.pendingRefresh;
  }

  async handlePluginEvent(evt: IpcEvent): Promise<void> {
    if (this.stopped) return;
    if (evt.event === "ride_breakdown") {
      const payload = evt.payload as { rideId?: number; breakdownReason?: string };
      const rideId = typeof payload?.rideId === "number" ? payload.rideId : undefined;
      await this.triggerCrisis({
        kind: "ride_breakdown",
        cooldownKey: `breakdown:${rideId ?? "any"}`,
        summary: `Ride #${rideId ?? "?"} broke down (${payload?.breakdownReason ?? "mechanical fault"})!`,
        rideId,
        options: [
          { choice: 1, label: "Send/hire a mechanic and focus camera" },
          { choice: 2, label: "Close the ride for now" },
        ],
        defaultChoice: 1,
      });
      return;
    }

    if (evt.event === "vehicle_crash") {
      await this.triggerCrisis({
        kind: "vehicle_crash",
        cooldownKey: "vehicle_crash",
        summary: "A ride vehicle crashed!",
        options: [
          { choice: 1, label: "Close and reset any crashed rides" },
          { choice: 2, label: "Leave as-is and inspect park" },
        ],
        defaultChoice: 1,
      });
      return;
    }

    if (evt.event === "day_changed") {
      await this.checkWorldTriggers();
      await this.syncHud();
    }
  }

  async checkWorldTriggers(): Promise<void> {
    if (this.stopped || this.activeCrisis) return;
    const world = await this.refreshWorldSafe();
    const { snapshot } = world;
    const w = snapshot.weather.current;
    if (w === "rain" || w === "heavyRain" || w === "thunder") {
      await this.triggerCrisis({
        kind: "rain",
        cooldownKey: "rain",
        summary: `It started raining (${w})! Guests want umbrellas.`,
        options: [
          { choice: 1, label: "Jack up umbrella prices to $20 at Information Kiosks" },
          { choice: 2, label: "Keep current prices" },
        ],
        defaultChoice: 1,
      });
      return;
    }
    if (snapshot.rating < 450 && snapshot.parkOpen) {
      await this.triggerCrisis({
        kind: "low_rating",
        cooldownKey: "low_rating",
        summary: `Park rating dropped to ${snapshot.rating}!`,
        options: [
          { choice: 1, label: "Hire an extra handyman" },
          { choice: 2, label: "Inspect guest complaints first" },
        ],
        defaultChoice: 1,
      });
      return;
    }
    if (snapshot.cash < 2000 && snapshot.maxBankLoan - snapshot.bankLoan >= 20000) {
      await this.triggerCrisis({
        kind: "low_cash",
        cooldownKey: "low_cash",
        summary: `Cash is low (${formatDollars(snapshot.cash)}).`,
        options: [
          { choice: 1, label: "Borrow $2,000 from bank loan" },
          { choice: 2, label: "Hold off and save cash" },
        ],
        defaultChoice: 2,
      });
    }
  }

  private async triggerCrisis(input: {
    kind: CrisisEvent["kind"];
    cooldownKey: string;
    summary: string;
    options: CrisisOption[];
    defaultChoice: number;
    rideId?: number;
  }): Promise<void> {
    if (this.activeCrisis || this.isBuilding || this.mode !== "PARK_DIRECTOR" || this.neuro.hasActiveForce()) {
      return;
    }
    const now = Date.now();
    const prev = this.crisisCooldowns.get(input.cooldownKey) ?? 0;
    if (now - prev < this.crisisCooldownMs) {
      return;
    }
    this.crisisCooldowns.set(input.cooldownKey, now);

    const eventId = this.nextEventId++;
    const crisis: CrisisEvent = {
      eventId,
      kind: input.kind,
      summary: input.summary,
      options: input.options,
      defaultChoice: input.defaultChoice,
      rideId: input.rideId,
    };
    this.activeCrisis = crisis;
    this.emitActivity("neuro_out", `Crisis force #${eventId}: ${input.summary}`);
    await this.syncHud(`Event #${eventId}`);

    const priority =
      input.kind === "vehicle_crash" || input.kind === "ride_breakdown"
        ? "high"
        : input.kind === "rain"
          ? "medium"
          : "low";

    this.neuro.forceActions({
      actionNames: ["resolve_event"],
      state: formatCrisisPrompt(crisis),
      query: `Respond to event #${eventId} by calling resolve_event.`,
      ephemeralContext: true,
      priority,
      timeoutMs: this.crisisTimeoutMs,
      onTimeout: async () => {
        if (this.activeCrisis?.eventId !== eventId || this.stopped) return;
        await this.applyCrisisResolution(crisis, crisis.defaultChoice, true);
      },
    });
  }

  private async applyCrisisResolution(
    crisis: CrisisEvent,
    choice: number,
    timedOut: boolean,
  ): Promise<void> {
    this.activeCrisis = null;
    this.neuro.clearForce();

    const world = this.world ?? (await this.refreshWorldSafe());
    const feedback = await this.engine.resolveCrisis(crisis, choice, world);
    await this.refreshWorldSafe();
    const prefix = timedOut ? `[Event #${crisis.eventId} timed out -> default #${choice}] ` : "";
    const msg = `${prefix}${feedback.message}`;
    this.pushFeed(msg);
    this.emitActivity("engine", msg);
    this.neuro.sendContext(msg, true);
    await this.syncHud(feedback.message, feedback.message);
  }

  handleActionCall(call: NeuroActionCall): Promise<void> {
    if (this.isBuilding) {
      this.neuro.sendActionResult(
        call.id,
        false,
        "Ride construction is currently in progress; wait until building completes.",
      );
      return Promise.resolve();
    }
    const run = this.actionQueue
      .catch(() => {})
      .then(() => this.executeActionCall(call));
    this.actionQueue = run.catch(() => {});
    return run;
  }

  private async executeActionCall(call: NeuroActionCall): Promise<void> {
    if (this.stopped) {
      this.neuro.sendActionResult(call.id, false, "Director is stopped.");
      return;
    }

    this.emitActivity("neuro_in", `${call.name}(${JSON.stringify(call.rawArgs)})`);

    const args = isRecord(call.rawArgs) ? call.rawArgs : null;
    if (!args) {
      this.neuro.sendActionResult(call.id, false, "Action arguments must be a JSON object.");
      return;
    }

    if (call.name === "resolve_event") {
      await this.handleResolveEvent(call.id, args);
      return;
    }

    if (this.mode === "PLACEMENT_MODE") {
      await this.handlePlacementModeAction(call.id, call.name, args);
      return;
    }

    if (this.mode === "PARK_DIRECTOR") {
      await this.handleParkDirectorAction(call.id, call.name, args);
      return;
    }

    this.neuro.sendActionResult(call.id, false, `Unsupported mode ${this.mode}.`);
  }

  private async handleResolveEvent(id: string, args: Record<string, unknown>): Promise<void> {
    const crisis = this.activeCrisis;
    if (!crisis) {
      this.neuro.sendActionResult(id, false, "No active event to resolve.");
      return;
    }
    const eventId = args.event_id;
    const choice = args.choice;
    if (typeof eventId !== "number" || eventId !== crisis.eventId) {
      this.neuro.sendActionResult(
        id,
        false,
        `Stale or invalid event_id (expected ${crisis.eventId}).`,
      );
      return;
    }
    if (
      typeof choice !== "number" ||
      !crisis.options.some((o) => o.choice === choice)
    ) {
      this.neuro.sendActionResult(id, false, "Invalid choice number for active event.");
      return;
    }

    this.neuro.sendActionResult(id, true, `Resolving event #${crisis.eventId} with option ${choice}.`);
    await this.applyCrisisResolution(crisis, choice, false);
  }

  private async handlePlacementModeAction(
    id: string,
    name: string,
    args: Record<string, unknown>,
  ): Promise<void> {
    const menu = this.activeMenu;
    if (!menu) {
      this.mode = "PARK_DIRECTOR";
      this.neuro.sendActionResult(id, false, "No placement menu is currently open. Call start_build(category, item_number) first.");
      return;
    }

    if (name === "cancel_build") {
      this.neuro.sendActionResult(id, true, `Cancelled building ${menu.itemName}.`);
      this.activeMenu = null;
      this.mode = "PARK_DIRECTOR";
      this.neuro.clearForce();
      await this.leaveModalPauseIfNeeded();
      const msg = `Cancelled ${menu.itemName}`;
      this.pushFeed(msg);
      this.emitActivity("engine", msg);
      await this.syncHud(msg, msg, []);
      return;
    }

    if (name === "preview_site" || name === "choose_site") {
      const menuId = args.menu_id;
      const choice = args.choice;
      if (typeof menuId !== "number" || menuId !== menu.menuId) {
        this.neuro.sendActionResult(
          id,
          false,
          `Stale menu_id (active menu_id is ${menu.menuId}).`,
        );
        return;
      }
      if (typeof choice !== "number" || !Number.isInteger(choice)) {
        this.neuro.sendActionResult(id, false, "choice must be a listed integer.");
        return;
      }
      const proposal = menu.proposals.find((p) => p.choice === choice);
      if (!proposal) {
        this.neuro.sendActionResult(
          id,
          false,
          `Invalid choice ${choice}; pick 1..${menu.proposals.length}.`,
        );
        return;
      }

      if (name === "preview_site") {
        this.neuro.sendActionResult(id, true, `Previewing site #${choice}: ${proposal.summary}`);
        this.onManualCamera?.();
        await this.engine.previewCoordinates(proposal.cameraTarget);
        this.neuro.sendContext(
          `Camera moved to site #${choice} for ${menu.itemName} (menu_id=${menu.menuId}).`,
          true,
        );
        await this.syncHud(
          `Previewing: ${menu.itemName}`,
          `Previewing ${menu.itemName} (Site #${choice})`,
        );
        return;
      }

      const customName = typeof args.name === "string" ? args.name.trim() : undefined;
      const priceTenths =
        typeof args.price_dollars === "number" && Number.isFinite(args.price_dollars)
          ? Math.round(args.price_dollars * 10)
          : undefined;

      this.neuro.sendActionResult(id, true, `Building ${menu.itemName} at site #${choice}.`);
      this.isBuilding = true;
      this.activeMenu = null;
      this.mode = "PARK_DIRECTOR";
      this.neuro.clearForce();
      await this.leaveModalPauseIfNeeded();
      this.onManualCamera?.();
      await this.syncHud(
        `Building: ${menu.itemName}`,
        `Building ${menu.itemName} at Site #${choice}...`,
      );

      try {
        const res = await this.engine.commitSite(menu, proposal, {
          name: customName,
          priceTenths,
        });
        await this.refreshWorldSafe();
        this.isBuilding = false;
        this.onManualCamera?.();
        this.pushFeed(res.message);
        this.emitActivity("engine", res.message);
        this.neuro.sendContext(res.message, true);
        await this.syncHud(res.message, res.message);
        return;
      } finally {
        this.isBuilding = false;
        this.onManualCamera?.();
      }
    }

    this.neuro.sendActionResult(
      id,
      false,
      `Placement menu #${menu.menuId} for ${menu.itemName} is open. Call choose_site, preview_site, or cancel_build first.`,
    );
  }

  private async handleParkDirectorAction(
    id: string,
    name: string,
    args: Record<string, unknown>,
  ): Promise<void> {
    switch (name) {
      case "inspect_park": {
        if (!isInspectTopic(args.topic)) {
          this.neuro.sendActionResult(id, false, "Invalid inspect_park topic.");
          return;
        }
        this.neuro.sendActionResult(id, true, `Inspecting ${args.topic}.`);
        const world = await this.refreshWorldSafe();
        const report = formatInspectReport(args.topic, world);
        this.emitActivity("neuro_out", `Sent ${args.topic} report`);
        this.neuro.sendContext(report, true);
        return;
      }

      case "start_build": {
        if (!isBuildCategory(args.category)) {
          this.neuro.sendActionResult(id, false, "Invalid start_build category.");
          return;
        }
        const itemNumber = args.item_number;
        if (itemNumber !== undefined && (typeof itemNumber !== "number" || !Number.isInteger(itemNumber) || itemNumber < 1)) {
          this.neuro.sendActionResult(id, false, "item_number must be a positive integer.");
          return;
        }

        const world = this.world ?? (await this.refreshWorldSafe());
        const catalog = await this.engine.listBuildCatalog(args.category, world);

        if (args.category !== "path_expansion" && itemNumber === undefined) {
          this.neuro.sendActionResult(id, true, `Listing ${args.category} options.`);
          this.emitActivity("neuro_out", `Listed ${catalog.length} options in ${args.category}`);
          this.neuro.sendContext(formatBuildCatalog(args.category, catalog), true);
          await this.syncHud(this.lastHudStatus, `Browsing ${args.category.replace("_", " ")} options...`);
          return;
        }

        const selectedOption =
          args.category === "path_expansion"
            ? null
            : catalog.find((o) => o.number === itemNumber) ?? null;

        if (args.category !== "path_expansion" && !selectedOption) {
          this.neuro.sendActionResult(
            id,
            false,
            `Unknown item_number ${String(itemNumber)} in ${args.category}.`,
          );
          this.neuro.sendContext(formatBuildCatalog(args.category, catalog), true);
          return;
        }

        this.neuro.sendActionResult(
          id,
          true,
          `Scanning candidate sites for ${selectedOption?.label ?? "path expansion"}.`,
        );

        const freshWorld = await this.refreshWorldSafe();
        const { itemName, proposals } = await this.engine.proposeSites(
          args.category,
          selectedOption,
          freshWorld,
        );

        if (proposals.length === 0) {
          const msg = `No valid build sites found for ${itemName}.`;
          this.pushFeed(msg);
          this.emitActivity("engine", msg);
          this.neuro.sendContext(msg, true);
          return;
        }

        const menuId = this.nextMenuId++;
        this.activeMenu = {
          menuId,
          category: args.category,
          itemName,
          proposals,
        };
        this.mode = "PLACEMENT_MODE";
        await this.enterModalPauseIfNeeded();
        this.onManualCamera?.();

        const menuText = formatPlacementMenu(menuId, itemName, proposals);
        this.emitActivity("neuro_out", `PLACEMENT_MODE for ${itemName} (${proposals.length} sites)`);
        this.neuro.forceActions({
          actionNames: ["choose_site", "preview_site", "cancel_build"],
          state: menuText,
          query: `Choose a site for ${itemName} (menu_id=${menuId}), preview one, or cancel.`,
          ephemeralContext: true,
          priority: "medium",
        });
        this.pushFeed(`Placing ${itemName} (${proposals.length} sites)`);
        await this.syncHud(
          `Choosing site: ${itemName}`,
          `Previewing ${itemName} (${proposals.length} sites)`,
        );
        return;
      }

      case "update_ride": {
        const rideId = args.ride_id;
        if (typeof rideId !== "number" || !Number.isInteger(rideId) || rideId < 0) {
          this.neuro.sendActionResult(id, false, "ride_id must be a non-negative integer.");
          return;
        }
        const status =
          args.status === "open" || args.status === "close" || args.status === "test"
            ? args.status
            : undefined;
        if (args.status !== undefined && !status) {
          this.neuro.sendActionResult(id, false, "status must be open, close, or test.");
          return;
        }
        const priceTenths =
          typeof args.price_dollars === "number" && Number.isFinite(args.price_dollars)
            ? Math.round(args.price_dollars * 10)
            : undefined;
        const rideName = typeof args.name === "string" ? args.name.trim() : undefined;

        this.neuro.sendActionResult(id, true, `Updating ride #${rideId}.`);
        const res = await this.engine.updateRide({
          rideId,
          status,
          priceTenths,
          name: rideName,
        });
        await this.refreshWorldSafe();
        this.pushFeed(res.message);
        this.emitActivity("engine", res.message);
        this.neuro.sendContext(res.message, true);
        await this.syncHud(res.message, res.message);
        return;
      }

      case "demolish_ride": {
        const rideId = args.ride_id;
        if (typeof rideId !== "number" || !Number.isInteger(rideId) || rideId < 0) {
          this.neuro.sendActionResult(id, false, "ride_id must be a non-negative integer.");
          return;
        }
        this.neuro.sendActionResult(id, true, `Demolishing ride #${rideId}.`);
        const res = await this.engine.demolishRide(rideId);
        await this.refreshWorldSafe();
        this.pushFeed(res.message);
        this.emitActivity("engine", res.message);
        this.neuro.sendContext(res.message, true);
        await this.syncHud(res.message, res.message);
        return;
      }

      case "manage_staff": {
        const act = args.action;
        if (
          act !== "hire_handyman" &&
          act !== "hire_mechanic" &&
          act !== "hire_security" &&
          act !== "hire_entertainer" &&
          act !== "fire"
        ) {
          this.neuro.sendActionResult(id, false, "Invalid manage_staff action.");
          return;
        }
        const staffId = typeof args.staff_id === "number" ? args.staff_id : undefined;
        if (act === "fire" && staffId === undefined) {
          this.neuro.sendActionResult(id, false, "staff_id is required when firing staff.");
          return;
        }
        this.neuro.sendActionResult(id, true, `Executing staff action ${act}.`);
        const res = await this.engine.manageStaff({ action: act, staffId });
        await this.refreshWorldSafe();
        this.pushFeed(res.message);
        this.emitActivity("engine", res.message);
        this.neuro.sendContext(res.message, true);
        await this.syncHud(res.message, res.message);
        return;
      }

      case "manage_finances": {
        const loanDeltaTenths =
          typeof args.loan_delta_dollars === "number" && Number.isFinite(args.loan_delta_dollars)
            ? Math.round(args.loan_delta_dollars * 10)
            : undefined;
        const parkEntryFeeTenths =
          typeof args.park_entry_fee_dollars === "number" && Number.isFinite(args.park_entry_fee_dollars)
            ? Math.round(args.park_entry_fee_dollars * 10)
            : undefined;
        const researchFocus =
          typeof args.research_focus === "string" ? args.research_focus : undefined;
        const adCampaign =
          typeof args.ad_campaign === "string" ? args.ad_campaign : undefined;

        this.neuro.sendActionResult(id, true, "Updating park finances.");
        const res = await this.engine.manageFinances({
          loanDeltaTenths,
          parkEntryFeeTenths,
          researchFocus,
          adCampaign,
        });
        await this.refreshWorldSafe();
        this.pushFeed(res.message);
        this.emitActivity("engine", res.message);
        this.neuro.sendContext(res.message, true);
        await this.syncHud(res.message, res.message);
        return;
      }

      case "focus_camera": {
        const tt = args.target_type;
        if (tt !== "ride" && tt !== "zone" && tt !== "guest" && tt !== "entrance") {
          this.neuro.sendActionResult(id, false, "Invalid target_type for focus_camera.");
          return;
        }
        const targetId = typeof args.target_id === "number" ? args.target_id : undefined;
        this.neuro.sendActionResult(id, true, `Focusing camera on ${tt}.`);
        this.onManualCamera?.();
        const world = this.world ?? (await this.refreshWorldSafe());
        const res = await this.engine.focusCamera({
          targetType: tt,
          targetId,
          world,
        });
        this.emitActivity("engine", res.message);
        this.neuro.sendContext(res.message, true);
        await this.showToast(res.message, "Camera Focus");
        return;
      }

      case "guest_action": {
        if (!this.chaosEnabled) {
          this.neuro.sendActionResult(id, false, "guest_action is disabled by stream settings.");
          return;
        }
        const guestId = args.guest_id;
        const act = args.action;
        if (
          typeof guestId !== "number" ||
          !Number.isInteger(guestId) ||
          (act !== "rename" && act !== "drop_in_water")
        ) {
          this.neuro.sendActionResult(id, false, "Invalid guest_action parameters.");
          return;
        }
        const guestName = typeof args.name === "string" ? args.name.trim() : undefined;
        if (act === "rename" && !guestName) {
          this.neuro.sendActionResult(id, false, "name is required when renaming a guest.");
          return;
        }
        this.neuro.sendActionResult(id, true, `Running ${act} on guest #${guestId}.`);
        const world = this.world ?? (await this.refreshWorldSafe());
        const res = await this.engine.guestAction({
          guestId,
          action: act,
          name: guestName,
          world,
        });
        await this.refreshWorldSafe();
        this.pushFeed(res.message);
        this.emitActivity("engine", res.message);
        this.neuro.sendContext(res.message, true);
        await this.syncHud(res.message, res.message);
        return;
      }

      case "choose_site":
      case "preview_site":
      case "cancel_build":
        this.neuro.sendActionResult(
          id,
          false,
          "No placement menu is currently open. Call start_build(category, item_number) first.",
        );
        return;

      default:
        this.neuro.sendActionResult(id, false, `Unknown or unavailable action ${name}.`);
    }
  }
}

export function summarizeEngineErrors(results: EngineActionResult[]): string {
  const err = results.find((r) => !r.ok);
  if (!err) return "ok";
  for (const cand of [err.exception, err.errorMessage, err.errorTitle]) {
    if (typeof cand === "string" && cand.trim().length > 0) {
      return cand.trim();
    }
  }
  return `error ${err.error}`;
}
