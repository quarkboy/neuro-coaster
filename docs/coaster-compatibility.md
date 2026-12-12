# Custom Coaster Compatibility Guide

This document describes the current compatibility of all **44** OpenRCT2 rollercoaster types (`vendor/openrct2-src/src/openrct2/ride/rtd/coaster/*.h`) with Neuro Coaster's `custom_coaster` (`COASTER_BUILDER`) system, C++ scratch simulator (`NeuroCoaster.cpp`), and native `ride_construction` cursor driver (`UiCoasterBuilder`).

> [!NOTE]
> **Prebuilt `.td6` coasters (`prebuilt_coaster`)** bypass `custom_coaster` eligibility and macro composition. Any unlocked coaster type with a matching `.td6` track design can be placed directly via `start_build(category="prebuilt_coaster")`.

---

## 1. Summary

| Compatibility Tier | Count | Status in `custom_coaster` |
|---|---|---|
| **Full Core Support** | **15** | Complete track vocabulary (station, hills/drops, turns, banking, helices, loops, brakes/boosters where supported) plus RTD-specific flag handling (`upInclineRequiresLift`, `noTestMode`, `poweredTrains`). |
| **Partial Support** | **23** | Circuit builders with specialty pieces or layouts still missing. |
| **Initial Support** | **3** | Spiral and Flying circuits and a single-spike Inverted Impulse shuttle. |
| **Excluded** | **3** | Require dedicated tower or transfer geometry. |
| **Total Audited** | **44** | — |

---

## 2. How Eligibility, Drafting, and Construction Work

1. **Native spec extraction (`ScNeuroCoaster::getRideSpec` in `NeuroCoaster.cpp`):**
   - Reads the starting track variant via `getTrackDrawerEntry` alongside ride-object flags (`noInversions`, `noBankedTrack`, `CarEntryFlag::isPowered` / `poweredAcceleration > 0`) and RTD flags (`upInclineRequiresLift`, `noTestMode`).
   - Returns supported `TrackElemType` IDs, supported `RideMode`s, `defaultMode`, height/car limits, and capability flags (`chainLift`, `steepLift`, `curvedLift`, `startsInverted`, `pairedFlyerTwists`, `bankedCurves`, `brakes`, `blockBrakes`, `boosters`, `verticalLoop`, `corkscrew`, `steepSlopes`, `helix`, `poweredTrains`, `upInclineRequiresLift`, `noTestMode`).
2. **Eligibility gate (`isCustomCoasterEligible()` in `packages/orchestrator/src/coaster/catalog.ts`):**
   - Requires `hasTrack` and `isCoaster`.
   - Requires `TrackElemType.BEGIN_STATION`.
   - Inverted Impulse uses its own gate requiring all station and spike pieces plus powered launch. The remaining requirements apply to circuits.
   - Requires at least one 90° quarter-turn (`LEFT_QUARTER_TURN_1_TILE`, `LEFT_QUARTER_TURN_3_TILES`, or `LEFT_QUARTER_TURN_5_TILES`).
   - Requires `UP_25` and `DOWN_25` 25° slopes.
   - Requires at least one propulsion source such as `chainLift`, `curvedLift`, `boosters`, `poweredTrains`, or station launch (`supportsStationLaunch()` checking `RideMode.POWERED_LAUNCH`, `POWERED_LAUNCH_PASSTHROUGH`, or `POWERED_LAUNCH_BLOCK_SECTIONED`).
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

- **Flat-to-flat orthogonal boundaries:** Every circuit macro begins and ends level, unbanked, and orthogonal. Consecutive turns in the same direction briefly return to unbanked flat between separate macros, and lifts level off before drops begin.
- **No 45° diagonal sections:** Diagonal slopes, diagonal curves (`curveLarge`), and diagonal station approaches are not in `MACRO_ELEMENT_CATALOG` or `router.ts`.
- **No general sloped curves:** OpenRCT2's sloped curved/banked turn pieces (`slopeCurve`, `slopeCurveBanked`, `slopeCurveSteep`) are not yet composed into macros.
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

This table lists remaining limitations by ride family. The actual selection also depends on the vehicle, available space, research, and simulated speed. See section 7 for the new compound elements.

| Coaster RTD | Active Special Handling | Missing Signature Pieces / Capabilities |
|---|---|---|
| `ClassicStandUpRollerCoaster` | Loops & corkscrews supported | Standalone half loops, large corkscrews |
| `ClassicWoodenRollerCoaster` | Loops & steep drops supported | Water splash (`waterSplash`) |
| `CompactInvertedCoaster` | Uses 2× quarter banked helices | Standalone half loops |
| `CorkscrewRollerCoaster` | Loops & corkscrews supported | Standalone half loops, large corkscrews |
| `GigaCoaster` | High ceiling, steep slopes, half-helices | Cable lift (`liftHillCable`) |
| `HybridCoaster` | Steep slopes, half-helices, boosters | Extra inversions (`quarterLoop`) |
| `HyperTwister` | Steep slopes, half-helices, boosters | Vertical ascent sections |
| `InvertedHairpinCoaster` | Tight 1-tile & 3-tile turns, steep slopes | Variable-length steep lifts |
| `InvertedRollerCoaster` | Uses 2× quarter banked helices; loops & corkscrews | Extra inversions (`diveLoop`, `quarterLoop`, `corkscrewLarge`) |
| `LIMLaunchedRollerCoaster` | **Station launch (`poweredLaunch`)** synced at default speed `22`; high-speed ranking at section 0 | Extra inversions (`quarterLoop`, `corkscrewLarge`) |
| `LSMLaunchedRollerCoaster` | Chain lift + Boosters + Station launch capable | Cable lift (`liftHillCable`), extra inversions (`diveLoop`, `quarterLoop`, `corkscrewLarge`) |
| `LayDownRollerCoaster` | Continuous circuit + loops | Extra inversions (`corkscrewUninverted`) |
| `MultiDimensionRollerCoaster` | Continuous circuit + steep slopes + helices | 4D seat rotation (`hasSeatRotation` / `WIDX_SEAT_ROTATION_ANGLE_SPINNER_*`), free-form opposite-rail sections |
| `ReverserRollerCoaster` | 3/5-tile turns, slopes, brakes | Reverser turntable (`reverser`) |
| `SingleRailRollerCoaster` | Steep slopes, loops, corkscrews | Extra inversions (`diveLoop`, `quarterLoop`, `corkscrewLarge`) |
| `SpinningWildMouse` | Tight 1-tile & 3-tile turns, gentle slopes | Spin control toggle (`rotationControlToggle`) |
| `StandUpRollerCoaster` | Loops & corkscrews supported | Standalone half loops, large corkscrews |
| `SteelWildMouse` | Tight 1-tile & 3-tile turns, steep drops | Variable-length steep lifts |
| `TwisterRollerCoaster` | Loops, corkscrews, steep slopes, half-helices | Extra inversions (`diveLoop`, `quarterLoop`, `corkscrewLarge`) |
| `VerticalDropCoaster` | Steep drops, banked turns, half-helices | Extra inversions (`diveLoop`, `corkscrewLarge`) |
| `WaterCoaster` | 3/5-tile turns, steep slopes, helices, boosters | Water trough sections (`Covered` track variants) |
| `WoodenRollerCoaster` | Steep drops, banked turns, half-helices | Water splash (`waterSplash`) |
| `WoodenWildMouse` | Tight 1-tile & 3-tile turns, steep drops | Variable-length steep lifts |

---

## 6. Newly eligible and excluded coasters

| Newly eligible RTD | Supported layout | Limits |
|---|---|---|
| `SpiralRollerCoaster` | Two linked 90° curved chain lifts, left or right | The station site must fit the climb and a return route. |
| `FlyingRollerCoaster` | Inverted station, lift and circuit with paired flying twists | Sections must return to the starting rail orientation. |
| `InvertedImpulseCoaster` | One train launches up a straight spike of eight or ten vertical pieces and returns to the station. | Uses powered launch with a station catch. No second spike or passthrough launch. |

Three types remain excluded. `ReverseFreefallCoaster` and `AirPoweredVerticalCoaster` need dedicated launch towers. `HeartlineTwisterCoaster` needs a reversing transfer.

## 7. Progress on the five priorities

1. **Vertical drops and holding brakes.** A high chain lift gains 224 world Z units. The 90° plunge consumes 224 units or 208 with the holding brake. The simulator allows a deliberate brake stop. Vertical climbs are currently used only on shuttle spikes.
2. **Inversions.** The catalog can join barrel rolls, zero-G rolls, inline twists and half loops into level-ended sections. The Immelmann and diving half loop require both twist and half-loop pieces. Native dive loops, quarter loops and large corkscrews remain future work.
3. **Lifts.** Steep 60° and curved 180° lifts require the corresponding ride capabilities. Cable lifts remain unsupported.
4. **Rail variants.** Flying, Lay-down and Multi-Dimension use paired twists. The starting variant follows the ride definition, and the GUI checks the preview orientation before placement. Arbitrary sections on the opposite rail and 4D seat rotation remain unsupported.
5. **Shuttles.** Inverted Impulse bypasses circuit routing. A spike is offered only after the simulator reports a completed test and safe return. Reaching the open end fails validation. Finish repeats the check after tuning.

Run `node --test tests/coaster-compatibility.test.ts` with the patched engine and local RCT2 data. The tests exercise headless construction and simulation. The holding-brake test uses Extreme Heights when installed. They do not certify every vehicle or every cursor interaction.
