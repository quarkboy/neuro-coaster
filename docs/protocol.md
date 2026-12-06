# Neuro-Coaster IPC Protocol (v2)

Versioned newline-delimited JSON (`NDJSON`) protocol between the OpenRCT2 in-game plugin (`packages/plugin`) and the external orchestrator (`packages/orchestrator`) over `127.0.0.1:<ipcPort>` (default `11753`).

The TypeScript source of truth is `packages/protocol/src/ipc.ts`: `IpcMethodMap` (method -> params/result) and `IpcEventMap` (event -> payload). The plugin's handler table and the orchestrator's `IpcClient.request` are both typed from those maps, so a method added there does not compile until both sides implement it. This document describes the same surface for readers.

**Changes from v1:** `get_map_tiles` returns columnar arrays instead of one object per tile; new `set_highlight` method; new `map_dirty` event; `execute_batch` no longer takes `stepDelayMs`; `focus_camera` and `update_hud` no longer take `highlightTiles`. A plugin and orchestrator on different versions reject each other's messages; the session checks `ping.protocolVersion` on connect and says to rebuild the plugin.

---

## 1. Wire Framing

Every message is one UTF-8 JSON object terminated by `\n`. OpenRCT2 plugin sockets carry strings only, so there is no binary framing.

### Request (`orchestrator -> plugin`)
```json
{"v":2,"type":"req","id":1,"method":"ping","params":{}}
```

### Response (`plugin -> orchestrator`)
```json
{"v":2,"type":"res","id":1,"ok":true,"result":{...}}
```
Or on error:
```json
{"v":2,"type":"res","id":1,"ok":false,"error":{"code":"BAD_PARAMS","message":"..."}}
```

### Event (`plugin -> orchestrator`, unsolicited broadcast)
```json
{"v":2,"type":"evt","event":"day_changed","payload":{"year":1,"month":0,"day":2}}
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

---

## 4. Events

| Event | Payload | When |
|---|---|---|
| `day_changed` | `{ year, month, day }` | Once per in-game day. |
| `ride_breakdown` | `{ rideId, breakdownReason }` | A ride breaks down. |
| `vehicle_crash` | `{ entityId, crashIntoType }` | A ride vehicle crashes. |
| `map_dirty` | `{ full: boolean, rects: TileRect[] }` | Map tiles may have changed. |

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
