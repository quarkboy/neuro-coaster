# Neuro Coaster

OpenRCT2 (`v0.5.7`) + Neuro SDK v1 integration allowing Neuro-sama (or Gary / built-in `MockDirector`) to build, finance, staff, and manage a *RollerCoaster Tycoon 2* park live on stream.

**Phase 1 (MVP) is complete and verified.** See [PLAN.md](PLAN.md) for the 3-phase architecture, [docs/phase-1-plan.md](docs/phase-1-plan.md) for Milestone 0–6 details, and [docs/protocol.md](docs/protocol.md) for the IPC and Neuro SDK protocol specification.

## Prerequisites

- **Node.js** `>=22.18.0`
- **OpenRCT2 `v0.5.7`** (pinned in `openrct2/PIN.txt`) and **RCT2 data files** (`Data`, `ObjData`, `Scenarios`, `Tracks`)
- Copy `.env.example` to `.env` if you need custom paths or ports (`RCT2_DATA_PATH`, `OPENRCT2_BIN`, `NEURO_SDK_WS_URL`, `IPC_PORT`, `CONSOLE_PORT`).

You can fetch and extract the pinned OpenRCT2 `v0.5.7` AppImage into `./vendor/openrct2-app` via:

```bash
./scripts/setup-openrct2.sh
```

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

## Streamer Console & Overlay

When running `watch` or `headless`:

- **Streamer Web Console:** `http://127.0.0.1:4185`
- **OBS Browser Source Overlay:** `http://127.0.0.1:4185/overlay`
- **In-Window Retro HUD:** Toggleable native OpenRCT2 window inside the game UI

## Repository Layout

- `packages/protocol`: Shared TypeScript types for world state, the typed IPC method/event maps, coordinate helpers, named engine constants, the map-tile wire codec, and Phase 2 coaster groundwork
- `packages/plugin`: OpenRCT2 plugin (world reader, game-action executor, dirty-tile tracker, retro HUD, camera/highlight, socket transport)
- `packages/orchestrator`: Node.js orchestrator
  - `session/`: `createSession()` wires everything; `SettingsStore` holds operator settings
  - `bridge/`: IPC client and OpenRCT2 launcher
  - `world/`: incremental map cache (`WorldModel`), `TileGrid`, zones, park analysis
  - `solver/`: pure planners that turn a grid into `BuildPlan`s (sites, A\* paths, flat rides, `.td6` coasters, path extensions)
  - `stage/`: camera, tile highlight, and build pacing (headless and GUI implementations)
  - `director/`: `ParkDirector` (modes, action queue, events), action handlers, live engine, build executor, auto-camera, `MockDirector`
  - `neuro/`, `console/`, `bench/`: Neuro SDK client, streamer console, benchmark runner
- `scripts/`: Setup, plugin build, environment `doctor`, and Gary launcher (`gary.sh`)
- `tests/`: Unit, integration, protocol, solver, camera/console, and benchmark tests
- `docs/`: Investigations, Phase 1 plan, and IPC/Neuro protocol notes
