import {
  PROTOCOL_VERSION,
  TrackElemType,
  dirDelta,
  type EngineActionCall,
  type EngineActionResult,
  type ExecuteBatchResult,
  type GuestsSummary,
  type IpcEvent,
  type IpcMethod,
  type IpcParams,
  type IpcResult,
  type MotorActionEntry,
  type MotorCursorParams,
  type MotorDropdownItem,
  type MotorListItem,
  type MotorLocateParams,
  type MotorPickResult,
  type MotorSeeThrough,
  type MotorUiState,
  type MotorWidgetInfo,
  type MotorWindowInfo,
  type MotorWindowKind,
  type ParkSnapshot,
  type ResearchSummary,
  type RideSummary,
  type ScreenXY,
  type StaffSummary,
  type WorldXYZ,
} from "@neuro-coaster/protocol";
import type { MotorLink } from "../../packages/orchestrator/src/motor/engine.ts";
import type { ManagementLink } from "../../packages/orchestrator/src/motor/management-controls.ts";

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface FakeWidget extends Rect {
  page?: number;
  pressed?: boolean;
  disabled?: boolean;
  hidden?: boolean;
  /** A full click (press and release on the widget). */
  click?: () => void;
  /** Entries shown while the button is held; letting go over one picks it. */
  menu?: () => Array<{ text: string; value?: number; viewOption?: MotorSeeThrough; trackType?: number; pick: () => void }>;
}

interface FakeWindow {
  kind: MotorWindowKind;
  number: number;
  page: number;
  rect: Rect;
  widgets: Record<string, FakeWidget>;
  /** Rows of its list, if it has one: id and the page that lists it. */
  rows?: () => Array<{ id: number; page: number; click: () => void }>;
}

interface FakeRide {
  id: number;
  name: string;
  price: [number, number];
  status: number;
  /** Where it stands in the park; null for one that cannot be clicked there. */
  at: WorldXYZ | null;
  /** Tab of the rides list it is on. */
  listPage: number;
}

interface FakeStaff {
  id: number;
  name: string;
  type: number;
  orders: number;
}

const STAFF_NAMES = ["handyman", "mechanic", "security", "entertainer"] as const;
const WIDGET = { width: 40, height: 14 };

function inside(rect: Rect, p: ScreenXY): boolean {
  return p.x >= rect.left && p.x <= rect.right && p.y >= rect.top && p.y <= rect.bottom;
}

/**
 * A small stand-in for the patched game behind the motor IPC: a toolbar,
 * the management windows with widgets that react to real clicks at their
 * rectangles, a dropdown, the text prompt, a park to click rides in, and
 * the action log. Enough to play the management flows end to end without
 * OpenRCT2. It is also the `ManagementLink` (game state and direct actions).
 */
export class FakeGame implements MotorLink, ManagementLink {
  screen = { width: 1200, height: 800 };
  cursor: ScreenXY = { x: 600, y: 400 };
  captured = false;

  rides: FakeRide[] = [];
  staff: FakeStaff[] = [];
  loan = 100_000;
  maxLoan = 300_000;
  entranceFee = 100;
  research = { funding: 2, priorities: 0b1111111 };
  campaigns: Array<{ type: number; weeks: number }> = [];
  guests: Array<{ id: number; name: string; at: WorldXYZ }> = [];
  /** Orders the game gives a new handyman (it mows by default). */
  defaultHandymanOrders = 15;
  /** When false the price arrows of ride windows are disabled, as in a pay-for-entry park. */
  ridePricesEditable = true;
  cash = 1_000_000;
  /** Landscaping tool state for `FakeGame`. */
  landSize = 1;
  landSurface = -1;
  landPaintMode = false;
  landMountainMode = false;
  clearFlags = 1;
  sceneryItems: Array<{ sceneryType: number; sceneryObject: number; tab: number; name: string }> = [
    { sceneryType: 0, sceneryObject: 2, tab: 0, name: "Oak Tree" },
    { sceneryType: 1, sceneryObject: 4, tab: 1, name: "Wooden Bench" },
  ];
  footpaths: Array<{ x: number; y: number }> = [];
  private additions = new Set<string>();
  terrainSurfaces: Array<{ index: number; name: string }> = [
    { index: 0, name: "Grass" },
    { index: 1, name: "Sand" },
  ];
  blockWorldPickupPlace = false;
  rotation = 0;
  seeThrough: Partial<Record<MotorSeeThrough, boolean>> = {};
  windowSpawnPos: Partial<Record<MotorWindowKind, ScreenXY>> = {};
  occluders: Array<{
    x: number;
    y: number;
    type: MotorPickResult["type"];
    rotations?: number[];
    clearedBy?: MotorSeeThrough;
    pickX?: number;
    pickY?: number;
  }> = [];

  /** Track placement state per ride id for `ride_construction` window simulation. */
  hideBanking = false;
  quarterHelixOnly = false;
  rideTracks = new Map<number, Array<{ x: number; y: number; z: number; direction: number; trackType: number; nextX: number; nextY: number; nextZ: number; nextDir: number }>>();
  construction: {
    ride: number;
    state: "place" | "front";
    direction: number;
    hut: "entrance" | "exit" | null;
    dir: string;
    slope: string;
    bank: string;
    chainLift: boolean;
    specialTrack: number | null;
    brakeSpeed: number;
  } | null = null;

  readonly requests: Array<{ method: IpcMethod; params: unknown }> = [];
  /** Widget clicks that landed, as `kind.key`, in order. */
  readonly clicks: string[] = [];
  /** Calls that came in through `executeBatch`, in order. */
  readonly direct: EngineActionCall[] = [];
  readonly typed: string[] = [];
  readonly log: MotorActionEntry[] = [];
  idle: { enabled: boolean } = { enabled: false };
  private agentIdentity: { agentId: string; agentName: string } = { agentId: "fake", agentName: "FakeAgent" };
  private reservations = new Map<string, { reservationId: string; agentId: string; agentName: string; tiles: Array<{ x: number; y: number }>; label?: string; expiresAt: number }>();

  private readonly listeners = new Set<(evt: IpcEvent) => void>();
  /** Bottom to top. */
  private windows: FakeWindow[] = [];
  private dropdown: { items: Array<MotorDropdownItem & Rect & { viewOption?: MotorSeeThrough; trackType?: number; pick: () => void }> } | null = null;
  private prompt: { text: string; maxLength: number; done: (text: string) => void } | null = null;
  private tool: { window: MotorWindowKind; key: string } | null = null;
  private pressedOn: { window: FakeWindow; key: string } | null = null;
  private dragTool: { window: MotorWindowKind; startY: number } | null = null;
  private dragWindow: { window: FakeWindow; lastX: number; lastY: number } | null = null;
  private pickedGuestId: number | null = null;
  private selectedScenery: { sceneryType: number; sceneryObject: number } | null = null;
  private sceneryTab = 0;
  private nextStaffId = 500;
  private seq = 0;
  private slot = 0;

  constructor() {
    this.windows.push(this.makeToolbar());
  }

  // --- MotorLink -----------------------------------------------------------

  onEvent(listener: (evt: IpcEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async request<M extends IpcMethod>(method: M, params: IpcParams<M>): Promise<IpcResult<M>> {
    this.requests.push({ method, params });
    return this.answer(method, params) as IpcResult<M>;
  }

  count(method: IpcMethod): number {
    return this.requests.filter((r) => r.method === method).length;
  }

  isOpen(kind: MotorWindowKind, number?: number): boolean {
    return this.find(kind, number) !== null;
  }

  openKinds(): MotorWindowKind[] {
    return this.windows.map((w) => w.kind).filter((k) => k !== "top_toolbar");
  }

  /** Actions the windows ran, as `name` strings in order. */
  logged(): string[] {
    return this.log.map((e) => e.action);
  }

  private answer(method: IpcMethod, params: unknown): unknown {
    switch (method) {
      case "motor_capabilities":
        return { available: true, version: 4, screen: this.screen, cursor: { ...this.cursor, visible: true } };
      case "motor_cursor": {
        const p = params as MotorCursorParams;
        const last = p.path.at(-1);
        // Like the plugin: the answer comes first, the animation ends a moment later.
        setImmediate(() => {
          if (last) {
            this.cursor = { x: last.x, y: last.y };
            this.handleDrag(last.x, last.y);
          }
          this.idle.enabled = false;
          if (p.then === "removeAddition" && p.additionTarget) {
            const { x, y, z } = p.additionTarget;
            const picked = this.pick(this.cursor);
            if (picked.type === "path_addition" && picked.x === x && picked.y === y && picked.z === z) {
              this.additions.delete(x + "," + y);
              this.run("footpathadditionremove", { x, y, z }, true);
            }
          } else if (p.then === "click") {
            this.press();
            this.release();
          } else if (p.then === "press") {
            this.press();
          } else if (p.then === "release") {
            this.release();
          }
          this.emit({ id: p.id, cancelled: false, cursor: { ...this.cursor } });
        });
        return { accepted: true };
      }
      case "motor_pan": {
        const p = params as IpcParams<"motor_pan">;
        setImmediate(() => this.emit({ id: p.id, cancelled: false }));
        return { accepted: true };
      }
      case "motor_cancel":
        return { cancelled: [], cursor: { ...this.cursor } };
      case "motor_idle":
        this.idle = { enabled: (params as IpcParams<"motor_idle">).enabled };
        return { accepted: true };
      case "motor_capture":
        this.captured = (params as IpcParams<"motor_capture">).enabled;
        if (this.captured) this.idle.enabled = false;
        return { captured: this.captured };
      case "motor_placement": {
        const { underground } = params as IpcParams<"motor_placement">;
        if (underground !== undefined) this.seeThrough.underground = underground;
        return { captured: this.captured };
      }
      case "motor_world_to_screen": {
        const p = params as IpcParams<"motor_world_to_screen">;
        return { points: p.points.map((point) => ({ ...this.project(point), visible: true })), screen: this.screen };
      }
      case "motor_open_window": {
        const p = params as IpcParams<"motor_open_window">;
        const w = this.open(p.kind, p.id);
        return { window: w ? this.describe(w, false) : null };
      }
      case "motor_inspect_window": {
        const p = params as IpcParams<"motor_inspect_window">;
        const w = this.find(p.kind, p.number);
        return { window: w ? this.describe(w, true) : null };
      }
      case "motor_close_window": {
        const p = params as IpcParams<"motor_close_window">;
        if (p.kind === "dropdown") {
          const had = this.dropdown !== null;
          this.dropdown = null;
          return { closed: had };
        }
        const w = this.find(p.kind, p.number);
        if (w) this.close(w);
        return { closed: w !== null };
      }
      case "motor_ui_state":
        return { state: this.uiState() };
      case "motor_scenery": {
        // The real game clicks under the cursor after checking it is on target.
        const { call } = params as IpcParams<"motor_scenery">;
        if (this.tool?.window !== "scenery") return { status: "unavailable" };
        this.run(call.action, call.args, true);
        return { status: "sent" };
      }
      case "motor_locate":
        return { item: this.locate(params as MotorLocateParams) };
      case "motor_pick":
        return this.pick(params as ScreenXY);
      case "motor_type_text": {
        if (!this.prompt) return { typed: false };
        this.prompt.text = (params as IpcParams<"motor_type_text">).text;
        this.typed.push(this.prompt.text);
        return { typed: true };
      }
      case "motor_actions": {
        const after = (params as IpcParams<"motor_actions">).after;
        return { seq: this.seq, entries: this.log.filter((e) => e.seq > after) };
      }
      case "register_agent": {
        const p = params as IpcParams<"register_agent">;
        this.agentIdentity = { agentId: p.agentId, agentName: p.agentName };
        return { ...this.agentIdentity, connectedAgents: [this.agentIdentity] };
      }
      case "reserve_site": {
        const p = params as IpcParams<"reserve_site">;
        this.reservations.set(p.reservationId, {
          reservationId: p.reservationId,
          agentId: this.agentIdentity.agentId,
          agentName: this.agentIdentity.agentName,
          tiles: p.tiles,
          ...(p.label ? { label: p.label } : {}),
          expiresAt: Date.now() + (p.ttlMs ?? 60_000),
        });
        return { conflicts: [] };
      }
      case "release_site": {
        const p = params as IpcParams<"release_site">;
        if (p.reservationId) {
          const existed = this.reservations.delete(p.reservationId);
          return { released: existed ? 1 : 0 };
        }
        const count = this.reservations.size;
        this.reservations.clear();
        return { released: count };
      }
      case "list_reservations": {
        const p = params as IpcParams<"list_reservations">;
        const now = Date.now();
        const out = [...this.reservations.values()].filter(
          (r) => r.expiresAt > now && (!p.excludeSelf || r.agentId !== this.agentIdentity.agentId),
        );
        return { reservations: out };
      }
      default:
        throw new Error(`FakeGame does not answer ${method}`);
    }
  }

  private emit(payload: { id: number; cancelled: boolean; cursor?: ScreenXY }): void {
    for (const listener of this.listeners) {
      listener({ v: PROTOCOL_VERSION, type: "evt", event: "motor_done", payload });
    }
  }

  // --- ManagementLink ------------------------------------------------------

  async getRides(): Promise<RideSummary[]> {
    return this.rides.map((r) => ({
      id: r.id,
      name: r.name,
      type: 0,
      classification: "ride",
      status: r.status === 1 ? "open" : "closed",
      price: [...r.price],
      excitement: 0,
      intensity: 0,
      nausea: 0,
      runningCost: 0,
      totalProfit: 0,
      totalCustomers: 0,
      downtime: 0,
      stations: r.at ? [{ ...r.at, hasEntrance: true, hasExit: true }] : [],
    }));
  }

  async getStaff(): Promise<StaffSummary[]> {
    return this.staff.map((s) => ({ id: s.id, name: s.name, staffType: STAFF_NAMES[s.type] ?? "handyman", x: 0, y: 0, orders: s.orders }));
  }

  async getSnapshot(): Promise<ParkSnapshot> {
    return { bankLoan: this.loan, maxBankLoan: this.maxLoan, entranceFee: this.entranceFee, cash: this.cash } as ParkSnapshot;
  }

  async getResearch(): Promise<ResearchSummary> {
    return { funding: this.research.funding, priorities: [], inventedRides: [] };
  }

  async getGuestsSummary(): Promise<GuestsSummary> {
    return {
      sampleGuests: this.guests.map((g) => ({ id: g.id, name: g.name, ...g.at, isLost: false })),
    } as unknown as GuestsSummary;
  }

  async executeBatch(calls: EngineActionCall[], stopOnError = true): Promise<ExecuteBatchResult> {
    const results: EngineActionResult[] = [];
    for (const call of calls) {
      this.direct.push(call);
      const entry = this.run(call.action, call.args, false);
      results.push({ ok: entry.ok, error: entry.ok ? 0 : 1, cost: entry.cost, ...(entry.error ? { errorMessage: entry.error } : {}) });
      if (!entry.ok && stopOnError) break;
    }
    return { results, completedCount: results.filter((r) => r.ok).length };
  }

  // --- The game ------------------------------------------------------------

  /** World positions are screen positions here, so tests can read both. */
  private project(point: WorldXYZ): ScreenXY {
    return { x: point.x, y: point.y };
  }

  /** Runs one game action against the fake park and logs it. */
  private run(action: string, args: Record<string, unknown>, _fromWindow: boolean): MotorActionEntry {
    const entry: MotorActionEntry = { seq: ++this.seq, action, args, ok: true, cost: 0 };
    const fail = (why: string): void => {
      entry.ok = false;
      entry.error = why;
    };
    const ride = this.rides.find((r) => r.id === args.ride);
    const member = this.staff.find((s) => s.id === args.id);
    switch (action) {
      case "ridesetprice":
        if (!ride) fail("no such ride");
        else ride.price[args.isPrimaryPrice === false ? 1 : 0] = args.price as number;
        break;
      case "ridesetstatus":
        if (!ride) fail("no such ride");
        else ride.status = args.status as number;
        break;
      case "ridesetname":
        if (!ride) fail("no such ride");
        else ride.name = args.name as string;
        break;
      case "ridedemolish":
        if (!ride) fail("no such ride");
        else {
          this.rides = this.rides.filter((r) => r !== ride);
          const w = this.find("ride", ride.id);
          if (w) this.close(w);
        }
        break;
      case "staffhire": {
        const id = this.nextStaffId++;
        const type = args.staffType as number;
        this.staff.push({ id, name: `${STAFF_NAMES[type]} ${id}`, type, orders: args.staffOrders as number });
        entry.peep = id;
        entry.cost = 500;
        break;
      }
      case "stafffire":
        if (!member) fail("no such staff");
        else {
          this.staff = this.staff.filter((s) => s !== member);
          const w = this.find("staff", member.id);
          if (w) this.close(w);
        }
        break;
      case "staffsetorders":
        if (!member) fail("no such staff");
        else member.orders = args.staffOrders as number;
        break;
      case "staffsetpatrolarea":
        if (!member) fail("no such staff");
        break;
      case "parksetloan": {
        const value = args.value as number;
        if (value > this.maxLoan) fail("Bank refuses to increase your loan!");
        else this.loan = value;
        break;
      }
      case "parksetentrancefee":
        this.entranceFee = args.value as number;
        break;
      case "parksetresearchfunding":
        this.research = { funding: args.fundingAmount as number, priorities: args.priorities as number };
        break;
      case "parkmarketing":
        if (this.campaigns.some((c) => c.type === args.type)) fail("campaign already running");
        else this.campaigns.push({ type: args.type as number, weeks: args.duration as number });
        break;
      case "guestsetname": {
        const guest = this.guests.find((g) => g.id === args.peep);
        if (!guest) fail("no such guest");
        else guest.name = args.name as string;
        break;
      }
      case "peeppickup": {
        const guest = this.guests.find((g) => g.id === args.id);
        if (!guest) fail("no such guest");
        else if (args.type === 0) {
          this.pickedGuestId = guest.id;
        } else if (args.type === 2) {
          this.pickedGuestId = null;
          guest.at = { x: args.x as number, y: args.y as number, z: args.z as number };
          if (this.tool?.window === "guest") this.tool = null;
        } else {
          this.pickedGuestId = null;
        }
        break;
      }
      default:
        break;
    }
    this.log.push(entry);
    return entry;
  }

  private find(kind: MotorWindowKind, number?: number): FakeWindow | null {
    for (let i = this.windows.length - 1; i >= 0; i--) {
      const w = this.windows[i];
      if (w.kind === kind && (number === undefined || w.number === number)) return w;
    }
    return null;
  }

  private close(w: FakeWindow): void {
    this.windows = this.windows.filter((x) => x !== w);
    if (this.tool?.window === w.kind) this.tool = null;
    if (w.kind === "text_input") this.prompt = null;
    if (w.kind === "ride_construction") this.construction = null;
  }

  private open(kind: MotorWindowKind, id?: number): FakeWindow | null {
    const existing = this.find(kind, id);
    if (existing) {
      this.windows = [...this.windows.filter((w) => w !== existing), existing];
      return existing;
    }
    const w = this.make(kind, id);
    if (w) this.windows.push(w);
    return w;
  }

  /** A fresh patch of screen for a window, away from the park's clickable things. */
  private place(columns: number, rows: number): Rect {
    const index = this.slot++ % 6;
    const left = 20 + (index % 3) * 390;
    const top = 420 + Math.floor(index / 3) * 190;
    return { left, top, right: left + columns * (WIDGET.width + 4) + 8, bottom: top + rows * (WIDGET.height + 4) + 8 };
  }

  /** Lays widgets out in a grid inside a new window, leaving a 14px title bar at the top. */
  private build(
    kind: MotorWindowKind,
    number: number,
    specs: Array<[string, Omit<FakeWidget, keyof Rect>]>,
    extra: Partial<Pick<FakeWindow, "rows">> = {},
  ): FakeWindow {
    const columns = 8;
    const baseRect = this.place(columns, Math.ceil((specs.length + 1) / columns) + (extra.rows ? 6 : 0));
    const spawn = this.windowSpawnPos[kind];
    const width = baseRect.right - baseRect.left;
    const height = baseRect.bottom - baseRect.top + 14;
    const left0 = spawn?.x ?? baseRect.left;
    const top0 = spawn?.y ?? baseRect.top;
    const rect: Rect = { left: left0, top: top0, right: left0 + width, bottom: top0 + height };
    const window: FakeWindow = { kind, number, page: 0, rect, widgets: {}, ...extra };
    const all: Array<[string, Omit<FakeWidget, keyof Rect>]> = [["close", { click: () => this.close(window) }], ...specs];
    all.forEach(([key, widget], i) => {
      const left = rect.left + 4 + (i % columns) * (WIDGET.width + 4);
      const top = rect.top + 16 + Math.floor(i / columns) * (WIDGET.height + 4);
      window.widgets[key] = { ...widget, left, top, right: left + WIDGET.width - 1, bottom: top + WIDGET.height - 1 };
    });
    return window;
  }

  private tabs(count: number, window: () => FakeWindow): Array<[string, Omit<FakeWidget, keyof Rect>]> {
    return Array.from({ length: count }, (_, i) => [`tab_${i + 1}`, { click: () => (window().page = i) }]);
  }

  private makeToolbar(): FakeWindow {
    const keys: Array<[string, MotorWindowKind]> = [
      ["rides", "ride_list"],
      ["park", "park"],
      ["staff", "staff_list"],
      ["finances", "finances"],
      ["research", "research"],
      ["land", "land"],
      ["water", "water"],
      ["clear_scenery", "clear_scenery"],
      ["scenery", "scenery"],
    ];
    const window: FakeWindow = { kind: "top_toolbar", number: 0, page: 0, rect: { left: 0, top: 0, right: this.screen.width, bottom: 27 }, widgets: {} };
    window.widgets["rotate_clockwise"] = {
      left: 240,
      top: 0,
      right: 267,
      bottom: 27,
      click: () => {
        this.rotation = (this.rotation + 1) & 3;
      },
    };
    const viewOpts: MotorSeeThrough[] = ["underground", "rides", "vehicles", "vegetation", "scenery", "paths", "supports"];
    window.widgets["view_menu"] = {
      left: 270,
      top: 0,
      right: 297,
      bottom: 27,
      menu: () =>
        viewOpts.map((opt) => ({
          text: opt,
          viewOption: opt,
          pick: () => {
            this.seeThrough[opt] = !this.seeThrough[opt];
          },
        })),
    };
    keys.forEach(([key, kind], i) => {
      window.widgets[key] = {
        left: 300 + i * 30,
        top: 0,
        right: 327 + i * 30,
        bottom: 27,
        click: () => {
          const opened = this.open(kind);
          if (opened && (kind === "land" || kind === "water" || kind === "clear_scenery" || kind === "scenery")) {
            this.tool = { window: kind, key: kind };
          }
        },
      };
    });
    return window;
  }

  private openPrompt(text: string, done: (text: string) => void): void {
    const prompt = { text, maxLength: 32, done };
    this.prompt = prompt;
    const window = this.build("text_input", 0, [
      [
        "ok",
        {
          click: () => {
            this.close(window);
            prompt.done(prompt.text);
          },
        },
      ],
      ["cancel", { click: () => this.close(window) }],
    ]);
    this.windows.push(window);
  }

  private make(kind: MotorWindowKind, id?: number): FakeWindow | null {
    switch (kind) {
      case "ride": {
        const ride = this.rides.find((r) => r.id === id);
        if (!ride) return null;
        const light = (status: number): Omit<FakeWidget, keyof Rect> => ({
          page: 0,
          click: () => void this.run("ridesetstatus", { ride: ride.id, status }, true),
        });
        const price = (index: 0 | 1, delta: number): Omit<FakeWidget, keyof Rect> => ({
          page: 8,
          disabled: !this.ridePricesEditable,
          click: () => void this.run("ridesetprice", { ride: ride.id, price: ride.price[index] + delta, isPrimaryPrice: index === 0 }, true),
        });
        const typed = (index: 0 | 1): Omit<FakeWidget, keyof Rect> => ({
          page: 8,
          disabled: !this.ridePricesEditable,
          click: () =>
            this.openPrompt((ride.price[index] / 10).toFixed(2), (text) => {
              this.run("ridesetprice", { ride: ride.id, price: Math.round(Number(text) * 10), isPrimaryPrice: index === 0 }, true);
            }),
        });
        const window: FakeWindow = this.build("ride", ride.id, [
          ...this.tabs(10, () => window),
          ["close_light", light(0)],
          ["open_light", light(1)],
          ["test_light", light(2)],
          ["rename", { page: 0, click: () => this.openPrompt(ride.name, (name) => void this.run("ridesetname", { ride: ride.id, name }, true)) }],
          [
            "demolish",
            {
              page: 0,
              click: () => {
                const prompt = this.build("ride_prompt", 0, [
                  [
                    "confirm",
                    {
                      click: () => {
                        this.close(prompt);
                        this.run("ridedemolish", { ride: ride.id, modifyType: 0 }, true);
                      },
                    },
                  ],
                  ["cancel", { click: () => this.close(prompt) }],
                ]);
                this.windows.push(prompt);
              },
            },
          ],
          ["primary_price", typed(0)],
          ["primary_price_increase", price(0, 1)],
          ["primary_price_decrease", price(0, -1)],
          ["secondary_price", typed(1)],
          ["secondary_price_increase", price(1, 1)],
          ["secondary_price_decrease", price(1, -1)],
        ]);
        return window;
      }
      case "ride_list": {
        const window: FakeWindow = this.build("ride_list", 0, this.tabs(3, () => window), {
          rows: () => this.rides.map((r) => ({ id: r.id, page: r.listPage, click: () => void this.open("ride", r.id) })),
        });
        return window;
      }
      case "staff_list": {
        const window: FakeWindow = this.build(
          "staff_list",
          0,
          [
            ...this.tabs(4, () => window),
            [
              "hire",
              {
                click: () => {
                  const type = window.page;
                  const orders = type === 0 ? this.defaultHandymanOrders : type === 1 ? 3 : 0;
                  const entry = this.run("staffhire", { autoPosition: true, staffType: type, costumeIndex: 0, staffOrders: orders }, true);
                  if (entry.ok && entry.peep !== undefined) this.open("staff", entry.peep);
                },
              },
            ],
            ["quick_fire", {}],
            [
              "show_patrol_area",
              {
                click: () => {
                  this.tool = this.tool ? null : { window: "staff_list", key: "show_patrol_area" };
                },
              },
            ],
          ],
          {
            rows: () =>
              this.staff.filter((s) => s.type === window.page).map((s) => ({ id: s.id, page: window.page, click: () => void this.open("staff", s.id) })),
          },
        );
        return window;
      }
      case "staff": {
        const member = this.staff.find((s) => s.id === id);
        if (!member) return null;
        const order = (bit: number): Omit<FakeWidget, keyof Rect> => ({
          page: 1,
          hidden: member.type > 1 || (member.type === 1 && bit > 1),
          click: () => void this.run("staffsetorders", { id: member.id, staffOrders: member.orders ^ (1 << bit) }, true),
        });
        const window: FakeWindow = this.build("staff", member.id, [
          ...this.tabs(3, () => window),
          [
            "fire",
            {
              page: 0,
              click: () => {
                const prompt = this.build("staff_fire_prompt", 0, [
                  [
                    "confirm",
                    {
                      click: () => {
                        this.close(prompt);
                        this.run("stafffire", { id: member.id }, true);
                      },
                    },
                  ],
                  ["cancel", { click: () => this.close(prompt) }],
                ]);
                this.windows.push(prompt);
              },
            },
          ],
          ["checkbox_1", order(0)],
          ["checkbox_2", order(1)],
          ["checkbox_3", order(2)],
          ["checkbox_4", order(3)],
        ]);
        return window;
      }
      case "finances": {
        const loan = (delta: number): Omit<FakeWidget, keyof Rect> => ({
          page: 0,
          click: () => void this.run("parksetloan", { value: this.loan + delta }, true),
        });
        const campaign = (type: number): [string, Omit<FakeWidget, keyof Rect>] => [
          `campaign_${type + 1}`,
          {
            page: 4,
            hidden: this.campaigns.some((c) => c.type === type),
            click: () => {
              let weeks = 2;
              let selectedItem = 0;
              const dialog = this.build("new_campaign", 0, [
                [
                  "ride_dropdown",
                  {
                    hidden: type !== 1 && type !== 5,
                    menu: () =>
                      this.rides.map((r) => ({
                        text: r.name,
                        value: r.id,
                        pick: () => {
                          selectedItem = r.id;
                        },
                      })),
                  },
                ],
                ["weeks_increase", { click: () => (weeks = Math.min(12, weeks + 1)) }],
                ["weeks_decrease", { click: () => (weeks = Math.max(2, weeks - 1)) }],
                [
                  "start",
                  {
                    click: () => {
                      this.close(dialog);
                      this.run("parkmarketing", { type, item: selectedItem, duration: weeks }, true);
                    },
                  },
                ],
              ]);
              this.windows.push(dialog);
            },
          },
        ];
        const window: FakeWindow = this.build("finances", 0, [
          ...this.tabs(6, () => window),
          ["loan", { page: 0 }],
          ["loan_increase", loan(10_000)],
          ["loan_decrease", loan(-10_000)],
          ...[0, 1, 2, 3, 4, 5].map(campaign),
        ]);
        return window;
      }
      case "research": {
        const priority = (bit: number): Omit<FakeWidget, keyof Rect> => ({
          page: 1,
          click: () =>
            void this.run("parksetresearchfunding", { priorities: this.research.priorities ^ (1 << bit), fundingAmount: this.research.funding }, true),
        });
        const names = ["transport", "gentle", "roller_coasters", "thrill", "water", "shops", "scenery"];
        const window: FakeWindow = this.build("research", 0, [
          ...this.tabs(2, () => window),
          [
            "research_funding_dropdown",
            {
              page: 1,
              menu: () =>
                ["None", "Minimum", "Normal", "Maximum"].map((text, level) => ({
                  text,
                  pick: () => void this.run("parksetresearchfunding", { priorities: this.research.priorities, fundingAmount: level }, true),
                })),
            },
          ],
          ...names.map((name, bit): [string, Omit<FakeWidget, keyof Rect>] => [`priority_${name}`, priority(bit)]),
        ]);
        return window;
      }
      case "park": {
        const fee = (delta: number): Omit<FakeWidget, keyof Rect> => ({
          page: 3,
          click: () => void this.run("parksetentrancefee", { value: Math.max(0, this.entranceFee + delta) }, true),
        });
        const window: FakeWindow = this.build("park", 0, [
          ...this.tabs(7, () => window),
          [
            "price",
            {
              page: 3,
              click: () =>
                this.openPrompt((this.entranceFee / 10).toFixed(2), (text) => {
                  this.run("parksetentrancefee", { value: Math.round(Number(text) * 10) }, true);
                }),
            },
          ],
          ["price_increase", fee(10)],
          ["price_decrease", fee(-10)],
        ]);
        return window;
      }
      case "guest": {
        const guest = this.guests.find((g) => g.id === id);
        if (!guest) return null;
        const window: FakeWindow = this.build("guest", guest.id, [
          ...this.tabs(7, () => window),
          [
            "pickup",
            {
              page: 0,
              click: () => {
                const entry = this.run("peeppickup", { type: 0, id: guest.id, x: guest.at.x, y: 0, z: 0, playerId: 0 }, true);
                if (entry.ok) this.tool = { window: "guest", key: "pickup" };
              },
            },
          ],
          ["rename", { page: 0, click: () => this.openPrompt(guest.name, (name) => void this.run("guestsetname", { peep: guest.id, name }, true)) }],
        ]);
        return window;
      }
      case "land": {
        this.landSurface = -1;
        this.landPaintMode = false;
        this.landMountainMode = false;
        return this.build("land", 0, [
          ["mountain_mode", { click: () => (this.landMountainMode = !this.landMountainMode) }],
          ["paint_mode", { click: () => (this.landPaintMode = !this.landPaintMode) }],
          ["size", { click: () => this.openPrompt(String(this.landSize), (v) => (this.landSize = Math.max(1, Math.min(64, Number(v) || 1)))) }],
          ["size_increase", { click: () => (this.landSize = Math.min(64, this.landSize + 1)) }],
          ["size_decrease", { click: () => (this.landSize = Math.max(1, this.landSize - 1)) }],
          [
            "floor",
            {
              menu: () =>
                this.terrainSurfaces.map((s) => ({
                  text: s.name,
                  value: s.index,
                  pick: () => {
                    this.landSurface = s.index;
                  },
                })),
            },
          ],
        ]);
      }
      case "water": {
        return this.build("water", 0, [
          ["size", { click: () => this.openPrompt(String(this.landSize), (v) => (this.landSize = Math.max(1, Math.min(64, Number(v) || 1)))) }],
          ["size_increase", { click: () => (this.landSize = Math.min(64, this.landSize + 1)) }],
          ["size_decrease", { click: () => (this.landSize = Math.max(1, this.landSize - 1)) }],
        ]);
      }
      case "clear_scenery": {
        const toggle = (flag: number): Omit<FakeWidget, keyof Rect> => ({
          click: () => {
            this.clearFlags ^= flag;
          },
        });
        return this.build("clear_scenery", 0, [
          ["size", { click: () => this.openPrompt(String(this.landSize), (v) => (this.landSize = Math.max(1, Math.min(64, Number(v) || 1)))) }],
          ["size_increase", { click: () => (this.landSize = Math.min(64, this.landSize + 1)) }],
          ["size_decrease", { click: () => (this.landSize = Math.max(1, this.landSize - 1)) }],
          ["small_scenery", toggle(1)],
          ["large_scenery", toggle(2)],
          ["footpath", toggle(4)],
          ["walls", toggle(8)],
          ["footpath_additions", toggle(16)],
        ]);
      }
      case "scenery": {
        const itemsForTab = () => this.sceneryItems.filter((s) => s.tab === this.sceneryTab);
        const window: FakeWindow = this.build(
          "scenery",
          0,
          [
            ["repaint", {}],
            ["eyedropper", {}],
            ["build_cluster", {}],
            ...Array.from({ length: 2 }, (_, t): [string, Omit<FakeWidget, keyof Rect>] => [
              `tab_${t + 1}`,
              { click: () => (this.sceneryTab = t) },
            ]),
          ],
          {
            rows: () =>
              itemsForTab().map((item) => ({
                id: item.sceneryObject,
                page: 0,
                click: () => {
                  this.selectedScenery = { sceneryType: item.sceneryType, sceneryObject: item.sceneryObject };
                },
              })),
          },
        );
        return window;
      }
      case "ride_construction": {
        const ride = this.rides.find((r) => r.id === id);
        if (!ride) return null;
        const placed = this.rideTracks.get(ride.id) ?? [];
        const hasTracks = placed.length > 0;
        const head = placed.at(-1);
        this.construction = {
          ride: ride.id,
          state: hasTracks ? "front" : "place",
          direction: head ? head.nextDir : 0,
          hut: null,
          dir: "straight",
          slope: "level",
          bank: "bank_straight",
          chainLift: false,
          specialTrack: null,
          brakeSpeed: 8,
        };
        if (!hasTracks) {
          this.tool = { window: "ride_construction", key: "construct" };
        }
        const setDir = (dir: string): Omit<FakeWidget, keyof Rect> => ({
          click: () => {
            if (!this.construction) return;
            this.construction.state = this.rideTracks.get(ride.id)?.length ? "front" : "place";
            this.construction.hut = null;
            if (dir === "straight" && this.construction.dir !== "straight") {
              this.construction.bank = "bank_straight";
            }
            this.construction.dir = dir;
            this.construction.specialTrack = null;
          },
        });
        const setSlope = (slope: string): Omit<FakeWidget, keyof Rect> => ({
          click: () => {
            if (!this.construction) return;
            this.construction.state = "front";
            this.construction.hut = null;
            this.construction.slope = slope;
            this.construction.specialTrack = null;
            if (slope === "slope_up_steep" || slope === "slope_down_steep") {
              const up = slope === "slope_up_steep";
              if (this.construction.dir === "left_curve_small" && this.construction.bank === "bank_left") {
                this.construction.specialTrack = up
                  ? TrackElemType.LEFT_HALF_BANKED_HELIX_UP_SMALL
                  : TrackElemType.LEFT_HALF_BANKED_HELIX_DOWN_SMALL;
              } else if (this.construction.dir === "right_curve_small" && this.construction.bank === "bank_right") {
                this.construction.specialTrack = up
                  ? TrackElemType.RIGHT_HALF_BANKED_HELIX_UP_SMALL
                  : TrackElemType.RIGHT_HALF_BANKED_HELIX_DOWN_SMALL;
              } else if (this.construction.dir === "left_curve" && this.construction.bank === "bank_left") {
                this.construction.specialTrack = this.quarterHelixOnly
                  ? up
                    ? TrackElemType.LEFT_QUARTER_BANKED_HELIX_LARGE_UP
                    : TrackElemType.LEFT_QUARTER_BANKED_HELIX_LARGE_DOWN
                  : up
                    ? TrackElemType.LEFT_HALF_BANKED_HELIX_UP_LARGE
                    : TrackElemType.LEFT_HALF_BANKED_HELIX_DOWN_LARGE;
              } else if (this.construction.dir === "right_curve" && this.construction.bank === "bank_right") {
                this.construction.specialTrack = this.quarterHelixOnly
                  ? up
                    ? TrackElemType.RIGHT_QUARTER_BANKED_HELIX_LARGE_UP
                    : TrackElemType.RIGHT_QUARTER_BANKED_HELIX_LARGE_DOWN
                  : up
                    ? TrackElemType.RIGHT_HALF_BANKED_HELIX_UP_LARGE
                    : TrackElemType.RIGHT_HALF_BANKED_HELIX_DOWN_LARGE;
              }
            }
          },
        });
        const setBank = (bank: string): Omit<FakeWidget, keyof Rect> => ({
          click: () => {
            if (!this.construction) return;
            this.construction.state = "front";
            this.construction.hut = null;
            this.construction.bank = bank;
            this.construction.specialTrack = null;
          },
        });
        const specialChoices: Array<{ text: string; trackType: number }> = [
          { text: "Station Platform", trackType: TrackElemType.END_STATION },
          { text: "Vertical Loop (Left)", trackType: TrackElemType.LEFT_VERTICAL_LOOP },
          { text: "Vertical Loop (Right)", trackType: TrackElemType.RIGHT_VERTICAL_LOOP },
          { text: "Brakes", trackType: TrackElemType.BRAKES },
          { text: "Booster", trackType: TrackElemType.BOOSTER },
          { text: "Block Brakes", trackType: TrackElemType.BLOCK_BRAKES },
        ];
        const setHut = (hut: "entrance" | "exit"): Omit<FakeWidget, keyof Rect> => ({
          click: () => {
            if (!this.construction) return;
            this.construction.hut = hut;
            this.tool = { window: "ride_construction", key: hut };
          },
        });
        return this.build("ride_construction", ride.id, [
          ["left_curve_very_small", setDir("left_curve_very_small")],
          ["left_curve_small", setDir("left_curve_small")],
          ["left_curve", setDir("left_curve")],
          ["left_curve_large", setDir("left_curve_large")],
          ["straight", setDir("straight")],
          ["right_curve_large", setDir("right_curve_large")],
          ["right_curve", setDir("right_curve")],
          ["right_curve_small", setDir("right_curve_small")],
          ["right_curve_very_small", setDir("right_curve_very_small")],
          [
            "special_track_dropdown",
            {
              menu: () =>
                specialChoices.map((s) => ({
                  text: s.text,
                  trackType: s.trackType,
                  pick: () => {
                    if (!this.construction) return;
                    this.construction.state = "front";
                    this.construction.hut = null;
                    this.construction.specialTrack = s.trackType;
                    if (s.trackType === TrackElemType.LEFT_VERTICAL_LOOP || s.trackType === TrackElemType.RIGHT_VERTICAL_LOOP) {
                      this.construction.chainLift = false;
                    }
                  },
                })),
            },
          ],
          ["slope_down_vertical", setSlope("slope_down_vertical")],
          ["slope_down_steep", setSlope("slope_down_steep")],
          ["slope_down", setSlope("slope_down")],
          ["level", setSlope("level")],
          ["slope_up", setSlope("slope_up")],
          ["slope_up_steep", setSlope("slope_up_steep")],
          ["slope_up_vertical", setSlope("slope_up_vertical")],
          [
            "chain_lift",
            {
              click: () => {
                if (this.construction) this.construction.chainLift = !this.construction.chainLift;
              },
            },
          ],
          ["bank_left", { ...setBank("bank_left"), ...(this.hideBanking ? { hidden: true, disabled: true } : {}) }],
          ["bank_straight", { ...setBank("bank_straight"), ...(this.hideBanking ? { hidden: true, disabled: true } : {}) }],
          ["bank_right", { ...setBank("bank_right"), ...(this.hideBanking ? { hidden: true, disabled: true } : {}) }],
          [
            "construct",
            {
              click: () => {
                const pv = this.constructionPreview();
                if (!this.construction || !pv || !pv.valid) return;
                const delta = dirDelta(pv.direction);
                const list = this.rideTracks.get(ride.id) ?? [];
                let nx = pv.x + delta.dx * 32;
                let ny = pv.y + delta.dy * 32;
                let nz = pv.z;
                let ndir = pv.direction;
                if (pv.trackType === TrackElemType.UP_25) nz += 16;
                else if (pv.trackType === TrackElemType.DOWN_25) nz -= 16;
                else if (
                  pv.trackType === TrackElemType.LEFT_QUARTER_TURN_1_TILE ||
                  pv.trackType === TrackElemType.LEFT_QUARTER_TURN_3_TILES ||
                  pv.trackType === TrackElemType.LEFT_BANKED_QUARTER_TURN_3_TILES ||
                  pv.trackType === TrackElemType.LEFT_QUARTER_TURN_5_TILES ||
                  pv.trackType === TrackElemType.BANKED_LEFT_QUARTER_TURN_5_TILES
                ) {
                  ndir = (ndir + 3) & 3;
                } else if (
                  pv.trackType === TrackElemType.RIGHT_QUARTER_TURN_1_TILE ||
                  pv.trackType === TrackElemType.RIGHT_QUARTER_TURN_3_TILES ||
                  pv.trackType === TrackElemType.RIGHT_BANKED_QUARTER_TURN_3_TILES ||
                  pv.trackType === TrackElemType.RIGHT_QUARTER_TURN_5_TILES ||
                  pv.trackType === TrackElemType.BANKED_RIGHT_QUARTER_TURN_5_TILES
                ) {
                  ndir = (ndir + 1) & 3;
                } else if (
                  pv.trackType === TrackElemType.LEFT_HALF_BANKED_HELIX_UP_SMALL ||
                  pv.trackType === TrackElemType.RIGHT_HALF_BANKED_HELIX_UP_SMALL ||
                  pv.trackType === TrackElemType.LEFT_HALF_BANKED_HELIX_UP_LARGE ||
                  pv.trackType === TrackElemType.RIGHT_HALF_BANKED_HELIX_UP_LARGE
                ) {
                  ndir = (ndir + 2) & 3;
                  nz += 32;
                } else if (
                  pv.trackType === TrackElemType.LEFT_HALF_BANKED_HELIX_DOWN_SMALL ||
                  pv.trackType === TrackElemType.RIGHT_HALF_BANKED_HELIX_DOWN_SMALL ||
                  pv.trackType === TrackElemType.LEFT_HALF_BANKED_HELIX_DOWN_LARGE ||
                  pv.trackType === TrackElemType.RIGHT_HALF_BANKED_HELIX_DOWN_LARGE
                ) {
                  ndir = (ndir + 2) & 3;
                  nz -= 32;
                } else if (pv.trackType === TrackElemType.LEFT_QUARTER_BANKED_HELIX_LARGE_UP) {
                  ndir = (ndir + 3) & 3;
                  nz += 16;
                } else if (pv.trackType === TrackElemType.RIGHT_QUARTER_BANKED_HELIX_LARGE_UP) {
                  ndir = (ndir + 1) & 3;
                  nz += 16;
                } else if (pv.trackType === TrackElemType.LEFT_QUARTER_BANKED_HELIX_LARGE_DOWN) {
                  ndir = (ndir + 3) & 3;
                  nz -= 16;
                } else if (pv.trackType === TrackElemType.RIGHT_QUARTER_BANKED_HELIX_LARGE_DOWN) {
                  ndir = (ndir + 1) & 3;
                  nz -= 16;
                }
                list.push({
                  x: pv.x,
                  y: pv.y,
                  z: pv.z,
                  direction: pv.direction,
                  trackType: pv.trackType,
                  nextX: nx,
                  nextY: ny,
                  nextZ: nz,
                  nextDir: ndir,
                });
                this.rideTracks.set(ride.id, list);
                this.construction.direction = ndir;
                this.run(
                  "trackplace",
                  {
                    ride: ride.id,
                    x: pv.x,
                    y: pv.y,
                    z: pv.z,
                    direction: pv.direction,
                    trackType: pv.trackType,
                    brakeSpeed: pv.brakeSpeed,
                    trackPlaceFlags: pv.chainLift ? 1 : 0,
                  },
                  true,
                );
              },
            },
          ],
          [
            "demolish",
            {
              click: () => {
                if (!this.construction) return;
                const list = this.rideTracks.get(ride.id) ?? [];
                const last = list.pop();
                if (!last) return;
                this.rideTracks.set(ride.id, list);
                const prevHead = list.at(-1);
                this.construction.direction = last.direction;
                if (!prevHead) {
                  this.construction.state = "place";
                }
                this.run(
                  "trackremove",
                  {
                    x: last.x,
                    y: last.y,
                    z: last.z,
                    direction: last.direction,
                    trackType: last.trackType,
                    sequence: 0,
                  },
                  true,
                );
              },
            },
          ],
          ["previous_section", {}],
          ["next_section", {}],
          ["entrance", setHut("entrance")],
          ["exit", setHut("exit")],
          [
            "rotate",
            {
              click: () => {
                if (this.construction) this.construction.direction = (this.construction.direction + 1) & 3;
              },
            },
          ],
          [
            "speed_up",
            {
              click: () => {
                if (this.construction) this.construction.brakeSpeed = Math.min(30, this.construction.brakeSpeed + 2);
              },
            },
          ],
          [
            "speed_down",
            {
              click: () => {
                if (this.construction) this.construction.brakeSpeed = Math.max(2, this.construction.brakeSpeed - 2);
              },
            },
          ],
        ]);
      }
      default:
        return null;
    }
  }

  private pressedState(window: FakeWindow, key: string): boolean {
    if (window.kind === "staff" && key.startsWith("checkbox_")) {
      const member = this.staff.find((s) => s.id === window.number);
      return !!member && (member.orders & (1 << (Number(key.slice(9)) - 1))) !== 0;
    }
    if (window.kind === "research" && key.startsWith("priority_")) {
      const bit = ["transport", "gentle", "roller_coasters", "thrill", "water", "shops", "scenery"].indexOf(key.slice(9));
      return (this.research.priorities & (1 << bit)) !== 0;
    }
    if (key === "show_patrol_area") return this.tool?.key === "show_patrol_area";
    if (window.kind === "land" && key === "paint_mode") return this.landPaintMode;
    if (window.kind === "land" && key === "mountain_mode") return this.landMountainMode;
    if (window.kind === "clear_scenery") {
      const bitMap: Record<string, number> = { small_scenery: 1, large_scenery: 2, footpath: 4, walls: 8, footpath_additions: 16 };
      if (key in bitMap) return (this.clearFlags & bitMap[key]!) !== 0;
    }
    if (window.kind === "ride_construction" && this.construction) {
      if (key === "chain_lift") return this.construction.chainLift;
      if (key === this.construction.dir || key === this.construction.slope || key === this.construction.bank) return true;
      if (key === "entrance") return this.construction.hut === "entrance";
      if (key === "exit") return this.construction.hut === "exit";
    }
    return window.widgets[key]?.pressed === true;
  }

  private describe(window: FakeWindow, withWidgets: boolean): MotorWindowInfo {
    const info: MotorWindowInfo = {
      kind: window.kind,
      number: window.number,
      x: window.rect.left,
      y: window.rect.top,
      width: window.rect.right - window.rect.left + 1,
      height: window.rect.bottom - window.rect.top + 1,
      page: window.page,
    };
    if (!withWidgets) return info;
    info.widgets = {};
    for (const [key, widget] of Object.entries(window.widgets)) {
      const onPage = widget.page === undefined || widget.page === window.page;
      const entry: MotorWidgetInfo = { onPage };
      if (widget.page !== undefined) entry.page = widget.page;
      if (onPage) {
        Object.assign(entry, {
          left: widget.left,
          top: widget.top,
          right: widget.right,
          bottom: widget.bottom,
          isVisible: widget.hidden !== true,
          isDisabled: widget.disabled === true,
          isPressed: this.pressedState(window, key),
        });
      }
      info.widgets[key] = entry;
    }
    return info;
  }

  private rowRect(window: FakeWindow, index: number): Rect {
    const top = window.rect.bottom - 6 * (WIDGET.height + 4) + index * 12;
    return { left: window.rect.left + 6, top, right: window.rect.right - 20, bottom: top + 9 };
  }

  private locate(params: MotorLocateParams): MotorListItem | null {
    if (params.kind === "dropdown") {
      if (!this.dropdown) return null;
      const index =
        params.index ??
        this.dropdown.items.findIndex((item) => {
          if (params.viewOption !== undefined) return item.viewOption === params.viewOption;
          if (params.terrainSurface !== undefined) return item.value === params.terrainSurface;
          if (params.trackType !== undefined) return item.trackType === params.trackType;
          return params.text !== undefined ? item.text.toLowerCase() === params.text.toLowerCase() : item.value === params.value;
        });
      const item = this.dropdown.items[index];
      if (!item) return null;
      return { page: 0, index, visible: true, ready: !item.disabled, left: item.left, top: item.top, right: item.right, bottom: item.bottom };
    }
    const window = this.find(params.kind);
    if (params.kind === "scenery") {
      if (!window) return null;
      const found = this.sceneryItems.find(
        (s) => s.sceneryType === params.sceneryType && s.sceneryObject === params.sceneryObject,
      );
      if (!found) return null;
      if (params.tab) {
        const tw = window.widgets[`tab_${found.tab + 1}`];
        return tw
          ? { page: found.tab, index: found.tab, visible: true, ready: true, left: tw.left, top: tw.top, right: tw.right, bottom: tw.bottom }
          : null;
      }
      if (this.sceneryTab !== found.tab) {
        return { page: found.tab, index: -1, visible: false, ready: true };
      }
      const inTab = this.sceneryItems.filter((s) => s.tab === found.tab);
      const idx = inTab.indexOf(found);
      return { page: found.tab, index: idx, visible: true, ready: true, ...this.rowRect(window, idx) };
    }
    if (!window?.rows) return null;
    const rows = window.rows().filter((row) => row.page === window.page);
    const index = rows.findIndex((row) => row.id === params.id);
    if (index < 0) return { page: window.page, index: -1, visible: false, ready: true };
    return { page: window.page, index, visible: true, ready: true, ...this.rowRect(window, index) };
  }

  /** The topmost window under a point. */
  private windowAt(point: ScreenXY): FakeWindow | null {
    for (let i = this.windows.length - 1; i >= 0; i--) {
      if (inside(this.windows[i].rect, point)) return this.windows[i];
    }
    return null;
  }

  private rideAt(point: ScreenXY): FakeRide | null {
    return this.rides.find((r) => r.at && Math.abs(r.at.x - point.x) <= 10 && Math.abs(r.at.y - point.y) <= 10) ?? null;
  }

  private pick(point: ScreenXY): MotorPickResult {
    const cover = this.windowAt(point);
    if (cover) return { type: "none", overWorld: false, window: cover.kind, windowNumber: cover.number };
    const ride = this.rideAt(point);
    if (ride) return { type: "ride", overWorld: true, x: point.x, y: point.y, z: 0, ride: ride.id, ghost: false };
    const tx = Math.floor(point.x / 32) * 32;
    const ty = Math.floor(point.y / 32) * 32;
    const occ = this.occluders.find(
      (o) =>
        o.x === tx &&
        o.y === ty &&
        (!o.rotations || o.rotations.includes(this.rotation)) &&
        !(o.clearedBy && this.seeThrough[o.clearedBy]),
    );
    if (occ) {
      return { type: occ.type, overWorld: true, x: occ.pickX ?? tx + 32, y: occ.pickY ?? ty + 32, z: 0 };
    }
    if (this.additions.has(tx + "," + ty) && point.x % 32 >= 20) {
      return { type: "path_addition", overWorld: true, x: tx, y: ty, z: 0 };
    }
    const onPath = this.footpaths.some((p) => p.x === tx && p.y === ty);
    return { type: onPath ? "footpath" : "terrain", overWorld: true, x: tx, y: ty, z: 0 };
  }

  private constructionPreview(): {
    valid: boolean;
    trackType: number;
    direction: number;
    x: number;
    y: number;
    z: number;
    chainLift: boolean;
    brakeSpeed: number;
  } | null {
    const c = this.construction;
    if (!c || c.state !== "front") return null;
    const head = (this.rideTracks.get(c.ride) ?? []).at(-1);
    if (!head) return null;

    let trackType: number = TrackElemType.FLAT;
    if (c.specialTrack !== null) {
      trackType = c.specialTrack;
    } else if (c.dir === "left_curve_very_small") {
      trackType = TrackElemType.LEFT_QUARTER_TURN_1_TILE;
    } else if (c.dir === "right_curve_very_small") {
      trackType = TrackElemType.RIGHT_QUARTER_TURN_1_TILE;
    } else if (c.dir === "left_curve_small") {
      trackType = c.bank === "bank_left" ? TrackElemType.LEFT_BANKED_QUARTER_TURN_3_TILES : TrackElemType.LEFT_QUARTER_TURN_3_TILES;
    } else if (c.dir === "right_curve_small") {
      trackType = c.bank === "bank_right" ? TrackElemType.RIGHT_BANKED_QUARTER_TURN_3_TILES : TrackElemType.RIGHT_QUARTER_TURN_3_TILES;
    } else if (c.dir === "left_curve") {
      trackType = c.bank === "bank_left" ? TrackElemType.BANKED_LEFT_QUARTER_TURN_5_TILES : TrackElemType.LEFT_QUARTER_TURN_5_TILES;
    } else if (c.dir === "right_curve") {
      trackType = c.bank === "bank_right" ? TrackElemType.BANKED_RIGHT_QUARTER_TURN_5_TILES : TrackElemType.RIGHT_QUARTER_TURN_5_TILES;
    } else if (c.dir === "left_curve_large") {
      trackType = 201;
    } else if (c.dir === "right_curve_large") {
      trackType = 202;
    } else if (c.slope === "slope_up") {
      trackType = TrackElemType.UP_25;
    } else if (c.slope === "slope_up_steep") {
      trackType = TrackElemType.UP_60;
    } else if (c.slope === "slope_down") {
      trackType = TrackElemType.DOWN_25;
    } else if (c.slope === "slope_down_steep") {
      trackType = TrackElemType.DOWN_60;
    } else if (c.bank === "bank_left") {
      trackType = TrackElemType.LEFT_BANK;
    } else if (c.bank === "bank_right") {
      trackType = TrackElemType.RIGHT_BANK;
    }

    return {
      valid: true,
      trackType,
      direction: head.nextDir,
      x: head.nextX,
      y: head.nextY,
      z: head.nextZ,
      chainLift: c.chainLift,
      brakeSpeed: c.brakeSpeed,
    };
  }

  private uiState(): MotorUiState {
    const preview = this.constructionPreview();
    return {
      captured: this.captured,
      rotation: this.rotation,
      paused: false,
      tool: this.tool ? { window: this.tool.window, widget: 0, key: this.tool.key } : null,
      construction: this.construction
        ? {
            ride: this.construction.ride,
            direction: this.construction.direction,
            state: this.construction.state,
            placing: this.construction.state === "place",
            hut: this.construction.hut,
            chainLift: this.construction.chainLift,
            brakeSpeed: this.construction.brakeSpeed,
            preview,
          }
        : null,
      trackPlace: null,
      designScenery: true,
      currentRide: -1,
      path: { queue: false, legacy: false, surface: 0, queueSurface: 0, railings: 0, mode: null, ghost: null },
      seeThrough: { ...this.seeThrough },
      ...(this.isOpen("scenery")
        ? { sceneryType: this.selectedScenery?.sceneryType, sceneryObject: this.selectedScenery?.sceneryObject, sceneryRotation: this.rotation }
        : {}),
      dropdown: this.dropdown
        ? {
            count: this.dropdown.items.length,
            defaultIndex: -1,
            items: this.dropdown.items.map(({ text, value, checked, disabled, separator }) => ({ text, value, checked, disabled, separator })),
          }
        : null,
      textInput: this.prompt ? { text: this.prompt.text, maxLength: this.prompt.maxLength } : null,
      speed: 1,
      land: { size: this.landSize, surface: this.landSurface },
      errorOpen: false,
      placement: null,
    };
  }

  private widgetAt(window: FakeWindow, point: ScreenXY): string | null {
    for (const [key, widget] of Object.entries(window.widgets)) {
      const onPage = widget.page === undefined || widget.page === window.page;
      if (onPage && !widget.hidden && inside(widget, point)) return key;
    }
    return null;
  }

  private press(): void {
    if (!this.captured) return;
    const window = this.windowAt(this.cursor);
    if (!window) {
      // A click in the park opens what is clicked, unless a tool is armed.
      if (this.tool?.window === "land" && !this.landPaintMode) {
        this.dragTool = { window: "land", startY: this.cursor.y };
        this.pressedOn = null;
        return;
      }
      if (this.tool?.window === "water") {
        this.dragTool = { window: "water", startY: this.cursor.y };
        this.pressedOn = null;
        return;
      }
      const ride = this.tool ? null : this.rideAt(this.cursor);
      if (ride) this.open("ride", ride.id);
      this.pressedOn = null;
      return;
    }
    const key = this.widgetAt(window, this.cursor);
    if (!key) {
      if (window.kind !== "top_toolbar" && this.cursor.y <= window.rect.top + 14) {
        this.dragWindow = { window, lastX: this.cursor.x, lastY: this.cursor.y };
        this.pressedOn = null;
        return;
      }
      const row = window.rows?.().filter((r) => r.page === window.page).find((_, i) => inside(this.rowRect(window, i), this.cursor));
      if (row) {
        this.clicks.push(`${window.kind}.row`);
        row.click();
      }
      this.pressedOn = null;
      return;
    }
    const widget = window.widgets[key];
    if (widget.disabled) return;
    this.pressedOn = { window, key };
    if (widget.menu) {
      const left = widget.left;
      this.dropdown = {
        items: widget.menu().map((item, i) => ({
          text: item.text,
          value: item.value ?? 0,
          viewOption: item.viewOption,
          trackType: item.trackType,
          checked: false,
          disabled: false,
          separator: false,
          left,
          top: widget.bottom + 2 + i * 12,
          right: left + 80,
          bottom: widget.bottom + 12 + i * 12,
          pick: item.pick,
        })),
      };
    }
  }

  private handleDrag(nextX: number, nextY: number): void {
    if (this.dragWindow && this.captured) {
      const dx = nextX - this.dragWindow.lastX;
      const dy = nextY - this.dragWindow.lastY;
      this.dragWindow.lastX = nextX;
      this.dragWindow.lastY = nextY;
      const w = this.dragWindow.window;
      w.rect.left += dx;
      w.rect.right += dx;
      w.rect.top += dy;
      w.rect.bottom += dy;
      for (const widget of Object.values(w.widgets)) {
        widget.left += dx;
        widget.right += dx;
        widget.top += dy;
        widget.bottom += dy;
      }
      return;
    }
    if (!this.dragTool || !this.captured) return;
    const delta = nextY - this.dragTool.startY;
    if (Math.abs(delta) < 12) return;
    this.dragTool.startY = nextY;
    const wx = Math.floor(this.cursor.x / 32) * 32;
    const wy = Math.floor(this.cursor.y / 32) * 32;
    if (this.dragTool.window === "land") {
      this.run(delta < 0 ? "landraise" : "landlower", { x: wx, y: wy, x1: wx, y1: wy, x2: wx, y2: wy, selectionType: 4 }, true);
    } else if (this.dragTool.window === "water") {
      this.run(delta < 0 ? "waterraise" : "waterlower", { x1: wx, y1: wy, x2: wx, y2: wy }, true);
    }
  }

  private release(): void {
    if (this.dragWindow) {
      this.dragWindow = null;
      this.pressedOn = null;
      return;
    }
    const drag = this.dragTool;
    this.dragTool = null;
    const pressed = this.pressedOn;
    this.pressedOn = null;
    if (drag) return;
    if (this.dropdown) {
      const item = this.dropdown.items.find((entry) => inside(entry, this.cursor));
      this.dropdown = null;
      if (item) {
        this.clicks.push(`dropdown.${item.text}`);
        item.pick();
      }
      return;
    }
    if (!pressed && this.captured && this.tool && !this.windowAt(this.cursor)) {
      this.useWorldTool();
      return;
    }
    if (!pressed) return;
    const { window, key } = pressed;
    const widget = window.widgets[key];
    if (!this.windows.includes(window) || !inside(widget, this.cursor)) return;
    this.clicks.push(`${window.kind}.${key}`);
    widget.click?.();
  }

  private useWorldTool(): void {
    if (!this.tool) return;
    const wx = Math.floor(this.cursor.x / 32) * 32;
    const wy = Math.floor(this.cursor.y / 32) * 32;
    switch (this.tool.window) {
      case "guest":
        if (this.tool.key === "pickup" && this.pickedGuestId !== null && !this.blockWorldPickupPlace) {
          const dropY = Math.floor((this.cursor.y + 16) / 32) * 32;
          this.run("peeppickup", { type: 2, id: this.pickedGuestId, x: wx, y: dropY, z: 0, playerId: 0 }, true);
        }
        return;
      case "clear_scenery":
        this.run("clearscenery", { x1: wx, y1: wy, x2: wx, y2: wy, itemsToClear: this.clearFlags }, true);
        return;
      case "land":
        if (this.landPaintMode && this.landSurface >= 0) {
          this.run("surfacesetstyle", { x1: wx, y1: wy, x2: wx, y2: wy, surfaceStyle: this.landSurface, edgeStyle: 65535 }, true);
        }
        return;
      case "scenery":
        if (this.selectedScenery) {
          this.additions.add(wx + "," + wy);
          this.run("footpathadditionplace", { x: wx, y: wy, z: 0, object: this.selectedScenery.sceneryObject }, true);
        }
        return;
      case "ride_construction":
        if (this.construction?.hut) {
          const track = this.rideTracks.get(this.construction.ride) ?? [];
          const towards = [0, 1, 2, 3].find(d => track.some(t =>
            t.x === wx + dirDelta(d).dx * 32 && t.y === wy + dirDelta(d).dy * 32));
          this.run(
            "rideentranceexitplace",
            {
              ride: this.construction.ride,
              x: wx,
              y: wy,
              direction: towards ?? this.construction.direction,
              station: 0,
              isExit: this.construction.hut === "exit",
            },
            true,
          );
        } else if (this.construction?.state === "place") {
          const delta = dirDelta(this.construction.direction);
          const list = this.rideTracks.get(this.construction.ride) ?? [];
          list.push({
            x: wx,
            y: wy,
            z: 0,
            direction: this.construction.direction,
            trackType: TrackElemType.END_STATION,
            nextX: wx + delta.dx * 32,
            nextY: wy + delta.dy * 32,
            nextZ: 0,
            nextDir: this.construction.direction,
          });
          this.rideTracks.set(this.construction.ride, list);
          this.construction.state = "front";
          this.tool = null;
          this.run(
            "trackplace",
            {
              ride: this.construction.ride,
              x: wx,
              y: wy,
              z: 0,
              direction: this.construction.direction,
              trackType: TrackElemType.END_STATION,
              brakeSpeed: 0,
              trackPlaceFlags: 0,
            },
            true,
          );
        }
        return;
    }
  }
}
