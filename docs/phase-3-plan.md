# Neuro-Coaster Phase 3 Plan — Advanced Tactics, Polish & Multiplayer

> Historical milestone record. File lists, protocol versions and verification results describe this phase. For current behavior see the [development guide](development-guide.md), [IPC reference](protocol.md) and [action reference](neuro-integration.md).

> Phase 1 delivered MVP park building & management; Phase 1.5 added the human cursor & native UI motor; Phase 2 added the C++ scratch coaster simulator, 3D A\* return-to-station solver, and live `COASTER_BUILDER` mode. Phase 3 expands Neuro's repertoire with landscaping, transport rides, spatial attractors & dueling coasters, palette polish, and multiplayer attribution.

---

## Milestones & Verification Gates

### Milestone 3.1 — Park Upkeep, Scenery & Terraforming
- Bump IPC protocol to **v7**:
  - Extend `TileFlag` / `TileSummary` with `PATH_HAS_ADDITION` (`pathHasAddition`) and `PATH_ADDITION_BROKEN` (`pathAdditionBroken`).
  - Extend `QueryObjectType` with `"terrain_surface"` / `"terrain_edge"` and `LoadedObjectSummary` with `flags`, `price`, `height`, `sceneryGroups`, and `items`.
- Pure planners under `packages/orchestrator/src/solver/`:
  - `upkeep.ts` (`planFurnishArea`): bulk-place benches, trash bins, lamps, and queue TVs with hygiene spacing, and repair vandalized path additions.
  - `scenery.ts` (`planDecorateArea`, `listAvailableSceneryStyles`): scenario-aware themed scenery/trees/gardens/fountains around rides, zones, and park entrance without boxing in paths.
  - `terraform.ts` (`planTerraformZone`): clear trees (`clearscenery`), flatten pads (`landraise`/`landlower`), raise hills, dig lakes (`landlower` + `waterraise`), fill water (`waterlower`), and paint terrain surfaces (`surfacesetstyle`) while protecting paths, tracks, and entrances.
- Register `furnish_area`, `decorate_area`, and `terraform_zone` stably in `schemas.ts` (`getStableActions`), wire through `action-handlers.ts`, `DirectorEngine`, and `LiveDirectorEngine` (dry-run budget enforcement + before/after Excitement deltas).
- **Gate:** `npm run build:plugin`, `npm run check`, `npm test` (including `tests/landscaping.test.ts` offline + live Crazy Castle tests), `npm run doctor`, `npm run bench`.
- **As built:** Met. Extended IPC protocol to **v7** (`PATH_HAS_ADDITION`, `PATH_ADDITION_BROKEN`, `terrain_surface`/`terrain_edge` object queries, and scenery metadata), implemented pure solvers (`upkeep.ts`, `scenery.ts`, `terraform.ts`), stably registered `furnish_area`, `decorate_area`, and `terraform_zone` in `schemas.ts` (`getStableActions`), wired `DirectorEngine`/`LiveDirectorEngine` with dry-run budget enforcement and ride Excitement deltas, and verified both offline unit specs and live Crazy Castle operations (`tests/landscaping.test.ts`). Track-hugging `decorate_area` now expands coaster track footprints (`getRideTracks`), `terraform_zone` reports newly unlocked buildable/flat tiles, and loaded scenery styles are surfaced in the brief, `zones` inspect report, and `decorate_area.style` schema enum.
- **Still open:** `UiLandscaping` now drives native `clear_scenery`, `land`, `water`, and `scenery` windows for supported single-tile and square patches (verified against `FakeGame`), with clean direct fallbacks on non-square surface paints and path-addition removals; live visual watching on the patched GUI build remains optional, and the Excitement delta is read immediately after placing and will usually be absent.

### Milestone 3.2 — Transport Rides & Advanced Coaster Tactics
- `start_build(category="transport_ride")`: multi-station Miniature Railway / Monorail / Chairlift route planning reusing the 3D A\* track router.
- `COASTER_BUILDER` spatial attractors: detect nearby vertical loops, busy midways (headchoppers), and water surfaces (skims) and surface starred `add_element` choices.
- Synchronized & dueling coasters (`sync_with_ride_id`): parallel station placement, mirrored twins, and two-train simultaneous C++ scratch simulation for near-miss timing.
- **As built:** Largely met. Extended IPC protocol to **v8** (`get_ride_tracks`, `RideDepartFlag.DEFAULT_SYNC`) and **v10** (`RideMode.STATION_TO_STATION`, `entryTick`/`exitTick` C++ telemetry); implemented sector-diverse 2-station transport routing (`coaster/transport.ts`) supporting both closed loops (Monorail, Miniature Railway) and open point-to-point routes (Chairlift) plus the proactive `transport_opportunity` prompt; added spatial attractors, verified 2–6 piece attractor approach search with Excitement estimates, and self-interlocking vertical loop targets (`coaster/attractors.ts`); added track ordering, outer-hut parallel station placement, `mirrored`/`offset` twin circuit proposals, and tick-accurate (`entryTick / 40`) near-miss timing (`coaster/dueling.ts`) wired into `COASTER_BUILDER` (`session.ts`) and `LiveDirectorEngine`; verified offline and live OpenRCT2 builds (Monorail, Miniature Railway on *Electric Fields*, Chairlift on *Alpine Adventures*, and synchronized parallel dueling coasters) in `tests/tactics.test.ts`.
- **Not delivered:**
  - *True simultaneous two-ride C++ tick step.* Each ride is simulated alone in its own `GameState_t` scratch copy and compared via exact C++ `entryTick / 40` timestamps rather than stepping two rides concurrently in one `VehicleUpdateAll()` loop.
  - *Dueling across different coaster ride types* has not been tested live.

### Milestone 3.3 — Visual Polish & Motor-Driven Coaster Building
- `color_theme` palettes on `choose_site` and `finish_coaster`.
- Optional `MotorStage` choreography for custom coaster piece placement and coaster inspection windows.
- **As built:** Met. Added `RideSetAppearanceType` + `RctColour` (`0..31`) and `RideSummary.colourScheme` in `@neuro-coaster/protocol` and `packages/plugin/src/reader.ts`; implemented named & randomized `color-themes.ts` (`classic`, `neon`, `pastel`, `goth`, `wood`, `random`) injected into `BuildPlan` (`withRideOptions`), `choose_site`, and `finish_coaster` across `schemas.ts`, `DirectorEngine`, `LiveDirectorEngine`, and `CoasterDraftSession`; extended `Stage`, `UiManagement.inspectRideWindow`, `MotorStage`, and `CoasterDraftSession` (`executeStagedSteps`) so non-instant stages animate custom coaster piece placement, `demolish` cursor undos, entrance/path completion, and Measurements tab inspection while instant stages batch unchanged; verified offline and live on Crazy Castle in `tests/polish.test.ts`.
- **Since fixed:** `apply_fix` and `tune_coaster` now go through the stage like every other draft edit. The `random` theme is seeded from the build site, so it is repeatable.

### Milestone 3.4 — Native Multiplayer Co-op & Twin-Neuro ("Neuro vs. Evil")
- Player edit attribution across concurrent orchestrators, soft menu-site reservations, and multi-agent stream console controls.
- **As built:** Met. Extended IPC protocol to **v11** (`register_agent`, `reserve_site`, `release_site`, `list_reservations`, `EditActor`, `AttributedDirtyRegion`, `RideSummary.owner`, `PingResult.{networkMode, players}`); implemented client/player edit attribution, ride ownership tracking, and TTL + disconnect-safe soft reservations in `packages/plugin/src/multiplayer.ts` (`dirty.ts`, `executor.ts`, `transport.ts`, `reader.ts`, `main.ts`); wired `WorldModel.actorsSince`, external-actor `siteGone` diagnostics (`commit.ts`), and reservation-preferring filtering across all 5 build proposers (`live/proposals.ts`, `live-engine.ts`, `coaster-drafts.ts`); added `createMultiAgentSession` + `ScopedStage` cursor/camera spotlight arbitration and CLI `--versus`/`--evil-sdk`/`--mock-evil`/`--agent-id`/`--agent-name`/`--attach`/`--ipc-port`; upgraded `SessionController` and the Stream Console + `/overlay` with the Versus Agent Deck, per-agent scoreboard/owner column, per-agent Chaos toggles, targeted/broadcast nudges, and camera spotlight switcher; verified offline and live headless in `tests/multiplayer.test.ts`.
- **Not verified:** True two-process OpenRCT2 network `client` <-> `server` play with multiple human players over UDP/TCP multiplayer (attribution code paths inspect `e.player` / `network.players`, while live tests verify multi-client twin-agent IPC against one headless server).

---

## Status

Phase 3 is **complete** across all four milestones (3.1, 3.2, 3.3, and 3.4; the optional single-loop two-train C++ simultaneous stepping item in 3.2 remains deferred because single-ride `entryTick / 40` timing is already live and exact). `MockDirector` and the benchmark exercise a transport build, `furnish_area` and `decorate_area`, while `tests/multiplayer.test.ts` exercises concurrent Twin-Neuro building end to end. See [development-guide.md](development-guide.md) for the code map and remaining open items.
