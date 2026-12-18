# Neuro Coaster

OpenRCT2 (`v0.5.7`) + Neuro SDK v1 integration allowing Neuro-sama (or Gary / built-in `MockDirector`) to build, finance, staff, and manage a *RollerCoaster Tycoon 2* park live on stream.

An independent integration. Bring your own licensed RCT2 files. The built-in mock runs without an AI account. Custom coaster simulation and the native cursor require the patched game.

- Start with the [overview](docs/overview.md) and [setup instructions](#prerequisites).
- For development see the [development guide](docs/development-guide.md), [architecture](PLAN.md), [SDK actions](docs/neuro-integration.md) and [plugin protocol](docs/protocol.md).
- For coverage see [coasters](docs/coaster-compatibility.md), [57 scenarios](docs/scenario-readiness.md), [UI sweep and motor gaps](docs/ui-sweep.md), [window controls](docs/window-audit.md), [information access](docs/information-access-audit.md) and the [Crazy Castle retrospective](docs/crazy-castle-retrospective.md).
- See [contributing](CONTRIBUTING.md), [security and private reporting](SECURITY.md) and the [maintenance review](docs/maintenance-review.md).

## Desktop and portable test builds

Use the Linux AppImage or the per-user Windows installer. For a portable setup, extract the archive and run `./NeuroCoaster` on Linux or double-click `NeuroCoaster.cmd` on Windows. The local setup page finds game files and lets you choose a player and park. Demo works offline.

See [Linux and Windows portable builds](docs/portable-builds.md) for tagged and manual GitHub Actions builds, local packaging instructions and how to run an extracted build. These experimental packages require your own RCT2 data.

## Prerequisites

- Linux x86-64 with Bash, Git and curl for the supplied scripts. Run commands from the checkout root.
- **Node.js** `>=22.18.0`
- **OpenRCT2 `v0.5.7`** (pinned in `openrct2/PIN.txt`) and **RCT2 data files** (`Data`, `ObjData`, `Scenarios`, `Tracks`)
- Copy `.env.example` to `.env` if you need custom paths or ports (`RCT2_DATA_PATH`, `OPENRCT2_BIN`, `NEURO_SDK_WS_URL`, `IPC_PORT`, `CONSOLE_PORT`, `MOTOR_SPEED`).

Place the four original directories under `vendor/rct2/` or set `RCT2_DATA_PATH` to their parent directory. Some live tests and surveys also use Wacky Worlds and Time Twister. Keep the AppImage installation for the runtime data and TypeScript declarations even with a source build.

You can fetch and extract the pinned OpenRCT2 `v0.5.7` AppImage into `./vendor/openrct2-app` via:

```bash
npm ci
./scripts/setup-openrct2.sh
npm run build:plugin
```

### Patched OpenRCT2 build

The virtual cursor needs a patch to OpenRCT2's UI, so the game is built from source. On the patched build the director's cursor is the game's pointer while it builds: it opens New Ride, picks the ride or design, rotates and places it, places the entrance and exit, and lays paths with the Footpaths tool. Management and landscaping go the same way: prices, renames, opening and closing, demolishing, hiring and firing staff, the loan, research, marketing (including ride vouchers), guest pickup/placement, and native Clear Scenery / Land / Water / Scenery tools operate the game's own windows. [docs/window-audit.md](docs/window-audit.md) describes the named controls. The [native inventory](docs/ui-inventory.md) includes windows without motor bindings. Stock builds use direct actions for supported operations. Custom coaster drafting requires the simulator patch. This needs `git`, `cmake`, `ninja`, a C++20 compiler and OpenRCT2's usual development libraries (SDL2, OpenGL, FreeType, Fontconfig, libzip, libpng, libcurl, OpenSSL, ICU, zstd, FLAC, Vorbis).

```bash
./scripts/build-openrct2.sh     # clones v0.5.7, applies openrct2/patches/*.patch, builds into vendor/openrct2-build/
./scripts/motor-selftest.sh     # opens the patched game and runs the neuroMotor self-test on screen
```

Once `vendor/openrct2-build/openrct2` exists, `watch` runs it by itself; nothing needs configuring. Set `OPENRCT2_BIN` only to run some other binary (it wins over the patched build). `headless` and `bench` prefer the patched `openrct2-cli` when available. Set `OPENRCT2_CLI_BIN` to override it. `npm run doctor` says which binary `watch` will run and whether the patched build is older than the patch. Game data still comes from the AppImage fetched by `setup-openrct2.sh`. See [patch maintenance](docs/development-guide.md#58-change-the-c-patch).

## Setup & Verification

After the patched build, run these checks. The full suite starts multiple game processes. For a first local run, try `npm start -- watch --mock`.

```bash
npm run check
npm run check:docs
npm run doctor
npm test
```

## Running Modes

### 1. Live GUI with Gary

Gary is optional and installed separately. Set `GARY_DIR` to a checkout with an executable `gary-instance.sh` and release binary. On first launch the helper copies a local Gary preferences database, which can include provider credentials. Set `GARY_SEED_STORE` to choose the file or use the main profile. Keep that copy and its logs private. Paid provider usage may apply.

The dedicated Gary profile uses OpenRouter `z-ai/glm-5.3` on port `8000`. Auto-act defaults to off. Gary waits for SDK prompts, including the motor-ready message. Pass `--auto-act` to `scripts/gary.sh` to enable timed decisions.

Start Gary before launching OpenRCT2 and the orchestrator.

```bash
./scripts/gary.sh
npm start -- watch
```

### 2. Live GUI with Built-in `MockDirector`

Play with the deterministic local director without an external Neuro SDK server:

```bash
npm start -- watch --mock
```

Or launch directly into a **Custom Roller Coaster Showcase** (opens a loan, picks a tracked coaster, drafts lift/drop/elements piece-by-piece in `COASTER_BUILDER`, closes the circuit, runs `coaster_simulate`, themes & opens it):

```bash
npm run demo:coaster
```

### 3. Remote Stream Control Console

Start the web console on its own so you can remotely configure, **Start / Stop / Restart** OpenRCT2, **Pause / Resume**, and switch **1x / 2x / 4x / 8x** simulation speeds from any browser:

```bash
# Localhost only:
npm run console

# Remote LAN / VPN access with bearer token protection:
# First set CONSOLE_TOKEN in your ignored .env file.
npm run console -- --console-host=0.0.0.0
```

Keep console and game IPC on loopback by default. Remote binds require a nonempty token. Browser requests and WebSocket connections must come from the console origin. Use a trusted network with encrypted transport for remote access. Treat OBS URLs containing tokens as secrets.

### 4. Headless Scenario Benchmark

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
- `--coaster-demo`: Use `MockDirector`'s `coaster_demo` playbook (goes straight to building custom roller coasters; also selectable in the Stream Console UI under **Playbook -> Custom Coaster Demo**)
- `--console-host=<ip>`: Streamer Web Console bind address (default `127.0.0.1`; set `0.0.0.0` or `CONSOLE_HOST` for remote access)
- `--console-port=<port>`: Streamer Web Console port (default `4185`)
- `--console-token=<tok>`: Bearer token (or `CONSOLE_TOKEN`), required off loopback, protecting `/api/*` and `/ws`
- `--autostart` / `--headless`: For the `console` command, auto-launch on startup or default to headless mode
- `--chaos`: Enable optional `guest_action`
- `--no-hud`: Start with the in-window retro HUD hidden
- `--no-auto-camera`: Disable periodic auto-director camera panning
- `--auto-pause` pauses placement menus and ride drafts. Custom coaster decisions pause by default unless Neuro requests `keep_running`. See the [simulation clock](docs/neuro-integration.md#simulation-clock) for SDK speed controls and reminders.
- `--motor-speed=<0..4>`: Pace of the on-screen cursor on the patched build. `1` is human speed (default), `2` twice as fast, `0` instant: no cursor motion, everything is applied at once. Also `MOTOR_SPEED` in `.env`, and adjustable live in the console

## Streamer Console & Overlay

When running `console`, `watch`, or `headless`:

- **Streamer Web Console:** `http://127.0.0.1:4185` (or your LAN IP when using `--console-host=0.0.0.0`). Supports remote **Start / Stop / Restart** of OpenRCT2 (with scenario, GUI/headless, single/versus, and Mock/Neuro SDK selection), **Pause / Resume**, one-click **1x / 2x / 4x / 8x** simulation speed buttons, a **Cursor Speed** slider (Instant, then 0.25x to 4x), a **Cursor** badge (*working*, *ready*, *instant*, *off*), agent nudges, and versus spotlight controls
- **OBS Browser Source Overlay:** `http://127.0.0.1:4185/overlay` (append `?token=...` when `CONSOLE_TOKEN` is set)
- **In-Window Retro HUD:** Toggleable native OpenRCT2 window inside the game UI

## Repository Layout

- `packages/protocol`: Shared TypeScript types for world state, the typed IPC method/event maps, coordinate helpers, named engine constants, the map-tile wire codec, and the coaster simulator and motor types
- `packages/plugin`: OpenRCT2 plugin (world reader, game-action executor, dirty-tile tracker, retro HUD, camera/highlight, socket transport)
- `packages/orchestrator`: Node.js orchestrator
  - `config.ts`, `settings.ts`, `errors.ts`: paths and ports, operator settings (`SettingsStore`), and `errorText`
  - `session/` connects single and versus sessions to the game and SDK
  - `bridge/`: IPC client and OpenRCT2 launcher
  - `world/`: incremental map cache (`WorldModel`), `TileGrid`, zones, park analysis
  - `solver/`: pure planners that turn a grid into `BuildPlan`s (sites, A\* paths, flat rides, `.td6` coasters, path extensions, furnishing, scenery, terraforming, colour themes)
  - `coaster/`: the custom coaster builder: macro element catalog, 3D return-to-station router, diagnostics and fixes, station sites, the live `CoasterDraftSession`, spatial attractors, dueling helpers and the two-station transport route planner
  - `stage/`: camera, tile highlight, and build pacing (headless and GUI implementations)
  - `motor/`: the virtual cursor: kinematics, the serialized `MotorEngine`, gesture `Choreographer`, `MotorStage`, `WorldSight` (generic window/terrain/scenery occlusion & visibility handling), `UiBuild` (rides, stalls, prebuilt designs, paths), `UiManagement` (ride, staff, guest, and money windows), `UiLandscaping` (`clear_scenery`, `land`, `water`, and `scenery` windows), `UiCoasterBuilder` (`ride_construction` track-builder window for `COASTER_BUILDER`), and `controls.ts`, the registry of window controls behind `npm run audit:windows`
  - `director/`: `ParkDirector` (modes, action queue, events), action handlers, live engine (`live-engine.ts` facade over `live/`), build executor, auto-camera, `MockDirector`
  - `neuro/`, `console/`, `bench/`: Neuro SDK client, streamer console, benchmark runner
- `scripts/`: Setup, patched OpenRCT2 build (`build-openrct2.sh`), motor self-test, plugin build, environment `doctor`, and Gary launcher (`gary.sh`)
- `openrct2/`: Pinned OpenRCT2 version, the source patches applied to it (`neuroMotor` cursor, scratch coaster simulator, scenery availability, ratings, wall and sign metadata, active campaigns), and the `neuroMotor` self-test plugin
- `tests/`: Unit, integration, protocol, solver, camera/console, and benchmark tests; shared fixtures in `tests/helpers/`
- `docs/`: The plain-language overview, the development guide, the Neuro integration reference, the custom coaster compatibility guide, the IPC protocol, the project history, and the generated window audit

## License

Neuro Coaster is free software. You may redistribute it and modify it under the terms of the [GNU General Public License](LICENSE) as published by the Free Software Foundation, either version 3 of the License or, at your option, any later version (`GPL-3.0-or-later`). It comes without any warranty, including the implied warranties of merchantability or fitness for a particular purpose.

The [OpenRCT2 patches](openrct2/patches) modify [OpenRCT2](https://github.com/OpenRCT2/OpenRCT2/tree/v0.5.7), which its contributors license under [GPLv3 or later](https://github.com/OpenRCT2/OpenRCT2/blob/v0.5.7/readme.md#6-licence). Third-party dependencies retain their respective licenses. The project license excludes the original RollerCoaster Tycoon 2 game files and expansion assets. Supply those from your own licensed installation.
