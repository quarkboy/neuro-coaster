# Neuro-Coaster — Phase 1 (MVP) Plan

This document details the Phase 1 (MVP) architecture, repository layout, and milestone breakdown for `neuro-coaster`, designed so Phases 2 and 3 plug in without major refactoring.

---

## 1. Repository & Code Organization (Built for Phases 1 → 3)

All-TypeScript monorepo sharing a single `packages/protocol` package across the OpenRCT2 in-game plugin, the external Node.js orchestrator, and the streamer web console.

```text
neuro-coaster/
├── PLAN.md                          # High-level 3-phase architecture
├── docs/
│   ├── phase-1-plan.md              # This detailed Phase 1 plan
│   ├── investigations.md            # Findings from Milestone 0 audits
│   └── protocol.md                  # Versioned NDJSON IPC spec (plugin <-> orchestrator)
├── openrct2/                        # Pinned OpenRCT2 build/patch metadata
│   ├── PIN.txt                      # Pinned upstream OpenRCT2 tag/commit (v0.5.7)
│   └── patches/                     # Empty in Phase 1 (unless headless turbo needs a tiny hook); Phase 2 C++ sim lives here
├── packages/
│   ├── protocol/                    # Shared IPC envelopes & domain types (single source of truth)
│   │   └── src/
│   │       ├── ipc.ts               # Versioned NDJSON request/response/event framing
│   │       ├── state.ts             # ParkSnapshot, RideInfo, GuestSummary, TilePatch, ZoneSummary
│   │       ├── actions.ts           # Batched queryAction/executeAction, camera, HUD payloads
│   │       └── coaster.ts           # Reserved forward-compatible types for Phase 2 (TrackHead, SimResult)
│   ├── plugin/                      # OpenRCT2 in-game plugin (bundled to QuickJS ES2020 JS)
│   │   └── src/
│   │       ├── main.ts              # Plugin lifecycle, headless guard (typeof ui !== "undefined")
│   │       ├── transport.ts         # Localhost TCP server/client (NDJSON framing, reconnect)
│   │       ├── reader.ts            # Reads park, rides, guests, staff, tiles, unlocked objects
│   │       ├── executor.ts          # Batched queryAction / executeAction runner (strictly GameAction-only)
│   │       ├── camera.ts            # ui.mainViewport auto-director & focus_camera
│   │       └── hud.ts               # In-window retro ui.openWindow viewer panel (no-op in headless)
│   └── orchestrator/                # External brain, solvers, Neuro SDK, console, test bench
│       └── src/
│           ├── cli.ts               # Subcommands: watch, headless, bench, console, doctor
│           ├── config.ts            # .env + CLI flags (RCT2 path, SDK WS URL, ports, chaos toggles)
│           ├── bridge/              # TCP IPC client + OpenRCT2 process launcher (GUI & headless)
│           ├── world/               # Cached TileGrid, semantic zone clustering, guest-thought & event detector
│           ├── solver/              # Pure offline-testable spatial algorithms (no OpenRCT2 runtime required)
│           │   ├── footprints.ts    # Candidate site scoring + batched queryAction verification
│           │   ├── pathfinder.ts    # Terrain-aware 3D A* path/queue/exit router + RCT2 path hygiene
│           │   ├── prebuilts.ts     # Flat rides, shops/stalls, and .td6 prebuilt coaster placement
│           │   └── zones.ts         # Named park zones & staff patrol-zone generation
│           ├── director/            # Mode machine & decision pipeline
│           │   ├── state-machine.ts # PARK_DIRECTOR <-> PLACEMENT_MODE (+ Phase 2 COASTER_BUILDER slot)
│           │   ├── schemas.ts       # Flat Neuro SDK action schemas & validation
│           │   ├── presenter.ts     # Compresses world state + numbered menus into concise Neuro context
│           │   ├── actions.ts       # Dispatches validated Neuro calls -> solver + executor
│           │   └── mock.ts          # Deterministic mock director using the exact same menus as Neuro
│           ├── neuro/               # Neuro SDK WebSocket client (reconnect, stale menu_id guard, forces)
│           ├── console/             # Streamer web console HTTP/WS server + UI (evil-boom console style)
│           └── bench/               # Headless scenario runner & scorecard
├── scripts/
│   ├── setup-openrct2.sh            # Fetch/setup pinned OpenRCT2 + link compiled plugin
│   └── doctor.ts                    # Verifies OpenRCT2, RCT2 assets, plugin load, and headless IPC smoke test
└── tests/                           # Fast offline solver/state-machine/SDK unit tests + headless integration tests
```

### Architectural Invariants
- **Offline-testable `solver/`:** Footprint scoring, A\* pathing, and RCT2 path-hygiene rules operate on a plain `TileGrid` struct (live snapshots or synthetic test fixtures).
- **Batched `queryAction` (`queryBatch`):** Evaluates all candidate footprints synchronously in one tick over a single IPC round-trip.
- **Mode machine built for all 3 modes:** `state-machine.ts` owns atomic `unregister`/`register` transitions, `menu_id` stale-reply guards, and `actions/force` timeouts so Phase 2's `COASTER_BUILDER` plugs in cleanly.
- **Headless parity:** Every `ui.*` call in `plugin/` is isolated inside `camera.ts` and `hud.ts` behind `typeof ui !== "undefined"`, so GUI (native SDL2 window) and headless CLI runs share the exact same logic.

---

## 2. Milestones

### Milestone 0 — Investigations & Technical Spikes
Document findings in [investigations.md](investigations.md):
1. Pin OpenRCT2 (`v0.5.7`), locate RCT2 assets, and verify native SDL2 + headless `--user-data-path` execution.
2. Live headless plugin smoke test (`network.createListener()`, NDJSON round-trip, `queryAction`).
3. Audit exact `v0.5.7` `openrct2.d.ts` `GameAction` names/args (including `.td6` placement support and JS engine constraints).
4. Measure headless tick speed and estimate multi-year scenario benchmark duration.
5. Read-only Phase 2 C++ survey (`GameState_t`, `Vehicle::UpdateTrackMotion`, `RideRatings`) to lock forward-compatible types in `packages/protocol/src/coaster.ts`.

### Milestone 1 — Workspace Scaffold, Plugin Bundle & IPC Smoke Test
- Initialize TypeScript workspace (`packages/protocol`, `packages/plugin`, `packages/orchestrator`).
- Implement `scripts/doctor.ts` and automated GUI/headless IPC smoke tests (`typecheck`, `test`, `doctor`).

### Milestone 2 — World Model, Site Scanner & Terrain-Aware A\* Pathfinder
- Incremental `TileGrid` sync, semantic zones, guest-thought & financial/ride bottleneck summaries.
- `solver/footprints.ts`, `solver/pathfinder.ts` (slopes, stairs, bridges, single-wide path hygiene, queue/exit routing), and `solver/prebuilts.ts` (flat rides, stalls, `.td6` coasters).

### Milestone 3 — Neuro SDK Client & Mode State Machine
- Persistent WebSocket client, answer-before-execute discipline, reconnect recovery, stale `menu_id` rejection, and timed `actions/force`.
- `PARK_DIRECTOR` and `PLACEMENT_MODE` schemas + validation.

### Milestone 4 — In-Window Retro HUD, Auto-Director Camera & Streamer Web Console
- `plugin/src/hud.ts` (`ui.openWindow` inside OpenRCT2's native SDL2 window), `plugin/src/camera.ts` auto-director, and `orchestrator/src/console/` web console.

### Milestone 5 — Mock Director & Headless Scenario Benchmark
- Deterministic `director/mock.ts` playing the same menus as Neuro.
- `bench/` multi-year headless scenario runner (e.g., *Crazy Castle*) + scorecard with zero pathfinding traps or unhandled errors.

### Milestone 6 — Live Gary Playtest & Phase 1 Polish
- End-to-end GUI playtest against Gary; tune state compression, pacing, and camera behavior; freeze Phase 1 baseline.
