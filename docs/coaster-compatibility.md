# Custom Coaster Compatibility Guide

This document describes the current compatibility of all **44** OpenRCT2 rollercoaster types (`vendor/openrct2-src/src/openrct2/ride/rtd/coaster/*.h`) with Neuro Coaster's `custom_coaster` (`COASTER_BUILDER`) system, C++ scratch simulator (`NeuroCoaster.cpp`), and native `ride_construction` cursor driver (`UiCoasterBuilder`).

> [!NOTE]
> **Prebuilt `.td6` coasters (`prebuilt_coaster`)** bypass `custom_coaster` eligibility and macro composition. Any unlocked coaster type with a matching `.td6` track design can be placed directly via `start_build(category="prebuilt_coaster")`.

---

## 1. Summary

| Compatibility Tier | Count | Status in `custom_coaster` |
|---|---|---|
| **Full Core Support** | **15** | Complete track vocabulary (station, hills/drops, turns, banking, helices, loops, brakes/boosters where supported) plus RTD-specific flag handling (`upInclineRequiresLift`, `noTestMode`, `poweredTrains`). |
| **Partial Support** | **23** | Eligible, buildable, closable, simulatable, and cursor-driven end-to-end as complete circuits, but missing signature specialty pieces (90° vertical drops, advanced inversions, cable/steep lifts, 4D seat rotation, inverted track flips, or water/reverser gimmicks). |
| **Excluded** | **6** | Filtered out by `isCustomCoasterEligible()` so Neuro never enters an unclosable or unsupported draft (**0 broken-if-selected** coasters). |
| **Total Audited** | **44** | — |

---

## 2. How Eligibility, Drafting, and Construction Work

1. **Native spec extraction (`ScNeuroCoaster::getRideSpec` in `NeuroCoaster.cpp`):**
   - Reads `rtd.TrackPaintFunctions.Regular.enabledTrackGroups` alongside ride-object flags (`noInversions`, `noBankedTrack`, `CarEntryFlag::isPowered` / `poweredAcceleration > 0`) and RTD flags (`upInclineRequiresLift`, `noTestMode`).
   - Returns supported `TrackElemType` IDs, supported `RideMode`s, `defaultMode`, height/car limits, and capability flags (`chainLift`, `steepLift`, `bankedCurves`, `brakes`, `blockBrakes`, `boosters`, `verticalLoop`, `corkscrew`, `steepSlopes`, `helix`, `poweredTrains`, `upInclineRequiresLift`, `noTestMode`).
2. **Eligibility gate (`isCustomCoasterEligible()` in `packages/orchestrator/src/coaster/catalog.ts`):**
   - Requires `hasTrack` and `isCoaster`.
   - Requires `TrackElemType.BEGIN_STATION`.
   - Requires at least one 90° quarter-turn (`LEFT_QUARTER_TURN_1_TILE`, `LEFT_QUARTER_TURN_3_TILES`, or `LEFT_QUARTER_TURN_5_TILES`).
   - Requires `UP_25` and `DOWN_25` 25° slopes.
   - Requires at least one propulsion source: `chainLift`, `boosters`, `poweredTrains`, or station launch (`supportsStationLaunch()` checking `RideMode.POWERED_LAUNCH`, `POWERED_LAUNCH_PASSTHROUGH`, or `POWERED_LAUNCH_BLOCK_SECTIONED`).
3. **Flat-to-flat macro composition & circuit closure (`catalog.ts`, `router.ts`, `session.ts`, `ranking.ts`):**
   - Every macro element in `MACRO_ELEMENT_CATALOG` begins and ends level, unbanked, and orthogonal (`(direction & 4) === 0`), so any two macros chain cleanly and the 3D A* circuit closer (`findReturnToStationPath()`) always knows how to bring the track back to the station.
   - On station-launched rides (`isStationLaunchMode(defaultMode)`), `CoasterDraftSession` sets `RideSetSetting.OPERATION` on launch (`22`, matching ~50 mph on LIM Launched) in both the live game and the scratch simulator, and `rankMacroCandidates()` prioritizes hills, inversions, and banked elements right out of the station (`headSpeedMph >= 20`).
   - On powered-train coasters (`poweredTrains`), `buildMacroOptions()` skips `minEntrySpeedMph` gating so powered climbs and hills can follow immediately out of the station.
   - On quarter-helix-only coasters (such as `InvertedRollerCoaster` and `CompactInvertedCoaster`), `getSupportedMacroElements()` swaps half-banked helices for paired 180° quarter-banked helix macros (`LEFT/RIGHT_QUARTER_BANKED_HELIX_LARGE_UP/DOWN`).
   - On `upInclineRequiresLift` coasters (`AlpineCoaster`), unpowered upward slope macros (like `camelback_small`, `camelback_medium`, `climb_unpowered`) are excluded.
   - On `noTestMode` coasters (`AlpineCoaster`), `finish()` uses `RideStatus.CLOSED` instead of `RideStatus.TESTING` when `open_immediately` is `false`.
4. **Native GUI choreography (`UiCoasterBuilder`):**
   - Drives OpenRCT2's native `ride_construction` window for stations, flat/sloped/banked/curved track, half- and quarter-banked helices, special-track dropdown pieces (vertical loops, corkscrews, brakes, block brakes, boosters), `chain_lift`, brake/booster speed spinner, `demolish`, and `entrance`/`exit` huts via `WorldSight`.

---

## 3. Cross-Cutting Limitations (All 44 Coasters)

These limits apply globally across every eligible rollercoaster type:

- **Flat-to-flat orthogonal boundaries:** Every macro begins and ends level, unbanked, and orthogonal. Consecutive turns in the same direction briefly return to unbanked flat between separate macros, and lifts level off before drops begin.
- **No 45° diagonal sections:** Diagonal slopes, diagonal curves (`curveLarge`), and diagonal station approaches are not in `MACRO_ELEMENT_CATALOG` or `router.ts`.
- **No sloped curves:** OpenRCT2's sloped curved/banked turn pieces (`slopeCurve`, `slopeCurveBanked`, `slopeCurveSteep`) are not yet composed into macros.
- **No unbanked quarter-helices:** Only banked half-helices (`LEFT/RIGHT_HALF_BANKED_HELIX_*`) and banked quarter-helices (`LEFT/RIGHT_QUARTER_BANKED_HELIX_LARGE_*`) are included.
- **No on-ride photo or block-brake macros:** `ON_RIDE_PHOTO` and `BLOCK_BRAKES` are mapped in `UiCoasterBuilder` but do not have entries in `MACRO_ELEMENT_CATALOG` yet (only standard `BRAKES` and `BOOSTER` runs exist as speed-control macros).

---

## 4. Full Core Support (15 Coasters)

All core track pieces and RTD behaviors work end-to-end:

| Coaster RTD | Propulsion | RTD Notes / Special Handling |
|---|---|---|
| `AlpineCoaster` | Chain lift | `upInclineRequiresLift` filters unpowered climbs/hills; `noTestMode` avoids `TESTING` on closed finish. |
| `BobsleighCoaster` | Chain lift | 3/5-tile turns, banking, half-helices, brakes. |
| `ClassicMiniRollerCoaster` | Chain lift + Boosters | Steep slopes, 3/5-tile turns, banking, half-helices, brakes, boosters. |
| `ClassicWoodenTwisterRollerCoaster` | Chain lift | Steep slopes, 3/5-tile turns, banking, half-helices, brakes. |
| `Hypercoaster` | Chain lift | High `maxHeight`, steep slopes, 3/5-tile turns, banking, half-helices, brakes. |
| `JuniorRollerCoaster` | Chain lift + Boosters | Gentle slopes, 3/5-tile turns, banking, half-helices, brakes, boosters. |
| `LoopingRollerCoaster` | Chain lift + Boosters | Steep slopes, 3/5-tile turns, banking, half-helices, vertical loops, brakes, boosters. |
| `MineRide` | **Powered trains** | Unlocked via `poweredTrains`; skips `minEntrySpeedMph` gating and ranks hills out of station. |
| `MineTrainCoaster` | Chain lift | Steep slopes, 3/5-tile turns, banking, half-helices, brakes. |
| `MiniRollerCoaster` | Chain lift | Steep slopes, 3/5-tile turns, banking, half-helices, brakes. |
| `MiniSuspendedCoaster` | Chain lift | Unbanked 3/5-tile turns, gentle slopes. |
| `SideFrictionRollerCoaster` | Chain lift | Unbanked 3/5-tile turns, steep drops, brakes. |
| `Steeplechase` | Chain lift | Unbanked 3/5-tile turns, gentle slopes, brakes. |
| `SuspendedSwingingCoaster` | Chain lift | Unbanked 3/5-tile turns, steep slopes, brakes. |
| `VirginiaReel` | Chain lift | Unbanked tight 1-tile and 3-tile turns, gentle slopes. |

---

## 5. Partial Support — Missing Specialty Pieces (23 Coasters)

All 23 build, close, simulate, and run through `UiCoasterBuilder` cleanly, but omit one or more signature elements:

| Coaster RTD | Active Special Handling | Missing Signature Pieces / Capabilities |
|---|---|---|
| `ClassicStandUpRollerCoaster` | Loops & corkscrews supported | Extra inversions (`halfLoop`, `corkscrewLarge`) |
| `ClassicWoodenRollerCoaster` | Loops & steep drops supported | Water splash (`waterSplash`) |
| `CompactInvertedCoaster` | Uses 2× quarter banked helices | 90° vertical slopes (`slopeVertical`), extra inversions (`halfLoop`, `twist`) |
| `CorkscrewRollerCoaster` | Loops & corkscrews supported | Extra inversions (`halfLoop`, `corkscrewLarge`) |
| `GigaCoaster` | High ceiling, steep slopes, half-helices | Cable lift (`liftHillCable`), 90° vertical slopes (`slopeVertical`) |
| `HybridCoaster` | Steep slopes, half-helices, boosters | Steep lift (`liftHillSteep`), 90° vertical slopes (`slopeVertical`), extra inversions (`barrelRoll`, `zeroGRoll`, `quarterLoop`) |
| `HyperTwister` | Steep slopes, half-helices, boosters | 90° vertical slopes (`slopeVertical`) |
| `InvertedHairpinCoaster` | Tight 1-tile & 3-tile turns, steep slopes | Steep lift (`liftHillSteep`) |
| `InvertedRollerCoaster` | Uses 2× quarter banked helices; loops & corkscrews | 90° vertical slopes (`slopeVertical`), extra inversions (`halfLoop`, `diveLoop`, `twist`, `quarterLoop`, `corkscrewLarge`) |
| `LIMLaunchedRollerCoaster` | **Station launch (`poweredLaunch`)** synced at default speed `22`; high-speed ranking at section 0 | 90° vertical slopes (`slopeVertical`), extra inversions (`halfLoop`, `barrelRoll`, `zeroGRoll`, `twist`, `quarterLoop`, `corkscrewLarge`) |
| `LSMLaunchedRollerCoaster` | Chain lift + Boosters + Station launch capable | Cable lift (`liftHillCable`), 90° vertical slopes (`slopeVertical`), extra inversions (`halfLoop`, `barrelRoll`, `zeroGRoll`, `diveLoop`, `quarterLoop`, `corkscrewLarge`) |
| `LayDownRollerCoaster` | Continuous circuit + loops | Inverted-track flip (`TrackPlaceFlag.INVERTED`), extra inversions (`inlineTwistUninverted`, `corkscrewUninverted`) |
| `MultiDimensionRollerCoaster` | Continuous circuit + steep slopes + helices | Inverted-track flip (`TrackPlaceFlag.INVERTED`), 4D seat rotation (`hasSeatRotation` / `WIDX_SEAT_ROTATION_ANGLE_SPINNER_*`), 90° vertical slopes (`slopeVertical`), extra inversions (`inlineTwistUninverted`) |
| `ReverserRollerCoaster` | 3/5-tile turns, slopes, brakes | Reverser turntable (`reverser`) |
| `SingleRailRollerCoaster` | Steep slopes, loops, corkscrews | Steep lift (`liftHillSteep`), 90° vertical slopes (`slopeVertical`), extra inversions (`halfLoop`, `barrelRoll`, `zeroGRoll`, `diveLoop`, `quarterLoop`, `corkscrewLarge`) |
| `SpinningWildMouse` | Tight 1-tile & 3-tile turns, gentle slopes | Spin control toggle (`rotationControlToggle`) |
| `StandUpRollerCoaster` | Loops & corkscrews supported | Extra inversions (`halfLoop`, `corkscrewLarge`) |
| `SteelWildMouse` | Tight 1-tile & 3-tile turns, steep drops | Steep lift (`liftHillSteep`) |
| `TwisterRollerCoaster` | Loops, corkscrews, steep slopes, half-helices | 90° vertical slopes (`slopeVertical`), extra inversions (`halfLoop`, `barrelRoll`, `zeroGRoll`, `diveLoop`, `twist`, `quarterLoop`, `corkscrewLarge`) |
| `VerticalDropCoaster` | Steep drops, banked turns, half-helices | Steep lift (`liftHillSteep`), holding brake for vertical drop (`brakeForDrop`), 90° vertical slopes (`slopeVertical`), extra inversions (`zeroGRoll`, `diveLoop`, `corkscrewLarge`) |
| `WaterCoaster` | 3/5-tile turns, steep slopes, helices, boosters | Water trough sections (`Covered` track variants) |
| `WoodenRollerCoaster` | Steep drops, banked turns, half-helices | Water splash (`waterSplash`) |
| `WoodenWildMouse` | Tight 1-tile & 3-tile turns, steep drops | Steep lift (`liftHillSteep`) |

---

## 6. Excluded Coasters (6 Coasters)

Filtered out by `isCustomCoasterEligible()` in [`catalog.ts`](../packages/orchestrator/src/coaster/catalog.ts):

| Coaster RTD | Default Mode | Exclusion Reason | What Support Requires |
|---|---|---|---|
| `AirPoweredVerticalCoaster` | `poweredLaunchPassthrough` | No 25° slopes (`UP_25` / `DOWN_25`); uses vertical launch towers (`reverseFreefall`, `slopeToFlat`, `liftHillSteep`). | Add tower/launch-spike macros (`reverseFreefall`, `slopeToFlat`) or shuttle builder mode. |
| `FlyingRollerCoaster` | `continuousCircuit` | `RtdFlag::startConstructionInverted`: `stationEnd` and `liftHill` live in `InvertedTrackPaintFunctions` instead of `Regular`. | Expose `InvertedTrackPaintFunctions` groups in `NeuroCoaster.cpp` and support `TrackPlaceFlag.INVERTED` in session + `UiCoasterBuilder`. |
| `HeartlineTwisterCoaster` | `continuousCircuit` | Zero 90° quarter-turns; reverses only via `heartlineTransfer` (`heartlineRoll`). | Add dedicated transfer/shuttle builder instead of quarter-turn circuit routing. |
| `InvertedImpulseCoaster` | `poweredLaunchPassthrough` | Zero 90° quarter-turns; open-ended linear vertical-spike shuttle (`slopeVertical`, `curveVertical`). | Add open-ended shuttle builder mode (no loop closure) + vertical spike macros. |
| `ReverseFreefallCoaster` | `limPoweredLaunch` | Zero 90° quarter-turns, no 25° slopes; linear `reverseFreefall` tower shuttle (`straight` + `liftHillSteep`). | Add open-ended shuttle builder mode + vertical tower macro. |
| `SpiralRollerCoaster` | `continuousCircuit` | Uses curved spiral lift (`liftHillCurved`) rather than straight `liftHill` in `Regular.enabledTrackGroups`. | Expose `liftHillCurved` in `NeuroCoaster.cpp` and add curved-lift macros to `catalog.ts` / `UiCoasterBuilder`. |

---

## 7. Future Expansion Opportunities

Ranked roughly by impact vs. complexity:

1. **Vertical drops & holding brakes (`slopeVertical`, `brakeForDrop`):** Gives `VerticalDropCoaster`, `TwisterRollerCoaster`, `HybridCoaster`, `SingleRailRollerCoaster`, and `InvertedRollerCoaster` true 90° drops inside flat-to-flat compound macros.
2. **Additional inversions (`halfLoop`, `barrelRoll`, `zeroGRoll`, `diveLoop`, `twist`, `quarterLoop`, `corkscrewLarge`):** `UiCoasterBuilder` already selects arbitrary special track types dynamically through `special_track_dropdown`, so these mostly require catalog + simulator verification.
3. **Steep & curved lifts (`liftHillSteep`, `liftHillCurved`):** Unlocks `SpiralRollerCoaster` and makes compact Mouse/Hybrid coasters climb faster in tight footprints.
4. **Inverted-variant track flipping (`TrackPlaceFlag.INVERTED`):** Unlocks `FlyingRollerCoaster` and flying/4D flip elements on `LayDownRollerCoaster` and `MultiDimensionRollerCoaster`.
5. **Linear shuttle builder mode:** Unlocks `InvertedImpulseCoaster`, `ReverseFreefallCoaster`, `AirPoweredVerticalCoaster`, and `HeartlineTwisterCoaster` without requiring a closed loop.
