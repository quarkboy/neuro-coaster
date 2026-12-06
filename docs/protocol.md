# Neuro-Coaster IPC Protocol (v1)

Versioned newline-delimited JSON (`NDJSON`) protocol between the OpenRCT2 in-game plugin (`packages/plugin`) and the external orchestrator (`packages/orchestrator`) over `127.0.0.1:<ipcPort>` (default `11753`).

---

## 1. Wire Framing

Every message is one UTF-8 JSON object terminated by `\n`.

### Request (`orchestrator -> plugin`)
```json
{"v":1,"type":"req","id":1,"method":"ping","params":{}}
```

### Response (`plugin -> orchestrator`)
```json
{"v":1,"type":"res","id":1,"ok":true,"result":{...}}
```
Or on error:
```json
{"v":1,"type":"res","id":1,"ok":false,"error":{"code":"BAD_PARAMS","message":"..."}}
```

### Event (`plugin -> orchestrator`, unsolicited broadcast)
```json
{"v":1,"type":"evt","event":"day_changed","payload":{"year":1,"month":0,"day":2}}
```

---

## 2. Methods

| Method | Params | Result | Notes |
|---|---|---|---|
| `ping` | `{}` | `PingResult` | Returns protocol version, plugin version, API version, `hasUi`, mode, speed, park name. |
| `get_snapshot` | `{}` | `ParkSnapshot` | Condensed park KPIs, date, scenario objective, weather, ride count, plugin ticks. |
| `get_rides` | `{}` | `{ rides: RideSummary[] }` | Lists all active rides/stalls/facilities with ratings, prices, stats, and stations. |
| `get_objects` | `{ objectType }` | `GetObjectsResult` | Lists loaded objects for `"ride"`, `"footpath"`, `"footpath_surface"`, `"footpath_railings"`, `"footpath_addition"`, `"small_scenery"`, `"large_scenery"`, or `"scenery_group"`. |
| `get_map_tiles` | `{ x0?, y0?, width?, height? }` | `GetMapTilesResult` | Reads tile surface, ownership, paths, tracks, scenery, and entrances (defaults to full map). |
| `get_guests_summary` | `{}` | `GuestsSummary` | Aggregates in-park guest needs, lost counts, top thoughts, 8×8 heat cells, and sample VIP/complaining guests. |
| `get_staff` | `{}` | `{ staff: StaffSummary[] }` | Lists all hired staff members (`handyman`, `mechanic`, `security`, `entertainer`), locations, and orders. |
| `get_research` | `{}` | `ResearchSummary` | Lists research funding/priorities and currently invented ride objects. |
| `get_track_segments` | `{ types?: number[] }` | `GetTrackSegmentsResult` | Returns OpenRCT2 `TrackSegment` geometry deltas for piece walking. |
| `query_batch` | `{ calls: EngineActionCall[] }` | `QueryBatchResult` | Sequentially runs `context.queryAction` for each call in one round-trip. Never mutates state. |
| `execute_batch` | `{ calls: EngineActionCall[], stopOnError?: boolean }` | `ExecuteBatchResult` | Sequentially runs `context.executeAction`. Stops on first error when `stopOnError` is true (default `true`). |
| `focus_camera` | `CameraFocusParams` | `CameraFocusResult` | Pans `ui.mainViewport` in GUI mode; returns `{ applied: false, reason: "headless" }` when headless. |
| `update_hud` | `HudStateParams` | `HudStateResult` | Updates or toggles (`visible`) the in-window `ui.openWindow` retro HUD panel in GUI mode; no-op in headless mode. |

---

## 3. Error & Safety Semantics

- **Synchronous `GameAction` exceptions:** OpenRCT2's `queryAction` and `executeAction` throw synchronously if action names or parameter shapes are invalid. The plugin wraps every call in `try/catch` and returns `{ ok: false, error: -1, cost: 0, exception: "..." }` inside `EngineActionResult` so the IPC request always resolves cleanly.
- **Headless parity:** UI-only calls (`focus_camera`, `update_hud`) guard on `typeof ui !== "undefined"` and never fail when running under `openrct2-cli --headless`.
- **Single-socket backpressure:** Clients track pending requests by `id` with configurable timeouts (`10s` default) and never attach per-request error listeners to the underlying `net.Socket`.
