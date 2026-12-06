# Milestone 0 — Investigations & Technical Findings

Verified against pinned **OpenRCT2 `v0.5.7`** (`44472e4ff821fa15711624b7fceb87cb9260c8d6`, Plugin API **v124**, Park file version **63**) and Steam's **RollerCoaster Tycoon 2** installation on Fedora 45 (WSL2).

---

## 1. Environment, Assets & Binary Verification

- **OpenRCT2 binary:** `OpenRCT2-v0.5.7-linux-x86_64.AppImage` extracted via `--appimage-extract` into `vendor/openrct2-app/` works directly on Fedora 45 / WSL2 without FUSE or `sudo`.
- **Entrypoints inside `vendor/openrct2-app/usr/bin/`:**
  - `openrct2` (native SDL2 GUI)
  - `openrct2-cli` (headless CLI binary; `AppRun` also delegates to `openrct2`)
- **OpenRCT2 data directory:** `vendor/openrct2-app/usr/share/openrct2` (passed via `--openrct2-data-path`).
- **RCT2 data directory (Linux copy):** `vendor/rct2/` (gitignored; copied `Data/`, `ObjData/`, `Scenarios/`, and `Tracks/` from Steam's `/mnt/c/Program Files (x86)/Steam/steamapps/common/Rollercoaster Tycoon 2`, passed via `--rct2-data-path` or `config.ini` `game_path`).
  - Indexed cleanly on Linux ext4: `Data/`, `ObjData/`, `Scenarios/` (57 scenarios indexed), and `Tracks/` (204 track designs indexed).
- **Recommended Phase 1 benchmark scenario:** `Crazy Castle.SC6` (standard RCT2 starter park, 100×100 map, $10,000 starting cash, `0` issues loading in `openrct2-cli`). *(Note: *Forest Frontiers* is an RCT1 scenario and is not in Steam's RCT2 `Scenarios/` folder.)*
- **Isolated user-data dir:** Launching with `--user-data-path=<repo>/run/openrct2-user` cleanly isolates `config.ini` and `plugin/` from the user's global `~/.config/OpenRCT2`. Setting `[network] advertise = false` in `config.ini` prevents headless test runs from registering on the public master server.

---

## 2. Live Headless Plugin Smoke Test

Ran `openrct2-cli host ".../Crazy Castle.SC6" --headless --port=11799 --user-data-path=... --openrct2-data-path=... --rct2-data-path=...` with a localhost TCP (`127.0.0.1:19753`) NDJSON plugin:

- **TCP IPC:** `network.createListener()` works in `openrct2-cli --headless` and round-trips NDJSON requests cleanly.
- **Live `queryAction` / `executeAction`:**
  - `queryAction("parksetloan", { value: park.loan + 1000 })` returned `{ error: 0, cost: 0 }`.
  - `queryAction("footpathplace", ...)` returned `{ error: 2, errorTitle: "Can’t build footpath here…", errorMessage: "Land not owned by park!", cost: 0 }`.
  - `executeAction("gamesetspeed", { speed: 4 })` returned `{ error: 0, cost: 0 }` and updated `context.gameSpeed` to `4`.
- **Important API gotcha discovered (`context.headless` does NOT exist):**
  - `context.headless` evaluated to `undefined` at runtime and is not in `v0.5.7`'s `openrct2.d.ts`.
  - Headless mode **must** be detected via `typeof ui === "undefined"` (matching the JSDoc on `interface Ui` in `vendor/openrct2-src/distribution/scripting/openrct2.d.ts:4881`).
  - Also note: invalid `GameAction` argument shapes throw a synchronous JS exception inside `queryAction`/`executeAction` before invoking the callback — `plugin/src/executor.ts` must wrap every call in `try/catch` so IPC requests never hang waiting for a callback.

---

## 3. `v0.5.7` Plugin API & JS Runtime Audit

Audited `vendor/openrct2-src/distribution/scripting/openrct2.d.ts` (5,992 lines) and `src/openrct2/scripting/ScriptEngine.{h,cpp}`:

### 3.1 JS Runtime
- OpenRCT2 `v0.5.7` embeds **QuickJS (`quickjs-ng`)**, not Duktape (`ScriptEngine.h:23`). Plugins can target modern **ES2020** cleanly while still bundling to a single `.js` file.

### 3.2 Confirmed `ActionType` Names & Exact Parameters
All planned Phase 1 management, ride, path, staff, and economy actions exist in `ActionType`:
- **Rides:** `ridecreate`, `trackplace`, `trackremove`, `tracksetbrakespeed`, `rideentranceexitplace`, `rideentranceexitremove`, `ridesetstatus`, `ridesetprice`, `ridesetname`, `ridedemolish`, `ridesetappearance`, `ridesetcolourscheme`, `ridesetsetting`, `ridesetvehicle`.
- **Paths & Terrain:** `footpathplace` (uses `slopeType`, `slopeDirection`, `direction` where `255` = auto-connect, `object`, `railingsObject`, `constructFlags`), `footpathlayoutplace`, `footpathremove`, `footpathadditionplace`, `footpathadditionremove`, `landsetheight`, `landlower`, `landraise`, `landsmooth`, `clearscenery`.
- **Staff & Park:** `staffhire`, `stafffire`, `staffsetorders`, `staffsetpatrolarea`, `parksetloan`, `parksetentrancefee`, `parkmarketing`, `parksetresearchfunding`, `parksetparameter`, `guestsetname`, `peeppickup`, `gamesetspeed`, `pausetoggle`, `cheatset`.

### 3.3 Critical Finding — `.td6` Prebuilt Placement (`trackdesign`)
- In `openrct2.d.ts:1538`, `TrackDesignArgs` is explicitly marked **`@todo Currently unsupported`**, and `TrackDesignAction::AcceptParameters` (`src/openrct2/actions/track/TrackDesignAction.cpp:43`) leaves track-design fields unimplemented (`// TODO visit the track design`).
- **Phase 1 solution (zero C++ patch required):**
  1. Parse `.td6` files directly in the TypeScript orchestrator (`solver/td6.ts`) — reading `TrackDesignTrackAndVehicleSettings`, `TrackDesignOperatingSettings`, `TrackDesignAppearanceSettings`, `TrackDesignTrackElement[]`, and `TrackDesignEntranceElement[]` (per `src/openrct2/ride/TrackDesign.h`).
  2. Use `context.getTrackSegment(type)` (`openrct2.d.ts:289`, returning `beginZ`, `endZ`, `endX`, `endY`, `beginDirection`, `endDirection`, `elements`) to walk and rotate every piece into world coordinates.
  3. Place via standard `GameAction`s: `ridecreate` → `trackplace` (`isFromTrackDesign: true`) per segment → `rideentranceexitplace` → `ridesetvehicle` / `ridesetsetting` / `ridesetappearance`.
  - Pre-checks run via `queryBatch` on every tile/segment footprint before committing, and failed partial placements roll back cleanly via `ridedemolish`.

### 3.4 In-Window HUD, Camera & Objects
- `ui.openWindow(desc: WindowDesc)` supports custom widgets and `GraphicsContext` custom drawing (`box`, `rect`, `line`, `text`, `well`, `image`) inside OpenRCT2's native SDL2 window.
- `ui.mainViewport` supports `moveTo(...)`, `scrollTo(...)`, `zoom`, `rotation`, and `getCentrePosition()`.
- `objectManager.getAllObjects(...)` exposes loaded `RideObject`, `FootpathSurfaceObject`, `FootpathAdditionObject`, `SceneryGroupObject`, etc.

---

## 4. Headless Tick Speed Benchmark

Measured live in `openrct2-cli host "Crazy Castle.SC6" --headless` and verified against `src/openrct2/Date.cpp`, `Game.h`, and `Context.cpp`:

- **Clock constants (`Game.h`, `Date.cpp`):**
  - Base rate (`speed = 1`): `kGameUpdateFPS = 40` ticks/sec.
  - Month length: `kMonthTicksIncrement = 4` per tick up to `0x10000` (65,536) → **16,384 ticks per in-game month**.
  - Year length: 8 months (Mar–Oct) → **131,072 ticks per in-game year**.
- **Measured live rates:**
  - `speed = 1` (1×): **39.2 ticks/s** (`80 ticks / 2.04s`).
  - `speed = 4` (Hyper, 8×, maximum accepted by `GameSetSpeedAction`): **313.3–313.9 ticks/s** (`640 ticks / 2.04s`).
  - `speed = 8` rejected by `GameSetSpeedAction` (`Invalid speed 8`).
- **Implication for automated testing:**
  - At `speed = 4` (~314 ticks/s), 1 in-game month takes ~52s, and a 3-year scenario takes **~21 minutes** — fine for smoke tests (1–2 in-game months) and real-time GUI sessions, too slow for tight CI iteration on multi-year benchmarks.
  - Meanwhile, `src/openrct2/command_line/SimulateCommands.cpp` calls `gameStateUpdateLogic()` in an unthrottled loop with no `Platform::Sleep`, proving the core simulation can run far faster when unthrottled.
  - **Plan:** Keep `openrct2/patches/` empty for M1–M4; in M5 (multi-year `bench/`), either run shorter multi-month assertions against stock `openrct2-cli` *or* add a tiny `~10-line` headless unthrottled-tick patch (`--headless-turbo` or `GameSetSpeedAction` extension) in `openrct2/patches/`.

---

## 5. Phase 2 Forward-Compatibility C++ Survey (Read-Only)

Audited `src/openrct2/GameState.h`, `src/openrct2/ride/Vehicle.TrackMotion.cpp`, `src/openrct2/ride/RideRatings.{h,cpp}`, and `src/openrct2/ride/ted/TrackElemType.h`:

- **`Vehicle::UpdateTrackMotion` coupling:** Relies directly on `getGameState()`, `Map`/`TileElement` queries, and file-scope globals (`gCurrentVehicle`, `_vehicleVelocity`, `_vehicleMotionTrackFlags`, `_vehicleRemainingDistance`, etc. in `Vehicle.TrackMotion.cpp:38-47`). Extracting it as a standalone pure function would create a fragile fork against upstream C++ refactors.
- **`GameState_t` & `swapGameState` (`GameState.h:36-100`):** `GameState_t` cleanly encapsulates `park`, `date`, `entities`, `rides`, `rideRatingUpdateStates`, `tileElements`, `research*`, and `cheats`, and OpenRCT2 already provides `swapGameState(std::unique_ptr<GameState_t>&)`.
- **Recommended Phase 2 architecture:** Use a **headless snapshot worker** (or in-process `GameState_t` snapshot clone/swap) running OpenRCT2's exact unmodified physics & `RideRatings` code at the pinned commit — zero physics drift and minimal rebase surface.
- **Reserved types for `packages/protocol/src/coaster.ts`:**
  - `TrackElemType` (`uint16_t` enum values from `TrackElemType.h`)
  - `TrackHeadState` (`x, y, z, direction8, slope, bank, speedMph, energyMargin`)
  - `RideRatingTuple` (`fixed16_2dp` excitement, intensity, nausea — 2 decimal fixed-point integers)
  - `CoasterDiagnostic` (section index, severity, stall/lateralG/verticalG/stationSpeed kind, suggested fix)
