# How the project was built

The project went up in four phases. This page records what each set out to do, what it built and where it turned out differently. The detailed milestone plans it replaces are in Git history under `docs/phase-*-plan.md`. For the code as it stands see the [development guide](development-guide.md), the [IPC reference](protocol.md) and the [SDK reference](neuro-integration.md).

## Phase 1: the park loop

**Goal.** A plugin inside OpenRCT2, an orchestrator beside it and a Neuro SDK client, enough for an AI to run a park: flat rides, stalls, facilities, saved coaster designs, staff, money, and paths laid for it.

**Built.**

- One TypeScript workspace with three packages: `protocol` (shared types), `plugin` (runs in the game) and `orchestrator`.
- A versioned NDJSON protocol over local TCP, typed at both ends from one method map.
- A map cache refreshed from the plugin's dirty-tile events, which cover every player's edits.
- Pure planners over a `TileGrid`: site scoring, terrain-aware path and queue routing, flat rides, `.td6` designs and path extensions, each returning a `BuildPlan`.
- A build executor that dry-runs, executes and rolls back, and never moves a build to another site.
- `PARK_DIRECTOR` and `PLACEMENT_MODE`, with stale-menu guards and timed forces.
- The in-window HUD, the automatic camera, the streamer console, the built-in mock player and the headless benchmark on Crazy Castle.

**Decisions that lasted.** Plan, then execute, then present. One composition root (`createSession()`). Every `ui.*` call in the plugin sits behind a check so graphical and headless runs share their logic. Saved designs are parsed in TypeScript and placed piece by piece, because the game's own `trackdesign` action is closed to plugins.

## Phase 1.5: the cursor

**Goal.** Make the play watchable. In phase 1 prices changed and staff appeared with no visible cause. Neuro should have her own cursor inside the game window, never the streamer's mouse, and it should operate the game's real windows at a human pace.

**Built.**

- A source build of the pinned OpenRCT2 with a UI patch (`0001-neuro-motor.patch`): a virtual cursor drawn at the display's frame rate, click ripples and sounds, and a `neuroMotor` scripting API to open and inspect windows, find widgets and list rows, project world positions to the screen and capture the pointer.
- The `motor/` folder: cursor kinematics, a serialised `MotorEngine`, a `Choreographer` for gestures and `MotorStage`, which implements the same `Stage` interface as the plain camera stage.
- Rides, stalls, saved designs and paths built through New Ride, the placement tools and the Footpaths window.
- Management through the ride, staff, finance, research and marketing windows.
- A registry of every keyed window control, rendered to the [window audit](window-audit.md).
- A live cursor-speed setting, with 0 meaning instant, and an idle presence while the AI thinks.

**Where it differed from the plan.**

- The plan had the cursor hover while the action ran behind it. The build instead captures the pointer and really clicks, and reads the game's action log to confirm what each click did. A step the windows cannot complete falls back to the planned action.
- Hut positions had to follow the entrance tool's rules, which are stricter than the bare action's: long thin rides take no hut at their ends.
- An explicit `OPENRCT2_BIN` wins over the patched build, the reverse of the plan, so pointing at another binary keeps working.
- A first long session left the staff list open after a patrol rebalance. Any management action run outside a scene is now a scene of its own, so the stage is always tidied.

## Phase 2: the coaster builder

**Goal.** Coasters designed piece by piece, checked with the game's own physics instead of formulas rewritten in TypeScript.

**Built.**

- A second patch (`0002-neuro-coaster-sim.patch`) that runs the game's vehicle and ratings code on a scratch copy of the game state and leaves the live park untouched. It also exports a finished ride as `.td6`. It lives in the engine library, so it works headless.
- A catalog of macro elements that each begin and end level, so any two chain.
- A 3D track-piece search for a route back to the station, used both to close circuits and to refuse elements that would strand the track.
- Diagnostics in plain language with fixes that rewrite the piece list.
- `COASTER_BUILDER` mode: add, undo, tune, fix, finish and scrap, with a simulated preview on every offered element.

**Decision that lasted.** An element is only offered if a route home still exists from its end.

## Phase 3: tactics, landscaping and shared parks

**Goal.** Landscaping, transport rides, the expert coaster tactics, colour themes and a second player in the same park.

**Built.**

- `furnish_area`, `decorate_area` and `terraform_zone` on pure planners, with budgets checked by a dry run of the whole job.
- Two-station transport routes: closed loops for Monorail and Miniature Railway, point-to-point for Chairlift, and a prompt when a distant quiet zone could use one.
- Spatial attractors (loops to thread, busy paths, water, neighbouring track) and short verified approaches to them.
- Synchronised parallel stations, mirrored and offset twins, and predicted near misses.
- Colour themes on builds and finished coasters.
- Edit attribution per agent or player, ride ownership, soft site reservations and the two-agent console.

**Not delivered.**

- Two rides are never stepped together in one simulation. Each is simulated alone and the piece entry times are compared.
- Dueling between different ride types has not been tested live.
- Play between separate OpenRCT2 network clients with human players has not been verified. The tests use two IPC clients on one server.

## Since then

Interactive drafting of non-coaster rides, launch towers and the Heartline Twister, tunnels, stations over water, handyman and mechanic patrols, litter clean-up, ride service, path closures and repairs, land purchase, scenario rules and objective reports, attendance and retention reports, and portable builds. The playtest records are the [Crazy Castle](crazy-castle-retrospective.md) and [Lucky Lake](lucky-lake-retrospective.md) retrospectives.
