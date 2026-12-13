# Neuro-Coaster — Phase 1 (MVP) Plan

> Historical milestone record. File lists, protocol versions and verification results describe this phase. For current behavior see the [development guide](development-guide.md), [IPC reference](protocol.md) and [action reference](neuro-integration.md).

This document details the Phase 1 (MVP) architecture, repository layout, and milestone breakdown for `neuro-coaster`, designed so Phases 2 and 3 plug in without major refactoring.

---

## 1. Repository & Code Organization (Built for Phases 1 → 3)

All-TypeScript monorepo sharing a single `packages/protocol` package across the OpenRCT2 in-game plugin, the external Node.js orchestrator, and the streamer web console.

```text
neuro-coaster/
├── PLAN.md                          # High-level 3-phase architecture
├── docs/
│   ├── phase-1-plan.md              # This detailed Phase 1 plan
│   └── protocol.md                  # Versioned NDJSON IPC spec (plugin <-> orchestrator)
├── openrct2/                        # Pinned OpenRCT2 build/patch metadata
│   ├── PIN.txt                      # Pinned upstream OpenRCT2 tag/commit (v0.5.7)
│   └── patches/                     # Empty in Phase 1 (unless headless turbo needs a tiny hook); Phase 2 C++ sim lives here
├── packages/
│   ├── protocol/                    # Shared IPC envelopes & domain types (single source of truth)
│   │   └── src/
│   │       ├── ipc.ts               # Versioned NDJSON framing; IpcMethodMap / IpcEventMap type both ends
│   │       ├── state.ts             # ParkSnapshot, RideSummary, GuestsSummary, TileSummary (+ Z spans), ZoneSummary
│   │       ├── actions.ts           # Batched queryAction/executeAction, camera, highlight, HUD payloads
│   │       ├── coords.ts            # Tile/world coordinate types, direction deltas, tile rectangles
│   │       ├── openrct2.ts          # Named v0.5.7 engine constants (ride types, flags, enums)
│   │       ├── map-codec.ts         # Columnar get_map_tiles wire format (encode/decode)
│   │       └── coaster.ts           # Reserved forward-compatible types for Phase 2 (TrackHead, SimResult)
│   ├── plugin/                      # OpenRCT2 in-game plugin (bundled to QuickJS ES2020 JS)
│   │   └── src/
│   │       ├── main.ts              # Plugin lifecycle, typed IPC handler table, hook subscriptions
│   │       ├── transport.ts         # Localhost TCP server (NDJSON framing, event broadcast)
│   │       ├── reader.ts            # Reads park, rides, guests, staff, tiles, unlocked objects
│   │       ├── executor.ts          # Batched queryAction / executeAction runner (strictly GameAction-only)
│   │       ├── dirty.ts             # Turns executed GameActions (anyone's) into map_dirty rectangles
│   │       ├── camera.ts            # ui.mainViewport focus + tile highlight (no-op in headless)
│   │       └── hud.ts               # In-window retro ui.openWindow viewer panel (no-op in headless)
│   └── orchestrator/                # External brain, solvers, Neuro SDK, console, test bench
│       └── src/
│           ├── cli.ts               # Subcommands: watch, headless, bench (flag parsing only)
│           ├── config.ts            # .env + overrides (RCT2 path, SDK WS URL, ports)
│           ├── session/             # Composition root
│           │   ├── session.ts       # createSession(): constructs and wires every component below
│           │   └── settings.ts      # SettingsStore: operator settings, subscribe/update
│           ├── bridge/              # Typed IPC client, OpenRCT2 process launcher, footpath object lookup
│           ├── world/               # Map cache and analysis
│           │   ├── world-model.ts   # Incremental cache driven by map_dirty; changedSince(revision, rect)
│           │   ├── tile-grid.ts     # TileGrid: clearance, walls, reachability, Z spans
│           │   ├── zones.ts         # Named park zones & staff patrol-zone generation
│           │   └── analyzer.ts      # Bottleneck / guest-need summaries
│           ├── solver/              # Pure offline-testable planners (no OpenRCT2 runtime required)
│           │   ├── build-plan.ts    # BuildPlan / BuildStep: a build as ordered, tagged GameActions
│           │   ├── footprints.ts    # Candidate site search and scoring
│           │   ├── pathfinder.ts    # Terrain-aware 3D A* path/queue/exit router + RCT2 path hygiene
│           │   ├── track-walker.ts  # Walks track pieces from segment geometry (shared with Phase 2)
│           │   ├── flat-rides.ts    # Flat ride & stall site planning -> BuildPlan
│           │   ├── td6.ts           # .td6 parser
│           │   ├── td6-placement.ts # .td6 coaster layout & site planning -> BuildPlan
│           │   └── path-expansion.ts# Footpath network extensions -> BuildPlan
│           ├── stage/               # What the viewer sees that is not game state
│           │   ├── stage.ts         # Stage interface (camera, highlight, step pacing, holds) + HeadlessStage
│           │   └── viewport-stage.ts# Phase 1 GUI stage; Phase 1.5's motor is another implementation
│           ├── director/            # Decision pipeline
│           │   ├── engine.ts        # DirectorEngine: everything the director can ask of the game
│           │   ├── live-engine.ts   # DirectorEngine on a running OpenRCT2 (world + planners + executor + stage)
│           │   ├── build-executor.ts# Runs a BuildPlan: create, dry-run, execute, roll back
│           │   ├── park-director.ts # Mode state, action queue, park events, reporting
│           │   ├── action-handlers.ts # One table entry per Neuro action (schema, modes, prepare)
│           │   ├── schemas.ts       # Flat Neuro SDK action schemas
│           │   ├── validate.ts      # Validates arguments against the registered schema
│           │   ├── presenter.ts     # Compresses world state + numbered menus into concise Neuro context
│           │   ├── camera-director.ts # Auto-pans between points of interest when the stage allows
│           │   └── mock.ts          # Deterministic mock player speaking the real Neuro SDK protocol
│           ├── neuro/               # Neuro SDK WebSocket client (reconnect, forces, deferred force after result)
│           ├── console/             # Streamer web console HTTP/WS server + UI (evil-boom console style)
│           └── bench/               # Headless scenario runner & scorecard
├── scripts/
│   ├── setup-openrct2.sh            # Fetch/setup pinned OpenRCT2 + link compiled plugin
│   └── doctor.ts                    # Verifies OpenRCT2, RCT2 assets, plugin load, and headless IPC smoke test
└── tests/                           # Fast offline solver/state-machine/SDK unit tests + headless integration tests
```

### Architectural Invariants
- **Offline-testable `solver/`:** Footprint scoring, A\* pathing, and RCT2 path-hygiene rules operate on a plain `TileGrid` (live snapshots or synthetic test fixtures) and return `BuildPlan`s; they never talk to the game.
- **Plan, then execute, then present:** planners produce steps, `build-executor.ts` runs them (dry-run via batched `queryAction` first, rollback on failure), and the `Stage` decides how each step looks and how long it takes. A chosen site is built or reported as failed, never relocated.
- **One map cache, invalidated by events:** `WorldModel` is refreshed from the plugin's `map_dirty` events, which cover every player's actions, not by timers or "we just built something" flags.
- **Stable actions, director-enforced modes:** all actions are registered once; `park-director.ts` owns the mode, `menu_id` stale-reply guards, and `actions/force` timeouts, and `action-handlers.ts` declares which modes accept each action, so Phase 2's `COASTER_BUILDER` is a new mode plus new table entries.
- **One composition root:** only `session/session.ts` constructs components; the CLI, benchmark, and live tests share it.
- **Headless parity:** Every `ui.*` call in `plugin/` is isolated inside `camera.ts` and `hud.ts` behind `typeof ui !== "undefined"`, so GUI (native SDL2 window) and headless CLI runs share the exact same logic.

---

## 2. Milestones

### Milestone 0 — Investigations & Technical Spikes
The findings that still matter are in [development-guide.md](development-guide.md) §9.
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
- `solver/footprints.ts`, `solver/pathfinder.ts` (slopes, stairs, bridges, single-wide path hygiene, queue/exit routing), and the planners `solver/flat-rides.ts`, `solver/td6-placement.ts`, `solver/path-expansion.ts` (flat rides, stalls, `.td6` coasters, path extensions).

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
