# Neuro-Coaster IPC Protocol (v8)

Versioned newline-delimited JSON (`NDJSON`) protocol between the OpenRCT2 in-game plugin (`packages/plugin`) and the external orchestrator (`packages/orchestrator`) over `127.0.0.1:<ipcPort>` (default `11753`).

The TypeScript source of truth is `packages/protocol/src/ipc.ts`: `IpcMethodMap` (method -> params/result) and `IpcEventMap` (event -> payload). The plugin's handler table and the orchestrator's `IpcClient.request` are both typed from those maps, so a method added there does not compile until both sides implement it. This document describes the same surface for readers.

**Changes from v7:** Added `get_ride_tracks` IPC for reading placed live track pieces per ride or across all rides (used by Phase 3.2 spatial attractors & synchronized dueling coasters).

**Changes from v6:** Phase 3 footpath addition/vandalism tile flags (`PATH_HAS_ADDITION`, `PATH_ADDITION_BROKEN`), `terrain_surface`/`terrain_edge` object queries, and small-scenery/group metadata on `get_objects`.

**Changes from v5:** Phase 2 custom coaster scratch simulator and `.td6` export (`coaster_capabilities`, `coaster_ride_spec`, `coaster_simulate`, `coaster_export_td6`, §3.2).

**Changes from v4:** what operating the management windows needs: `motor_type_text`; `motor_pick` can name the ride or person under a point; `motor_locate` finds staff-list and ride-list rows and dropdown entries by text or value; `motor_ui_state` lists the open dropdown's entries, the open text prompt and the game speed; more window kinds (§3.1).

**Changes from v3:** pointer capture and the methods for building through the game's own windows: `motor_capture`, `motor_placement`, `motor_ui_state`, `motor_locate`, `motor_pick`, `motor_actions` (§3.1).

**Changes from v2:** new `motor_*` methods and the `motor_done` event (§3.1).

**Changes from v1:** `get_map_tiles` returns columnar arrays instead of one object per tile; new `set_highlight` method; new `map_dirty` event; `execute_batch` no longer takes `stepDelayMs`; `focus_camera` and `update_hud` no longer take `highlightTiles`. A plugin and orchestrator on different versions reject each other's messages; the session checks `ping.protocolVersion` on connect and says to rebuild the plugin.

---

## 1. Wire Framing

Every message is one UTF-8 JSON object terminated by `\n`. OpenRCT2 plugin sockets carry strings only, so there is no binary framing.

### Request (`orchestrator -> plugin`)
```json
{"v":3,"type":"req","id":1,"method":"ping","params":{}}
```

### Response (`plugin -> orchestrator`)
```json
{"v":3,"type":"res","id":1,"ok":true,"result":{...}}
```
Or on error:
```json
{"v":3,"type":"res","id":1,"ok":false,"error":{"code":"BAD_PARAMS","message":"..."}}
```

### Event (`plugin -> orchestrator`, unsolicited broadcast)
```json
{"v":3,"type":"evt","event":"day_changed","payload":{"year":1,"month":0,"day":2}}
```

---

## 2. Conventions

- **Every request completes promptly.** A request is answered on the next game tick (about 25 ms at normal speed). Nothing holds a request open while something plays out on screen.
- **Long-running work is paced by the orchestrator** as a series of short requests (an animated build is one short `execute_batch` per step, with the orchestrator's `Stage` deciding the delay), or is started by a request that returns at once and reports completion through an event. Either way, cancelling is "send nothing more" or one more short request. Phase 1.5's `motor_*` methods follow the second form.
- **Coordinates:** tile coordinates (`TileXY`, `TileRect`) for anything about the map grid; world units (32 per tile, `WorldXY`) only where the engine wants them (`GameAction` args, camera targets). Helpers and named engine constants live in `packages/protocol/src/coords.ts` and `openrct2.ts`.
- **One owner per UI surface:** `set_highlight` is the only writer of the tile-selection overlay; `focus_camera` only moves the viewport; `update_hud` only draws the HUD window.

---

## 3. Methods

| Method | Params | Result | Notes |
|---|---|---|---|
| `ping` | `{}` | `PingResult` | Protocol version, plugin version, API version, `hasUi`, mode, speed, park name. |
| `get_snapshot` | `{}` | `ParkSnapshot` | Condensed park KPIs, date, scenario objective, weather, ride count, plugin ticks. |
| `get_rides` | `{}` | `{ rides: RideSummary[] }` | All rides/stalls/facilities with ratings, prices, stats, and stations. |
| `get_objects` | `{ objectType }` | `{ objects: LoadedObjectSummary[] }` | Loaded objects of one type (`"ride"`, `"footpath_surface"`, `"footpath_railings"`, ...). |
| `get_map_tiles` | `{ x0?, y0?, width?, height? }` | `MapTilesWire` | Columnar tile data for a rectangle (defaults to the whole map). See §5. |
| `get_guests_summary` | `{}` | `GuestsSummary` | In-park guest needs, lost counts, top thoughts, 8×8 heat cells, sample guests. |
| `get_staff` | `{}` | `{ staff: StaffSummary[] }` | Hired staff with type, location, and orders. |
| `get_research` | `{}` | `ResearchSummary` | Research funding/priorities and invented ride objects. |
| `get_track_segments` | `{ types?: number[] }` | `{ segments: TrackSegmentInfo[] }` | `TrackSegment` geometry for piece walking. |
| `query_batch` | `{ calls: EngineActionCall[] }` | `QueryBatchResult` | Runs `context.queryAction` for each call in one round-trip. Never mutates state. |
| `execute_batch` | `{ calls: EngineActionCall[], stopOnError?: boolean }` | `ExecuteBatchResult` | Runs `context.executeAction` for each call. Stops on the first error when `stopOnError` is true (default). No pacing. |
| `focus_camera` | `CameraFocusParams` (world `x`,`y`,`z?`) | `UiCallResult` | Pans `ui.mainViewport`. |
| `set_highlight` | `{ tiles: TileXY[] }` | `UiCallResult` | Replaces the highlighted tiles; an empty list clears the overlay. |
| `update_hud` | `HudStateParams` | `UiCallResult` | Updates or toggles (`visible`) the in-window retro HUD panel. |

UI methods return `{ applied: false, reason: "headless" }` when there is no `ui`.

### 3.1 Motor Methods

These drive the virtual cursor, camera glides and native windows of the patched GUI build (`globalThis.neuroMotor`, see [phase-1.5-plan.md](phase-1.5-plan.md) §3.4). Types are in `packages/protocol/src/motor.ts`. Screen positions are pixels; world positions are world units.

| Method | Params | Result | Notes |
|---|---|---|---|
| `motor_capabilities` | `{}` | `{ available, reason?, version?, screen?, cursor? }` | `reason` is `headless` or `unpatched` when unavailable. |
| `motor_cursor` | `{ id, path: MotorSegment[], visible?, cursor?, then?, holdMs?, sound? }` | `{ accepted, reason? }` | Plays the legs in order from wherever the cursor is, then optionally clicks, presses or releases. Replaces a path already playing. |
| `motor_pan` | `{ id, x, y, z?, durationMs, easing? }` | `{ accepted, reason? }` | Glides the main view until the world position is centred. `z` defaults to the land height there. |
| `motor_open_window` | `{ kind, id?, tab? }` | `{ window }` | Opens a native window or brings it forward. |
| `motor_inspect_window` | `{ kind, number? }` | `{ window }` | Position, page and named widget rectangles; `null` if not open. |
| `motor_click_widget` | `{ kind, number?, key, activate?, sound?, holdMs? }` | `{ clicked }` | Shows the widget pressed. Only with `activate` does it run the window's click handlers, and any game action behind them. |
| `motor_close_window` | `{ kind, number? }` | `{ closed }` | Closes at once, with no cursor involved. |
| `motor_world_to_screen` | `{ points: WorldXYZ[] }` | `{ points, screen? }` | Screen position and visibility of each point. |
| `motor_idle` | `{ enabled, radius?, minPauseMs?, maxPauseMs? }` | `{ accepted, reason? }` | Lets the cursor wander on its own near where it is, with no further messages. |
| `motor_cancel` | `{}` | `{ cancelled: number[], cursor? }` | Stops the running path, pan and idle wander where they are. |
| `motor_capture` | `{ enabled }` | `{ captured }` | While captured the virtual cursor is the game's pointer: the real mouse is ignored and `motor_cursor` clicks are real clicks. Needs motor API 2. Lapses 5 s after the last request of any kind. |
| `motor_placement` | `{ z: number \| null, pathSlope? }` | `{ captured }` | Pins the height the construction tools build at, so nothing in front of the tile can take the click. `pathSlope` (footpaths) is 0 for flat or 4 + the slope direction. `null` unpins. |
| `motor_ui_state` | `{}` | `{ state: MotorUiState \| null }` | Active tool (with its window's number), ride being constructed, track-design placement direction, selected path type, the Footpaths window's mode with its piece-by-piece position, direction, slope and preview piece, the view's see-through options, the open dropdown with its entries (`text`, `value`, `checked`, `disabled`, `separator`), the open text prompt (`text`, `maxLength`), error bubble, view rotation, game speed. |
| `motor_locate` | `{ kind, rideType?, rideObject?, name?, index?, id?, text?, value?, pathObject?, legacy?, viewOption?, scroll? }` | `{ item }` | Rectangle of a New Ride entry, a track-design row, a staff-list or ride-list row (`id`), or a dropdown entry (by position, by its text or value, by footpath object, or the view menu's see-through entry `rides` / `vehicles` / `vegetation` / `scenery` / `paths` / `supports`); `scroll` brings it into view first. |
| `motor_pick` | `{ x, y, entities? }` | `{ type, x?, y?, z?, ghost?, overWorld, window?, windowNumber?, ride?, entity?, entityType? }` | What the main view shows at a pixel (see-through things excluded, preview pieces flagged `ghost`; with `entities`, the ride or the guest or staff member there), whether a click there reaches the world, and which known window covers it if not. |
| `motor_type_text` | `{ text }` | `{ typed }` | Replaces the contents of the game's open text prompt, as typing would; `false` if none is open. The caller clicks **OK** itself. Needs motor API 3. |
| `motor_actions` | `{ after }` | `{ seq, entries: MotorActionEntry[] }` | Game actions that really ran since sequence number `after` (construction, ride, staff, park, guest and game-speed actions; previews and ghosts are left out), each with its arguments, cost and error. This is how a click is confirmed. The plugin keeps the last 512. |

`motor_cursor` and `motor_pan` return at once and are followed by exactly one `motor_done` event carrying their `id`, when the animation ends or is cancelled. Without a motor (stock build, `openrct2-cli`) they answer `accepted: false` and no event follows; the window methods answer `null` / `false`, `motor_capture` answers `captured: false`, and `motor_ui_state` / `motor_locate` answer `null`. Nothing here needs a special case in the caller.

### 3.2 Coaster Simulator Methods (Phase 2)

These drive `globalThis.neuroCoaster` in patched builds (`openrct2` and `openrct2-cli`; `0002-neuro-coaster-sim.patch`). Types are in `packages/protocol/src/coaster.ts`.

| Method | Params | Result | Notes |
|---|---|---|---|
| `coaster_capabilities` | `{}` | `{ available, version?, reason? }` | `reason` is `"unpatched"` when running on a stock binary. |
| `coaster_ride_spec` | `{ rideType, rideObject? }` | `{ spec }` | Supported `TrackElemType` IDs, `RideMode`s, lift speeds, car limits, height limits, and capability flags. |
| `coaster_simulate` | `CoasterSimRequest` | `CoasterSimResult` | Runs an isolated scratch `GameState_t` physics simulation (with optional terrain copy and `excludeRideId` stripping) plus `RideRating::UpdateRide` on closed circuits, returning aggregate + per-piece telemetry without mutating live park state. |
| `coaster_export_td6` | `{ rideId, filePath }` | `{ ok, error? }` | Exports a live ride in the park to a `.td6` track design file via `T6Exporter`. |

---

## 4. Events

| Event | Payload | When |
|---|---|---|
| `day_changed` | `{ year, month, day }` | Once per in-game day. |
| `ride_breakdown` | `{ rideId, breakdownReason }` | A ride breaks down. |
| `vehicle_crash` | `{ entityId, crashIntoType }` | A ride vehicle crashes. |
| `map_dirty` | `{ full: boolean, rects: TileRect[] }` | Map tiles may have changed. |
| `motor_done` | `{ id, cancelled, cursor? }` | A `motor_cursor` or `motor_pan` animation ended. |

`map_dirty` comes from the plugin's `action.execute` hook, so it reports every executed `GameAction` **whoever issued it**: the orchestrator, a second AI player, or a human in the GUI or over multiplayer. Actions with a position dirty a small padded rectangle; ranged actions dirty their range; actions with no usable bounds (`ridedemolish`, `trackdesign`, map resize, loading a park) set `full`. Staff and guest actions are ignored. Pending dirt is flushed before every response and on every tick, so a response to `execute_batch` is always preceded by the dirt it caused.

The orchestrator's `WorldModel` consumes these: it re-reads only the dirty rectangles on the next `getGrid()`, and `changedSince(revision, rect)` tells a planner whether the area a stored build plan depends on was touched after the plan was made.

---

## 5. `get_map_tiles` Wire Format

All per-tile arrays are row-major over the requested rectangle (`index = (y - y0) * width + (x - x0)`).

```ts
interface MapTilesWire {
  mapWidth: number; mapHeight: number;
  x0: number; y0: number; width: number; height: number;
  surfaceZ: number[];
  slope: number[];
  waterHeight: number[];
  flags: number[];     // TileFlag bits: owned, rights, path, queue, track, scenery, entrance, park entrance
  pathZ: number[];
  pathBits: number[];  // pathEdges | (pathSlopeDir + 1) << 4 | wallEdges << 8
  spans: number[];     // flat quads [tileIndex, kindCode, baseZ, clearanceZ] per stacked element
}
```

`spans` lists every non-surface element on a tile with its Z extent (path, track, scenery, entrance, wall, banner), which is what 3D searches (bridges, tunnels, track routing) need; the flag bits are the 2D summary. `encodeMapTiles` / `decodeMapTiles` / `MapTilesEncoder` in `packages/protocol/src/map-codec.ts` are the only code that knows this layout.

Measured on Crazy Castle (100×100), headless:

| | v1 (object per tile) | v2 (columnar) |
|---|---|---|
| Full map payload | 2,240 KB | 192 KB |
| Full map round-trip | ~76 ms (three ticks) | ~25 ms (one tick) |
| 8×8 dirty rectangle | 14 KB | 1.2 KB |

After the initial load the orchestrator normally reads only dirty rectangles.

---

## 6. Error & Safety Semantics

- **Synchronous `GameAction` exceptions:** `queryAction` and `executeAction` throw synchronously if action names or parameter shapes are invalid. The plugin wraps every call in `try/catch` and returns `{ ok: false, error: -1, cost: 0, exception: "..." }` inside `EngineActionResult`, so the IPC request always resolves cleanly. `describeEngineError(results)` turns the first failure into one line of text.
- **Bad parameters:** a handler that receives malformed params answers `{ ok: false, error: { code: "BAD_PARAMS" } }`; an unknown method answers `UNKNOWN_METHOD`.
- **Headless parity:** UI-only calls (`focus_camera`, `set_highlight`, `update_hud`) never fail when running under `openrct2-cli --headless`.
- **Single-socket backpressure:** Clients track pending requests by `id` with configurable timeouts (`10s` default) and never attach per-request error listeners to the underlying `net.Socket`.
