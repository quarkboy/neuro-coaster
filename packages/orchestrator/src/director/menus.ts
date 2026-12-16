import { markAction } from "./action-timing.ts";
import { presentDraft, presentCoasterMessage } from "../coaster/guidance.ts";
import type { RideDraftView } from "./live/ride-draft.ts";
import type { CoasterBuilderView } from "../coaster/session.ts";
import type { NeuroClient } from "../neuro/client.ts";
import type { NeuroForcePriority } from "../neuro/types.ts";
import type { SettingsStore } from "../settings.ts";
import { NO_COASTER_MESSAGE, NO_MENU_MESSAGE, type ActionHandler } from "./action-handlers.ts";
import type { CrisisEvent, DirectorEngine, PlacementMenu, SiteProposal } from "./engine.ts";
import { formatCoasterBuilderState, formatCrisisPrompt, formatPlacementMenu } from "./presenter.ts";
import type { DirectorWorldView } from "../world/world-view.ts";
import type { BuildCategory } from "./schemas.ts";
import type { ActivityEntry } from "./park-director.ts";

/** What the director is doing, with the data that only exists in that mode. */
type ModeState =
  | { mode: "PARK_DIRECTOR" }
  | { mode: "PLACEMENT_MODE"; menu: PlacementMenu }
  | { mode: "RIDE_BUILDER"; draft: RideDraftView }
  | { mode: "COASTER_BUILDER"; draft: CoasterBuilderView };

const CRISIS_PRIORITY: Record<CrisisEvent["kind"], NeuroForcePriority> = {
  vehicle_crash: "high",
  ride_breakdown: "high",
  rain: "medium",
  rain_ended: "medium",
  low_rating: "low",
  low_cash: "low",
  transport_opportunity: "low",
};

interface MenuHost {
  onModeChanged(previous: ModeState["mode"], next: ModeState["mode"]): void;
  isStopped(): boolean;
  neuro: Pick<NeuroClient, "forceActions" | "clearForce" | "hasActiveForce" | "sendContext">;
  engine: Pick<DirectorEngine, "endPlacement" | "setPaused">;
  settings: SettingsStore;
  world: () => DirectorWorldView | null;
  refreshWorld: () => Promise<DirectorWorldView>;
  emitActivity: (source: ActivityEntry["source"], summary: string) => void;
  pushFeed: (line: string) => void;
  syncHud: (status: string, message: string) => Promise<void>;
}

/** Owns the current decision and its SDK force. Closing a menu is synchronous
 * so another acknowledgement cannot accept the same choice before cleanup runs. */
export class DirectorMenus {
  private readonly host: MenuHost;
  private state: ModeState = { mode: "PARK_DIRECTOR" };
  private activeCrisis: CrisisEvent | null = null;
  private nextMenuId = 1;
  private pausedByModal = false;
  private pauseCoaster = false;

  constructor(host: MenuHost) {
    this.host = host;
  }

  get mode() { return this.state.mode; }
  get crisis() { return this.activeCrisis; }

  getActiveMenu(): PlacementMenu | null {
    return this.state.mode === "PLACEMENT_MODE" ? this.state.menu : null;
  }

  getActiveRideDraft(): RideDraftView | null {
    return this.state.mode === "RIDE_BUILDER" ? this.state.draft : null;
  }

  getActiveCoasterDraft(): CoasterBuilderView | null {
    return this.state.mode === "COASTER_BUILDER" ? this.state.draft : null;
  }

  wrongModeMessage(handler: ActionHandler): string {
    if (this.state.mode === "RIDE_BUILDER") return `Use edit_ride with step_id=${this.state.draft.stepId}.`;
    if (handler.modes.includes("RIDE_BUILDER")) return 'Start a custom_ride with design="draft" and choose a site first.';
    if (this.state.mode === "PLACEMENT_MODE") {
      const { menu } = this.state;
      return `Placement menu #${menu.menuId} for ${menu.itemName} is open. Call choose_site, preview_site, or cancel_build first.`;
    }
    if (this.state.mode === "COASTER_BUILDER") {
      const { draft } = this.state;
      return `Coaster builder is active for "${draft.rideName}" (step_id=${draft.stepId}). Use the current builder choices.`;
    }
    if (handler.modes.includes("PLACEMENT_MODE")) return NO_MENU_MESSAGE;
    if (handler.modes.includes("COASTER_BUILDER")) return NO_COASTER_MESSAGE;
    return `${handler.def.name} is not available right now.`;
  }

  private transition(next: ModeState): void {
    const prev = this.state;
    this.state = next;
    if (next.mode !== "PARK_DIRECTOR" && this.activeCrisis) {
      this.host.emitActivity(
        "engine",
        `Dismissed unanswered event #${this.activeCrisis.eventId} (superseded by ${next.mode})`,
      );
      this.activeCrisis = null;
    }
    if (prev.mode !== "PARK_DIRECTOR" && prev.mode !== next.mode) this.host.neuro.clearForce();
    if (prev.mode !== next.mode) this.host.onModeChanged(prev.mode, next.mode);
  }

  close(): void {
    this.transition({ mode: "PARK_DIRECTOR" });
  }

  async openMenu(category: BuildCategory, itemName: string, proposals: SiteProposal[], keepRunning = false): Promise<void> {
    this.pauseCoaster = category === "custom_coaster" && !keepRunning;
    const menu: PlacementMenu = { menuId: this.nextMenuId++, category, itemName, proposals };
    this.transition({ mode: "PLACEMENT_MODE", menu });
    await this.enterModalPause(category === "custom_coaster" ? this.pauseCoaster : undefined);
    // Finish asynchronous setup before inviting the next action. A fast reply
    // must not race the previous write while the HUD is still updating.
    if (this.getActiveMenu() !== menu) return;

    this.host.emitActivity("neuro_out", `PLACEMENT_MODE for ${itemName} (${proposals.length} sites)`);
    this.host.pushFeed(`Placing ${itemName} (${proposals.length} sites)`);
    await this.host.syncHud(`Choosing site: ${itemName}`, `Previewing ${itemName} (${proposals.length} sites)`);
    if (this.host.isStopped() || this.getActiveMenu() !== menu) return;
    this.forcePlacement(menu);
  }

  // An accepted preview consumes the SDK force but leaves this same menu open.
  promptPlacement(): void {
    const menu = this.getActiveMenu();
    if (!menu || this.host.isStopped() || this.host.neuro.hasActiveForce()) return;
    this.forcePlacement(menu);
  }

  private forcePlacement(menu: PlacementMenu): void {
    const { itemName, proposals } = menu;
    markAction("reported");
    markAction("prompted");
    this.host.neuro.forceActions({
      actionNames: ["choose_site", "preview_site", "cancel_build"],
      state: formatPlacementMenu(menu.menuId, itemName, proposals),
      query: "Choose a site by number, preview one, or cancel.",
      ephemeralContext: true,
      priority: "medium",
    });
  }

  /** Tidies up what an open menu put in place: stage highlight and the modal pause. */
  async afterMenuClosed(): Promise<void> {
    try {
      await this.host.engine.endPlacement();
    } finally {
      await this.releaseModalPause();
    }
  }

  async releaseModalPause(refresh = true): Promise<void> {
    if (this.pausedByModal) {
      const result = await this.host.engine.setPaused(false);
      if (!result.ok) throw new Error(result.message);
      this.pausedByModal = false;
      if (refresh) await this.host.refreshWorld();
    }
  }

  operatorClockChanged() {
    this.pausedByModal = false;
    this.pauseCoaster = false;
  }

  /** Track edits and sweeping require ticks. Pause again before the next choice,
   * including when the engine throws without replacing the draft. */
  async runDraftWork(run: () => Promise<void>): Promise<void> {
    const draft = this.getActiveCoasterDraft();
    if (!draft || !this.pausedByModal) return run();
    try {
      await this.releaseModalPause(false);
      await run();
    } finally {
      if (!this.host.isStopped() && this.getActiveCoasterDraft() === draft) await this.enterModalPause(this.pauseCoaster);
    }
  }

  private async enterModalPause(enabled = this.host.settings.get().autoPauseOnModal): Promise<void> {
    if (!enabled || this.pausedByModal) return;
    // Use the live toggle result for ownership. The cached world may predate
    // an operator pause or the temporary release for a construction edit.
    const res = await this.host.engine.setPaused(true);
    if (!res.ok) {
      this.host.neuro.sendContext(res.message, true);
      return;
    }
    this.pausedByModal = res.changed;
    await this.host.refreshWorld();
  }

  async showRideDraft(draft: RideDraftView, message: string): Promise<void> {
    this.transition({ mode: "RIDE_BUILDER", draft });
    await this.enterModalPause();
    if (this.getActiveRideDraft() !== draft) return;
    this.host.pushFeed(message);
    this.host.emitActivity("engine", message);
    // The replayable force below carries the outcome with the new choices.
    await this.host.syncHud(`Ride Builder: ${draft.name}`, message);
    if (this.host.isStopped() || this.getActiveRideDraft() !== draft) return;
    markAction("reported");
    markAction("prompted");
    this.host.neuro.forceActions({
      actionNames: ["edit_ride"],
      state: [
        `RIDE_BUILDER: ${draft.name} #${draft.rideId}, step_id=${draft.stepId}`,
        message, draft.position,
        `Recent pieces: ${draft.history.slice(-16).join(" ") || "(start)"}`,
        `Choices: ${draft.choices.join(" ")}`,
      ].join("\n"),
      query: `Choose a piece with edit_ride.${draft.choices.includes("auto") ? " auto attempts a return and opens the ride." : ""} scrap removes the draft.`,
      ephemeralContext: true,
      priority: "medium",
    });
  }

  async enterCoasterBuilder(
    draft: CoasterBuilderView,
    message: string,
    source: ActivityEntry["source"],
  ): Promise<void> {
    this.transition({ mode: "COASTER_BUILDER", draft });
    await this.enterModalPause(this.pauseCoaster);
    if (this.getActiveCoasterDraft() !== draft) return;
    this.host.pushFeed(message);
    this.host.emitActivity(source, message);
    markAction("reported");
    this.host.neuro.sendContext(() => presentCoasterMessage(message, this.host.settings.get().coasterMode));
    await this.host.syncHud(`Coaster Builder: ${draft.rideName}`, message);
    if (this.host.isStopped() || this.getActiveCoasterDraft() !== draft) return;
    this.forceCoasterChoice(draft);
  }

  refreshCoasterForce(): void {
    const draft = this.getActiveCoasterDraft();
    if (draft && this.host.neuro.hasActiveForce()) this.forceCoasterChoice(draft);
  }

  // Staffing consumes the force but leaves the track and step ID unchanged.
  promptCoaster(): void {
    const draft = this.getActiveCoasterDraft();
    if (draft && !this.host.isStopped() && !this.host.neuro.hasActiveForce()) this.forceCoasterChoice(draft);
  }

  private forceCoasterChoice(draft: CoasterBuilderView): void {
    markAction("reported");
    markAction("prompted");
    this.host.neuro.forceActions({
      actionNames: [
        "add_element",
        "undo_elements",
        "tune_coaster",
        "apply_fix",
        "finish_coaster",
        "scrap_coaster",
        "manage_staff",
      ],
      state: formatCoasterBuilderState(draft, this.host.settings.get().coasterMode, this.host.world() ?? undefined),
      query: draft.isClosed ? "Finish or revise the design?" :
        draft.options.length ? "Choose the next element." : "Undo or scrap?",
      ephemeralContext: true,
      priority: "medium",
    });
  }

  showCrisis(crisis: CrisisEvent, timeoutMs: number, resolve: () => Promise<void>): void {
    this.activeCrisis = crisis;
    this.host.emitActivity("neuro_out", `Crisis force #${crisis.eventId}: ${crisis.summary}`);
    markAction("reported");
    markAction("prompted");
    this.host.neuro.forceActions({
      actionNames: ["resolve_event"],
      state: formatCrisisPrompt(crisis),
      query: "Respond with resolve_event(event_id, choice).",
      ephemeralContext: true,
      priority: CRISIS_PRIORITY[crisis.kind],
      timeoutMs,
      onTimeout: async () => {
        if (this.activeCrisis === crisis) await resolve();
      },
    });
  }

  dismissCrisis(): void {
    this.activeCrisis = null;
    if (this.state.mode === "PARK_DIRECTOR") {
      this.host.neuro.clearForce();
    }
  }

  stop(): void {
    this.activeCrisis = null;
    this.host.neuro.clearForce();
  }

  menuLines(): string[] | undefined {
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
      const draft = presentDraft(raw, this.host.settings.get().coasterMode);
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
}
