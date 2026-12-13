# Neuro-Coaster — Phase 2 Plan: Custom Coaster Engine

> Historical milestone record. File lists, protocol versions and verification results describe this phase. For current behavior see the [development guide](development-guide.md), [IPC reference](protocol.md) and [action reference](neuro-integration.md).

This document specifies **Phase 2** of [PLAN.md](../PLAN.md): custom, piece-by-piece roller coaster design backed by OpenRCT2's real `Vehicle::UpdateTrackMotion` physics and `RideRatings` calculation inside an isolated C++ scratch state.

---

## 1. Design Principles

1. **Zero Physics Drift:** Instead of re-implementing RCT2's friction, air-resistance, gravity, and G-force formulas in TypeScript, the C++ patch runs OpenRCT2's exact `VehicleUpdateAll()`, `RideUpdateStation()`, and `RideRating::UpdateRide()` against a scratch `GameState_t` + stashed map. Every speed, G-force, stall, crash, and E/I/N rating matches the live engine bit-for-bit.
2. **Zero Live-State Mutation:** Scratch simulations snapshot only the map geometry (optionally excluding the draft coaster's own live tiles) into an isolated `GameState_t` via `StashMap()` / `swapGameState()`, execute actions directly without triggering plugin hooks, audio, or UI invalidation, and restore live state unconditionally via RAII.
3. **Closable Circuit Invariant:** Before offering any candidate next element in `add_element`, the 3D track-piece A\* return-to-station solver verifies that a collision-free, height-legal route back to the station still exists from the element's exit head. Neuro can never paint a coaster into an unclosable dead end.
4. **Macro Drafting & Plain-English Diagnostics:** Neuro drafts coasters using meaningful macro elements (lifts, drops, airtime hills, banked turns, inversions, helices, brake runs) rather than raw micro-tile clicks, and receives actionable diagnostics (*stall*, *high lateral G*, *station overspeed*, *no return path*) paired with one-click executable fixes (`apply_fix`).
5. **Dual Mode Compatibility:** The C++ `globalThis.neuroCoaster` binding lives in `libopenrct2` (`src/openrct2/scripting/`), so it runs identically in both the GUI (`openrct2`) and headless CLI (`openrct2-cli`, including `bench` and automated tests).

---

## 2. Architecture Overview

```text
  Neuro SDK Client + ParkDirector (COASTER_BUILDER mode)
                 ▲
                 │ start_build(custom_coaster), add_element, undo_elements,
                 │ tune_coaster, apply_fix, finish_coaster, scrap_coaster
                 ▼
  Orchestrator (packages/orchestrator/src/)
    ├── coaster/
    │   ├── catalog.ts         # Ride-spec-filtered macro elements & track geometry
    │   ├── router.ts          # 3D track-piece A* return-to-station solver
    │   ├── diagnostics.ts     # Plain-English physics diagnostics & executable fixes
    │   └── session.ts         # Draft state, step history, live piece placement & undo
    ├── director/              # COASTER_BUILDER mode, action handlers, HUD & console state
    └── bridge/ipc-client.ts   # Typed Protocol v6 coaster_* RPCs
                 ▲
                 │ TCP / NDJSON IPC (coaster_capabilities, coaster_ride_spec,
                 │                    coaster_simulate, coaster_export_td6)
                 ▼
  OpenRCT2 Plugin (packages/plugin/src/coaster.ts)
    └── Safe adapter calling `globalThis.neuroCoaster` (graceful fallback if unpatched)
                 ▲
                 │ QuickJS-NG native libopenrct2 binding
                 ▼
  Surgical C++ Patch (openrct2/patches/0002-neuro-coaster-sim.patch)
    └── src/openrct2/scripting/NeuroCoaster.{h,cpp} + ScriptEngine.cpp
          ├── getRideSpec()    # RTD + RideObjectEntry track/mode/lift/train specs
          ├── simulate()       # Isolated scratch GameState_t + VehicleUpdateAll + RideRating
          └── exportTd6()      # TrackDesign::CreateTrackDesign + T6Exporter::SaveTrack
```

---

## 3. C++ Binding Specification (`globalThis.neuroCoaster`)

Registered on `globalThis.neuroCoaster` in `ScriptEngine.cpp` (compiled into `libopenrct2`, available in both `openrct2` and `openrct2-cli`):

| Method | Purpose |
|---|---|
| `version` | API version integer (`1`). |
| `getRideSpec(rideType, rideObject?)` | Returns supported `TrackElemType` IDs, available `RideMode`s, default mode, lift speed min/max/default, train car limits, height/clearance limits, and capability flags (chain lift, steep lift, banked curves, brakes, block brakes, boosters, vertical loop, corkscrew, steep slopes, helix). |
| `simulate(request)` | Clones map terrain into an isolated scratch `GameState_t` (optionally stripping `excludeRideId` or using flat terrain), creates a scratch ride, places `pieces[]` via `TrackPlaceAction`, configures mode/lift/launch/trains, runs `Ride::simulate(true)` + `RideUpdateStation` + `VehicleUpdateAll` until circuit completion, open-end exit, stall, or crash, runs `RideRating::UpdateRide` if closed, and returns aggregate + per-piece speed/G telemetry. |
| `exportTd6(rideId, filePath)` | Runs `TrackDesign::CreateTrackDesign` + `RCT2::T6Exporter::SaveTrack` for a live ride in the park. |

---

## 4. Milestones & Verification Gates

### Milestone 2.1 — Surgical C++ Scratch Simulator & `.td6` Export (`0002-neuro-coaster-sim.patch`)
- Implement `src/openrct2/scripting/NeuroCoaster.{h,cpp}` and register `globalThis.neuroCoaster` in `ScriptEngine.cpp`; export clean patch to `openrct2/patches/0002-neuro-coaster-sim.patch` (strictly under `src/openrct2/`, cleanly separated from `0001-neuro-motor.patch` in `src/openrct2-ui/`).
- Update `packages/orchestrator/src/config.ts` so `openrct2CliBin` auto-prefers `vendor/openrct2-build/openrct2-cli` once built (matching GUI binary preference; explicit `OPENRCT2_CLI_BIN` still wins).
- Extend `packages/protocol/src/coaster.ts` and `ipc.ts` (Protocol v6) with `coaster_capabilities`, `coaster_ride_spec`, `coaster_simulate`, and `coaster_export_td6`, plus plugin adapter (`packages/plugin/src/coaster.ts`) and `IpcClient` methods.
- **Gate:** `./scripts/build-openrct2.sh`, `npm run build:plugin`, `npm run check`, `npm run doctor`, and `npm test` (including `tests/coaster-sim.test.ts` verifying capabilities, ride spec, partial track speed, stall detection, closed-circuit E/I/N ratings, zero live-state mutation, and `.td6` export round-trip).

### Milestone 2.2 — 3D Track-Piece A\* Return-to-Station Solver, Macro Catalog & Diagnostics
- Implement `packages/orchestrator/src/coaster/catalog.ts` (macro element builder over `TrackSegmentInfo` + `coaster_ride_spec`, handling lift hills, drops, hills, turns, helices, inversions, and brake runs).
- Implement `packages/orchestrator/src/coaster/router.ts` (3D track-piece A\* search over `TileGrid` terrain and Z-spans, finding legal, collision-free return-to-station closures including brake runs).
- Implement `packages/orchestrator/src/coaster/diagnostics.ts` (converts `CoasterSimResult` + `pieceStats` into plain-English diagnostics and executable fixes: lower hill, bank turn, add trim brakes, add lift/booster, add brake run).
- **Gate:** Unit and headless integration tests verifying A\* closures over obstacles/terrain, zero dead-end reachability guarantees, and diagnostic fix suggestions that resolve stalls/high-G/overspeed issues.
- **As built:** Met. Added full coaster `TrackElemType` constants in `packages/protocol/src/openrct2.ts`; `packages/orchestrator/src/coaster/` provides `catalog.ts` (34 flat-to-flat macro elements filtered by `CoasterRideSpec` and `TrackSegmentInfo`, plus `isTrackFootprintClear` against terrain, `TileGrid` spans, `spec.maxHeight * LAND_STEP_Z`, and `OccupiedTrackSpans`), `router.ts` (binary-heap weighted 3D A\* over `(tx, ty, z, dir, slope)` supporting flat, 3/5-tile turns, S-bends, 25° slopes, optional chain climbs, self-intersection avoidance, and graduated trailing `BRAKES` injection), and `diagnostics.ts` (`analyzeCoasterSimulation` + immutable `applyCoasterFix` including in-place turn banking when flanked by flat pieces). Verified by `tests/coaster-solver.test.ts` (offline unit tests + live headless OpenRCT2 closure, E/I/N ratings, stall fix, and lateral-G banking fix).

### Milestone 2.3 — `COASTER_BUILDER` Mode, Live Drafting & End-to-End Playtest
- Add `COASTER_BUILDER` mode and actions (`start_build` with `"custom_coaster"`, `add_element`, `undo_elements`, `tune_coaster`, `apply_fix`, `finish_coaster`, `scrap_coaster`) to `schemas.ts`, `action-handlers.ts`, `ParkDirector`, and `LiveDirectorEngine`.
- Wire incremental coaster drafting into `Stage` (camera tracking, preview highlights, and motor/direct placement + rollback on scrap), HUD coaster telemetry, and console state.
- Add custom coaster playbook support to `MockDirector` and run end-to-end headless & GUI verification (`watch --mock` and `bench`).
- **Gate:** `npm run check`, `npm test`, `npm run doctor`, `npm run bench`, and live custom coaster build + open + `.td6` export.
- **As built:** Met. Added `RideSetSetting` / `RideMode` constants in `packages/protocol/src/openrct2.ts`, two-stage custom station planner in `packages/orchestrator/src/coaster/station-sites.ts` (`planCustomCoasterStationSites`, `routeStationPaths`), and `CoasterDraftSession` in `packages/orchestrator/src/coaster/session.ts` (enforcing `canCloseCircuit` reachability and pre-simulation telemetry on every offered macro option, live `trackplace`/`trackremove` edits, `applyFix` diff-and-rollback, entrance/exit/path routing, safety checks, and `.td6` export). Added `"custom_coaster"` and 6 stably registered `COASTER_BUILDER` actions (`add_element`, `undo_elements`, `tune_coaster`, `apply_fix`, `finish_coaster`, `scrap_coaster`) across `schemas.ts`, `engine.ts`, `presenter.ts`, `action-handlers.ts`, `ParkDirector`, `LiveDirectorEngine`, `SessionController` / console UI & overlay (`ui.html.ts`), and `MockDirector` (`customCoaster` mode). Verified by `tests/coaster-builder.test.ts` (offline state-machine + reconnect + zero-churn tests and live headless Crazy Castle E2E custom coaster build, undo, tune, close, open, `.td6` export, and scrap tests).
