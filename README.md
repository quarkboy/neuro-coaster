# Neuro Coaster

OpenRCT2 (`v0.5.7`) + Neuro SDK v1 integration allowing Neuro-sama (or Gary / built-in `MockDirector`) to build, finance, staff, and manage a *RollerCoaster Tycoon 2* park live on stream.

**Status:** Phases 1, 1.5 and 2 are complete and verified. Phase 3 is in progress: landscaping (`furnish_area`, `decorate_area`, `terraform_zone`), colour themes and two-station transport rides are built; spatial attractors and dueling coasters are partial; multiplayer is not started.

New here? [docs/overview.md](docs/overview.md) explains the project in plain language.

See [PLAN.md](PLAN.md) for the architecture and design, the per-phase plans in [docs/](docs/) for what each milestone built ([phase 3](docs/phase-3-plan.md)), [docs/development-guide.md](docs/development-guide.md) for the code map and how to extend it, [docs/neuro-integration.md](docs/neuro-integration.md) for the actions, prompts and replies on the Neuro side, and [docs/protocol.md](docs/protocol.md) for the plugin IPC protocol.

## Prerequisites

- **Node.js** `>=22.18.0`
- **OpenRCT2 `v0.5.7`** (pinned in `openrct2/PIN.txt`) and **RCT2 data files** (`Data`, `ObjData`, `Scenarios`, `Tracks`)
- Copy `.env.example` to `.env` if you need custom paths or ports (`RCT2_DATA_PATH`, `OPENRCT2_BIN`, `NEURO_SDK_WS_URL`, `IPC_PORT`, `CONSOLE_PORT`, `MOTOR_SPEED`).

You can fetch and extract the pinned OpenRCT2 `v0.5.7` AppImage into `./vendor/openrct2-app` via:

```bash
./scripts/setup-openrct2.sh
```

### Patched OpenRCT2 build

The virtual cursor needs a patch to OpenRCT2's UI, so the game is built from source. On the patched build the director's cursor is the game's pointer while it builds: it opens New Ride, picks the ride or design, rotates and places it, places the entrance and exit, and lays paths with the Footpaths tool. Management goes the same way: prices, renames, opening and closing, demolishing, hiring and firing staff, the loan, research and marketing are done in the ride, staff, finances and park windows. [docs/window-audit.md](docs/window-audit.md) lists every control the cursor can operate and which of them Neuro cannot reach yet. On a stock build the same plans are carried out as direct game actions. This needs `git`, `cmake`, `ninja`, a C++20 compiler and OpenRCT2's usual development libraries (SDL2, OpenGL, FreeType, Fontconfig, libzip, libpng, libcurl, OpenSSL, ICU, zstd, FLAC, Vorbis).

```bash
./scripts/build-openrct2.sh     # clones v0.5.7, applies openrct2/patches/*.patch, builds into vendor/openrct2-build/
./scripts/motor-selftest.sh     # opens the patched game and runs the neuroMotor self-test on screen
```

Once `vendor/openrct2-build/openrct2` exists, `watch` runs it by itself; nothing needs configuring. Set `OPENRCT2_BIN` only to run some other binary (it wins over the patched build). `headless` and `bench` keep using the stock `openrct2-cli`, which the patch does not touch. `npm run doctor` says which binary `watch` will run and whether the patched build is older than the patch. Game data still comes from the AppImage fetched by `setup-openrct2.sh`. To change the patch, edit `vendor/openrct2-src`, rebuild, and re-export it with `git -C vendor/openrct2-src add -N src && git -C vendor/openrct2-src diff > openrct2/patches/0001-neuro-motor.patch`.

## Setup & Verification

```bash
npm install
npm run build:plugin
npm run doctor
npm run check && npm test
```

## Running Modes

### 1. Live GUI with Gary

Launch the dedicated `neuro-coaster` Gary instance (defaults to OpenRouter `z-ai/glm-5.3` on port `8000` with `auto_act` enabled), then start OpenRCT2 + the orchestrator:

```bash
./scripts/gary.sh
npm start -- watch
```

### 2. Live GUI with Built-in `MockDirector`

Play with the deterministic local director without an external Neuro SDK server:

```bash
npm start -- watch --mock
```

### 3. Headless Scenario Benchmark

Run the deterministic multi-day headless scenario benchmark and print the scorecard:

```bash
npm run bench
# or specify duration:
npm start -- bench --days=4
```

### Key CLI Flags

Run `npm start -- help` for all options. Common flags:

- `--scenario=<path>`: Path to a `.SC6` / `.park` scenario file
- `--sdk=<ws://...>`: Neuro SDK WebSocket URL (default `ws://127.0.0.1:8000`)
- `--mock`: Use built-in deterministic `MockDirector`
- `--console-port=<port>`: Streamer Web Console port (default `4185`)
- `--chaos`: Enable optional `guest_action`
- `--no-hud`: Start with the in-window retro HUD hidden
- `--no-auto-camera`: Disable periodic auto-director camera panning
- `--auto-pause`: Auto-pause simulation while in `PLACEMENT_MODE`
- `--motor-speed=<0..4>`: Pace of the on-screen cursor on the patched build. `1` is human speed (default), `2` twice as fast, `0` instant: no cursor motion, everything is applied at once. Also `MOTOR_SPEED` in `.env`, and adjustable live in the console

## Streamer Console & Overlay

When running `watch` or `headless`:

- **Streamer Web Console:** `http://127.0.0.1:4185`. Besides the toggles and overrides it has a **Cursor Speed** slider (Instant, then 0.25x to 3x; it takes effect on the next cursor movement, mid-build included) and a **Cursor** badge: *working* while a build or a window is being operated, *ready* in between, *instant* at speed 0, and *off* with the reason on a stock or headless game
- **OBS Browser Source Overlay:** `http://127.0.0.1:4185/overlay`
- **In-Window Retro HUD:** Toggleable native OpenRCT2 window inside the game UI

## Repository Layout

- `packages/protocol`: Shared TypeScript types for world state, the typed IPC method/event maps, coordinate helpers, named engine constants, the map-tile wire codec, and the coaster simulator and motor types
- `packages/plugin`: OpenRCT2 plugin (world reader, game-action executor, dirty-tile tracker, retro HUD, camera/highlight, socket transport)
- `packages/orchestrator`: Node.js orchestrator
  - `config.ts`, `settings.ts`, `errors.ts`: paths and ports, operator settings (`SettingsStore`), and `errorText`
  - `session/`: `createSession()` wires everything
  - `bridge/`: IPC client and OpenRCT2 launcher
  - `world/`: incremental map cache (`WorldModel`), `TileGrid`, zones, park analysis
  - `solver/`: pure planners that turn a grid into `BuildPlan`s (sites, A\* paths, flat rides, `.td6` coasters, path extensions, furnishing, scenery, terraforming, colour themes)
  - `coaster/`: the custom coaster builder: macro element catalog, 3D return-to-station router, diagnostics and fixes, station sites, the live `CoasterDraftSession`, spatial attractors, dueling helpers and the two-station transport route planner
  - `stage/`: camera, tile highlight, and build pacing (headless and GUI implementations)
  - `motor/`: the virtual cursor: kinematics, the serialized `MotorEngine`, gesture `Choreographer`, `MotorStage`, `UiBuild`, which builds rides, stalls, prebuilt designs and paths by clicking through the game's own windows, `UiManagement`, which does the same for ride, staff and money changes, and `controls.ts`, the registry of window controls behind `npm run audit:windows`
  - `director/`: `ParkDirector` (modes, action queue, events), action handlers, live engine (`live-engine.ts` facade over `live/`), build executor, auto-camera, `MockDirector`
  - `neuro/`, `console/`, `bench/`: Neuro SDK client, streamer console, benchmark runner
- `scripts/`: Setup, patched OpenRCT2 build (`build-openrct2.sh`), motor self-test, plugin build, environment `doctor`, and Gary launcher (`gary.sh`)
- `openrct2/`: Pinned OpenRCT2 version, the source patches applied to it (`neuroMotor` cursor, scratch coaster simulator), and the `neuroMotor` self-test plugin
- `tests/`: Unit, integration, protocol, solver, camera/console, and benchmark tests; shared fixtures in `tests/helpers/`
- `docs/`: The plain-language overview, the development guide, the Neuro integration reference, the IPC protocol, per-phase plans, and the generated window audit
