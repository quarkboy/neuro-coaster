# Custom Coaster Compatibility Guide

This document describes the current compatibility of all **44** OpenRCT2 rollercoaster types (`vendor/openrct2-src/src/openrct2/ride/rtd/coaster/*.h`) with Neuro Coaster's `custom_coaster` (`COASTER_BUILDER`) system, C++ scratch simulator (`NeuroCoaster.cpp`), and native `ride_construction` cursor driver (`UiCoasterBuilder`).

> [!NOTE]
> **Prebuilt `.td6` coasters (`prebuilt_coaster`)** bypass `custom_coaster` eligibility and macro composition. An unlocked vehicle with a compatible `.td6` design can be proposed for site and clearance checks via `start_build(category="prebuilt_coaster")`.

---

## 1. Summary

| Compatibility Tier | Count | Status in `custom_coaster` |
|---|---|---|
| **Full Core Support** | **15** | Complete track vocabulary (station, hills/drops, turns, banking, helices, loops, brakes/boosters where supported) plus RTD-specific flag handling (`upInclineRequiresLift`, `noTestMode`, `poweredTrains`). |
| **Partial Support** | **23** | Circuit builders with specialty pieces or layouts still missing. |
| **Initial Support** | **6** | Spiral, Flying and Heartline circuits plus three launch shuttle families. |
| **Excluded** | **0** | Each type has a custom construction path. Vehicle availability and terrain still constrain it. |
| **Total Audited** | **44** | — |

### From eligibility to a working ride

The matrix covers the pinned ride definitions. A park also needs an unlocked compatible vehicle, suitable land, access and a usable departure. Normal and parallel stations check actual starter geometry, reserved paths and huts. If a proposal requires vegetation removal, the planner checks the priced footprint and repeats the live simulator check after clearing. If the first menu is empty after placement, the builder attempts to demolish the draft.

The builder previews the full replacement for each suggested fix, preserving closed circuits, then checks again before removing track. A live edit can still collide with the same ride. See the [repeat runs](scenario-readiness.md#repeat-runs-through-the-sdk). A successful preview also cannot guarantee the measured rating, train configuration or length.

[Operating modes](../packages/orchestrator/src/coaster/operating-modes.ts) map onto the ride’s supported modes. Continuous circuit can use its block-sectioned variant. A launch-only ride refuses that request. See [tuning](neuro-integration.md#44-coaster-builder-coaster_builder).

### Stations over water

Custom coasters can start on supports over owned water. The site menu distinguishes a station over water from an access path that crosses water. The four station pieces and both huts share a level deck. The planner leaves at least one land step above water, checks ride support height from the lakebed and keeps room for the outgoing and returning track. The path planner measures its bridge height allowance above the higher of land and water. The game still prices supports from the ground.

`node --test tests/water-stations.test.ts` checks the height and ownership limits and opens a custom Mouse Cars coaster in Lucky Lake. It checks the actual queue and the return route through the exit. It also removes the entrance after placement to exercise recovery.

Undo checks the ride, position, height and heading of the construction preview before clicking Demolish. If the window has selected another piece, including a station on a closed circuit, the motor uses the exact removal action instead. Finishing checks that the entire station still exists before placing doors.

After the path tool closes, the builder checks both doors against the planned station coordinates, height and direction. It retries a missing door once using the game action directly. If verification still fails, the builder rolls back the access work and keeps the circuit available for another finish attempt.

### Tunnels through existing terrain

Custom track elements and automatic circuit closure can cross a ridge underground. The planner checks each tile against the land, existing objects and reserved space. The entire clearance envelope must fit below the lowest point of the land on that tile. Water adds no cover. The planner keeps each multi-tile element on one side of the surface, so a portal can fall between two pieces of the same draft selection.

The standard station search keeps an ordinary choice first and looks for one tunnel alternative. To prioritize up to three tunnel sites, use `start_build(category="custom_coaster", item_number=1, prefer_tunnels=true)` with the desired catalog number. Ordinary sites fill the remaining slots. Synchronized stations follow their partner's alignment and cannot use this preference.

A **Possible tunnel** label gives the opening sequence and estimated covered length. The planner checks that the coaster supports the pieces, that the track clears the station, paths and huts, and that a return route exists after each section. The search samples nearby ridges and short openings, so it can miss a more distant route. Speed and safety checks happen during drafting. Choose the starter marked **toward tunnel** to try the advertised crossing. The builder still offers other choices.

After the first section, the draft menu looks ahead for tunnels along the current heading, after a supported turn or drop, and on lifts out of a hill. The planner looks up to eight straight pieces ahead for an entrance. Once underground it can continue to daylight within a total of 24 pieces per suggestion. The planner prefers a complete crossing that ends just outside the hill. For a longer ridge it can suggest entering first, then look for an exit on the next turn. Every suggestion must leave room for a return to the station and pass the simulator without a warning.

If a straight run or drop ends underground without an exit, the planner can step back along the buried track and try one supported tight turn, climb, lift or gentle descent. It tests up to 32 such alternatives. This can route around an obstruction or drop below a shallow lakebed. The planner gives extra weight to complete crossings under lakes, paths and other track. A lakebed crossing must clear the solid bottom of the lake along the entire route. The planner never places exposed rails in water.

Station hints, draft choices and circuit closure identify what the tunnel passes under. Both assisted and engineering modes show the portal direction and the number of covered tiles in the proposed section. At most one tunnel suggestion receives priority in the existing eight-element menu. Choose it with `add_element` and undo the whole section with `undo_elements`. Ordinary elements can also pass through a hill and carry the same terrain labels.

The return search slightly favors surface track. The builder checks the proposed closure in OpenRCT2’s scratch simulator with park terrain and clearance checks enabled. If placement fails on a route containing a tunnel, it tries a surface return. The close-circuit option marks a route that includes a tunnel.

Regular footpaths, ride exits and queues can also run through existing land, including ramps with enough overhead clearance. A queue below a midway can join the path network only at a compatible edge height. The custom coaster builder checks buried access routes with OpenRCT2 before placing the entrance and exit.

Stations and entrance buildings stay above ground. The planner does not reshape the landscape to create portals. A gentle hillside can still require a detour if no legal transition fits.

### Watching underground construction

With the graphical motor enabled, the camera follows the construction height. Neuro uses Underground View for buried track, track removal, walkways and queues. At the end of a build or undo, the motor restores the previous underground setting. It may close the construction window when the next ghost preview would force the wrong view. The next choice reopens it if needed.

Custom coaster exits and queues use the Footpaths window. The motor checks the direction and slope of each continuation and keeps the planned direction when a queue passes beside another path. If the tool cannot place a directed piece, the planned game action handles it. Instant and headless builds continue to run in batches.

Run `node scripts/test-tunnel-motor.ts` after `npm run build:plugin` for an offscreen graphical test, or append `--visible` to watch it. The test sets up a station and ridge, then checks track construction, undo, rebuilding and both path types without direct placement fallback.

Run `node --test tests/tunnels.test.ts` to check clearance, routing and a live OpenRCT2 crossing. The tests create a ridge, water and an elevated path in isolated parks.

---

## 2. How Eligibility, Drafting, and Construction Work

1. **Native spec extraction (`ScNeuroCoaster::getRideSpec` in `NeuroCoaster.cpp`):**
   - Reads the starting track variant via `getTrackDrawerEntry` alongside ride-object flags (`noInversions`, `noBankedTrack`, `CarEntryFlag::isPowered` / `poweredAcceleration > 0`) and RTD flags (`upInclineRequiresLift`, `noTestMode`).
   - Returns supported `TrackElemType` IDs, supported `RideMode`s, `defaultMode`, height/car limits, and capability flags (`chainLift`, `steepLift`, `curvedLift`, `startsInverted`, `pairedFlyerTwists`, `bankedCurves`, `brakes`, `blockBrakes`, `boosters`, `verticalLoop`, `corkscrew`, `steepSlopes`, `helix`, `poweredTrains`, `upInclineRequiresLift`, `noTestMode`).
2. **Eligibility gate (`isCustomCoasterEligible()` in `packages/orchestrator/src/coaster/catalog.ts`):**
   - Requires `hasTrack` and `isCoaster`.
   - Requires `TrackElemType.BEGIN_STATION`.
   - The three launch shuttles and Heartline Twister require a compatible mode and every piece of at least one complete layout. The remaining requirements apply to ordinary circuits.
   - Requires at least one 90° quarter-turn (`LEFT_QUARTER_TURN_1_TILE`, `LEFT_QUARTER_TURN_3_TILES`, or `LEFT_QUARTER_TURN_5_TILES`).
   - Requires `UP_25` and `DOWN_25` 25° slopes.
   - Requires at least one propulsion source such as `chainLift`, `curvedLift`, `boosters`, `poweredTrains`, or station launch (`supportsStationLaunch()` checking `RideMode.POWERED_LAUNCH`, `POWERED_LAUNCH_PASSTHROUGH`, or `POWERED_LAUNCH_BLOCK_SECTIONED`).
3. **Flat-to-flat macro composition & circuit closure (`catalog.ts`, `router.ts`, `draft-options.ts`, `ranking.ts`):**
   - Every macro element in `MACRO_ELEMENT_CATALOG` begins and ends level, unbanked, and orthogonal (`(direction & 4) === 0`), so any two macros chain cleanly and the 3D A* circuit closer (`findReturnToStationPath()`) always knows how to bring the track back to the station.
   - On ordinary station-launched circuits (`isStationLaunchMode(defaultMode)`), `CoasterDraftSession` sets `RideSetSetting.OPERATION` on launch (`22`, matching ~50 mph on LIM Launched) in both the live game and the scratch simulator, and `rankMacroCandidates()` prioritizes hills, inversions, and banked elements right out of the station (`headSpeedMph >= 20`).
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

## 6. Specialized layouts

| Newly eligible RTD | Supported layout | Limits |
|---|---|---|
| `SpiralRollerCoaster` | Two linked 90° curved chain lifts, left or right | The station site must fit the climb and a return route. |
| `FlyingRollerCoaster` | Inverted station, lift and circuit with paired flying twists | Sections must return to the starting rail orientation. |
| `InvertedImpulseCoaster` | One train launches up a straight spike of eight or ten vertical pieces and returns to the station. | Uses powered launch with a station catch. No second spike or passthrough launch. |
| `ReverseFreefallCoaster` | LIM launch, straight acceleration run of 14, 18 or 22 tiles and a vertical tower. | One train. The launch setting is fixed at the game default. |
| `AirPoweredVerticalCoaster` | Powered launch with short, medium or long approach and matching tower. | One train with a station catch. Raw settings 30–50. No over-the-top circuits. |
| `HeartlineTwisterCoaster` | Reversing transfer above the station, steep chain lift, dive, lower transfer and left or right heartline roll. | Single or alternating double rolls. The return runs under the outbound track. |

These choices are generated from native pieces in `special-layouts.ts`. After station placement each choice builds one complete section, which can be undone and replaced. They do not require a saved design. The site planner checks space for the section and access paths. The simulator must complete the ride before offering it. `tests/coaster-compatibility.test.ts` exercises all three families in Extreme Heights through opening.

Run `node scripts/test-special-coaster-motor.ts` with the expansion scenarios installed to check native construction from the SDK catalog through opening. The script uses Extreme Heights for Heartline and Future World for both towers. It omits post-build patrol maintenance.

## 7. Progress on the five priorities

1. **Vertical drops and holding brakes.** A high chain lift gains 224 world Z units. The 90° plunge consumes 224 units or 208 with the holding brake. The simulator allows a deliberate brake stop. Vertical climbs are currently used only on shuttle spikes.
2. **Inversions.** The catalog can join barrel rolls, zero-G rolls, inline twists and half loops into level-ended sections. The Immelmann and diving half loop require both twist and half-loop pieces. Native dive loops, quarter loops and large corkscrews remain future work.
3. **Lifts.** Steep 60° and curved 180° lifts require the corresponding ride capabilities. Cable lifts remain unsupported.
4. **Rail variants.** Flying, Lay-down and Multi-Dimension use paired twists. The starting variant follows the ride definition, and the GUI checks the preview orientation before placement. Arbitrary sections on the opposite rail and 4D seat rotation remain unsupported.
5. **Shuttles.** Inverted Impulse, Reverse Freefall and Air Powered Vertical bypass circuit routing. A spike is offered only after the simulator reports a completed test and safe return. Reaching the open end fails validation. Finish repeats the check after tuning.

Run `node --test tests/coaster-compatibility.test.ts` with the patched engine and local RCT2 data. The tests exercise headless construction and simulation. The holding-brake test uses Extreme Heights when installed. They do not certify every vehicle or every cursor interaction.
