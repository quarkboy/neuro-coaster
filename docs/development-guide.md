# Neuro-Coaster Development Guide

A map of the codebase, how to extend it, and what is still open. [PLAN.md](../PLAN.md) holds the design intent, [protocol.md](protocol.md) the plugin wire format and [neuro-integration.md](neuro-integration.md) everything Neuro sends and is shown; this document is about where things live and how to change them.

Contents:

1. [Current status](#1-current-status)
2. [System map](#2-system-map)
3. [How a Neuro action flows](#3-how-a-neuro-action-flows)
4. [Module reference](#4-module-reference)
5. [Recipes for common changes](#5-recipes-for-common-changes)
6. [Conventions and invariants](#6-conventions-and-invariants)
7. [Testing and verification](#7-testing-and-verification)
8. [Open work](#8-open-work)
9. [OpenRCT2 facts worth knowing](#9-openrct2-facts-worth-knowing)

---

## 1. Current status

[How the project was built](history.md) covers the phases. The table lists where each larger feature stops today. The [code sweep retrospective](code-sweep-retrospective.md) lists what was left as it is.

| Area | Current behavior | Boundary |
|---|---|---|
| Transport | Two-station loops and point-to-point chairlifts, with live Monorail, Miniature Railway and Chairlift tests | Routes still need clear approaches and connected access. |
| Attractors | The builder scores existing macros and searches short approaches to paths, water and track. | Star bonuses are estimates. Actual ratings can change after testing. |
| Dueling | Parallel stations, mirrored or offset layouts and predicted near misses use individual train simulations. | `computePieceTimeline` can use measured entry ticks. The engine does not step both trains concurrently in a shared scratch park. |
| Multiplayer | Two clients share a server, with edit attribution, site reservations and a shared spotlight. | Testing multiple IPC clients is distinct from testing separate human multiplayer clients. |
| Simulation | Engineering is the default. Assisted feedback hides precise predictions. | Read the [information access audit](information-access-audit.md) before exposing new data. |

### Landscaping and verification

- `inspect_park` with topic `scenery` reads the live object catalogue. The planner rechecks each requested identifier at build time. Small scenery roles in `solver/scenery-roles.ts` use object IDs, flags and English names. Test custom sets for misclassified parts. Keep variation deterministic across budget queries and count only executed steps in the result. Run `node --test tests/creative-scenery.test.ts` for the catalogue and planner checks.
- `decorate_area` shows a change in published excitement only if the game recalculates in time. The patched graphical client selects objects, rotates them, sets colors, and uses the scenery tool or sign window for placement, repainting, replacement, lettering and removal. The native tool receives an exact target so overlapping scenery can be selected by height, quadrant or edge. Headless runs and clients without the necessary motor controls retain direct execution.
- Run `node scripts/test-scenery-motor.ts` with the patched graphical client, built plugin and Crazy Castle installed. This runs offscreen, disables direct execution, checks the native action sequence and verifies a raised stack on the map. Pass `--visible` to watch on a desktop.
- `terraform_zone` reports how many tiles became buildable or flat, not sites. `dig_lake` and `raise_hill` are fixed 3x3 patches. `flatten_for_building` moves each tile at most two steps per call and stops at 36 operations.
- The streamer console has no controls for the landscaping, transport or colour-theme actions. `MockDirector` and the benchmark cover a transport build, `furnish_area` and `decorate_area`, but not `terraform_zone` or the custom coaster.

---

## 2. System map

```
Neuro SDK server (Neuro, Gary, or the built-in MockDirector)
        │ WebSocket
        ▼
orchestrator (Node 22, runs TypeScript directly)
  cli.ts ─► session/session.ts  single-agent wiring (versus uses multi-session.ts)
     ├─ neuro/client.ts          SDK transport
     ├─ director/park-director   validation, crisis detection, HUD and feed
     │    ├─ menus.ts            mode transitions, modal pause and forced decisions
     │    ├─ action-queue.ts     acknowledgement order and game execution
     │    ├─ schemas.ts          action definitions (JSON schema)
     │    ├─ action-handlers.ts  one table entry per action: validate, then run
     │    ├─ presenter.ts        briefs, reports and menus
     │    ├─ messages.ts         shared action result messages
     │    └─ engine.ts           DirectorEngine: what the director can ask of the game
     ├─ director/live-engine     DirectorEngine over a real game (facade)
     │    ├─ director/live/*     its parts: proposals, commit, drafts, management, landscaping
     │    ├─ solver/*            pure planners: TileGrid -> BuildPlan or call list
     │    ├─ coaster/*           custom coaster drafting (stateful session + pure helpers)
     │    ├─ build-executor.ts   runs a BuildPlan: dry-run, execute, roll back
     │    └─ stage/* , motor/*   what viewers see: camera, highlight, cursor, windows
     ├─ world/world-model        map cache kept fresh by plugin dirty events (with actor attribution)
     ├─ bridge/ipc-client        typed NDJSON client; bridge/launcher starts the game
     └─ console/*                streamer web console and overlay (single & Versus multi-agent)
        │ TCP 127.0.0.1:11753, NDJSON, protocol v21
        ▼
plugin (packages/plugin, bundled to dist/plugin/neuro-coaster.js, ES2020)
  main.ts handler table ─ reader.ts ─ executor.ts ─ dirty.ts ─ multiplayer.ts ─ hud.ts ─ camera.ts ─ motor.ts ─ coaster.ts
        │
        ▼
OpenRCT2 v0.5.7 + openrct2/patches (0001 neuroMotor cursor, 0002 scratch coaster simulator, 0003 scenery availability, 0004 scenery rating, 0005 wall metadata, 0006 large scenery and banner metadata, 0007 active marketing, 0008 Visual Studio project entries)
```

Three packages share types through `@neuro-coaster/protocol`:

| Package | Runs in | Role |
|---|---|---|
| `packages/protocol` | Both sides | Types for state and IPC, coordinate helpers, engine constants, the map codec. No runtime dependencies. |
| `packages/plugin` | OpenRCT2's JS runtime | Reads the world, runs `GameAction`s, reports dirty tiles, draws the HUD, exposes the motor and simulator patches. |
| `packages/orchestrator` | Node | Everything else. |

---

## 3. How a Neuro action flows

Using `furnish_area` as the example:

1. `NeuroClient` receives the action call and hands it to `ParkDirector.handleActionCall`.
2. The director looks up the `ActionHandler`, checks the current mode against `handler.modes`, and validates the arguments against `handler.def.schema` ([validate.ts](../packages/orchestrator/src/director/validate.ts)).
3. `handler.prepare(ops, args)` does every check that needs no slow work and returns a `PreparedAction`. Its `message` is sent to Neuro at once as the `action/result`.
4. Mutations are exclusive by default. Only assign a handler a `queueGroup` if its targets remain valid across every other group and its preparation is side-effect free. The director repeats preparation after waiting for a previous write. Keep actions that depend on a changing menu, draft, quote or world selection exclusive. Test overlapping calls with the delayed engine in `tests/action-queue.test.ts`. Inspections use a separate read path. A maintenance stop can request cancellation while the current gesture completes. See [queue semantics](neuro-integration.md#one-thing-at-a-time).
5. `run` calls one `DirectorEngine` method. `LiveDirectorEngine` passes it to a module in `director/live/`, which fetches the grid and catalog, calls a pure planner, dry-runs with `query_batch`, executes with `execute_batch`, and returns `{ ok, message }`.
6. `ops.report(feedback)` refreshes the world, then pushes the message to Neuro as context, to the activity log, to the HUD and to the feed.

Build actions add a menu step. `start_build` calls `engine.proposeSites`, which returns `SiteProposal`s; `DirectorMenus` opens a `PlacementMenu` and enters `PLACEMENT_MODE`. `choose_site` calls `engine.commitSite`, which either executes the stored `BuildPlan` or, for `custom_coaster`, starts a `CoasterDraftSession` and enters `COASTER_BUILDER`.

### Building non-coaster rides

Call `start_build(category="custom_ride")` to browse unlocked vehicles. Pick an `item_number` and repeat the call with `design="?"` to see that vehicle's piece names. Supply a space-separated `design` to author a layout, or omit it for the preset. Use `choose_site` to build the selected layout with queues and exits. No saved track file is required.

For live construction, pass `design="draft"` on the numbered item. After `choose_site`, the director enters `RIDE_BUILDER`. `RideDraft` holds the construction window and filters the next pieces using geometry and live game queries. Each `edit_ride` places one choice through the motor. Use `undo`, `finish`, `auto` or `scrap` when offered. The operator console shows progress and can scrap the draft. See the [action sequence](neuro-integration.md#45-non-coaster-builder-ride_builder).

In a full design string, each track begins with a westbound station. Optionally start with `station2` through `station12` to choose its length. Finish level facing west at the origin, or append `auto` for a bounded search using level track. Balance the elevation yourself. For example, `up climb crest down drop valley` makes a hill. If a design fails, revise the sequence and resubmit it.

| Rides | Design options |
|---|---|
| Mini Golf | All five holes. Try `holeA holeD holeB auto`. D and E turn. |
| Go Karts | Tight, medium and wide bends, sloped curves and diagonals. Try `up crest down valley right auto`. |
| Car Ride, Ghost Train, Monster Trucks, Mini Helicopters, Monorail Cycles | Use the vehicle palette for tunnels, brakes, rapids, bends and slopes. |
| Boat Hire, Submarine Ride | Guided water circuits. Boat Hire also accepts just a dock length like `station3`. |
| Dinghy Slide | Prefix individual pieces with `tube-` for enclosed track. Try `up crest tube-down tube-valley right auto`. |
| River Rapids, Log Flume, Splash Boats, River Rafts | Check the menu for ride-specific waterfalls, whirlpools, rapids, reversers and photos. |
| Miniature Railway, Monorail, Suspended Monorail | Optionally include a second station, e.g. `right flat flat right stop right flat flat right`. |
| Chairlift | Supply a one-way route ending level. The far station is automatic. |
| Observation Tower, Launched Freefall, Roto Drop, Lift | Supply 1–30 sections as a string. The lift receives a second landing. Tall landings need room for paths down to the park. |
| Maze | Use half-tile steps like `EEESSWWWSSEEE` from a west entrance to an east exit. Prefix a move with `@` to reposition or `-` to fill the previous cell. The starting quadrant fixes the orientation. |

The graphical motor selects the custom design row when present, operates the construction window and checks clicks against the action log. A step the UI cannot complete falls back to the planned game action. Headless sessions execute the same plan directly.

Free-roaming Boat Hire needs level water, open water at each end, a route around the station and space for guest access. A dock ramp can start at water level. A park can unlock boats before any suitable dock sites are reachable. The planner leaves terrain and scenery intact. On maps such as Crazy Castle a path beside the lake can be disconnected or behind a wall. The shared pathfinder estimates walking distance from the entrance-connected network, then checks the route in 3D. Footpath ramps can follow matching terrain slopes. Look at the new path tile count when choosing a site. The cost shown for generated and saved layouts covers paths alone. Guided courses require level water across the full track footprint.


---

## 4. Module reference

Paths are relative to `packages/orchestrator/src/` unless stated.

### 4.1 Protocol (`packages/protocol/src/`)

| File | Owns |
|---|---|
| `ipc.ts` | `PROTOCOL_VERSION`, `IpcMethodMap`, `IpcEventMap`. Adding a method here breaks the build until the plugin and client implement it. |
| `actions.ts` | `EngineActionCall`, batch params and results, object and track queries. |
| `state.ts` | `ParkSnapshot`, `RideSummary`, `TileSummary`, `LoadedObjectSummary`, `RideTrackPieceInfo`, `ZoneSummary`. |
| `openrct2.ts` | Named engine constants: ride modes, flags, colours, `MapSelectType`, `RideDepartFlag`. New magic numbers from the game belong here. |
| `coords.ts` | `tileToWorld`, `worldToTile`, `dirDelta`, `reverseDir`, `rotateXY`, `tileKey`, `manhattan`. |
| `map-codec.ts` | Columnar tile encoding and `TileFlag` bits. |
| `coaster.ts`, `motor.ts` | Types for the simulator and cursor patches. |

### 4.2 Plugin (`packages/plugin/src/`)

| File | Owns |
|---|---|
| `main.ts` | The handler table, typed as `{ [M in IpcMethod]: Handler<M> }`. |
| `reader.ts` | All reads: snapshot, rides, guests, staff, research, objects, map tiles, track segments, placed track pieces. |
| `executor.ts` | `query_batch` and `execute_batch` over `context.queryAction` and `executeAction`. |
| `dirty.ts` | Turns every executed `GameAction` into `map_dirty` rectangles (including per-actor attribution). |
| `multiplayer.ts` | Multi-client agent registry, direct action, captured motor and multiplayer attribution, ride ownership table, and soft site reservations. |
| `hud.ts`, `camera.ts` | The in-window HUD and toast, viewport focus and tile highlight. |
| `motor.ts`, `coaster.ts` | Thin wrappers over the `neuroMotor` and `neuroCoaster` APIs the C++ patches add. |

The plugin is bundled as one ES2020 file by [scripts/build-plugin.ts](../scripts/build-plugin.ts) and type-checked separately with `tsconfig.plugin.json`. Rebuild it after any change under `packages/plugin` or `packages/protocol`.

### 4.3 World (`world/`)

- `world-model.ts`: `WorldModel` loads the map in row bands, re-reads only dirty rectangles, and keeps a revision counter. `changedSince(revision, rect)` is what makes same-site replanning possible.
- `tile-grid.ts`: `TileGrid` is the immutable view planners read. Useful queries: `isClearForBuilding`, `isZRangeFree`, `hasWallBetween`, `getReachablePathTiles`, `getOwnedBounds`, `withSimulatedPaths`.
- `zones.ts`: zones are 16x16 sectors, labelled by compass position. Mechanics use station-based areas. `handyman.ts` partitions connected paths by estimated cleaning workload.
- `analyzer.ts`: bottleneck alerts for the park brief.

### 4.4 Planners (`solver/`)

Each is a pure function of a `TileGrid` plus catalog data. None touches the game.

| File | Entry points | Output |
|---|---|---|
| `build-plan.ts` | `BuildPlan`, `BuildStep`, `bindStep`, `withRideOptions`, `planBounds` | The plan data model. |
| `track-steps.ts` | `trackPlaceStep`, `trackRemoveStep`, `hutStep`, `hutDoorstep`, `pathSteps` | The one place a track piece, hut or path becomes a `BuildStep`. |
| `area-plan.ts` | `AreaPlan`, `areaStep`, `emptyAreaPlan` | The shape every landscaping planner returns. |
| `pathfinder.ts` | `findPath`, `findQueue`, `pathTileToActionCall` | Terrain-aware A* and a bounded search for queue switchbacks and bridges. `path-scoring.ts` owns the distance field, heuristic and movement penalties. Keep clearance checks in the search. |
| `queue-length.ts` | `queueTarget`, `queuePenalty`, `rankQueueSites` | Ride-specific queue lengths and site ranking with a short lookahead. |
| `footprints.ts` | `findCandidateSites` | Scored footprints for flat rides and stalls. |
| `flat-rides.ts` | `planFlatRideSites`, `planFlatRideAt`, `FLAT_RIDE_SPECS` | Plans for flat rides and stalls. |
| `custom-rides.ts` | `customRideLayouts`, `dockHeight`, `boatCanReturn` | Generates non-coaster presets, stations, towers, maze cells and docks. |
| `ride-design.ts` | `designHelp`, `designRide` | Validates authored piece sequences and searches for a level return. |
| `td6.ts`, `td6-placement.ts` | `scanTd6Directory`, `planTd6Sites`, `planTd6At` | Parses saved designs and fits both saved and generated layouts to the park. |
| `track-walker.ts` | `walkTrack`, `advanceHead` | The one implementation of walking track pieces from a head. |
| `path-expansion.ts` | `planPathExpansions` | Path network extensions. |
| `upkeep.ts` | `planFurnishArea`, `resolveAreaScope`, `classifyPathAdditions` | An `AreaPlan` (`FurnishPlan`). Repairs place the original item in one step. |
| `furnishing-demand.ts` | `furnishingDemand`, `walkPaths` | Ranks sites by guest needs and queue waits. Demand and spacing use the same path connections. |
| `scenery.ts` | `planDecorateArea`, `listAvailableSceneryStyles` | A `DecoratePlan`. `scenery-sites.ts` surveys occupancy and orders candidates. `director/live/decoration-budget.ts` reprices the plan after each query. Only accepted poses consume space and coverage. |
| `terraform.ts` | `planTerraformZone` | An `AreaPlan` (`TerraformPlan`); `dig_lake` adds water as `followUpSteps`. |
| `object-kinds.ts` (shared in `packages/protocol/src`) | `classifyObject`, `isStockObject`, `identifierStem` | How loaded objects are told apart: stock ones by identifier, custom ones by whole words in the name. |
| `color-themes.ts` | `COLOR_THEMES`, `buildRideAppearanceCalls`, `buildRideAppearanceSteps` | Palettes as `ridesetappearance` calls or steps. |

### 4.5 Coaster builder (`coaster/`)

| File | Owns |
|---|---|
| `catalog.ts` | `MACRO_ELEMENT_CATALOG`, macro walking, occupied Z spans, `isTrackFootprintClear`. |
| `router.ts` | `findReturnToStationPath` and `canCloseCircuit`: 3D track-piece A\*. Also used by `transport.ts`. |
| `transport.ts` | `planTransportRideRoutes`, `planTransportRouteAt`: two-station loops and point-to-point routes as `BuildPlan`s of kind `transport_ride`. It lives here because it is a client of the track router. |
| `messages.ts` | `draftMessages`, `optionMessages`, `describeStationSite`: shared draft messages and labels. |
| `diagnostics.ts` | `analyzeCoasterSimulation` checks stalls, station speed, forces and return access in order. Keep fix IDs stable and offer a single trim per section. `applyCoasterFix` rewrites the piece list. |
| `station-sites.ts` | `planCustomCoasterStationSites`, `replanCustomCoasterStationSite`, `stationStillFits`, `routeStationPaths`, `stationRunwayKeys`, `stationPiecesAt`, `hutClearanceSpans`, `CUSTOM_STATION_TYPES`, and the hut placement helpers (`clearStationGround`, `findHutGround`, `lowestHutStationZ`, `hutPairAt`) shared with `dueling.ts` and `transport.ts`. |
| `session.ts` | `CoasterDraftSession`: owns live track edits, rollback, tuning, simulation, step IDs and the current option list. |
| `draft-history.ts` | Builds a new history of sections, pieces, endpoint and closure state. Undo plans retain the station. Commit only after the live operations succeed. |
| `draft-options.ts` | `DraftOptions` checks candidate clearance, simulates shuttles and macros, ranks offers and validates returns for menus and finishing. It has no access to live editing. |
| `special-layouts.ts` | Complete launch spikes and reversing Heartline circuits, required pieces, launch modes and limits. |
| `operating-modes.ts` | Maps supported ride modes to and from SDK labels. |
| `tunnels.ts` | Finds and describes buried track candidates and crossings. |
| `ranking.ts` | `rankMacroCandidates`: the pure ordering of macros offered next. |
| `attractors.ts` | `scanSpatialAttractors`, `evaluateMacroAttractors`. |
| `dueling.ts` | `orderRideTrackPieces`, `computePieceTimeline`, `findDuelingNearMisses`, `planSyncedParallelStationSites`. |

`CoasterDraftSession.refreshState` simulates the current track, runs `DraftOptions.validatedReturn`, checks diagnostic fixes and builds the next menu. The eight ordinary menu slots do not cap the number of simulator calls. Rejected previews, shuttles, return alternatives and fix checks also cost requests.

### 4.6 Director (`director/`)

| File | Owns |
|---|---|
| `schemas.ts` | `ACTION_*` definitions, `BuildCategory`, `getStableActions`. |
| `action-handlers.ts` | `ACTION_HANDLERS`, `DirectorOps`, `PreparedAction`. |
| `park-director.ts` | Action validation, crisis detection and resolution, HUD sync and operator overrides. |
| `menus.ts` | `DirectorMenus` owns mode transitions, menu IDs, active drafts, event prompts, HUD choice lines and modal pause ownership. Consume a choice synchronously, then clean up the placement and pause in queued work. |
| `action-queue.ts` | `ActionQueue` orders acknowledgements separately from writes. Operator overrides and timeouts share the writer queue. Reports and stop requests can run immediately. |
| `engine.ts` | The `DirectorEngine` interface and its shared types. |
| `live-engine.ts` | `LiveDirectorEngine`: a facade. It builds the `LiveContext`, holds the placement-menu stage hold and the `CoasterDrafts`, and delegates every method. |
| `live/context.ts` | `LiveContext` (client, world, stage, catalog, scenes) and `SceneRunner`: `scene()` holds the stage and settles it; `act()` runs management calls through the motor where it can. |
| `live/catalog.ts` | `EngineCatalog`: loaded objects, track segments, path style, coaster specs (cached), and the shipped and saved TD6 designs. |
| `live/proposals.ts` | `PROPOSERS`, one entry per `BuildCategory` (`list`, `propose`); `makeProposal`; the tagged `ProposalPayload`. |
| `live/commit.ts` | `commitBuildPlan`, plus `currentStationSite` and `stationPlacementFailure` for coaster stations. All replanning lives here. |
| `live/coaster-drafts.ts` | `CoasterDrafts`: the one open `CoasterDraftSession`, its stage hold, and its results as engine feedback. |
| `live/service.ts`, `live/cleanup.ts` | Ride service and urgent litter response. |
| `live/land.ts`, `live/path-edits.ts`, `live/vegetation.ts` | Land quotes, guarded path changes and priced clearance. |
| `live/ride-draft.ts`, `live/work.ts` | Interactive non-coaster edits and maintenance progress. |
| `scenario.ts`, `attendance.ts` | Objective pace, eligibility, attendance and retention reports. |
| `live/management.ts` | Rides, staff, finances, guests, crises, game clock. |
| `live/patrols.ts` | Applies patrol tile differences, verifies the result and places handymen inside their assignments. The motor opens the staff patrol tool and sizes the brush to solid blocks of changed tiles up to 16×16. Narrow edges and gaps use one-tile strokes. The first tile determines whether a stroke adds or erases. The motor waits for size changes and checks the game mask before retrying missed tiles. If the tool closes while the motor still owns the pointer, it can reopen it for the same worker and replan the remaining tiles. A final correction taps individual missed tiles. Headless, instant and older builds without the brush support use direct actions. |
| `live/landscaping.ts` | `furnishArea`, `decorateArea`, `terraformZone`, all through `runAreaPlan`. |
| `live/camera-target.ts` | `focusCamera` and what each target resolves to. |
| `build-executor.ts` | `executeBuildPlan`: create ride, dry-run, execute step by step through the stage, roll back on failure. |
| `presenter.ts` | `formatParkBrief`, `formatInspectReport`, `formatPlacementMenu`, `formatCoasterBuilderState`, `formatDollars`: the longer texts. |
| `messages.ts` | One function per sentence the live engine reports, grouped by concern (`rideMessages`, `buildMessages`, `landscapeMessages`, ...). |
| `options.ts` | Re-exports the option types and enum lists the planners define, for `schemas.ts`, `engine.ts` and the handlers. |
| `camera-director.ts`, `presence-director.ts` | Auto-camera and idle cursor presence. |
| `mock.ts` | `MockDirector`, the deterministic stand-in for Neuro used by `--mock` and the benchmark. |

### 4.7 Stage and motor (`stage/`, `motor/`)

`Stage` ([stage/stage.ts](../packages/orchestrator/src/stage/stage.ts)) is the interface for everything viewers see that is not game state. Three implementations exist: `HeadlessStage` (instant), `ViewportStage` (camera and highlight) and `MotorStage` (virtual cursor on the patched build).

Optional `Stage` methods mark what only the motor can do: `beginBuild`, `performActions`, `settle`, `inspectRide`. Callers must handle their absence.

`stage/run-steps.ts` holds `executeStagedSteps`, which runs steps that are not part of a `BuildPlan` (coaster draft pieces, landscaping): the stage presents each step, then it executes; an instant stage gets one batch.

Use these boundaries when adding a workflow under `motor/`.

| Modules | Responsibility |
| --- | --- |
| `motor-stage.ts`, `engine.ts`, `choreographer.ts` | Connect stage calls to serialised cursor operations and compose gestures. |
| `ui-operator.ts`, `ui-gestures.ts`, `controls.ts` | Operate widgets, share list and grid targeting, and register controls for the [window audit](window-audit.md). |
| `world-sight.ts`, `construction-view.ts` | Resolve occlusion at world targets and manage temporary construction views. |
| `ui-management.ts`, `management-controls.ts` | Preserve batch order, group paired actions and patrol strokes, decide fallback and share spinner and action matching helpers. |
| `management-rides.ts`, `management-people.ts`, `management-park.ts` | Own the ride, staff and guest, and park window sequences respectively. |
| `ui-builder.ts`, `build-tools.ts` | Own one build's capture, step dispatch and teardown. Share placement checks across tools. |
| `build-rides.ts`, `build-paths.ts` | Select and place rides, designs and huts, or lay paths and queues. Keep tool state local to the build. |
| `ui-coaster-builder.ts`, `ui-landscaping.ts` | Operate track construction and the scenery, land and water tools. |

A build already owns the cursor inside `engine.run`. Reuse `buildSetting` for ride settings there. Starting a second queued operation inside the first can deadlock. Return an action result for a confirmed click, including a rejected click. Return `null` only when direct execution is safe. For an unconfirmed paid refurbishment, report uncertainty and require inspection before retrying. Release capture and restore temporary views even on cancellation. Repeated teardown must leave a later build alone.

### 4.8 Session, console, bench, scripts

- `session/runtime.ts` shares client configuration, the version handshake, agent registration, stage selection and motor status. `console/ui.html.ts` assembles the styles, setup, panels and render scripts. The OBS view lives in `overlay.html.ts`.
- `session/session.ts`, `session/multi-session.ts`, `session/stream-manager.ts`: `createSession()` (single-agent), `createMultiAgentSession()` (Twin-Neuro `--versus` with `ScopedStage` cursor/camera spotlight arbitration), and `StreamManager` (remote Start/Stop/Restart stream lifecycle for the web console) construct and wire everything. `settings.ts` (beside `config.ts`) holds operator settings that components subscribe to (`consoleHost`/`consoleToken`), and `errors.ts` holds `errorText`.
- `console/`: HTTP and WebSocket server (`server.ts`, with optional bearer token auth and `/api/game/{start,stop,restart}`), `controller.ts` (`SessionController` + `ConsoleBackend`), and the UI assembled by `ui.html.ts` (Stream Control Deck, Pause/Speed controls, HUD/Versus controls).
- `bench/runner.ts`: the headless scorecard run.
- `scripts/`: `doctor.ts` (environment check), `build-openrct2.sh` (patched build), `setup-openrct2.sh`, `motor-selftest.sh`, `gary.sh`, `window-audit.ts`.

---

## 5. Recipes for common changes

### 5.1 Add a Neuro action

1. Define `ACTION_<NAME>` in `director/schemas.ts` and add it to `getStableActions`. Keep the schema flat, with `additionalProperties: false`. Money parameters end in `_dollars`.
2. Add the method to `DirectorEngine` in `director/engine.ts`.
3. Add its option types, if a planner defines any, to `director/options.ts`. Add an entry to `ACTION_HANDLERS` in `director/action-handlers.ts`. Do cheap checks in `prepare`; use the `engineAction` helper for the common "call engine, report result" case.
4. Implement it as a function taking `LiveContext` in the matching `director/live/` module, put its result sentences in `director/messages.ts`, add the one-line delegate to `LiveDirectorEngine`, and add it to `tests/helpers/stub-engine.ts` so the director tests compile. A landscaping action plans an `AreaPlan` and calls `runAreaPlan`.
5. Put the planning logic in a pure function under `solver/` and unit-test it against a hand-built `TileGrid`.
6. Tell Neuro the action exists: the controls line in `formatParkBrief` is the only standing hint she gets.
7. Add its row to the action table in [neuro-integration.md](neuro-integration.md#4-actions); `npm run check:docs` fails until the row and every argument are there.

### 5.2 Add a build category

1. Add it to `BuildCategory` and `BUILD_CATEGORIES` in `schemas.ts`.
2. Add an entry to `PROPOSERS` in `director/live/proposals.ts`; the `Record<BuildCategory, ...>` type makes the compiler ask for it.
3. Have the planner return `BuildPlan`s and wrap each with `makeProposal`, supplying a real `replan(grid)` that plans the same build at the same site.
4. If the plan needs a new `BuildPlanKind` or `BuildStepKind`, add it in `solver/build-plan.ts`, then check `MotorStage` (`STEP_CURSORS`, `QUICK_STEPS`) and `motor/ui-builder.ts` handle it.

### 5.3 Add an IPC method or state field

1. Add the method to `IpcMethodMap` in `packages/protocol/src/ipc.ts`, with its param and result types in `actions.ts` or `state.ts`. Bump `PROTOCOL_VERSION`.
2. Implement the handler in `packages/plugin/src/main.ts` (the compiler will insist) and the read in `reader.ts`.
3. Add a typed wrapper to `bridge/ipc-client.ts`.
4. Implement it in `tests/helpers/fake-game.ts`.
5. Add the method to [protocol.md](protocol.md) and update the version in its title, then run `npm run build:plugin`.

New per-tile data goes through `TileFlag` and both `encodeMapTiles` and `decodeMapTiles` in `map-codec.ts`, plus `readMapTiles` in the plugin.

### 5.4 Add a coaster macro element

Add a `MacroElementDef` to `MACRO_ELEMENT_CATALOG` in `coaster/catalog.ts`. `getSupportedMacroElements` filters by what the ride type supports. Then give it a score in `rankMacroCandidates` (`coaster/ranking.ts`), because only the top eight ranked macros are evaluated at each step, and an unscored macro may never be offered.

### 5.5 Add a diagnostic or fix

Add detection to `analyzeCoasterSimulation` and a pure rewrite to `applyCoasterFix` in `coaster/diagnostics.ts`. Respect the `allowFix` filter for both suggestions and prose. `previewFix` checks reserved access and simulates the full replacement before listing and again before mutation. Test a stale conflict, contiguous choice IDs, a valid edit and rollback.

### 5.6 Add a spatial attractor kind

Add the kind to `AttractorKind`, emit it from `scanSpatialAttractors`, and set its tile tolerance in `evaluateMacroAttractors`. See §1 for what attractors do and do not do yet.

### 5.7 Add a colour theme

Add the name to `COLOR_THEMES` and a palette to `COLOR_THEME_PALETTES` in `solver/color-themes.ts`. Both schemas pick it up from the constant.

### 5.8 Change the C++ patch

See [portable builds](portable-builds.md) for platform-specific pins and smoke tests. When changing the pin, update the AppImage SHA-256 in `scripts/setup-openrct2.sh` from the upstream release and verify the downloaded file. Use a clean checkout of the tag in `openrct2/PIN.txt`. Apply the earlier numbered patches in order, then stage that baseline in the vendor checkout. Apply and edit the intended patch, mark new files with `git add -N`, and export only the difference against that index. Check later patches still apply. Never write the combined diff into patch 0001. Rebuild and run `npm run doctor` plus the affected tests.

---

## 6. Conventions and invariants

- **Answer first, then act.** `prepare` must not wait on the game for anything slow. The result message goes out before `run` starts.
- **Keep registrations stable within a catalog.** Park and placement share a catalog. Switch only at draft boundaries. Derive membership from handler modes in `action-catalog.ts` and keep enforcing modes locally. Check costs with `npm run audit:tokens`.
- **Stale choices are refused.** `menu_id` guards placement menus and `step_id` guards coaster options, fixes and interactive ride edits.
- **Never relocate a build.** A changed site is replanned at the same site or fails with a reason. On failure, attempt rollback of placed steps and report any incomplete recovery. Paid clearance and completed maintenance may persist.
- **All mutation goes through `GameAction`.** That is what keeps the map cache and multiplayer correct.
- **Planners are pure.** They take a `TileGrid` and data, and return a plan. They do not call the client.
- **Money is tenths of a dollar internally** and dollars at the Neuro boundary, converted by `dollarsToTenths`.
- **Coordinates.** `TrackHead`, `CoasterSimPieceInput` and action args use world units (32 per tile). `TileXY`, `StationHutSpec` and plan footprints use tiles. Z is always world units; one land step is 16 and standard clearance is 32. Convert with `tileToWorld` and `worldToTile` only.
- **Stage holds.** Anything scripted takes `stage.hold(reason)` and releases it in `finally`. Management actions run inside `scene()` so their windows are closed afterwards.
- **TypeScript runs directly on Node.** `erasableSyntaxOnly` is on, so no enums, parameter properties or namespaces. Imports carry the `.ts` extension.
- **No dead code.** `noUnusedLocals` and `noUnusedParameters` are on in both tsconfigs, so `npm run check` fails on unused imports and locals. Prefix a parameter with `_` when an interface forces it on you. Unused exports are not caught; do not export what only its own file uses.
- **Wording has a home.** Keep replies in named message functions. Put the live engine's results in `director/messages.ts`, coaster draft results and option labels in `coaster/messages.ts`, briefs and menus in `director/presenter.ts`. Keep orchestration separate from formatting. Still inline: the validation replies in `action-handlers.ts` and `park-director.ts`, the planners' `missingReason` and `description` texts, and diagnostics.
- **Folders are layers.** `config`/`errors`/`settings` < `bridge`, `neuro` < `world` < `solver` < `stage` < `coaster`, `motor` < `director` < `console`, `session` < `bench` < `cli`. A folder imports only from its own row or below; `tests/layering.test.ts` fails otherwise. `DirectorWorldView` lives in `world/world-view.ts` for that reason.

---

## 7. Testing and verification

| Command | What it proves |
|---|---|
| `npm run check:docs` | Local links, headings, SDK actions and top-level arguments, IPC rows, protocol version and generated control audit. |
| `npm run audit:source` | Reports the largest modules and functions and exact duplicate bodies for review. |
| `npm run audit:exports` | Fails when a package exports a function, class, constant or enum that no other file uses. |
| `npm run check` | Both TypeScript projects compile. |
| `npm test` | All suites, offline and live. Runs two test files concurrently to limit simultaneous game processes. |
| `npm run test:offline` | The same files with every test marked `needsGame()` skipped. Needs no game files, and is what CI runs. |
| `npm run build:plugin` | The plugin bundles. Required before live tests after plugin or protocol edits. |
| `npm run doctor` | Binaries, data, plugin bundle, patch freshness, and a live ping. |
| `npm run bench` | Five-day headless `MockDirector` run with a scorecard. |
| `scripts/motor-selftest.sh` | The cursor patch, on screen. |

Test layers:

- **Planner unit tests** build a `TileGrid` by hand and assert on the plan. Fast, and the right place for most new logic.
- **Director tests** include `director-lifecycle.test.ts` for queue recovery and modal cleanup. Integration tests use `tests/helpers/stub-engine.ts` and `mock-neuro-server.ts` to check registration, mode rules and argument handling.
- **Fake-game tests** use `tests/helpers/fake-game.ts`, an in-memory plugin stand-in.
- **Shared fixtures:** `tests/helpers/offline-world.ts` (flat grids, basic track segments, a plain coaster spec), `menu.ts` (`parseOptions` for numbered choices in a state text) and `live-session.ts` (`withLiveDirector`, which launches a headless game with the director on a mock Neuro server and closes both, and `withHeadlessGame`, which launches one with only an IPC client). `tunnel-site.ts` prepares the same ridge for graphical and headless crossings. A new live test needs its own user folder and ports.
- **Live tests** launch headless OpenRCT2 on multiple scenarios, through `createSession()` or with a bare IPC client. They are part of `npm test`, so the suite needs the game and its data in place (`npm run doctor` checks both). Each one passes `needsGame()` from `tests/helpers/needs-game.ts` as its test options, which is how `npm run test:offline` knows to skip it. Pass an expansion scenario's path to also skip the test where that pack is not installed.

By area: `landscaping.test.ts` covers furnishing, scenery and terraforming; `transport-and-dueling.test.ts` covers transport, attractors and dueling; `color-themes.test.ts` covers colour themes; `coaster-draft.test.ts` covers the draft on a stage and its failure handling; `layering.test.ts` and `wording.test.ts` hold the two conventions in §6.

Headless tests cannot verify gestures. Run the patched graphical client with `node scripts/test-build-motor.ts` to exercise a Crazy Castle flat ride from selection through placement, entrances, paths, naming, pricing and opening. The check fails on direct execution, lingering capture, an active tool or an open footpath window.

The [graphical fixture](../tests/helpers/motor-session.ts) launches an offscreen game, runs the motor at speed 8 and settles the stage before shutdown. Append `--visible` on a desktop to watch. Use `node scripts/test-<name>-motor.ts` with these names.

- `build`, `draft`, `patrol`, `path`, `tunnel`, `grounds`, `guest` and `scenery` use Crazy Castle.
- `courses` runs Crazy Castle (maze and Jungle Racers TD6), Ghost Town (mini golf) and Alpine Adventures (boat hire). Install the matching Tracks directory.
- `finance` uses Crazy Castle, Factory Capers and Infernal Views for loans, research, admission and advertising.
- `land` uses Japanese Coastal Reclaim. `service` loads `Europe - Renovation.SC6`.
- `special-coaster` builds the launch-tower and Heartline layouts. `mechanic` needs a save path with a broken-down ride.
- `cleanup` needs a save path as the first argument with reachable litter.
- `maintenance` needs a save path with large, unbalanced automatic patrols. It runs a separate offscreen SDK session to check cancellation and speed restoration. It has no visible mode.

Use [motor checks](../tests/helpers/motor-checks.ts) to block direct batches after setup, read uncached tiles and verify cleanup. Keep guarded direct edits in separate tests. Coordinate arguments for guest drops can already be centred. Compare destination tiles and height against the placement receipt before checking the guest's subsequent position.

The draft check follows a custom coaster through opening. It rejects direct actions. Skip colour channels explicitly hidden by the ride window. When adding operating controls, use the ride window's filtered mode order and raw operation value. Displayed launch speeds use different units. For staff pickup, check the tool owner before retrying a missing receipt. A second press can put the employee down.

Run the [full UI sweep](ui-sweep.md) after changes to native widget bindings. It compares the patched client source with the registry and records named clicks separately from game actions. The benchmark exercises a smaller surface than the full test suite.

---

## 8. Open work

See the [code sweep retrospective](code-sweep-retrospective.md) for the habits that keep the code clean and for what no check covers yet.

### Behaviour to know about

- **Landscaping drives native windows.** `UiLandscaping` uses the scenery grid for placement, repairs and restyling. It checks the selected object before the world click. For removal the motor opens Clear Scenery, finds a visible furniture pixel and checks the native right-click target against the requested tile and height. Unsupported motors and unreachable targets retain the direct action fallback. The live furniture catalog is read per job so research and scenario restrictions affect both headless and graphical play.
- **Two meanings of "water".** `hasWater` in `world/tile-grid.ts` (water level above the land) is what terraforming, attractors and the drowning-crisis lookup use. `isClearForBuilding` and `effectiveGroundZ` treat any water level as water, deliberately: they err towards not building.
- **The first `get_ride_tracks` call scans the map.** The plugin keeps placed track in a per-tile cache (`refreshTrackCache` in `reader.ts`) and re-reads only dirtied tiles, but a load or an unbounded action such as `ridedemolish` forces one full scan.
- **The draft re-reads its surroundings every step.** Other rides' track and guest heat come through `CoasterDraftDeps.readSurroundings`, about 25 ms per step on a 100x100 map.
- **Failed placement.** Manual additions and automatic closures share `placeTrack`. A partial placement removes the placed prefix in reverse order. A failed track rewrite attempts to restore the original suffix.

### Not verified

- End-to-end GUI coverage of every `apply_fix` and `tune_coaster` variant.
- Dueling partners of a different ride type.
- The benchmark's count of furnished path tiles varies by a tile or two between runs; the cause has not been looked for.

### Refactoring still worth doing

- **Wording.** Still inline, and worth moving into message functions when those files are next touched: validation replies in `action-handlers.ts` and `park-director.ts` (about 70 strings), the landscaping planners' `missingReason` and `description`, and `coaster/diagnostics.ts`. `DirectorEngine` methods return `{ ok, message }`, not structured results.
- **Proposers.** The three proposers in `live/proposals.ts` that dry-run paths share `pathsAccepted`, but each assembles its own proposals.
- **Import cycles.** `tests/layering.test.ts` checks folders, not cycles inside one; check runtime imports when splitting modules.
- **Benchmark coverage.** `terraform_zone` is not exercised: it needs a zone the mock would have to choose with care, since clearing trees in the entrance zone would undo the scenery check. The custom coaster is not either: the mock builds one only in its `coaster_demo` playbook, which the benchmark does not use.

### Where shared sessions live

- `plugin/src/multiplayer.ts`, `dirty.ts` and `transport.ts` attribute `GameAction` edits to registered IPC agents or multiplayer players, track ride ownership, and keep soft site reservations that end on disconnect or expiry.
- `world/world-model.ts` (`actorsSince`), `director/live/proposals.ts` (`overlapsReservedTiles`), `live/commit.ts` and `live/coaster-drafts.ts` avoid contested sites while a menu or draft is open and name the other editor when replanning fails.
- `session/multi-session.ts` and the console (`controller.ts`, `server.ts`, `ui.html.ts`) run `--versus` play: the spotlight, the per-agent scoreboard and per-agent controls.

---

## 9. OpenRCT2 facts worth knowing

Checked against the pinned `v0.5.7` (commit `44472e4`, plugin API 124, park file version 63).

**Running the game**

- The AppImage extracts to `vendor/openrct2-app/` and runs without FUSE or root. `usr/bin/openrct2` is the GUI and `usr/bin/openrct2-cli` the headless binary; game data is `usr/share/openrct2`.
- RCT2's own files (`Data`, `ObjData`, `Scenarios`, `Tracks`) are copied to `vendor/rct2/`.
- `--user-data-path` isolates `config.ini` and `plugin/` from the user's own OpenRCT2. `[network] advertise = false` keeps headless runs off the public server list. The launcher writes both.
- The benchmark and live tests use `Crazy Castle.SC6`: 100x100, $10,000 starting cash. *Forest Frontiers* is an RCT1 scenario and is not in RCT2's `Scenarios` folder.

**Plugin API**

- The JS runtime is QuickJS, so plugins can use ES2020, bundled to one file.
- `context.headless` does not exist. Detect headless with `typeof ui === "undefined"`.
- `queryAction` and `executeAction` throw synchronously on a bad action name or argument shape, before any callback. `plugin/src/executor.ts` wraps every call so a request cannot hang.
- `network.createListener()` works under `openrct2-cli --headless`; sockets carry strings only.
- The `trackdesign` action is marked unsupported for plugins. That is why `.td6` files are parsed in TypeScript (`solver/td6.ts`) and placed piece by piece with `trackplace`.
- `context.getTrackSegment(type)` gives the geometry `walkTrack` needs.

**Clock**

- 40 ticks a second at speed 1; 16,384 ticks to a month; 8 months (March to October) to a year.
- Speed 4 is the fastest `gamesetspeed` accepts, about 314 ticks a second: a month takes about 52 seconds and three years about 21 minutes. This is why the benchmark runs days, not years.

**Simulator patch**

- `Vehicle::UpdateTrackMotion` depends on the global game state and file-scope variables, so it cannot be lifted out as a pure function. The patch runs the game's own physics and `RideRatings` on a scratch `GameState_t`, swapped in with the engine's `swapGameState`. Nothing is forked, so there is no physics drift and little to rebase.
- A source build needs nlohmann/json pinned to 3.11.3.
