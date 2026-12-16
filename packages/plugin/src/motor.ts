import {
  SceneryType,
  type EditActor,
  type EngineActionCall,
  MOTOR_CURSORS,
  MOTOR_EASINGS,
  MOTOR_SEE_THROUGH,
  MOTOR_WINDOW_KINDS,
  TILE_SIZE,
  type MotorActionEntry,
  type MotorActionsParams,
  type MotorActionsResult,
  type MotorCancelResult,
  type MotorCapabilitiesResult,
  type MotorCaptureParams,
  type MotorCaptureResult,
  type MotorClickWidgetParams,
  type MotorClickWidgetResult,
  type MotorCloseWindowResult,
  type MotorCursor,
  type MotorCursorParams,
  type MotorDonePayload,
  type MotorEasing,
  type MotorIdleParams,
  type MotorListItem,
  type MotorLocateParams,
  type MotorLocateResult,
  type MotorOpenWindowParams,
  type MotorPanParams,
  type MotorPickParams,
  type MotorPickResult,
  type MotorPlacementParams,
  type MotorSegment,
  type MotorStartResult,
  type MotorTypeTextParams,
  type MotorTypeTextResult,
  type MotorUiState,
  type MotorUiStateResult,
  type MotorWindowInfo,
  type MotorWindowKind,
  type MotorWindowRefParams,
  type MotorWindowResult,
  type MotorWorldToScreenParams,
  type MotorWorldToScreenResult,
  type ScreenXY,
} from "@neuro-coaster/protocol";
import { BadParamsError } from "./errors.ts";

/**
 * `globalThis.neuroMotor`, added by openrct2/patches/0001-neuro-motor.patch.
 * See docs/phase-1.5-plan.md §3.4. Absent in stock builds and in openrct2-cli.
 */
interface NeuroMotorState extends ScreenXY {
  captured?: boolean;
  visible: boolean;
  cursor: string;
  pressed: boolean;
  moving: boolean;
  panning: boolean;
  screenWidth: number;
  screenHeight: number;
}

interface NeuroMotorApi {
  readonly version: number;
  state(): NeuroMotorState;
  setCursor(options: { visible?: boolean; x?: number; y?: number; cursor?: string }): void;
  moveTo(options: {
    x: number;
    y: number;
    durationMs: number;
    controlX?: number;
    controlY?: number;
    easing?: string;
    cursor?: string;
  }): number;
  sceneryClick?(args: Record<string, number>): boolean;
  rightClickAddition?(target: { x: number; y: number; z: number }): boolean;
  press(options?: { sound?: boolean }): void;
  release(): void;
  click(options?: { sound?: boolean; holdMs?: number }): void;
  panTo(options: { x: number; y: number; z: number; durationMs: number; easing?: string }): number | null;
  cancel(): void;
  openWindow(kind: string, options?: { id?: number; tab?: number }): MotorWindowInfo | null;
  closeWindow(kind: string, number?: number): boolean;
  inspectWindow(kind: string, number?: number): MotorWindowInfo | null;
  clickWidget(
    kind: string,
    number: number | undefined,
    key: string,
    options?: { activate?: boolean; sound?: boolean; holdMs?: number },
  ): boolean;
  worldToScreen(point: { x: number; y: number; z: number }): (ScreenXY & { visible: boolean }) | null;
  capture(enabled: boolean): boolean;
  setPlacement(options?: { z?: number; pathSlope?: number }): void;
  uiState(): MotorUiState;
  locate(kind: string, query: Omit<MotorLocateParams, "kind"> & { trackType?: number }): MotorListItem | null;
  pick(
    point: MotorPickParams,
  ): Omit<MotorPickResult, "overWorld" | "window"> & { overWorld?: boolean; window?: string };
  typeText(text: string): boolean;
}

const SUPPORTED_VERSION = 3;
const POLL_MS = 20;
/** How long pointer capture outlives the last motor request. */
const CAPTURE_LEASE_MS = 5000;
const ACTION_LOG_SIZE = 512;
/**
 * `GameAction` flag bits of placements that are not real: ghosts under the
 * cursor, and the free scratch builds the game draws design previews from.
 */
const FLAG_NO_SPEND = 1 << 5;
const FLAG_GHOST = 1 << 6;

interface ActivePath {
  id: number;
  segments: MotorSegment[];
  next: number;
  then: MotorCursorParams["then"];
  additionTarget?: MotorCursorParams["additionTarget"];
  holdMs: number | undefined;
  sound: boolean;
}

interface IdleState {
  anchor: ScreenXY;
  radius: number;
  minPauseMs: number;
  maxPauseMs: number;
  nextAt: number;
}

let emitDone: (payload: MotorDonePayload) => void = () => {};
let activePath: ActivePath | null = null;
let activePanId: number | null = null;
let idle: IdleState | null = null;
let polling = false;
let captureUntil = 0;
let captureOwner: { clientId: number; actor: EditActor } | undefined;

/** A lease alone is insufficient: the game can release the pointer first. */
export function capturedActor(action: string): EditActor | undefined {
  if (!captureOwner || Date.now() >= captureUntil || LOGGED_ACTIONS[action] !== true) return undefined;
  return getMotor()?.state().captured ? captureOwner.actor : undefined;
}
/** What `motor_actions` reports: the actions a click in one of the game's windows can cause. */
const LOGGED_ACTIONS: Record<string, true> = {
  ridesetname: true,
  ridesetprice: true,
  ridesetsetting: true,
  ridesetappearance: true,
  ridesetvehicle: true,
  ridesetcolourscheme: true,
  ridefreezerating: true,
  staffhire: true,
  stafffire: true,
  staffsetorders: true,
  staffsetname: true,
  staffsetcostume: true,
  staffsetcolour: true,
  staffsetpatrolarea: true,
  parksetloan: true,
  parksetentrancefee: true,
  parksetresearchfunding: true,
  parkmarketing: true,
  parksetparameter: true,
  parksetname: true,
  guestsetname: true,
  peeppickup: true,
  gamesetspeed: true,
  pausetoggle: true,
  ridecreate: true,
  ridedemolish: true,
  trackdesign: true,
  trackplace: true,
  tracksetbrakespeed: true,
  mazesettrack: true,
  mazeplacetrack: true,
  trackremove: true,
  rideentranceexitplace: true,
  rideentranceexitremove: true,
  footpathplace: true,
  footpathlayoutplace: true,
  footpathremove: true,
  ridesetstatus: true,
  clearscenery: true,
  landbuyrights: true,
  landsetrights: true,
  landraise: true,
  landlower: true,
  landsmooth: true,
  landsetheight: true,
  waterraise: true,
  waterlower: true,
  watersetheight: true,
  surfacesetstyle: true,
  smallsceneryplace: true, smallsceneryremove: true, smallscenerysetcolour: true,
  wallplace: true, wallremove: true, wallsetcolour: true,
  largesceneryplace: true, largesceneryremove: true, largescenerysetcolour: true,
  bannersetstyle: true, bannerplace: true, bannerremove: true, bannersetcolour: true,
  signsetstyle: true, signsetname: true, bannersetname: true,
  footpathadditionplace: true,
  footpathadditionremove: true,
};
let actionSeq = 0;
const actionLog: MotorActionEntry[] = [];

function getMotor(): NeuroMotorApi | undefined {
  if (typeof ui === "undefined") return undefined;
  const motor = (globalThis as { neuroMotor?: NeuroMotorApi }).neuroMotor;
  return motor && motor.version === SUPPORTED_VERSION ? motor : undefined;
}

function unavailableReason(): string {
  if (typeof ui === "undefined") return "headless";
  const motor = (globalThis as { neuroMotor?: NeuroMotorApi }).neuroMotor;
  return motor ? `unsupported neuroMotor version ${motor.version}` : "unpatched";
}

function finite(value: unknown, name: string): number {
  if (typeof value !== "number" || !isFinite(value)) {
    throw new BadParamsError(`${name} must be a finite number`);
  }
  return value;
}

function optionalFinite(value: unknown, name: string): number | undefined {
  return value === undefined || value === null ? undefined : finite(value, name);
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], name: string): T | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || allowed.indexOf(value as T) === -1) {
    throw new BadParamsError(`Unknown ${name}: ${String(value)}`);
  }
  return value as T;
}

function windowKind(value: unknown): MotorWindowKind {
  const kind = oneOf(value, MOTOR_WINDOW_KINDS, "window kind");
  if (!kind) throw new BadParamsError("Missing window kind");
  return kind;
}

function cleanSegment(raw: Partial<MotorSegment>, index: number): MotorSegment {
  const segment: MotorSegment = {
    x: finite(raw.x, `path[${index}].x`),
    y: finite(raw.y, `path[${index}].y`),
    durationMs: Math.max(0, finite(raw.durationMs, `path[${index}].durationMs`)),
  };
  const controlX = optionalFinite(raw.controlX, `path[${index}].controlX`);
  const controlY = optionalFinite(raw.controlY, `path[${index}].controlY`);
  if (controlX !== undefined && controlY !== undefined) {
    segment.controlX = controlX;
    segment.controlY = controlY;
  }
  const easing: MotorEasing | undefined = oneOf(raw.easing, MOTOR_EASINGS, "easing");
  if (easing) segment.easing = easing;
  const cursor: MotorCursor | undefined = oneOf(raw.cursor, MOTOR_CURSORS, "cursor");
  if (cursor) segment.cursor = cursor;
  return segment;
}

/** World Z of the land surface under a world position, or 0 off the map. */
function landHeightAt(x: number, y: number): number {
  const tileX = Math.floor(x / TILE_SIZE);
  const tileY = Math.floor(y / TILE_SIZE);
  if (tileX < 0 || tileY < 0 || tileX >= map.size.x || tileY >= map.size.y) return 0;
  for (const element of map.getTile(tileX, tileY).elements) {
    if (element.type === "surface") return element.baseZ;
  }
  return 0;
}

function cursorOf(motor: NeuroMotorApi): ScreenXY {
  const state = motor.state();
  return { x: state.x, y: state.y };
}

function startSegment(motor: NeuroMotorApi, segment: MotorSegment): void {
  motor.moveTo(segment);
}

function finishPath(motor: NeuroMotorApi, path: ActivePath, cancelled: boolean): void {
  if (activePath === path) activePath = null;
  if (!cancelled) {
    if (path.then === "removeAddition" && path.additionTarget) {
      motor.rightClickAddition?.(path.additionTarget);
    } else if (path.then === "click") {
      motor.click({ sound: path.sound, ...(path.holdMs !== undefined ? { holdMs: path.holdMs } : {}) });
    } else if (path.then === "press") {
      motor.press({ sound: path.sound });
    } else if (path.then === "release") {
      motor.release();
    }
  }
  emitDone({ id: path.id, cancelled, cursor: cursorOf(motor) });
}

function finishPan(cancelled: boolean): void {
  if (activePanId === null) return;
  const id = activePanId;
  activePanId = null;
  emitDone({ id, cancelled });
}

function wander(motor: NeuroMotorApi, state: NeuroMotorState, now: number): void {
  if (!idle || now < idle.nextAt) return;
  const angle = Math.random() * Math.PI * 2;
  const distance = idle.radius * (0.25 + Math.random() * 0.75);
  const x = Math.max(4, Math.min(state.screenWidth - 4, idle.anchor.x + Math.cos(angle) * distance));
  const y = Math.max(4, Math.min(state.screenHeight - 4, idle.anchor.y + Math.sin(angle) * distance));
  const durationMs = 600 + Math.random() * 800;
  // A slight arc, so the drift does not look like a straight slide.
  const bend = (Math.random() - 0.5) * 0.3;
  motor.moveTo({
    x,
    y,
    durationMs,
    controlX: (state.x + x) / 2 - (y - state.y) * bend,
    controlY: (state.y + y) / 2 + (x - state.x) * bend,
  });
  idle.nextAt = now + durationMs + idle.minPauseMs + Math.random() * (idle.maxPauseMs - idle.minPauseMs);
}

function poll(): void {
  const motor = getMotor();
  if (!motor) return;
  const state = motor.state();

  // The game drops a capture that is not re-asserted, so a dead plugin or a
  // silent orchestrator hands the mouse back without anyone having to ask.
  if (captureUntil > 0) {
    if (Date.now() >= captureUntil || !state.captured || !motor.capture(true)) releaseCapture();
  }

  const path = activePath;
  if (path && !state.moving) {
    const segment = path.segments[path.next];
    if (segment) {
      path.next++;
      startSegment(motor, segment);
    } else {
      finishPath(motor, path, false);
    }
  }
  if (activePanId !== null && !state.panning) {
    finishPan(false);
  }
  if (idle && !activePath && !state.moving) {
    wander(motor, state, Date.now());
  }
}

/** Wires the completion event and starts watching animations. Safe to call without a motor. */
export function initMotor(onDone: (payload: MotorDonePayload) => void): void {
  emitDone = onDone;
  const motor = getMotor();
  if (!polling && motor) {
    polling = true;
    context.setInterval(poll, POLL_MS);
    // Its first move should not start from the screen's top-left corner.
    const state = motor.state();
    if (!state.visible) {
      motor.setCursor({ x: Math.round(state.screenWidth / 2), y: Math.round(state.screenHeight * 0.6) });
    }
  }
}

export function motorCapabilities(): MotorCapabilitiesResult {
  const motor = getMotor();
  if (!motor) {
    return { available: false, reason: unavailableReason() };
  }
  const state = motor.state();
  return {
    available: true,
    version: motor.version,
    canRemoveAddition: typeof motor.rightClickAddition === "function",
    screen: { width: state.screenWidth, height: state.screenHeight },
    cursor: { x: state.x, y: state.y, visible: state.visible },
  };
}

export function motorCursor(params: Partial<MotorCursorParams>): MotorStartResult {
  const id = finite(params.id, "id");
  const rawPath = Array.isArray(params.path) ? params.path : [];
  const segments = rawPath.map((segment, index) => cleanSegment(segment ?? {}, index));
  const cursor = oneOf(params.cursor, MOTOR_CURSORS, "cursor");
  const then = oneOf(params.then, ["click", "press", "release", "removeAddition"] as const, "then");
  const holdMs = optionalFinite(params.holdMs, "holdMs");

  const motor = getMotor();
  if (!motor) {
    return { accepted: false, reason: unavailableReason() };
  }

  // A new path replaces whatever the cursor was doing.
  idle = null;
  if (activePath) {
    finishPath(motor, activePath, true);
  }
  if (cursor !== undefined || typeof params.visible === "boolean") {
    motor.setCursor({
      ...(cursor !== undefined ? { cursor } : {}),
      ...(typeof params.visible === "boolean" ? { visible: params.visible } : {}),
    });
  }

  const additionTarget = then === "removeAddition" ? {
    x: finite(params.additionTarget?.x, "additionTarget.x"),
    y: finite(params.additionTarget?.y, "additionTarget.y"),
    z: finite(params.additionTarget?.z, "additionTarget.z"),
  } : undefined;
  const path: ActivePath = { id, additionTarget, segments, next: 0, then, holdMs, sound: params.sound !== false };
  activePath = path;
  const first = segments[0];
  if (first) {
    path.next = 1;
    startSegment(motor, first);
  } else {
    finishPath(motor, path, false);
  }
  return { accepted: true };
}

export function motorPan(params: Partial<MotorPanParams>): MotorStartResult {
  const id = finite(params.id, "id");
  const x = finite(params.x, "x");
  const y = finite(params.y, "y");
  const z = optionalFinite(params.z, "z");
  const durationMs = Math.max(0, finite(params.durationMs, "durationMs"));
  const easing = oneOf(params.easing, MOTOR_EASINGS, "easing");

  const motor = getMotor();
  if (!motor) {
    return { accepted: false, reason: unavailableReason() };
  }
  finishPan(true);
  const target = { x, y, z: z ?? landHeightAt(x, y), durationMs };
  if (motor.panTo({ ...target, ...(easing ? { easing } : {}) }) === null) {
    return { accepted: false, reason: "no main viewport" };
  }
  activePanId = id;
  return { accepted: true };
}

export function motorOpenWindow(params: Partial<MotorOpenWindowParams>): MotorWindowResult {
  const kind = windowKind(params.kind);
  const id = optionalFinite(params.id, "id");
  const tab = optionalFinite(params.tab, "tab");
  const motor = getMotor();
  if (!motor) return { window: null };
  return {
    window: motor.openWindow(kind, {
      ...(id !== undefined ? { id } : {}),
      ...(tab !== undefined ? { tab } : {}),
    }),
  };
}

export function motorInspectWindow(params: Partial<MotorWindowRefParams>): MotorWindowResult {
  const kind = windowKind(params.kind);
  const number = optionalFinite(params.number, "number");
  const motor = getMotor();
  return { window: motor ? motor.inspectWindow(kind, number) : null };
}

export function motorClickWidget(params: Partial<MotorClickWidgetParams>): MotorClickWidgetResult {
  const kind = windowKind(params.kind);
  const number = optionalFinite(params.number, "number");
  if (typeof params.key !== "string" || !params.key) {
    throw new BadParamsError("Missing widget key");
  }
  const holdMs = optionalFinite(params.holdMs, "holdMs");
  const motor = getMotor();
  if (!motor) return { clicked: false };

  // Asking first turns an unknown key into `false` instead of an exception.
  const info = motor.inspectWindow(kind, number);
  const known = info?.widgets?.[params.key];
  if (!info || !known) return { clicked: false };
  return {
    clicked: motor.clickWidget(kind, number, params.key, {
      activate: params.activate === true,
      sound: params.sound !== false,
      ...(holdMs !== undefined ? { holdMs } : {}),
    }),
  };
}

export function motorCloseWindow(params: Partial<MotorWindowRefParams>): MotorCloseWindowResult {
  const kind = windowKind(params.kind);
  const number = optionalFinite(params.number, "number");
  const motor = getMotor();
  return { closed: motor ? motor.closeWindow(kind, number) : false };
}

export function motorWorldToScreen(params: Partial<MotorWorldToScreenParams>): MotorWorldToScreenResult {
  const points = (Array.isArray(params.points) ? params.points : []).map((point, index) => ({
    x: finite(point?.x, `points[${index}].x`),
    y: finite(point?.y, `points[${index}].y`),
    z: optionalFinite(point?.z, `points[${index}].z`) ?? 0,
  }));
  const motor = getMotor();
  if (!motor) return { points: [] };
  const state = motor.state();
  return {
    points: points.map((point) => {
      if (!params.patrol) return motor.worldToScreen(point) ?? { x: 0, y: 0, visible: false };
      const x = Math.floor(point.x / TILE_SIZE);
      const y = Math.floor(point.y / TILE_SIZE);
      if (x < 0 || y < 0 || x >= map.size.x || y >= map.size.y) return { x: 0, y: 0, visible: false };
      const path = map.getTile(x, y).elements.find(e => e.type === "footpath" && !e.isGhost);
      const z = path?.baseZ ?? landHeightAt(point.x, point.y);
      return { ...(motor.worldToScreen({ ...point, z }) ?? { x: 0, y: 0, visible: false }), z };
    }),
    screen: { width: state.screenWidth, height: state.screenHeight },
  };
}

export function motorIdle(params: Partial<MotorIdleParams>): MotorStartResult {
  const radius = optionalFinite(params.radius, "radius") ?? 60;
  const minPauseMs = Math.max(0, optionalFinite(params.minPauseMs, "minPauseMs") ?? 900);
  const maxPauseMs = Math.max(minPauseMs, optionalFinite(params.maxPauseMs, "maxPauseMs") ?? 3200);
  const motor = getMotor();
  if (!motor) {
    return { accepted: false, reason: unavailableReason() };
  }
  if (params.enabled !== true) {
    idle = null;
    return { accepted: true };
  }
  idle = {
    anchor: cursorOf(motor),
    radius: Math.max(0, radius),
    minPauseMs,
    maxPauseMs,
    nextAt: Date.now() + minPauseMs,
  };
  return { accepted: true };
}

export function motorCancel(): MotorCancelResult {
  const motor = getMotor();
  if (!motor) return { cancelled: [] };

  idle = null;
  motor.cancel();
  const cancelled: number[] = [];
  if (activePath) {
    cancelled.push(activePath.id);
    finishPath(motor, activePath, true);
  }
  if (activePanId !== null) {
    cancelled.push(activePanId);
    finishPan(true);
  }
  return { cancelled, cursor: cursorOf(motor) };
}

function releaseCapture(): void {
  captureOwner = undefined;
  captureUntil = 0;
  getMotor()?.capture(false);
}

export function releaseClientCapture(clientId: number): void {
  if (captureOwner?.clientId === clientId) releaseCapture();
}

/** Traffic from observers must not extend another socket's pointer lease. */
export function noteMotorRequest(clientId: number): void {
  if (captureOwner?.clientId !== clientId) return;
  if (Date.now() >= captureUntil) releaseCapture();
  else captureUntil = Date.now() + CAPTURE_LEASE_MS;
}

export function motorCapture(params: Partial<MotorCaptureParams>, clientId: number, actor: EditActor): MotorCaptureResult {
  const motor = getMotor();
  if (!motor) return { captured: false };
  if (captureOwner && Date.now() >= captureUntil) releaseCapture();
  if (captureOwner && captureOwner.clientId !== clientId) return { captured: false };
  if (params.enabled !== true) {
    releaseCapture();
    return { captured: false };
  }
  // Wandering on its own would now move the real pointer.
  idle = null;
  const captured = motor.capture(true);
  captureOwner = captured ? { clientId, actor } : undefined;
  captureUntil = captured ? Date.now() + CAPTURE_LEASE_MS : 0;
  return { captured };
}

export function sceneryClick(call: EngineActionCall, viewZ: number, agent: string) {
  const motor = getMotor();
  if (!motor?.sceneryClick || capturedActor(call.action)?.id !== agent) return false;
  const { args, action, expectedFeature: feature } = call;
  const old = feature ?? call.expectedWall ?? call.expectedDecoration;
  const placing = action.endsWith("place");
  const type = action.startsWith("smallscenery") ? SceneryType.SMALL :
    action.startsWith("wall") || feature?.type === "wall" ? SceneryType.WALL :
    action.startsWith("banner") ? SceneryType.BANNER : SceneryType.LARGE;
  if (!placing && !old) return false;
  return motor.sceneryClick({
    type, mode: placing ? 0 : action.endsWith("setcolour") ? 1 : 2,
    x: feature ? feature.x * TILE_SIZE : finite(args.x, "x"),
    y: feature ? feature.y * TILE_SIZE : finite(args.y, "y"),
    z: feature?.z ?? finite(args.z, "z"), viewZ,
    object: placing ? finite(args.object, "object") : old!.object,
    direction: placing ? Number(args.edge ?? args.direction) : old!.direction,
    quadrant: Number(args.quadrant ?? 0), replace: placing && call.expectedDecoration ? 1 : 0,
  });
}

export function motorPlacement(params: Partial<MotorPlacementParams>): MotorCaptureResult {
  const z = optionalFinite(params.z, "z");
  const pathSlope = optionalFinite(params.pathSlope, "pathSlope");
  const motor = getMotor();
  if (!motor) return { captured: false };
  if (typeof params.underground === "boolean") {
    // ViewportFlag::undergroundInside is bit zero. Preserve all other flags.
    const vp = ui.mainViewport;
    vp.visibilityFlags = params.underground ? vp.visibilityFlags | 1 : vp.visibilityFlags & ~1;
  }
  motor.setPlacement(z === undefined ? {} : { z, ...(pathSlope !== undefined ? { pathSlope } : {}) });
  return { captured: motor.state().captured === true };
}

export function motorUiState(): MotorUiStateResult {
  const motor = getMotor();
  const state = motor ? motor.uiState() : null;
  if (state) state.seeThrough.underground = (ui.mainViewport.visibilityFlags & 1) !== 0;
  return { state };
}

export function motorLocate(params: Partial<MotorLocateParams>): MotorLocateResult {
  const kind = windowKind(params.kind);
  const query: Omit<MotorLocateParams, "kind"> = {};
  for (const key of [
    "rideType",
    "rideObject",
    "index",
    "pathObject",
    "id",
    "value",
    "terrainSurface",
    "sceneryType",
    "sceneryObject",
    "trackType",
  ] as const) {
    const value = optionalFinite(params[key], key);
    if (value !== undefined) query[key] = value;
  }
  if (typeof params.name === "string") query.name = params.name;
  if (typeof params.text === "string") query.text = params.text;
  if (typeof params.legacy === "boolean") query.legacy = params.legacy;
  if (typeof params.tab === "boolean") query.tab = params.tab;
  if (params.viewOption !== undefined) {
    if (MOTOR_SEE_THROUGH.indexOf(params.viewOption) === -1) throw new BadParamsError("Unknown viewOption");
    // The pinned toolbar puts Underground View first (DDIDX_UNDERGROUND_INSIDE).
    if (params.viewOption === "underground") query.index = 0;
    else query.viewOption = params.viewOption;
  }
  if (params.scroll === true) query.scroll = true;
  const motor = getMotor();
  if (!motor) return { item: null };
  if (kind === "construct_ride" && query.rideType === undefined) throw new BadParamsError("Missing rideType");
  if (kind === "track_list" && query.name === undefined) throw new BadParamsError("Missing name");
  if (kind === "scenery" && (query.sceneryType === undefined || query.sceneryObject === undefined)) {
    throw new BadParamsError("Missing sceneryType or sceneryObject");
  }
  const byId = kind === "ride_list" || kind === "staff_list";
  if (byId && query.id === undefined) throw new BadParamsError("Missing id");
  if (kind !== "construct_ride" && kind !== "track_list" && kind !== "dropdown" && kind !== "scenery" && !byId) {
    throw new BadParamsError(`Window kind ${kind} has no list`);
  }
  return { item: motor.locate(kind, query) };
}

export function motorTypeText(params: Partial<MotorTypeTextParams>): MotorTypeTextResult {
  if (typeof params.text !== "string") throw new BadParamsError("Missing text");
  const motor = getMotor();
  return { typed: motor ? motor.typeText(params.text) : false };
}

export function motorPick(params: Partial<MotorPickParams>): MotorPickResult {
  const point = {
    x: finite(params.x, "x"),
    y: finite(params.y, "y"),
    ...(params.peepDrop === true ? { peepDrop: true } : {}),
    ...(params.entities === true ? { entities: true } : {}),
  };
  const motor = getMotor();
  if (!motor) return { type: "none", overWorld: false };
  const { window, ...picked } = motor.pick(point);
  const cover = MOTOR_WINDOW_KINDS.indexOf(window as MotorWindowKind) === -1 ? undefined : (window as MotorWindowKind);
  return { ...picked, overWorld: picked.overWorld === true, ...(cover ? { window: cover } : {}) };
}

/** Records one executed action for `motor_actions`. Previews are skipped. */
export function noteMotorAction(
  action: string,
  args: Record<string, unknown>,
  result: { error?: number; cost?: number; errorMessage?: string; ride?: number; peep?: number },
): void {
  if (LOGGED_ACTIONS[action] !== true) return;
  const flags = typeof args.flags === "number" ? args.flags : 0;
  if ((flags & (FLAG_GHOST | FLAG_NO_SPEND)) !== 0) return;
  const ok = (result.error ?? 0) === 0;
  const entry: MotorActionEntry = { seq: ++actionSeq, action, args, ok, cost: result.cost ?? 0 };
  if (typeof result.ride === "number") entry.ride = result.ride;
  if (typeof result.peep === "number") entry.peep = result.peep;
  if (!ok && result.errorMessage) entry.error = result.errorMessage;
  actionLog.push(entry);
  if (actionLog.length > ACTION_LOG_SIZE) actionLog.shift();
}

export function motorActions(params: Partial<MotorActionsParams>): MotorActionsResult {
  const after = optionalFinite(params.after, "after") ?? 0;
  return { seq: actionSeq, entries: actionLog.filter((entry) => entry.seq > after) };
}
