# Neuro-Coaster Development Guide

A map of the codebase, how to extend it, and what is still open. [PLAN.md](../PLAN.md) holds the design intent, [protocol.md](protocol.md) the plugin wire format and [neuro-integration.md](neuro-integration.md) everything Neuro sends and is shown; this document is about where things live and how to change them.

Contents:

1. [Phase 3 status](#1-phase-3-status)
2. [System map](#2-system-map)
3. [How a Neuro action flows](#3-how-a-neuro-action-flows)
4. [Module reference](#4-module-reference)
5. [Recipes for common changes](#5-recipes-for-common-changes)
6. [Conventions and invariants](#6-conventions-and-invariants)
7. [Testing and verification](#7-testing-and-verification)
8. [Open work](#8-open-work)
9. [OpenRCT2 facts worth knowing](#9-openrct2-facts-worth-knowing)

---

## 1. Phase 3 status

Phase 3 is in progress. Milestone numbers refer to [phase-3-plan.md](phase-3-plan.md).

| Milestone | Status | Summary |
|---|---|---|
| 3.1 Upkeep, scenery, terraforming | Done | All three actions are registered, planned by pure functions and tested offline and live. Supported square/single-tile edits run through the native `clear_scenery`, `land`, `water`, and `scenery` windows (`UiLandscaping`), falling back cleanly on non-square shapes or unsupported removals. The Excitement delta rarely appears. |
| 3.2 Transport, attractors, dueling | Partly done | Two-station transport loops work (Monorail verified live). Attractors and dueling are heuristic labels, not the verified, simulated features PLAN.md describes. |
| 3.3 Colour themes, motor-driven coaster building | Done | Themes work on `choose_site` and `finish_coaster`. Draft pieces, fixes and tuning all go through the stage. |
| 3.4 Multiplayer and twin-Neuro | Done | IPC v13 edit attribution, ride ownership, TTL/disconnect-safe soft site reservations, `createMultiAgentSession` (`ScopedStage`), CLI `--versus`/`--attach`, and multi-agent Versus console + `/overlay` (verified offline & live headless). |

Milestone 3.4 is wholly outstanding and 3.2 is partly delivered. PLAN.md marks what is unbuilt as *(planned)*. When a feature lands, remove its marker and update the milestone's open list in phase-3-plan.md in the same change.

### What 3.2 delivers compared with the plan

| PLAN.md §3.4 says | As built |
|---|---|
| The C++ scratch simulator ticks both trains simultaneously from t = 0 | Each ride is simulated alone. `computePieceTimeline` in [dueling.ts](../packages/orchestrator/src/coaster/dueling.ts) then estimates timing in TypeScript from per-piece entry and exit speeds, using a nominal 3 m per track element. |
| Attractor approaches are 3 to 6 pieces, verified with `queryAction` and the simulator | No approach search exists. A macro already on offer gets a ★ label if its tiles happen to overlap an attractor box ([attractors.ts](../packages/orchestrator/src/coaster/attractors.ts)). |
| Options show an estimated Excitement gain ("+0.6 est.") | No estimate is computed. The score only orders the options. |
| A self-interlocking loop macro | No such macro exists. The groundwork is there: the track list is re-read every step, and a loop's eye is an attractor even on the draft's own ride. |
| Mirrored and offset twin coasters | Only a parallel station next to the partner is planned. Nothing mirrors a layout. |
| Miniature Railway, Monorail, Chairlift | The catalog requires `LEFT_QUARTER_TURN_3_TILES`. Only Monorail is tested live. Check Chairlift and Miniature Railway against `coaster_ride_spec` before relying on them. |
| Proactive transport prompt on "My feet hurt" | Not implemented. |

### Smaller gaps in 3.1 and 3.3

- `decorate_area` anchors on a ride's station tiles within a fixed 8-tile box. It does not follow the track, so it does not "hug coaster track" as PLAN.md §3.3 describes.
- `decorate_area` reads the ride's Excitement immediately before and after placing scenery. The game recalculates ratings over time, so the "Excitement a -> b" note will usually be absent. Treat this as likely, not measured.
- `terraform_zone` does not report newly buildable sites. `dig_lake` and `raise_hill` are fixed 3x3 patches. `flatten_for_building` moves each tile at most two steps per call and stops at 36 operations.
- Neuro is never told which scenery styles are loaded unless `decorate_area` fails. The schema takes a free string, where PLAN.md calls for an enum of unlocked themes.
- The streamer console has no controls for the landscaping, transport or colour-theme actions. `MockDirector` and the benchmark cover a transport build, `furnish_area` and `decorate_area`, but not `terraform_zone` or the custom coaster.

---

## 2. System map

```
Neuro SDK server (Neuro, Gary, or the built-in MockDirector)
        │ WebSocket
        ▼
orchestrator (Node 22, runs TypeScript directly)
  cli.ts ─► session/session.ts  createSession(): the only place components are wired
     ├─ neuro/client.ts          SDK transport
     ├─ director/park-director   modes, ack and exec queues, crises, HUD and feed
     │    ├─ schemas.ts          action definitions (JSON schema)
     │    ├─ action-handlers.ts  one table entry per action: validate, then run
     │    ├─ presenter.ts        briefs, reports and menus
     │    ├─ messages.ts         every action result sentence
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
        │ TCP 127.0.0.1:11753, NDJSON, protocol v13
        ▼
plugin (packages/plugin, bundled to dist/plugin/neuro-coaster.js, ES2020)
  main.ts handler table ─ reader.ts ─ executor.ts ─ dirty.ts ─ multiplayer.ts ─ hud.ts ─ camera.ts ─ motor.ts ─ coaster.ts
        │
        ▼
OpenRCT2 v0.5.7 + openrct2/patches (0001 neuroMotor cursor, 0002 scratch coaster simulator)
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
4. If `prepare` returned a `run` function, the director queues it on a single execution chain. One action runs at a time; while a build is in progress further actions are refused.
5. `run` calls one `DirectorEngine` method. `LiveDirectorEngine` passes it to a module in `director/live/`, which fetches the grid and catalog, calls a pure planner, dry-runs with `query_batch`, executes with `execute_batch`, and returns `{ ok, message }`.
6. `ops.report(feedback)` refreshes the world, then pushes the message to Neuro as context, to the activity log, to the HUD and to the feed.

Build actions add a menu step. `start_build` calls `engine.proposeSites`, which returns `SiteProposal`s; the director opens a `PlacementMenu` and enters `PLACEMENT_MODE`. `choose_site` calls `engine.commitSite`, which either executes the stored `BuildPlan` or, for `custom_coaster`, starts a `CoasterDraftSession` and enters `COASTER_BUILDER`.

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
| `multiplayer.ts` (3.4) | Multi-client agent registry, `execute_batch` / multiplayer player attribution, ride ownership table, and soft site reservations. |
| `hud.ts`, `camera.ts` | The in-window HUD and toast, viewport focus and tile highlight. |
| `motor.ts`, `coaster.ts` | Thin wrappers over the `neuroMotor` and `neuroCoaster` APIs the C++ patches add. |

The plugin is bundled as one ES2020 file by [scripts/build-plugin.ts](../scripts/build-plugin.ts) and type-checked separately with `tsconfig.plugin.json`. Rebuild it after any change under `packages/plugin` or `packages/protocol`.

### 4.3 World (`world/`)

- `world-model.ts`: `WorldModel` loads the map in row bands, re-reads only dirty rectangles, and keeps a revision counter. `changedSince(revision, rect)` is what makes same-site replanning possible.
- `tile-grid.ts`: `TileGrid` is the immutable view planners read. Useful queries: `isClearForBuilding`, `isZRangeFree`, `hasWallBetween`, `getReachablePathTiles`, `getOwnedBounds`, `withSimulatedPaths`.
- `zones.ts`: zones are 16x16 sectors, labelled by compass position. Also computes staff patrol assignments.
- `analyzer.ts`: bottleneck alerts for the park brief.

### 4.4 Planners (`solver/`)

Each is a pure function of a `TileGrid` plus catalog data. None touches the game.

| File | Entry points | Output |
|---|---|---|
| `build-plan.ts` | `BuildPlan`, `BuildStep`, `bindStep`, `withRideOptions`, `planBounds` | The plan data model. |
| `track-steps.ts` | `trackPlaceStep`, `trackRemoveStep`, `hutStep`, `hutDoorstep`, `pathSteps` | The one place a track piece, hut or path becomes a `BuildStep`. |
| `area-plan.ts` | `AreaPlan`, `areaStep`, `emptyAreaPlan` | The shape every landscaping planner returns. |
| `pathfinder.ts` | `findPath`, `pathTileToActionCall` | Terrain-aware A\* for queues and exit paths, with 3D clearance under and over track. |
| `footprints.ts` | `findCandidateSites` | Scored footprints for flat rides and stalls. |
| `flat-rides.ts` | `planFlatRideSites`, `planFlatRideAt`, `FLAT_RIDE_SPECS` | Plans for flat rides and stalls. |
| `td6.ts`, `td6-placement.ts` | `scanTd6Directory`, `planTd6Sites`, `planTd6At` | Parsing and placing saved track designs. |
| `track-walker.ts` | `walkTrack`, `advanceHead` | The one implementation of walking track pieces from a head. |
| `path-expansion.ts` | `planPathExpansions` | Path network extensions. |
| `upkeep.ts` (3.1) | `planFurnishArea`, `resolveAreaScope`, `classifyPathAdditions` | An `AreaPlan` (`FurnishPlan`). Vandalism repair is two steps per item (`groupSize` 2). |
| `scenery.ts` (3.1) | `planDecorateArea`, `listAvailableSceneryStyles` | An `AreaPlan` (`DecoratePlan`). |
| `terraform.ts` (3.1) | `planTerraformZone` | An `AreaPlan` (`TerraformPlan`); `dig_lake` adds water as `followUpSteps`. |
| `object-kinds.ts` | `classifyObject`, `isStockObject`, `identifierStem` | How loaded objects are told apart: stock ones by identifier, custom ones by whole words in the name. |
| `color-themes.ts` (3.3) | `COLOR_THEMES`, `buildRideAppearanceCalls`, `buildRideAppearanceSteps` | Palettes as `ridesetappearance` calls or steps. |

### 4.5 Coaster builder (`coaster/`)

| File | Owns |
|---|---|
| `catalog.ts` | `MACRO_ELEMENT_CATALOG`, macro walking, occupied Z spans, `isTrackFootprintClear`. |
| `router.ts` | `findReturnToStationPath` and `canCloseCircuit`: 3D track-piece A\*. Also used by `transport.ts`. |
| `transport.ts` (3.2) | `planTransportRideRoutes`, `planTransportRouteAt`: two-station loops as `BuildPlan`s of kind `transport_ride`. It lives here because it is a client of the track router. |
| `messages.ts` | `draftMessages`, `optionMessages`, `describeStationSite`: every sentence and label the builder shows Neuro. |
| `diagnostics.ts` | `analyzeCoasterSimulation` turns a simulation into diagnostics and fixes; `applyCoasterFix` rewrites the piece list. |
| `station-sites.ts` | `planCustomCoasterStationSites`, `replanCustomCoasterStationSite`, `stationStillFits`, `routeStationPaths`, `stationRunwayKeys`, `stationPiecesAt`, `hutClearanceSpans`, `CUSTOM_STATION_TYPES`, and the hut placement helpers (`clearStationGround`, `findHutGround`, `lowestHutStationZ`, `hutPairAt`) shared with `dueling.ts` and `transport.ts`. |
| `session.ts` | `CoasterDraftSession`: the stateful live draft. Owns pieces, sections, head, tuning, the last simulation and the current option list. |
| `ranking.ts` | `rankMacroCandidates`: the pure ordering of macros offered next. |
| `attractors.ts` (3.2) | `scanSpatialAttractors`, `evaluateMacroAttractors`. |
| `dueling.ts` (3.2) | `orderRideTrackPieces`, `computePieceTimeline`, `findDuelingNearMisses`, `planSyncedParallelStationSites`. |

`CoasterDraftSession.refreshState` is the centre of the builder. It re-simulates the track and runs diagnostics, then calls `findCloseRoute` (the return route), `buildMacroOptions` (for each ranked macro: `fitsAndCanStillClose`, a pre-simulation, and `starFor` for the ★ badge) and `buildCloseOption`. That is up to ten simulator round trips per Neuro action: one for the current track, up to eight macro previews, and one for the closing route. The search budgets are the named constants at the top of the file.

### 4.6 Director (`director/`)

| File | Owns |
|---|---|
| `schemas.ts` | `ACTION_*` definitions, `BuildCategory`, `getStableActions`. |
| `action-handlers.ts` | `ACTION_HANDLERS`, `DirectorOps`, `PreparedAction`. |
| `park-director.ts` | Mode state machine, ack and exec chains, crises, HUD sync, operator overrides. |
| `engine.ts` | The `DirectorEngine` interface and its shared types. |
| `live-engine.ts` | `LiveDirectorEngine`: a facade. It builds the `LiveContext`, holds the placement-menu stage hold and the `CoasterDrafts`, and delegates every method. |
| `live/context.ts` | `LiveContext` (client, world, stage, catalog, scenes) and `SceneRunner`: `scene()` holds the stage and settles it; `act()` runs management calls through the motor where it can. |
| `live/catalog.ts` | `EngineCatalog`: loaded objects, track segments, path style, TD6 designs, coaster specs. Cached. |
| `live/proposals.ts` | `PROPOSERS`, one entry per `BuildCategory` (`list`, `propose`); `makeProposal`; the tagged `ProposalPayload`. |
| `live/commit.ts` | `commitBuildPlan`, plus `currentStationSite` and `stationPlacementFailure` for coaster stations. All replanning lives here. |
| `live/coaster-drafts.ts` | `CoasterDrafts`: the one open `CoasterDraftSession`, its stage hold, and its results as engine feedback. |
| `live/management.ts` | Rides, staff and patrol zones, finances, guests, crises, game clock. |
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

Inside `motor/`: `engine.ts` serialises cursor work, `choreographer.ts` composes gestures, `ui-operator.ts` operates widgets, `world-sight.ts` resolves window/terrain/scenery occlusion generically for any world click, `ui-builder.ts` builds plans through the game's windows, `ui-management.ts` performs management actions through windows, `ui-landscaping.ts` operates `clear_scenery`/`land`/`water`/`scenery` windows, `ui-coaster-builder.ts` operates the `ride_construction` track builder, and `controls.ts` is the registry behind [window-audit.md](window-audit.md).

### 4.8 Session, console, bench, scripts

- `session/session.ts`, `session/multi-session.ts`, `session/stream-manager.ts`: `createSession()` (single-agent), `createMultiAgentSession()` (Twin-Neuro `--versus` with `ScopedStage` cursor/camera spotlight arbitration), and `StreamManager` (remote Start/Stop/Restart stream lifecycle for the web console) construct and wire everything. `settings.ts` (beside `config.ts`) holds operator settings that components subscribe to (`consoleHost`/`consoleToken`), and `errors.ts` holds `errorText`.
- `console/`: HTTP and WebSocket server (`server.ts`, with optional bearer token auth and `/api/game/{start,stop,restart}`), `controller.ts` (`SessionController` + `ConsoleBackend`), and the single-file UI in `ui.html.ts` (Stream Control Deck, Pause/Speed controls, HUD/Versus controls).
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
7. Update the tables in PLAN.md §4.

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

Add the detection to `analyzeCoasterSimulation` and the rewrite to `applyCoasterFix` in `coaster/diagnostics.ts`. A fix returns a whole new piece list; the session diffs it against the live track and replaces the differing suffix.

### 5.6 Add a spatial attractor kind

Add the kind to `AttractorKind`, emit it from `scanSpatialAttractors`, and set its tile tolerance in `evaluateMacroAttractors`. See §1 for what attractors do and do not do yet.

### 5.7 Add a colour theme

Add the name to `COLOR_THEMES` and a palette to `COLOR_THEME_PALETTES` in `solver/color-themes.ts`. Both schemas pick it up from the constant.

### 5.8 Change the C++ patch

Edit `vendor/openrct2-src`, rebuild with `scripts/build-openrct2.sh`, and re-export the patch as described in README.md. `npm run doctor` reports whether the build is older than the patch. A source build needs nlohmann/json pinned to 3.11.3.

---

## 6. Conventions and invariants

- **Answer first, then act.** `prepare` must not wait on the game for anything slow. The result message goes out before `run` starts.
- **Actions stay registered.** Modes are enforced by the director, never by re-registering actions.
- **Stale choices are refused.** `menu_id` guards placement menus and `step_id` guards coaster options and fixes.
- **Never relocate a build.** A changed site is replanned at the same site or fails with a reason. A failed build removes what it placed.
- **All mutation goes through `GameAction`.** That is what keeps the map cache and multiplayer correct.
- **Planners are pure.** They take a `TileGrid` and data, and return a plan. They do not call the client.
- **Money is tenths of a dollar internally** and dollars at the Neuro boundary, converted by `dollarsToTenths`.
- **Coordinates.** `TrackHead`, `CoasterSimPieceInput` and action args use world units (32 per tile). `TileXY`, `StationHutSpec` and plan footprints use tiles. Z is always world units; one land step is 16 and standard clearance is 32. Convert with `tileToWorld` and `worldToTile` only.
- **Stage holds.** Anything scripted takes `stage.hold(reason)` and releases it in `finally`. Management actions run inside `scene()` so their windows are closed afterwards.
- **TypeScript runs directly on Node.** `erasableSyntaxOnly` is on, so no enums, parameter properties or namespaces. Imports carry the `.ts` extension.
- **No dead code.** `noUnusedLocals` and `noUnusedParameters` are on in both tsconfigs, so `npm run check` fails on unused imports and locals. Prefix a parameter with `_` when an interface forces it on you. Unused exports are not caught; do not export what only its own file uses.
- **Wording has a home.** A sentence Neuro reads is a named function of the facts it mentions: action results in `director/messages.ts`, coaster draft results and option labels in `coaster/messages.ts`, briefs and menus in `director/presenter.ts`. Code that does the work calls them and builds no prose of its own. Still inline: the validation replies in `action-handlers.ts` and `park-director.ts`, the planners' `missingReason` and `description` texts, and diagnostics.
- **Folders are layers.** `config`/`errors`/`settings` < `bridge`, `neuro` < `world` < `solver` < `stage` < `coaster`, `motor` < `director` < `console`, `session` < `bench` < `cli`. A folder imports only from its own row or below; `tests/layering.test.ts` fails otherwise. `DirectorWorldView` lives in `world/world-view.ts` for that reason.

---

## 7. Testing and verification

| Command | What it proves |
|---|---|
| `npm run check` | Both TypeScript projects compile. |
| `npm test` | All suites, offline and live (104 tests). About 10 seconds. |
| `npm run build:plugin` | The plugin bundles. Required before live tests after plugin or protocol edits. |
| `npm run doctor` | Binaries, data, plugin bundle, patch freshness, and a live ping. |
| `npm run bench` | Five-day headless `MockDirector` run with a scorecard. |
| `scripts/motor-selftest.sh` | The cursor patch, on screen. |

Test layers:

- **Planner unit tests** build a `TileGrid` by hand and assert on the plan. Fast, and the right place for most new logic.
- **Director tests** use `tests/helpers/stub-engine.ts` and `mock-neuro-server.ts` to check registration, mode rules and argument handling.
- **Fake-game tests** use `tests/helpers/fake-game.ts`, a 900-line in-memory plugin stand-in.
- **Shared fixtures:** `tests/helpers/offline-world.ts` (flat grids, basic track segments, a plain coaster spec), `menu.ts` (`parseOptions` for numbered choices in a state text) and `live-session.ts` (`withLiveDirector`, which launches a headless game with the director on a mock Neuro server and closes both). A new live test needs its own user folder and ports.
- **Live tests** launch headless OpenRCT2 on Crazy Castle through `createSession()`. They are part of `npm test`, so the suite needs the game and its data in place (`npm run doctor` checks both).

By area: `landscaping.test.ts` covers furnishing, scenery and terraforming; `tactics.test.ts` covers transport, attractors and dueling; `polish.test.ts` covers colour themes and the draft on a stage; `layering.test.ts` and `wording.test.ts` hold the two conventions in §6.

What is not covered: landscaping and coaster drafting under `MotorStage` in the GUI, `terraform_zone` in the benchmark, Chairlift and Miniature Railway routes, and partners of a different ride type in dueling. GUI behaviour can be checked by running the game under Xvfb and taking screenshots.

---

## 8. Open work

Unbuilt features are listed in §1. This section is what remains in the code that is there.

### Behaviour to know about

- **Landscaping drives native windows with clean fallbacks.** `UiLandscaping` (`performAreaSteps` on `MotorStage`) drives `clear_scenery`, `land` (`mountain_mode`, `paint_mode`, `size`, `floor`), `water` (`size`), and `scenery` (tab + grid selection) windows for supported single-tile and square patches (`FakeGame`-verified), falling back cleanly to direct execution for non-square `surfacesetstyle` zones or `footpathadditionremove`. Live visual watching under Xvfb has not been run yet.
- **Two meanings of "water".** `hasWater` in `world/tile-grid.ts` (water level above the land) is what terraforming, attractors and the drowning-crisis lookup use. `isClearForBuilding` and `effectiveGroundZ` treat any water level as water, deliberately: they err towards not building.
- **The first `get_ride_tracks` call scans the map.** The plugin keeps placed track in a per-tile cache (`refreshTrackCache` in `reader.ts`) and re-reads only dirtied tiles, but a load or an unbounded action such as `ridedemolish` forces one full scan.
- **The draft re-reads its surroundings every step.** Other rides' track and guest heat come through `CoasterDraftDeps.readSurroundings`, about 25 ms per step on a 100x100 map.
- **A failed fix rolls back instantly.** Every other draft edit, including the fix itself, goes through the stage piece by piece.

### Not verified

- The cursor on the patched GUI build for landscaping, `apply_fix` and `tune_coaster`.
- Dueling partners of a different ride type.
- The benchmark's count of furnished path tiles varies by a tile or two between runs; the cause has not been looked for.

### Refactoring still worth doing

- **Wording.** Still inline, and worth moving into message functions when those files are next touched: validation replies in `action-handlers.ts` and `park-director.ts` (about 70 strings), the landscaping planners' `missingReason` and `description`, and `coaster/diagnostics.ts`. `DirectorEngine` methods return `{ ok, message }`, not structured results.
- **Proposers.** The three proposers in `live/proposals.ts` that dry-run paths share `pathsAccepted`, but each assembles its own proposals.
- **Import cycles.** `tests/layering.test.ts` checks folders, not cycles inside one; a lint rule would.
- **Benchmark coverage.** `terraform_zone` is not exercised: it needs a zone the mock would have to choose with care, since clearing trees in the entrance zone would undo the scenery check. The custom coaster is not either: the mock can build one (`customCoaster: true`) but the benchmark does not turn it on.

### Where 3.4 attached (done)

- `plugin/src/multiplayer.ts` + `dirty.ts` + `transport.ts` attribute `GameAction` edits to registered IPC agents or multiplayer players (`network.mode !== "none"`), track ride ownership, and maintain soft site reservations cleaned up on disconnect or TTL expiry.
- `world/world-model.ts` (`actorsSince`), `director/live/proposals.ts` (`overlapsReservedTiles`), `live-engine.ts`, `live/commit.ts`, and `live/coaster-drafts.ts` avoid contested sites while menus/drafts are open and name external editors when replanning fails.
- `session/multi-session.ts`, `console/controller.ts`, `console/server.ts`, `console/ui.html.ts`, and `cli.ts` power Twin-Neuro (`--versus`) play, camera spotlight switching, per-agent scoreboard, and per-agent chaos/nudge/override controls.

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
