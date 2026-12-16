/**
 * Wire types for the motor: the virtual cursor, smooth camera pans
 * and native windows that the patched OpenRCT2 build exposes as
 * `globalThis.neuroMotor`.
 *
 * Every `motor_*` request returns at once. The two that start an animation
 * (`motor_cursor`, `motor_pan`) carry an `id` chosen by the caller and are
 * followed by one `motor_done` event with that id when the animation ends or
 * is cancelled. In a stock or headless build nothing is animated: the request
 * answers `accepted: false` and no event follows.
 */

import type { WorldXYZ } from "./coords.ts";

export const MOTOR_CURSORS = [
  "arrow",
  "hand_point",
  "hand_open",
  "hand_closed",
  "path_down",
  "house_down",
  "entrance_down",
  "bulldozer",
  "dig_down",
  "water_down",
  "cross_hair",
  "picker",
  "up_arrow",
  "up_down_arrow",
  "diagonal_arrows",
  "tree_down",
  "fountain_down",
  "statue_down",
  "bench_down",
  "bin_down",
  "lamppost_down",
  "fence_down",
  "flower_down",
  "volcano_down",
  "walk_down",
  "paint_down",
  "zzz",
] as const;
export type MotorCursor = (typeof MOTOR_CURSORS)[number];

export const MOTOR_EASINGS = ["minimum_jerk", "linear", "ease_out", "ease_in_out"] as const;
export type MotorEasing = (typeof MOTOR_EASINGS)[number];

export const MOTOR_WINDOW_KINDS = [
  "top_toolbar",
  "ride",
  "patrol_area",
  "staff_list",
  "staff",
  "finances",
  "research",
  "construct_ride",
  "track_list",
  "track_place",
  "ride_construction",
  "footpath",
  "park",
  "error",
  "dropdown",
  "guest",
  "guest_list",
  "ride_list",
  "new_campaign",
  "text_input",
  "ride_prompt",
  "staff_fire_prompt",
  "land",
  "land_rights",
  "water",
  "clear_scenery",
  "scenery",
  "sign",
  "news",
  "map",
] as const;
export type MotorWindowKind = (typeof MOTOR_WINDOW_KINDS)[number];

/** A point in screen pixels. */
export interface ScreenXY {
  x: number;
  y: number;
}

export interface MotorCapabilitiesResult {
  canRemoveAddition?: boolean;
  available: boolean;
  /** Why not, when unavailable: `headless` or `unpatched`. */
  reason?: string;
  /** `neuroMotor.version` of the running build. */
  version?: number;
  screen?: { width: number; height: number };
  cursor?: ScreenXY & { visible: boolean };
}

/** One leg of a cursor path: a quadratic Bezier from wherever the cursor is. */
export interface MotorSegment extends ScreenXY {
  durationMs: number;
  /** Absolute control point; omitted for a straight line. */
  controlX?: number;
  controlY?: number;
  easing?: MotorEasing;
  /** Cursor shape from the start of this leg. */
  cursor?: MotorCursor;
}

export interface MotorCursorParams {
  id: number;
  /** Legs played in order. May be empty to only change the options below. */
  path: MotorSegment[];
  visible?: boolean;
  /** Cursor shape applied before the first leg. */
  cursor?: MotorCursor;
  /** What the cursor does once the path has been played. */
  then?: "click" | "press" | "release" | "removeAddition";
  /** Guard a scenery-tool right click by tile and path height. */
  additionTarget?: WorldXYZ;
  /** How long a `click` stays pressed. */
  holdMs?: number;
  /** Play the click sound for `click` and `press` (default true). */
  sound?: boolean;
}

export interface MotorStartResult {
  /** False when there is no motor; no `motor_done` follows. */
  accepted: boolean;
  reason?: string;
}

/** Glides the main view until a world position is centred. */
export interface MotorPanParams {
  id: number;
  x: number;
  y: number;
  /** Defaults to the height of the land at that position. */
  z?: number;
  durationMs: number;
  easing?: MotorEasing;
}

export interface MotorWidgetInfo {
  /** False when the widget belongs to another page of the window; no rectangle then. */
  onPage: boolean;
  page?: number;
  index?: number;
  /** Screen pixels, inclusive. */
  left?: number;
  top?: number;
  right?: number;
  bottom?: number;
  isVisible?: boolean;
  isDisabled?: boolean;
  isPressed?: boolean;
}

export interface MotorWindowInfo {
  kind: MotorWindowKind;
  number: number;
  x: number;
  y: number;
  width: number;
  height: number;
  page: number;
  /** Ride window controls, including counts while the trains are off the track. */
  rideModes?: number[];
  operationOption?: number;
  numTrains?: number;
  carsPerTrain?: number;
  /** Present from `motor_inspect_window`. */
  widgets?: Record<string, MotorWidgetInfo>;
}

export interface MotorOpenWindowParams {
  kind: MotorWindowKind;
  /** Ride id, or the entity id of the member of staff or the guest, for the kinds that need one. */
  id?: number;
  /** Zero-based page to show. */
  tab?: number;
}

export interface MotorWindowRefParams {
  kind: MotorWindowKind;
  number?: number;
}

export interface MotorWindowResult {
  /** Null when the window is not open, could not be opened, or there is no motor. */
  window: MotorWindowInfo | null;
}

export interface MotorClickWidgetParams extends MotorWindowRefParams {
  key: string;
  /**
   * Also run the window's own click handlers, exactly as a real click would,
   * including any game action behind the button. Without it only the look changes.
   */
  activate?: boolean;
  sound?: boolean;
  holdMs?: number;
}

export interface MotorClickWidgetResult {
  clicked: boolean;
}

export interface MotorCloseWindowResult {
  closed: boolean;
}

export interface MotorWorldToScreenParams {
  /** Project at path or surface height and return that plane for patrol drags. */
  patrol?: boolean;
  points: WorldXYZ[];
}

export interface MotorWorldToScreenResult {
  /** One entry per requested point; empty when there is no motor. */
  points: Array<ScreenXY & { visible: boolean; z?: number }>;
  screen?: { width: number; height: number };
}

/**
 * Idle presence: while enabled and no path is being played, the plugin lets
 * the cursor wander on its own near where it was left, with no further IPC.
 * Any `motor_cursor` or `motor_cancel` ends it.
 */
export interface MotorIdleParams {
  enabled: boolean;
  /** How far from its resting point the cursor may wander, in pixels. */
  radius?: number;
  /** Shortest and longest pause between two wanders. */
  minPauseMs?: number;
  maxPauseMs?: number;
}

export interface MotorCancelResult {
  /** Ids of the animations that were stopped; each also gets its `motor_done`. */
  cancelled: number[];
  cursor?: ScreenXY;
}

export interface MotorDonePayload {
  id: number;
  cancelled: boolean;
  /** Where the cursor ended up, for `motor_cursor` animations. */
  cursor?: ScreenXY;
}

/**
 * Pointer capture: while on, the virtual cursor *is* the game's mouse. Hover,
 * tool previews and clicks follow it through the game's own input handling,
 * and the real mouse is ignored. It lapses by itself a few seconds after the
 * last `motor_*` request, so a lost orchestrator cannot lock the player out.
 */
export interface MotorCaptureParams {
  enabled: boolean;
}

export interface MotorCaptureResult {
  captured: boolean;
}

/**
 * Pins the height the construction tools build at (as holding Ctrl does), so
 * the tile under the cursor is found on that plane and terrain in front of it
 * cannot take the click. `z: null` lets the tools choose again.
 */
export interface MotorPlacementParams {
  z: number | null;
  /** Footpaths only: 0 for flat, or 4 + the slope direction. */
  pathSlope?: number;
  /** Restore only this view flag if a construction tool or cancellation reset it. */
  underground?: boolean;
}

export const MOTOR_SEE_THROUGH = ["underground", "rides", "vehicles", "vegetation", "scenery", "paths", "supports"] as const;
export type MotorSeeThrough = (typeof MOTOR_SEE_THROUGH)[number];

export interface MotorConstructionPreview {
  valid: boolean;
  trackType: number;
  direction: number;
  x: number;
  y: number;
  z: number;
  chainLift: boolean;
  inverted?: boolean;
  brakeSpeed: number;
}

export interface MotorUiState {
  /** The scenery window's current placement selection. */
  sceneryType?: number;
  sceneryObject?: number;
  sceneryRotation?: number;
  sceneryColours?: number[];
  colourOrder?: number[];
  /** The active patrol tool, when supported by the UI patch. */
  patrolStaffId?: number;
  captured: boolean;
  /** Main view rotation, 0-3. */
  rotation: number;
  paused: boolean;
  /** The tool a click in the world would use right now. */
  tool: { window: MotorWindowKind | null; windowNumber?: number; widget: number; key?: string } | null;
  /** Present while the ride construction window is open. */
  construction: {
    ride: number;
    direction: number;
    state?: string;
    /** Waiting for a click that places the ride itself. */
    placing: boolean;
    /** Which hut the next click places, when in that mode. */
    hut: "entrance" | "exit" | null;
    chainLift?: boolean;
    brakeSpeed?: number;
    preview?: MotorConstructionPreview | null;
  } | null;
  /** Present while a track design is being positioned. */
  trackPlace: { direction: number } | null;
  /** Whether a placed track design brings its scenery along. */
  designScenery: boolean;
  /** Ride the construction tools last worked on, or -1. */
  currentRide: number;
  path: {
    queue: boolean;
    legacy: boolean;
    surface: number;
    queueSurface: number;
    railings: number;
    /**
     * What the Footpaths window is doing, null when it is closed: clicking
     * tiles on the land, dragging an area, waiting for a click on the spot a
     * bridge or tunnel starts from, or building piece by piece from there.
     */
    mode: "land" | "drag" | "bridge_pick" | "bridge" | null;
    /** Piece-by-piece building: the spot the next piece continues from, its direction, and 0 level / 1 up / 2 down. */
    from?: WorldXYZ;
    direction?: number;
    slope?: number;
    /** The one preview piece the game is showing: where, and 0 for flat or 4 + the direction it rises in. */
    ghost: (WorldXYZ & { slope: number }) | null;
  };
  /** The see-through options of the toolbar's view menu. */
  seeThrough: Partial<Record<MotorSeeThrough, boolean>>;
  dropdown: { count: number; defaultIndex: number; items: MotorDropdownItem[] } | null;
  /** The prompt that renames things, while it is open. */
  textInput: { text: string; maxLength: number } | null;
  /** Game speed, 1 (normal) to 4, or 8 for hyper speed. */
  speed: number;
  /** Land window state: current brush size and selected surface object index (`-1` when none). */
  land?: { size: number; surface: number; x1?: number; y1?: number; x2?: number; y2?: number };
  errorOpen: boolean;
  placement: { z: number; pathSlope: number } | null;
}

/** One entry of the open dropdown, as the game shows it. */
export interface MotorDropdownItem {
  text: string;
  /** What the entry stands for where the window says so (an object or enum value); 0 otherwise. */
  value: number;
  checked: boolean;
  disabled: boolean;
  separator: boolean;
}

export interface MotorUiStateResult {
  /** Null when there is no motor. */
  state: MotorUiState | null;
}

/**
 * Finds an entry of a list: a ride in New Ride, a design in the track list, a
 * ride in the ride list, a member of staff in the staff list, a dropdown entry.
 */
export interface MotorLocateParams {
  kind: MotorWindowKind;
  /** `construct_ride`: the ride type and, where vehicles are listed separately, the ride object. */
  rideType?: number;
  rideObject?: number;
  /** `track_list`: the design's name. */
  name?: string;
  /** `ride_list`, `staff_list`: the ride id or the staff entity id. */
  id?: number;
  /** `dropdown`: the entry that reads exactly this (case ignored), or the one with this value. */
  text?: string;
  value?: number;
  /** `dropdown`: an entry by position, or the entry selecting a footpath object. */
  index?: number;
  pathObject?: number;
  legacy?: boolean;
  /** `dropdown`, while the toolbar's view menu is open: the entry of a see-through option. */
  viewOption?: MotorSeeThrough;
  /** `dropdown`, while Land's surface style dropdown is open: terrain surface object index. */
  terrainSurface?: number;
  /** `scenery`: scenery type (`SceneryType`) and object entry index. */
  sceneryType?: number;
  sceneryObject?: number;
  /** `scenery`: locate the group tab owning the item instead of its grid tile. */
  tab?: boolean;
  /** `dropdown`, while Ride Construction's special-track dropdown is open: `TrackElemType`. */
  trackType?: number;
  /** Scroll the list so the entry can be clicked. */
  scroll?: boolean;
}

export interface MotorListItem {
  /** Page (tab) of the window that lists the entry. */
  page: number;
  /** Position in the list, or -1 when that page is not showing or does not list it. */
  index: number;
  visible: boolean;
  /** False while a click would not be acted on yet (a design still loading). */
  ready: boolean;
  left?: number;
  top?: number;
  right?: number;
  bottom?: number;
}

export interface MotorLocateResult {
  item: MotorListItem | null;
}

export interface MotorPickParams extends ScreenXY {
  /** Query the path/terrain under a pickup tool sample, 16px below the pointer. */
  peepDrop?: boolean;
  /** Also report guests and staff. Off by default: the construction tools click through them. */
  entities?: boolean;
}

export interface MotorPickResult {
  /** What the main view shows at that pixel: `none`, `terrain`, `ride`, `footpath`, `scenery`, `entity`, ... */
  type: string;
  /** The ride a track piece or a ride entrance or exit belongs to. */
  ride?: number;
  /** For `entity`: its id and whether it is a guest or a member of staff. */
  entity?: number;
  entityType?: "guest" | "staff" | "other";
  /** World position of the tile, when something was hit. */
  x?: number;
  y?: number;
  z?: number;
  /** True for a preview piece that is not really built. */
  ghost?: boolean;
  /** False when another window covers that pixel, so a click would not reach the world. */
  overWorld: boolean;
  /** The covering window, when it is one of the known kinds. */
  window?: MotorWindowKind;
  windowNumber?: number;
}

/** Replaces what is typed into the open text prompt. */
export interface MotorTypeTextParams {
  text: string;
}

export interface MotorTypeTextResult {
  /** False when no prompt is open or there is no motor. */
  typed: boolean;
}

/** One `GameAction` that really ran (ghost previews are left out), as the game reported it. */
export interface MotorActionEntry {
  seq: number;
  action: string;
  args: Record<string, unknown>;
  ok: boolean;
  cost: number;
  /** For `ridecreate`. */
  ride?: number;
  /** For `staffhire`: the entity id of the new member of staff. */
  peep?: number;
  error?: string;
}

export interface MotorActionsParams {
  /** Return entries with a higher sequence number than this. */
  after: number;
}

export interface MotorActionsResult {
  /** Sequence number of the newest entry seen so far. */
  seq: number;
  entries: MotorActionEntry[];
}
