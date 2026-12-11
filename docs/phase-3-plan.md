# Neuro-Coaster Phase 3 Plan — Advanced Tactics, Polish & Multiplayer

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
- **As built:** Met. Extended IPC protocol to **v7** (`PATH_HAS_ADDITION`, `PATH_ADDITION_BROKEN`, `terrain_surface`/`terrain_edge` object queries, and scenery metadata), implemented pure solvers (`upkeep.ts`, `scenery.ts`, `terraform.ts`), stably registered `furnish_area`, `decorate_area`, and `terraform_zone` in `schemas.ts` (`getStableActions`), wired `DirectorEngine`/`LiveDirectorEngine` with dry-run budget enforcement and ride Excitement deltas, and verified both offline unit specs and live Crazy Castle operations (`tests/landscaping.test.ts`).

### Milestone 3.2 — Transport Rides & Advanced Coaster Tactics
- `start_build(category="transport_ride")`: multi-station Miniature Railway / Monorail / Chairlift route planning reusing the 3D A\* track router.
- `COASTER_BUILDER` spatial attractors: detect nearby vertical loops, busy midways (headchoppers), and water surfaces (skims) and surface starred `add_element` choices.
- Synchronized & dueling coasters (`sync_with_ride_id`): parallel station placement, mirrored twins, and two-train simultaneous C++ scratch simulation for near-miss timing.
- **As built:** Met. Extended IPC protocol to **v8** (`get_ride_tracks`, `RideDepartFlag.DEFAULT_SYNC`); implemented two-stage sector-diverse 2-station transport loop routing (`solver/transport.ts`); added spatial attractors (`coaster/attractors.ts`), track ordering, outer-hut parallel station placement, and simultaneous near-miss timing (`coaster/dueling.ts`) wired into `COASTER_BUILDER` (`session.ts`) and `LiveDirectorEngine`; fixed `BuildScratchTiles` in `0002-neuro-coaster-sim.patch` to compact relocated tiles via `MapGetFirstElementAt`, enabled 3D `tile.hasTrack` span clearance + direct midway queues in `pathfinder.ts`, and reserved station runway/flank clearance in `station-sites.ts`; verified offline + live Crazy Castle Monorail and synchronized parallel dueling builds in `tests/tactics.test.ts`.

### Milestone 3.3 — Visual Polish & Motor-Driven Coaster Building
- `color_theme` palettes on `choose_site` and `finish_coaster`.
- Optional `MotorStage` choreography for custom coaster piece placement and coaster inspection windows.
- **As built:** Met. Added `RideSetAppearanceType` + `RctColour` (`0..31`) and `RideSummary.colourScheme` in `@neuro-coaster/protocol` and `packages/plugin/src/reader.ts`; implemented named & randomized `color-themes.ts` (`classic`, `neon`, `pastel`, `goth`, `wood`, `random`) injected into `BuildPlan` (`withRideOptions`), `choose_site`, and `finish_coaster` across `schemas.ts`, `DirectorEngine`, `LiveDirectorEngine`, and `CoasterDraftSession`; extended `Stage`, `UiManagement.inspectRideWindow`, `MotorStage`, and `CoasterDraftSession` (`executeStagedSteps`) so non-instant stages animate custom coaster piece placement, `demolish` cursor undos, entrance/path completion, and Measurements tab inspection while instant stages batch unchanged; verified offline and live on Crazy Castle in `tests/polish.test.ts`.

### Milestone 3.4 — Native Multiplayer Co-op & Twin-Neuro ("Neuro vs. Evil")
- Player edit attribution across concurrent orchestrators, soft menu-site reservations, and multi-agent stream console controls.
