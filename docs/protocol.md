# Neuro-Coaster IPC Protocol (v20)

Versioned newline-delimited JSON (`NDJSON`) protocol between the OpenRCT2 in-game plugin (`packages/plugin`) and the external orchestrator (`packages/orchestrator`) over `127.0.0.1:<ipcPort>` (default `11753`).

The TypeScript source of truth is `packages/protocol/src/ipc.ts`: `IpcMethodMap` (method -> params/result) and `IpcEventMap` (event -> payload). The plugin's handler table and the orchestrator's `IpcClient.request` are both typed from those maps, so a method added there does not compile until both sides implement it. This document describes the same surface for readers.

The version is `PROTOCOL_VERSION` in that file, sent as `v` in every message. A plugin and an orchestrator on different versions reject each other's messages; the session checks `ping.protocolVersion` on connect and says to rebuild the plugin (`npm run build:plugin`). Any change to the wire bumps the version.

---

Version 20 adds the optional `pathRemoval.diversion` array to guarded path removals. A saved coaster can replace one bare tile per call after the director verifies the remaining network. The plugin rechecks the replacement decks, slopes and edges on every attempt, including occupancy retries. The builder’s own build reservation is allowed. Other reservations still block removal. An empty array means the remaining network already provides a route. Ordinary closures still require their owned no-entry signs.

Version 19 separates navigation thoughts in the retention report and counts their overlap with low happiness, hunger, thirst and wanting to go home. Only aggregates and named ride targets are added.

Version 18 adds guarded path edits to `EngineActionCall`. Both query and execution check `pathRemoval` against the closed area, its remaining path geometry, reservations, occupants and owned signs. The occupancy check returns a refusal without exporting guest coordinates. `openFence` checks the selected mesh fence. `relayEdges` checks the footpath and preserves its current surface and railings. Older plugins could ignore these guards, so the orchestrator requires a matching version.

## 1. Wire Framing

Every message is one UTF-8 JSON object terminated by `\n`. OpenRCT2 plugin sockets carry strings only, so there is no binary framing.

### Request (`orchestrator -> plugin`)
```json
{"v":20,"type":"req","id":1,"method":"ping","params":{}}
```

### Response (`plugin -> orchestrator`)

The ping result below is abbreviated.

```json
{"v":20,"type":"res","id":1,"ok":true,"result":{"protocolVersion":20}}
```
Or on error:
```json
{"v":20,"type":"res","id":1,"ok":false,"error":{"code":"BAD_PARAMS","message":"..."}}
```

### Event (`plugin -> orchestrator`, unsolicited broadcast)
```json
{"v":20,"type":"evt","event":"day_changed","payload":{"year":1,"month":0,"day":2}}
```

---

## 2. Conventions

- **Every request completes promptly.** Requests are handled on game ticks. Large reads and scratch simulations can take longer than a tick. Nothing holds a request open while something plays out on screen.
- **Long-running work is paced by the orchestrator** as a series of short requests (an animated build is one short `execute_batch` per step, with the orchestrator's `Stage` deciding the delay), or is started by a request that returns at once and reports completion through an event. Either way, cancelling is "send nothing more" or one more short request. The `motor_*` methods follow the second form.
- **Coordinates:** tile coordinates (`TileXY`, `TileRect`) for anything about the map grid; world units (32 per tile, `WorldXY`) only where the engine wants them (`GameAction` args, camera targets). Helpers and named engine constants live in `packages/protocol/src/coords.ts` and `openrct2.ts`.
- **One owner per UI surface:** `set_highlight` is the only writer of the tile-selection overlay; `focus_camera` only moves the viewport; `update_hud` only draws the HUD window.

---

## 3. Methods

| Method | Params | Result | Notes |
|---|---|---|---|
| `ping` | `{}` | `PingResult` | Protocol version, plugin version, API version, `hasUi`, mode, speed, park name, `networkMode`, and connected multiplayer `players`. |
| `get_snapshot` | `{}` | `ParkSnapshot` | Park KPIs, date, scenario objective, current weather, ride count and plugin ticks. v17 adds attendance history, admissions, current and previous monthly marketing spend, and campaign rows from patch 0007. An absent campaign list means unavailable. An empty list means none active. v14 adds objectiveLength (metres), objectiveExcitement (hundredths) and objectiveMonthlyIncome (tenths of a dollar) to ScenarioInfo. |
| `get_rides` | `{}` | `{ rides: RideSummary[] }` | All rides/stalls/facilities with ratings, prices, stats, stations (including optional entrance and exit coordinates, heights and directions), optional `maintenance` (inspection interval index, reliability, empty flag, departure flags and waits), colours, crashed flag, attributed `owner` (`EditActor`), and `operation` (vehicle object, mode, lift speed, trains and cars) for simulating a ride as it is set up to run. |
| `get_objects` | `{ objectType }` | `{ objects: LoadedObjectSummary[] }` | Loaded objects of one type (`"ride"`, `"footpath_surface"`, `"footpath_railings"`, `"footpath_addition"`, `"small_scenery"`, `"scenery_group"`, `"terrain_surface"`, `"terrain_edge"`, ...). Scenery carries `flags`, `price`, `height` and its groups; groups carry their `items`. |
| `get_map_tiles` | `{ x0?, y0?, width?, height? }` | `MapTilesWire` | Columnar tile data for a rectangle (defaults to the whole map). See §5. |
| `get_guests_summary` | `{}` | `GuestsSummary` | In-park guest needs, navigation complaint counts, top thoughts, 8×8 heat cells, sample guests. v17 adds retention aggregates from visible guest bars, cash and thoughts. v16 replaces litter identity and age fields with a session-local observationId and observedTicks since first sighting. Tile X/Y, world Z and vomit flags remain. |
| `set_staff_patrol_mode` | `{ id, mode }` | `{ ok }` | Store a staff member’s patrol policy (`auto`, `manual` or `roam`). Patrol tile edits are separate game actions. |
| `get_staff` | `{}` | `{ staff: StaffSummary[] }` | Hired staff with type, location, and orders. |
| `get_research` | `{}` | `ResearchSummary` | Research funding/priorities and invented ride objects. |
| `get_track_segments` | `{ types?: number[] }` | `{ segments: TrackSegmentInfo[] }` | `TrackSegment` geometry for piece walking. |
| `get_ride_tracks` | `{ rideId? }` | `{ pieces: RideTrackPieceInfo[] }` | Every placed track piece of one ride, or of all rides: type, world position, direction, station, chain and brake speed. The plugin answers from a per-tile cache that it refreshes only where executed actions dirtied the map. |
| `query_batch` | `{ calls: EngineActionCall[] }` | `QueryBatchResult` | Runs `context.queryAction` for each call in one round-trip. Never mutates state. |
| `execute_batch` | `{ calls: EngineActionCall[], stopOnError?: boolean }` | `ExecuteBatchResult` | Runs `context.executeAction` for each call, attributed to the calling registered agent. Stops on the first error when `stopOnError` is true (default). No pacing. |
| `register_agent` | `{ agentId, agentName, role? }` | `RegisterAgentResult` | Registers the IPC client socket's agent identity for `map_dirty` edit attribution, ride ownership tracking, and soft site reservations. |
| `reserve_site` | `{ reservationId, tiles: TileXY[], label?, ttlMs? }` | `ReserveSiteResult` | Soft-reserves candidate tiles (`5s–300s` TTL, default `60s`, auto-cleaned on socket disconnect) and returns any overlapping reservations held by other agents. |
| `release_site` | `{ reservationId? }` | `ReleaseSiteResult` | Releases one reservation by ID, or all reservations owned by the calling socket when omitted. |
| `list_reservations` | `{ excludeSelf? }` | `ListReservationsResult` | Lists active soft site reservations (pruning expired entries first), optionally excluding the caller's own agent. |
| `focus_camera` | `CameraFocusParams` (world `x`,`y`,`z?`) | `UiCallResult` | Pans `ui.mainViewport`. |
| `set_highlight` | `{ tiles: TileXY[] }` | `UiCallResult` | Replaces the highlighted tiles; an empty list clears the overlay. |
| `update_hud` | `HudStateParams` | `UiCallResult` | Updates or toggles (`visible`) the in-window retro HUD panel. |

UI methods return `{ applied: false, reason: "headless" }` when there is no `ui`.

### 3.1 Motor Methods

These drive the virtual cursor, camera glides and native windows of the patched GUI build (`globalThis.neuroMotor`, see [phase-1.5-plan.md](phase-1.5-plan.md) §3.4). Types are in `packages/protocol/src/motor.ts`. Screen positions are pixels; world positions are world units.

| Method | Params | Result | Notes |
|---|---|---|---|
| `motor_capabilities` | `{}` | `{ available, reason?, version?, screen?, cursor?, canRemoveAddition? }` | `reason` is `headless` or `unpatched` when unavailable. |
| `motor_cursor` | `{ id, path: MotorSegment[], visible?, cursor?, then?, additionTarget?, holdMs?, sound? }` | `{ accepted, reason? }` | Plays the legs in order from wherever the cursor is, then optionally clicks, presses or releases. With `canRemoveAddition`, `then="removeAddition"` requests a right-click only on a path addition matching `additionTarget` in world XYZ. Replaces a path already playing. |
| `motor_pan` | `{ id, x, y, z?, durationMs, easing? }` | `{ accepted, reason? }` | Glides the main view until the world position is centred. `z` defaults to the land height there. |
| `motor_open_window` | `{ kind, id?, tab? }` | `{ window }` | Opens a native window or brings it forward. |
| `motor_inspect_window` | `{ kind, number? }` | `{ window }` | Position, page and named widget rectangles; `null` if not open. |
| `motor_click_widget` | `{ kind, number?, key, activate?, sound?, holdMs? }` | `{ clicked }` | Shows the widget pressed. Only with `activate` does it run the window's click handlers, and any game action behind them. |
| `motor_close_window` | `{ kind, number? }` | `{ closed }` | Closes at once, with no cursor involved. |
| `motor_world_to_screen` | `{ points: WorldXYZ[] }` | `{ points, screen? }` | Screen position and visibility of each point. |
| `motor_idle` | `{ enabled, radius?, minPauseMs?, maxPauseMs? }` | `{ accepted, reason? }` | Lets the cursor wander on its own near where it is, with no further messages. |
| `motor_cancel` | `{}` | `{ cancelled: number[], cursor? }` | Stops the running path, pan and idle wander where they are. |
| `motor_capture` | `{ enabled }` | `{ captured }` | While captured the virtual cursor is the game's pointer: the real mouse is ignored and `motor_cursor` clicks are real clicks. Requires the supported motor API. Only the capturing socket can renew or release the pointer. Its lease ends on disconnect or after 5 seconds without a request from that socket. |
| `motor_scenery` | `{ call: EngineActionCall, viewZ: number, checkOnly?: boolean }` | `{ status: "sent" \| "unavailable" \| "changed" }` | Rechecks the planned target and invokes the captured scenery tool or viewport handler. With `checkOnly`, validates the target without clicking. Read the action log for the game result. |
| `motor_placement` | `{ z: number \| null, pathSlope?, underground? }` | `{ captured }` | Pins the height the construction tools build at, so nothing in front of the tile can take the click. `pathSlope` (footpaths) is 0 for flat or 4 + the slope direction. `null` unpins. The optional boolean `underground` restores the viewport mode when a toolbar click is unavailable. |
| `motor_ui_state` | `{}` | `{ state: MotorUiState \| null }` | Active tool (with its window's number), Ride Construction state/direction/chainLift/brakeSpeed and active piece `preview`, track-design placement direction, selected path type, the Footpaths window's mode with its piece-by-piece position, direction, slope and preview piece, the Land tool's `size` and selected `surface`, the view's see-through options including `seeThrough.underground`, the open dropdown with its entries (`text`, `value`, `checked`, `disabled`, `separator`), the open text prompt (`text`, `maxLength`), error bubble, view rotation, game speed. |
| `motor_locate` | `{ kind, rideType?, rideObject?, name?, index?, id?, text?, value?, terrainSurface?, pathObject?, legacy?, viewOption?, sceneryType?, sceneryObject?, tab?, trackType?, scroll? }` | `{ item }` | Rectangle of a New Ride entry, a track-design row, a staff-list or ride-list row (`id`), a Scenery tab (`tab: true`) or grid tile (`sceneryType` + `sceneryObject`), or a dropdown entry (by position, text/value, `terrainSurface`, `trackType` in Ride Construction special pieces, footpath object, or the view menu's see-through option); `scroll` brings it into view first. |
| `motor_pick` | `{ x, y, entities? }` | `{ type, x?, y?, z?, ghost?, overWorld, window?, windowNumber?, ride?, entity?, entityType? }` | What the main view shows at a pixel (see-through things excluded, preview pieces flagged `ghost`; with `entities`, the ride or the guest or staff member there), whether a click there reaches the world, and which known window covers it if not. |
| `motor_type_text` | `{ text }` | `{ typed }` | Replaces the contents of the game's open text prompt, as typing would; `false` if none is open. The caller clicks **OK** itself. Needs motor API 3. |
| `motor_actions` | `{ after }` | `{ seq, entries: MotorActionEntry[] }` | Game actions that really ran since sequence number `after` (construction, landscaping, ride, staff, park, guest and game-speed actions; previews and ghosts are left out), each with its arguments, cost and error. This is how a click is confirmed. The plugin keeps the last 512. Layout paths, maze pieces, brake speed, sign style, land rights, smoothing and individual height changes retain their native action names. |

For `motor_inspect_window`, ride snapshots can include `rideModes` in dropdown order, raw `operationOption`, `numTrains` and `carsPerTrain`. Staff Pickup reports `isDisabled` during falling and pickup as well as normal disabled states. The sign window exposes `no_entry` and `remove_banner` on path banners or `remove_sign` on wall and large scenery signs.

`motor_cursor` and `motor_pan` return at once and are followed by exactly one `motor_done` event carrying their `id`, when the animation ends or is cancelled. Without a motor (stock build, `openrct2-cli`) they answer `accepted: false` and no event follows; the window methods answer `null` / `false`, `motor_capture` answers `captured: false`, and `motor_ui_state` / `motor_locate` answer `null`. Nothing here needs a special case in the caller.

### 3.2 Coaster Simulator Methods

These drive `globalThis.neuroCoaster` in patched builds (`openrct2` and `openrct2-cli`; `0002-neuro-coaster-sim.patch`). Types are in `packages/protocol/src/coaster.ts`.

| Method | Params | Result | Notes |
|---|---|---|---|
| `coaster_capabilities` | `{}` | `{ available, version?, reason? }` | `reason` is `"unpatched"` when running on a stock binary. |
| `coaster_ride_spec` | `{ rideType, rideObject? }` | `{ spec }` | Supported `TrackElemType` IDs, `RideMode`s, lift speeds, car limits, height limits and capability flags. Optional `supportPrice` is tenths per support level. Optional `construction` maps track type to a list beginning with base price in tenths followed by each sequence’s clearance in world Z units. |
| `coaster_simulate` | `CoasterSimRequest` | `CoasterSimResult` | Runs an isolated scratch `GameState_t` physics simulation (with optional terrain copy and `excludeRideId` stripping) plus `RideRating::UpdateRide` on closed circuits, returning aggregate + per-piece telemetry without mutating live park state. Optional `requirementsMet` checks ride-specific minimum rating requirements on the measured track, including open drafts. Older builds omit it. |
| `coaster_export_td6` | `{ rideId, filePath }` | `{ ok, error? }` | Exports a live ride in the park to a `.td6` track design file via `T6Exporter`. |

---

## 4. Events

| Event | Payload | When |
|---|---|---|
| `day_changed` | `{ year, month, day }` | Once per in-game day. |
| `ride_breakdown` | `{ rideId, breakdownReason }` | A ride breaks down. |
| `vehicle_crash` | `{ entityId, crashIntoType, rideId? }` | A ride vehicle crashes (`rideId` included when resolvable from the car). |
| `map_dirty` | `{ full: boolean, rects: TileRect[], actors?: EditActor[], attributed?: AttributedDirtyRegion[] }` | Map tiles may have changed, attributed by acting agent or multiplayer/local player. |
| `motor_done` | `{ id, cancelled, cursor? }` | A `motor_cursor` or `motor_pan` animation ended. |

The remote plugin starts afresh with each map. It clears transient ownership and reservations and marks the map dirty on startup. Only intransient plugins can use `map.changed` on the pinned build. All event subscriptions must succeed before the IPC listener starts. Run `npm run build:plugin` followed by `node --test tests/park-awareness.test.ts` to verify the built bundle and daily delivery.

`map_dirty` comes from the plugin's `action.execute` hook, so it reports every executed `GameAction` **whoever issued it**: the orchestrator (`actors` tagged with the registered agent identity), a second AI client on the plugin IPC listener, or a human player locally or over OpenRCT2 multiplayer (`network.mode !== "none"` resolved via `e.player` and `network.players`). Actions with a position dirty a small padded rectangle; ranged actions dirty their range; actions with no usable bounds (`ridedemolish`, `trackdesign`, map resize, loading a park) set `full`. Staff and guest actions are ignored. Pending dirt is flushed before every response and on every tick, so a response to `execute_batch` is always preceded by the dirt it caused.

The plugin attributes local motor actions to the registered agent holding the pointer while both its lease and native capture are active. Remote player IDs and explicit `execute_batch` calls take precedence. The same actor supplies ride ownership at creation, scenery ownership and the affected regions in `map_dirty`. Uncaptured local clicks retain the local player's identity.

The orchestrator's `WorldModel` consumes these: it re-reads only the dirty rectangles on the next `getGrid()`, `changedSince(revision, rect)` tells a planner whether the area a stored build plan depends on was touched after the plan was made, and `actorsSince(revision, rect, excludeAgentId)` names the external editors responsible.

---

## 5. `get_map_tiles` Wire Format

All per-tile arrays are row-major over the requested rectangle (`index = (y - y0) * width + (x - x0)`).

```ts
interface MapTilesWire {
  mapWidth: number; mapHeight: number;
  construction?: { heightCap: boolean; landscapeLocked: boolean; landPrice: number; rightsPrice: number };
  x0: number; y0: number; width: number; height: number;
  surfaceZ: number[];
  slope: number[];
  waterHeight: number[];
  flags: number[];     // TileFlag bits: owned, rights, path, queue, track, scenery, entrance, park entrance,
                       // path addition, broken addition, small scenery, bin, land for sale, rights for sale
  pathZ: number[];
  pathBits: number[];  // pathEdges | (pathSlopeDir + 1) << 4 | wallEdges << 8
  upperPaths?: number[]; // triples [tileIndex, baseZ, pathBits] with queue in bit 7
  queues?: number[];    // quads [tileIndex, baseZ, rideId, stationIndex]
  features?: Array<[number, SceneryFeature]>; // sequence zero of large objects, path banners and sign walls
  walls?: Array<[number, WallSummary]>; // per edge and height, with ownership relative to this agent
  decorations?: Array<[number, OwnedDecoration]>; // requesting agent only, with exact object, height, quadrant, direction and colors
  smallScenery?: number[]; // pairs [tileIndex, objectIndex] for each placed small scenery element
  additions?: number[];  // quads [tileIndex, baseZ, objectIndex, additionFlags]
  spanDetails?: number[]; // sparse triples [zero-based span index, occupied quadrant mask, object index or -1]
  spans: number[];     // flat quads [tileIndex, kindCode, baseZ, clearanceZ] per stacked element
}
```

The map reader sends prices per tile in tenths of a dollar, zero in no-money parks. Sale bits 4096 and 8192 are independent of current ownership. The land action uses `landbuyrights` with inclusive world coordinates and setting 0 for land or 1 for construction rights. The optional `EngineActionCall.landZ` guides the camera. With the rights tool active, `motor_ui_state.land` includes the selected rectangle (`x1`, `y1`, `x2`, `y2`). The motor checks the active mode and all four coordinates before pressing the mouse.

Patch 0006 adds flags and prices for large scenery and path banners, plus `isSign` on large scenery. Object queries support `large_scenery` and `banner`. A large object's `footprint` lists its world-unit offsets, clearance and corners in sequence order. Every component still appears in `spans`. The `features` record represents the whole object at sequence zero and includes the requesting agent's ownership, height, orientation and colors. Sign records also carry the banner ID and current text. Path banners include the no-entry flag.

Feature edits carry `expectedFeature` to check the live object before execution. Path banners are placed at path height and edited at the banner element height, 16 world units higher. Text changes use the actual banner ID after construction, including ID zero. The director never changes the no-entry flag.

Patch 0005 exposes wall height in world units, price in tenths, wall flags with disabled primary paint masked out, and `isSign` for scrolling signs. `get_objects` accepts `wall`. Each wall on the map records its object, base Z, direction, colors and ownership. `wallEdges` still describes walking-level obstructions. Border placement uses `edge` and automatic terrain height. Recoloring and removal use `direction` and the recorded height and carry an `expectedWall` guard.

Multiple `decorations` entries can share a tile. The decoder exposes all owned elements in `decorations` and sets the legacy `decoration` field only for a single owned element. Guarded edits match the exact element again before execution. The patched graphical motor preserves height, rotation, quadrant and wall edge for `exactScenery` calls through `motor_scenery`.

`spans` lists every non-surface element on a tile with its Z extent (path, track, scenery, entrance, wall, banner), which is what 3D searches (bridges, tunnels, track routing) need; the flag bits are the 2D summary. `encodeMapTiles` / `decodeMapTiles` / `MapTilesEncoder` in `packages/protocol/src/map-codec.ts` are the only code that knows this layout.

Measured on Crazy Castle (100×100), headless: the full map is about 192 KB and one tick (~25 ms) to fetch; an 8×8 dirty rectangle is about 1.2 KB. One object per tile, the obvious alternative, measured 2,240 KB and three ticks for the full map.

IPC v16 omits the internal scenery score from patch 0004. The ride report uses the published ratings, which can take time to update.

The plugin checks an edit's `expectedDecoration` against the acting agent's park storage record and the current tile at both query and execution. A changed or shared tile fails the check. A restyle uses the game's single placement with the track design clearance flag to include removal costs in the quote.

For small and large scenery, banners, walls and footpath additions, the patched game reports `availableToBuild` on each loaded object using the same research and restriction checks as the Scenery window. Older builds may omit the field.

The lowest path uses `pathZ` and `pathBits`. Queue records link each path level to a station and its reported wait in minutes. Each furniture record in `additions` attaches to the path at its own base Z. Object index 0 is valid and -1 means unknown. The flags use `PATH_HAS_BIN` and `PATH_ADDITION_BROKEN`.

After the initial load the orchestrator normally reads only dirty rectangles. Vandalism repair refreshes the map because guests can damage furniture without generating a game action.

---

## 6. Error & Safety Semantics

- **Synchronous `GameAction` exceptions:** `queryAction` and `executeAction` throw synchronously if action names or parameter shapes are invalid. The plugin wraps every call in `try/catch` and returns `{ ok: false, error: -1, cost: 0, exception: "..." }` inside `EngineActionResult`, so the IPC request always resolves cleanly. `describeEngineError(results)` turns the first failure into one line of text.
- **Bad parameters:** a handler that receives malformed params answers `{ ok: false, error: { code: "BAD_PARAMS" } }`; an unknown method answers `UNKNOWN_METHOD`.
- **Headless parity:** UI-only calls (`focus_camera`, `set_highlight`, `update_hud`) never fail when running under `openrct2-cli --headless`.
- **Single-socket backpressure:** Clients track pending requests by `id` with configurable timeouts (`10s` default) and never attach per-request error listeners to the underlying `net.Socket`.
