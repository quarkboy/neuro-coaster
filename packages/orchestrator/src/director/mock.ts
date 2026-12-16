import { WORK_PROGRESS } from "./live/work.ts";
import { MOTOR_READY } from "./action-queue.ts";
import type net from "node:net";
import { WebSocketServer, type WebSocket } from "ws";

export type MockPlaybook = "balanced" | "coaster_demo";

export interface MockDirectorOptions {
  port?: number;
  host?: string;
  thinkMs?: number;
  stepIntervalMs?: number;
  loop?: boolean;
  /** When true, includes a `custom_coaster` build sequence in the deterministic plan. */
  customCoaster?: boolean;
  /** Playbook profile: `"balanced"` (default park build) or `"coaster_demo"` (fast custom coaster showcase). */
  playbook?: MockPlaybook;
}

const DEMO_THEMES = ["neon", "classic", "pastel", "goth", "wood"] as const;

export interface MockDirectorStats {
  actionsSent: number;
  actionsAccepted: number;
  actionsRejected: number;
  forcesAnswered: number;
  contextsReceived: number;
  /** Landscaping jobs the game reported done ("Furnished ...", "Decorated ..."). */
  furnishJobsDone: number;
  decorateJobsDone: number;
  lastError?: string;
}

interface OutboundFrame {
  game: string;
  command: string;
  data?: Record<string, unknown>;
}

type BuildCat =
  | "gentle_ride"
  | "shop_stall"
  | "thrill_ride"
  | "prebuilt_coaster"
  | "custom_coaster"
  | "transport_ride";

type PlanStep =
  | { type: "browse"; category: BuildCat }
  | { type: "build"; category: BuildCat; itemNumber: number }
  | { type: "hire"; action: "hire_handyman" | "hire_mechanic" }
  | { type: "loan"; deltaDollars: number }
  | { type: "ad"; campaign: "park_ads" }
  | { type: "furnish"; item: "benches_and_bins" | "lamps" }
  | { type: "decorate"; density: "light" | "medium" }
  | { type: "inspect"; topic: "rides" | "finances" | "guests" }
  | { type: "focus"; targetType: "ride" | "zone" | "guest" };

const LOOP_CATEGORIES: ReadonlyArray<"gentle_ride" | "shop_stall" | "thrill_ride" | "prebuilt_coaster"> = [
  "gentle_ride",
  "shop_stall",
  "thrill_ride",
  "prebuilt_coaster",
];

/**
 * Deterministic mock Neuro player speaking the exact Neuro SDK WebSocket protocol.
 * Connects no private backdoors to ParkDirector — interacts solely via WS frames.
 */
export class MockDirector {
  private readonly host: string;
  private readonly requestedPort: number;
  private readonly thinkMs: number;
  private readonly stepIntervalMs: number;
  private readonly loop: boolean;
  private readonly playbook: MockPlaybook;

  private wss: WebSocketServer | null = null;
  private sockets = new Set<WebSocket>();
  private boundPort = 0;

  private registeredActions = new Set<string>();
  private inFlightActionId: string | null = null;
  private awaitingPlacementPrompt = false;
  private awaitingBuildComplete = false;
  /**
   * An accepted action's `action/result` only says it was started; what it did
   * arrives afterwards as context (or a force). Like a real player, wait for
   * that before deciding the next move.
   */
  private awaitingOutcome = false;
  private hasActiveForce = false;
  private actionSeq = 1;
  private buildSeq = 1;
  private timer: NodeJS.Timeout | null = null;
  private forceTimer: NodeJS.Timeout | null = null;
  private closed = false;

  private catalogCounts = new Map<string, number>();
  private buildFailures = new Map<string, number>();
  private activeCategoryInFlight: string | null = null;
  private loopCycle = 0;
  private loopHires = 0;
  private loopBuildOffsets = new Map<string, number>();
  private coasterFixAttempts = 0;
  private coasterAddAttempts = 0;
  private coasterDemoThemeIdx = 0;

  private readonly queue: PlanStep[];
  private queueIdx = 0;

  private stats: MockDirectorStats = {
    actionsSent: 0,
    actionsAccepted: 0,
    actionsRejected: 0,
    forcesAnswered: 0,
    contextsReceived: 0,
    furnishJobsDone: 0,
    decorateJobsDone: 0,
  };

  constructor(options: MockDirectorOptions = {}) {
    this.host = options.host ?? "127.0.0.1";
    this.requestedPort = options.port ?? 0;
    this.thinkMs = options.thinkMs ?? 0;
    this.stepIntervalMs = options.stepIntervalMs ?? 80;
    this.loop = options.loop ?? false;
    this.playbook = options.playbook ?? "balanced";
    this.queue =
      this.playbook === "coaster_demo"
        ? [
            { type: "loan", deltaDollars: 15000 },
            { type: "browse", category: "custom_coaster" },
            { type: "build", category: "custom_coaster", itemNumber: 1 },
            { type: "hire", action: "hire_mechanic" },
            { type: "furnish", item: "benches_and_bins" },
            { type: "decorate", density: "light" },
          ]
        : [
            { type: "browse", category: "gentle_ride" },
            { type: "build", category: "gentle_ride", itemNumber: 1 },
            { type: "browse", category: "shop_stall" },
            { type: "build", category: "shop_stall", itemNumber: 1 },
            { type: "hire", action: "hire_handyman" },
            { type: "hire", action: "hire_mechanic" },
            { type: "browse", category: "thrill_ride" },
            { type: "build", category: "thrill_ride", itemNumber: 1 },
            { type: "loan", deltaDollars: 8000 },
            { type: "browse", category: "prebuilt_coaster" },
            { type: "build", category: "prebuilt_coaster", itemNumber: 1 },
            ...(options.customCoaster
              ? ([
                  { type: "browse", category: "custom_coaster" },
                  { type: "build", category: "custom_coaster", itemNumber: 1 },
                ] satisfies PlanStep[])
              : []),
            // Once there are rides and paths worth it: a way across the park, then the park's upkeep and looks.
            { type: "browse", category: "transport_ride" },
            { type: "build", category: "transport_ride", itemNumber: 1 },
            { type: "furnish", item: "benches_and_bins" },
            // Leave room for scenery cleared by construction in the park-wide net count.
            { type: "decorate", density: "medium" },
            { type: "ad", campaign: "park_ads" },
          ];
  }

  /** True once the opening playbook has been played through and its last action has reported back. */
  isPlaybookDone(): boolean {
    return this.queueIdx >= this.queue.length && this.isIdle();
  }

  private isIdle(): boolean {
    return !(
      this.hasActiveForce ||
      this.awaitingPlacementPrompt ||
      this.awaitingBuildComplete ||
      this.awaitingOutcome ||
      this.inFlightActionId !== null
    );
  }

  getPort(): number {
    return this.boundPort;
  }

  getWsUrl(): string {
    return `ws://${this.host}:${this.boundPort}`;
  }

  getStats(): MockDirectorStats {
    return { ...this.stats };
  }

  async start(): Promise<void> {
    this.closed = false;
    const wss = new WebSocketServer({ host: this.host, port: this.requestedPort });
    this.wss = wss;

    wss.on("connection", (ws) => {
      this.sockets.add(ws);
      ws.on("close", () => this.sockets.delete(ws));
      ws.on("message", (raw) => {
        this.handleFrame(raw.toString("utf8"));
      });
    });

    await new Promise<void>((resolve, reject) => {
      wss.once("error", reject);
      wss.once("listening", () => {
        wss.off("error", reject);
        resolve();
      });
    });

    const addr = wss.address() as net.AddressInfo;
    this.boundPort = addr.port;

    this.timer = setInterval(() => {
      this.step();
    }, this.stepIntervalMs);
    this.timer.unref();
  }

  private handleFrame(raw: string): void {
    let frame: OutboundFrame;
    try {
      frame = JSON.parse(raw) as OutboundFrame;
    } catch {
      return;
    }

    if (frame.command === "startup") {
      this.registeredActions.clear();
      this.inFlightActionId = null;
      this.awaitingPlacementPrompt = false;
      this.awaitingBuildComplete = false;
      this.awaitingOutcome = false;
      this.hasActiveForce = false;
      return;
    }

    if (frame.command === "actions/register") {
      const actions = (frame.data?.actions ?? []) as Array<{ name: string }>;
      for (const a of actions) {
        this.registeredActions.add(a.name);
      }
      return;
    }

    if (frame.command === "actions/unregister") {
      const names = (frame.data?.action_names ?? []) as string[];
      for (const n of names) {
        this.registeredActions.delete(n);
      }
      return;
    }

    if (frame.command === "context") {
      this.stats.contextsReceived++;
      const msg = String(frame.data?.message ?? "");
      // Maintenance progress and periodic briefs can arrive during another
      // action. A brief mentioning "prebuilt" is not a completed build.
      if (msg.startsWith(WORK_PROGRESS) || msg.startsWith("Park: ") ||
          msg.endsWith("Inspect rides when free.")) return;
      if (msg === MOTOR_READY) this.awaitingOutcome = false;
      this.parseCatalogContext(msg);
      if (msg.startsWith("Furnished")) this.stats.furnishJobsDone++;
      if (msg.startsWith("Decorated")) this.stats.decorateJobsDone++;
      if (
        msg.includes("No valid build sites") ||
        msg.includes("Unknown item_number") ||
        msg.includes("No placement menu")
      ) {
        this.awaitingPlacementPrompt = false;
      }
      if (/\b(Built|Extended|Failed|Could not|Missing TD6|Cancelled|Finished|Scrapped)\b/i.test(msg)) {
        this.awaitingBuildComplete = false;
      }
      if (
        (msg.includes("No valid build sites") || msg.includes("Failed to place") || msg.includes("Could not place")) &&
        this.activeCategoryInFlight
      ) {
        const prev = this.buildFailures.get(this.activeCategoryInFlight) ?? 0;
        this.buildFailures.set(this.activeCategoryInFlight, prev + 1);
      }
      return;
    }

    if (frame.command === "action/result") {
      const id = String(frame.data?.id ?? "");
      if (this.inFlightActionId === id) {
        this.inFlightActionId = null;
      }
      if (frame.data?.success === true) {
        this.stats.actionsAccepted++;
      } else {
        this.awaitingPlacementPrompt = false;
        this.awaitingBuildComplete = false;
        this.awaitingOutcome = false;
        this.stats.actionsRejected++;
        this.stats.lastError = String(frame.data?.message ?? "rejected");
      }
      return;
    }

    if (frame.command === "actions/force") {
      this.awaitingPlacementPrompt = false;
      this.awaitingOutcome = false;
      this.hasActiveForce = true;
      const actionNames = (frame.data?.action_names ?? []) as string[];
      const state = String(frame.data?.state ?? "");
      clearTimeout(this.forceTimer ?? undefined);
      this.forceTimer = setTimeout(() => {
        if (this.closed) return;
        this.respondToForce(actionNames, state);
      }, this.thinkMs);
      this.forceTimer.unref();
    }
  }

  private parseCatalogContext(msg: string): void {
    const header = msg.match(/^Available (\w+) options/);
    if (!header) return;
    const cat = header[1];
    const lines = msg.split("\n").slice(1).filter((l) => /^\d+\.\s/.test(l));
    this.catalogCounts.set(cat, lines.length);
  }

  private respondToForce(actionNames: string[], state: string): void {
    if (this.closed || !this.hasActiveForce) return;

    if (actionNames.includes("add_element")) {
      const stepMatch = state.match(/step_id=(\d+)/);
      const stepId = stepMatch ? Number.parseInt(stepMatch[1], 10) : 1;
      const sectionsMatch = state.match(/Sections:\s*(\d+)/);
      const sections = sectionsMatch ? Number.parseInt(sectionsMatch[1], 10) : 0;

      if (state.includes("CIRCUIT CLOSED")) {
        const hasFatal = state.includes("[FATAL]");
        const fixMatch = state.match(/fix_id=(\d+)/);
        if (hasFatal && fixMatch && this.coasterFixAttempts < 3) {
          this.coasterFixAttempts++;
          this.hasActiveForce = false;
          this.sendAction("apply_fix", {
            step_id: stepId,
            fix_id: Number.parseInt(fixMatch[1], 10),
          });
          return;
        }
        this.coasterFixAttempts = 0;
        this.coasterAddAttempts = 0;
        const num = this.buildSeq++;
        this.hasActiveForce = false;
        this.awaitingBuildComplete = true;
        if (this.playbook === "coaster_demo") {
          const colorTheme = DEMO_THEMES[this.coasterDemoThemeIdx++ % DEMO_THEMES.length];
          this.sendAction("finish_coaster", {
            name: `Neuro Coaster ${num}`,
            color_theme: colorTheme,
            open_immediately: true,
            save_td6: true,
          });
        } else {
          this.sendAction("finish_coaster", {
            name: `Mock Custom ${num}`,
            open_immediately: true,
            save_td6: true,
          });
        }
        return;
      }

      const optionLines = state
        .split("\n")
        .map((line) => {
          const m = line.match(/^(\d+)\.\s+(.+)$/);
          return m ? { choice: Number.parseInt(m[1], 10), text: m[2]! } : null;
        })
        .filter((x): x is { choice: number; text: string } => x !== null);

      const closeOpt = optionLines.find((o) => /Close circuit/i.test(o.text));
      const minSectionsBeforeClose = this.playbook === "coaster_demo" ? 4 : 2;
      if (
        closeOpt &&
        (sections >= minSectionsBeforeClose ||
          this.coasterAddAttempts >= 8 ||
          !optionLines.some((o) => o !== closeOpt))
      ) {
        this.hasActiveForce = false;
        this.sendAction("add_element", { step_id: stepId, choice: closeOpt.choice });
        return;
      }

      if (this.coasterAddAttempts >= 12 || optionLines.length === 0) {
        this.coasterFixAttempts = 0;
        this.coasterAddAttempts = 0;
        this.hasActiveForce = false;
        this.sendAction("scrap_coaster", {});
        return;
      }

      this.coasterAddAttempts++;
      const nonClose = optionLines.filter((o) => !/Close circuit/i.test(o.text));
      const clean = nonClose.filter((o) => !/\[WARN:/i.test(o.text));
      const pool = clean.length > 0 ? clean : nonClose;
      const pick =
        sections === 0
          ? (pool.find((o) => /lift/i.test(o.text)) ?? pool[0])
          : sections === 1
            ? (pool.find((o) => /drop/i.test(o.text)) ?? pool[0])
            : this.playbook === "coaster_demo"
              ? sections === 2
                ? (pool.find((o) => /loop|corkscrew|hill|airtime/i.test(o.text)) ??
                  pool.find((o) => /turn|banked/i.test(o.text)) ??
                  pool[0])
                : (pool.find((o) => /turn|banked|hill|helix/i.test(o.text)) ?? pool[0])
              : (pool.find((o) => /hill|turn|loop|banked/i.test(o.text)) ?? pool[0]);

      this.hasActiveForce = false;
      this.sendAction("add_element", { step_id: stepId, choice: pick?.choice ?? 1 });
      return;
    }

    if (actionNames.includes("choose_site")) {
      const m = state.match(/menu_id=(\d+)/);
      const menuId = m ? Number.parseInt(m[1], 10) : 1;
      const num = this.buildSeq++;
      const nameMatch = state.match(/for "([^"]+)"/);
      const baseName = nameMatch ? nameMatch[1].slice(0, 20) : "Attraction";
      this.coasterFixAttempts = 0;
      this.coasterAddAttempts = 0;
      this.hasActiveForce = false;
      this.awaitingBuildComplete = true;
      this.sendAction("choose_site", {
        menu_id: menuId,
        choice: 1,
        name: `Mock ${baseName} ${num}`.slice(0, 32),
      });
      return;
    }

    if (actionNames.includes("resolve_event")) {
      const m = state.match(/event_id=(\d+)/);
      const eventId = m ? Number.parseInt(m[1], 10) : 1;
      this.hasActiveForce = false;
      this.sendAction("resolve_event", {
        event_id: eventId,
        choice: 1,
      });
      return;
    }

    if (actionNames.includes("cancel_build")) {
      this.hasActiveForce = false;
      this.sendAction("cancel_build", {});
    }
  }

  private enqueueLoopWave(): void {
    const cycle = this.loopCycle++;
    if (this.playbook === "coaster_demo") {
      const available = this.catalogCounts.get("custom_coaster") ?? 0;
      const prevOffset = this.loopBuildOffsets.get("custom_coaster") ?? 1;
      const nextItem = available > 0 ? (prevOffset % available) + 1 : 1;
      this.loopBuildOffsets.set("custom_coaster", nextItem);
      this.queue.push({ type: "browse", category: "custom_coaster" });
      this.queue.push({ type: "build", category: "custom_coaster", itemNumber: nextItem });
      this.queue.push({ type: "focus", targetType: "ride" });
      if (cycle % 2 === 0) this.queue.push({ type: "ad", campaign: "park_ads" });
      if (cycle % 3 === 1 && this.loopHires < 4) {
        this.loopHires++;
        this.queue.push({ type: "hire", action: "hire_mechanic" });
      }
      if (cycle % 2 === 1) this.queue.push({ type: "decorate", density: "medium" });
      return;
    }

    const topics: ReadonlyArray<"rides" | "guests" | "finances"> = ["rides", "guests", "finances"];
    this.queue.push({ type: "inspect", topic: topics[cycle % topics.length] });

    const cat = LOOP_CATEGORIES[cycle % LOOP_CATEGORIES.length];
    const available = this.catalogCounts.get(cat) ?? 0;
    const prevOffset = this.loopBuildOffsets.get(cat) ?? 1;
    const nextItem = available > 0 ? (prevOffset % available) + 1 : 1;
    this.loopBuildOffsets.set(cat, nextItem);
    this.queue.push({ type: "browse", category: cat });
    this.queue.push({ type: "build", category: cat, itemNumber: nextItem });

    const focusTargets: ReadonlyArray<"ride" | "zone" | "guest"> = ["ride", "guest", "zone"];
    this.queue.push({ type: "focus", targetType: focusTargets[cycle % focusTargets.length] });

    if (cycle % 3 === 1 && this.loopHires < 6) {
      this.loopHires++;
      this.queue.push({
        type: "hire",
        action: cycle % 2 === 0 ? "hire_mechanic" : "hire_handyman",
      });
    } else if (cycle % 3 === 2) {
      this.queue.push({ type: "ad", campaign: "park_ads" });
    }

    // New paths come with every build; keep them furnished, and dress the entrance now and then.
    if (cycle % 4 === 3) {
      this.queue.push({ type: "furnish", item: cycle % 8 === 3 ? "benches_and_bins" : "lamps" });
    } else if (cycle % 6 === 5) {
      this.queue.push({ type: "decorate", density: "medium" });
    }
  }

  private step(): void {
    if (this.closed || !this.isIdle()) {
      return;
    }
    if (!this.registeredActions.has("start_build")) return;
    if (this.sockets.size === 0) return;

    if (this.queueIdx >= this.queue.length && this.loop) {
      this.enqueueLoopWave();
    }

    while (this.queueIdx < this.queue.length) {
      const next = this.queue[this.queueIdx++];
      if (next.type === "browse") {
        this.activeCategoryInFlight = next.category;
        this.sendAction("start_build", { category: next.category });
        return;
      }

      if (next.type === "build") {
        const available = this.catalogCounts.get(next.category) ?? 0;
        const failures = this.buildFailures.get(next.category) ?? 0;
        const idx =
          this.loop && available > 0
            ? ((next.itemNumber - 1 + failures) % available) + 1
            : next.itemNumber + failures;
        if (available === 0 || idx > available || (this.loop && failures >= Math.max(4, available * 2))) {
          continue;
        }
        this.activeCategoryInFlight = next.category;
        this.awaitingPlacementPrompt = true;
        this.sendAction("start_build", { category: next.category, item_number: idx });
        return;
      }

      if (next.type === "hire") {
        this.sendAction("manage_staff", { action: next.action });
        return;
      }

      if (next.type === "loan") {
        this.sendAction("manage_finances", { loan_delta_dollars: next.deltaDollars });
        return;
      }

      if (next.type === "ad") {
        this.sendAction("manage_finances", { ad_campaign: next.campaign });
        return;
      }

      if (next.type === "furnish") {
        if (!this.registeredActions.has("furnish_area")) continue;
        this.sendAction("furnish_area", { target_type: "whole_park", item: next.item, budget_cap_dollars: 400 });
        return;
      }

      if (next.type === "decorate") {
        if (!this.registeredActions.has("decorate_area")) continue;
        this.sendAction("decorate_area", {
          target_type: "entrance",
          style: "auto",
          density: next.density,
          budget_cap_dollars: 400,
        });
        return;
      }

      if (next.type === "inspect") {
        this.sendAction("inspect_park", { topic: next.topic });
        return;
      }

      if (next.type === "focus") {
        this.sendAction("focus_camera", { target_type: next.targetType });
        return;
      }
    }
  }

  private sendAction(name: string, args: Record<string, unknown>): void {
    const sock = [...this.sockets][this.sockets.size - 1];
    if (!sock || sock.readyState !== sock.OPEN) return;

    const id = `mock-${this.actionSeq++}`;
    this.inFlightActionId = id;
    this.awaitingOutcome = true;
    this.stats.actionsSent++;
    if (
      name === "choose_site" ||
      name === "resolve_event" ||
      name === "add_element" ||
      name === "apply_fix" ||
      name === "finish_coaster"
    ) {
      this.stats.forcesAnswered++;
    }
    sock.send(
      JSON.stringify({
        command: "action",
        data: {
          id,
          name,
          data: JSON.stringify(args),
        },
      }),
    );
  }

  async close(): Promise<void> {
    this.closed = true;
    clearInterval(this.timer ?? undefined);
    clearTimeout(this.forceTimer ?? undefined);
    this.timer = null;
    this.forceTimer = null;
    for (const s of this.sockets) {
      s.terminate();
    }
    this.sockets.clear();
    if (this.wss) {
      await new Promise<void>((resolve) => this.wss!.close(() => resolve()));
      this.wss = null;
    }
  }
}
