# Neuro-Coaster — Architecture & Design Plan

An OpenRCT2 integration built for [Neuro-sama](https://www.twitch.tv/vedal987) (and any AI speaking the [Neuro SDK](https://github.com/VedalAI/neuro-sdk)), letting an AI run, design, and terrorize a *RollerCoaster Tycoon 2* park live on stream.

---

## 1. Overview & Design Philosophy

Following the engineering patterns established across `evil-boom`, `mario-3`, `neuro-es`, `neuro-scumm`, and `neuro-strudel`:

- **Engine-deep integration, zero screen-scraping:** Run inside the real **OpenRCT2** engine with full access to park state, guest thoughts, tile grids, `GameAction` validation, and native coaster physics. Original RCT2 game assets remain user-supplied.
- **Clear division of labor (Solver vs. AI):**
  - **The spatial & physics solver** owns 3D geometry, tile clearance, terrain-aware pathfinding, queue hygiene, cumulative coaster energy/momentum simulation, and return-to-station guarantees. Neuro never clicks raw `(x, y, z)` coordinates or fights `"Object in the way"`.
  - **Neuro** owns executive, creative, and comedic choices: what to build, where (from pre-verified site menus), ride names, colors, ticket pricing, economy/staffing, coaster element drafting, and streamer-configured chaos.
- **Built for streaming & deterministic testing:** Renders directly in OpenRCT2's native cross-platform **SDL2** window (software or OpenGL renderer) with an in-window viewer HUD (matching `evil-boom`'s single-window capture approach), an auto-director camera, a separate web console for the streamer, and a headless `openrct2-cli` mock-director test bench for scenario benchmarks.

---

## 2. High-Level Architecture

```
  Streamer Web Console (+ Optional OBS Overlay)
                 ▲
                 │ WebSocket / HTTP (setup, chaos toggles, overrides, telemetry)
                 ▼
  External Orchestrator (TypeScript, Node 22+)
    ├── Session (composition root: wires everything below; settings store)
    ├── Neuro SDK Client + Park Director (modes, action handlers, forces, state compression)
    ├── World Model (map cache kept current from plugin dirty events)
    ├── Spatial & Pathing Solver (pure planners: sites, A* paths -> BuildPlans)
    ├── Build Executor + Stage (runs BuildPlans; camera, highlight, pacing)
    ├── Coaster Strategist (macro elements, anchors, diagnostic fixes)
    └── Mock Director (headless scenario benchmark runner)
                 ▲
                 │ Local TCP / IPC
                 ▼
  OpenRCT2 Host (Native SDL2 Window + Plugin + Surgical C++ Patch)
    ├── Window & HUD: single native SDL2 window (OBS-ready) + in-window HUD panel
    ├── Plugin Layer: GameAction (queryAction / executeAction), viewport, park readouts
    └── C++ Patch: headless virtual-train & RideRatings scratch sim, .td6 helpers, CLI hooks
```

### Component Breakdown

1. **OpenRCT2 Plugin / IPC Bridge**
   - Uses OpenRCT2's native JS/TS plugin runtime (`network`, `park`, `map`, `ui.mainViewport`) and `context.queryAction` / `context.executeAction`.
   - `queryAction` provides speculative cost, ownership, and clearance checks without mutating the park.
   - Routing all mutations through `GameAction` guarantees **native multiplayer compatibility** (human co-op or twin-Neuro vs. Evil in the same park).
2. **Surgical C++ Patch (kept minimal for easy upstream rebasing)**
   - Exposes a fast headless scratch simulator for `Vehicle::UpdateTrackMotion` + `RideObjectEntry` train specs (length, mass, friction) + `RideRatings` accumulators so partial and complete coasters can be simulated in milliseconds without visual ghost-train flicker.
   - Exports a finished ride as a `.td6` track design. Loading and placing `.td6` files needs no patch: they are parsed in the orchestrator and placed piece by piece.
   - A second patch to the UI gives the director a virtual cursor that operates the game's own windows.
3. **External Orchestrator (TypeScript, Node 22+)**
   - Compresses 1,000+ guests and hundreds of tiles into concise, actionable text state for the LLM.
   - Runs spatial search, A\* pathing/track-closing, mock-director benchmarks, Neuro SDK transport, and the streamer web console (plus an optional transparent overlay endpoint).

### Orchestrator Structure (as built)

The seams below are what later phases extend; each has one owner.

| Seam | Where | What it owns |
|---|---|---|
| **Session** | `session/session.ts`, `settings.ts` | `createSession()` is the only place components are constructed and wired; the CLI, benchmark and live tests all start from it. `SettingsStore` holds operator settings (chaos, auto-camera, HUD, auto-pause, speed); components subscribe rather than keep copies. |
| **IPC surface** | `protocol/src/ipc.ts` | `IpcMethodMap` / `IpcEventMap` type both the plugin's handler table and the client. Every request completes promptly; long-running work is paced by the orchestrator or reported by event ([protocol.md](docs/protocol.md)). |
| **World model** | `world/world-model.ts`, `world/tile-grid.ts` | The map cache. The plugin reports dirty tiles for every executed `GameAction` regardless of who issued it; the model re-reads only those, and can say whether an area changed since a given revision. Tiles carry per-element Z spans for 3D searches. |
| **Planners** | `solver/` | Pure functions from a `TileGrid` to a `BuildPlan`: an ordered list of tagged steps (`track`, `entrance`, `exit`, `path`, `queue`, `configure`, `open`), each with its tile and its `GameAction`. No OpenRCT2 runtime needed. `track-walker.ts` is the one implementation of walking track pieces. |
| **Build executor** | `director/build-executor.ts` | Runs a `BuildPlan`: creates the ride, dry-runs placements with `queryAction`, executes, and rolls back on failure. Never picks a different site. |
| **Stage** | `stage/` | Camera, tile highlight, and build-step pacing: everything the viewer sees that is not game state. `HeadlessStage` (instant), `ViewportStage` (Phase 1 GUI); the Phase 1.5 motor is another implementation. |
| **Engine** | `director/engine.ts`, `director/live-engine.ts`, `director/live/` | `DirectorEngine` is everything the director can ask of the game; the live implementation composes the world model, planners, executor and stage. |
| **Director** | `director/park-director.ts`, `director/action-handlers.ts` | Mode state, the action queue, park events, and reporting. Each Neuro action is one entry in a handler table (schema, valid modes, `prepare`), validated against its registered JSON schema. |

**Concurrent edits (second AI player, human co-op).** A placement menu stores the plan for each proposed site together with the world-model revision it was planned against. On `choose_site` the engine checks whether anything changed inside the plan's footprint since then and, if so, replans **at the same site**; the executor's dry-run catches whatever the cache missed, and that triggers one more same-site replan against a fresh read. If the site can no longer take the build, the action fails with a reason. It is never silently built somewhere else, and a failed build removes everything it placed. For a transport route the two stations stay put and the track between them is routed again; for a custom coaster the station stays put and its paths are routed again.

---

## 3. Spatial, Pathing & Coaster Building Systems

### 3.1 Site Proposals & Terrain-Aware A\* Auto-Pathing
- **Semantic Site Selection:** When Neuro triggers a build, the spatial scanner sweeps ownable tiles near existing paths using `queryAction`, scores valid footprints (foot traffic, flatness, duplicate spacing, terraforming cost), and presents **3–5 pre-verified site options** in `PLACEMENT_MODE`.
- **Auto-Pathing & Hygiene:** Upon selection, the solver places the ride, picks clean entrance/exit orientations, and routes queue + exit paths using a terrain-aware A\* solver (handling slopes, stairs, and bridges automatically) while enforcing RCT2 pathfinding hygiene:
  - Single-wide paths only (avoiding wide plazas that confuse guest AI).
  - No dead-end traps or orphan loops.
  - Automatic placement of queue/exit connectors and optional bins/benches at exits.
- **Macro Path Expansion:** Expanding the park network uses the same flow (`start_build(category="path_expansion")`), proposing 3–5 concrete path extensions (e.g., *"Loop path east around the lake"*, *"Connect Carousel exit to Main Midway"*).

### 3.2 Custom Coaster Builder with Background C++ Pre-Simulation
Instead of guessing coaster feasibility with naive formulas or limiting Neuro to static prebuilts, the builder pairs **macro element drafting** with **full-layout background physics simulation**:

- **Live Virtual-Train Pre-Simulation:** Every time an element is proposed or edited, the C++ scratch simulator steps a real multi-car train (`Vehicle::UpdateTrackMotion`) from the station across the *entire* partial track built so far using the ride's actual `RideObjectEntry` friction, mass, and train configuration.
- **Cumulative Energy & Momentum Budget:** Because energy bleed is tracked end-to-end across every preceding hill, helix, and turn, the state report always reflects exact conditions at the track head (e.g., *"Track head: 35ft above station, arrives at 41 mph — enough momentum for a ~45ft crest or vertical loop; 18 tiles from station"*).
- **Return-to-Station Reachability Invariant:** Before offering any candidate next element in `add_element`, a fast 3D track-piece A\* search verifies that at least one valid, unobstructed path back to the station *still exists* from the element's exit state (so Neuro can never paint a coaster into an unclosable dead end).
- **Plain-English Diagnostics & Auto-Suggested Fixes (`apply_fix`):**
  - **Stalls:** *"Train loses momentum halfway up hill #2 (0 mph) — lower by 15ft, drop earlier helix, or add a mid-course lift."*
  - **Lateral G / Intensity Spikes:** *"Train enters flat left turn #4 at 52 mph -> 4.3G lateral (Extreme intensity!) — bank the turn, widen radius, or add trim brakes before it."*
  - **Station Crash:** *"Train hits station at 49 mph — add a 3-tile brake run before closing the circuit."*
- **Instant Virtual Test Lap:** Once the circuit closes, a headless test lap runs OpenRCT2's real `RideRatings` logic immediately, reporting true **Excitement / Intensity / Nausea** (plus which sections triggered penalties) so Neuro can iterate via `apply_fix` / `undo_elements` / `tune_coaster` — or choose to open anyway if chaos toggles allow it.

### 3.3 Path Furnishings, Scenery & Terraforming
Neuro never clicks tile-by-tile for benches, trees, or dirt; instead, actions express ride/zone-level intent:

- **Park Upkeep (`furnish_area`):** Bulk-places benches (spaced every 2–3 path tiles), trash bins (concentrated near food stalls & ride exits), lamps, and queue TVs across a ride, zone, or whole park, or repairs vandalized items. Leaving auto-furnish off by default makes guest complaints (*"This path is disgusting"*, vandalized benches) meaningful reactive triggers.
- **Theme Landscaping (`decorate_area`):** Restricts `style` to scenery groups actually loaded/unlocked in the current scenario (`forest`, `gardens`, `spooky`, `pirate`, `medieval`, `sci_fi`, `fountains`, etc.). Arranges coherent props and trees in clusters, around a centerpiece or along paths and coaster track to maximize RCT2's scenery Excitement bonus while avoiding blocking future path junctions, then reports total cost and resulting Excitement bump.
- **Terrain & Water (`terraform_zone` + implicit edits):**
  - *Implicit (~90% of use):* Site proposals and coaster tunnels automatically bundle pad leveling, tree clearing, and tunnel excavation costs into the candidate option (`queryAction`-verified).
  - *Explicit:* Macro landscaping operations (`flatten_for_building`, `clear_trees`, `dig_lake`, `fill_water`, `raise_hill`, `paint_ground`) operate on named zones and report unlocked buildable sites or cost.

### 3.4 Advanced RCT2 Tactics
All three classic expert RCT2 tactics integrate cleanly without complicating the core schemas. This section is the design; items marked *(planned)* are not implemented yet, and [docs/phase-3-plan.md](docs/phase-3-plan.md) records what Milestone 3.2 actually built.

1. **Transport Rides for Guest Distribution:**
   - `start_build(category="transport_ride")` (and the proactive `transport_opportunity` prompt when guests are tired or a far low-traffic zone exists) proposes 2–4 two-station routes in `PLACEMENT_MODE` (Monorail, Miniature Railway closed loops, and Chairlift point-to-point routes verified live).
   - Uses the same 3D track-piece A\* router with elevated clearances over paths/rides and defaults ticket prices low/free to encourage guest redistribution.
2. **Synchronized Launches & Dueling Coasters:**
   - `start_build(category="custom_coaster", sync_with_ride_id=...)` locks the new station alongside an existing coaster (when a parallel lane is open) and sets `Synchronise with adjacent stations`.
   - Offers **mirrored/offset twin circuits** (`mirrored_twin` / `offset_twin`, `queryAction`/C++ sim verified) and **asymmetric dueling** using per-piece C++ simulation tick timestamps (`entryTick / 40`; each ride is still simulated separately in its scratch state rather than sharing one simultaneous tick loop), highlighting synchronized near-miss crossings in `add_element` (e.g., *"★ Dueling near-miss w/ 'Neuro's Revenge' (~2t at t=14.2s)"*).
3. **Interlocking Loops, Headchoppers & Water Skims:**
   - During `COASTER_BUILDER`, the solver tracks high-value nearby **spatial attractors** — the geometric "eye" `(x, y, z, axis)` of existing and own vertical loops, busy midways (headchoppers), lake surfaces (water skims), and neighboring tracks.
   - Alongside starring matching macros, `planAttractorApproaches` searches verified 2–6 piece approaches (clearing the map, passing `canCloseCircuit`, and passing C++ pre-simulation, including self/interlocking vertical loops) and surfaces them with Excitement estimates (e.g., *"★ Thread vertical loop (+0.6 est. Excitement)"*, *"★ Build interlocking vertical loop (+0.8 est. Excitement)"*).

---

## 4. Neuro SDK Modes & Action Schemas

Following Neuro SDK best practices:
- **Stable action registration:** every action is registered once at startup and stays registered (the only change is the operator toggling the optional chaos action). The 3 modes (`PARK_DIRECTOR`, `PLACEMENT_MODE`, `COASTER_BUILDER`) are enforced by the director, which rejects out-of-mode calls with a message saying what to do instead, and steered with `actions/force`. Re-registering per mode was tried and dropped: it churns Neuro's action list on every menu.
- **Answer first, then act:** an action is validated against its schema and answered with `action/result` immediately; its effect runs afterwards on a single queue and is reported as context. While a build is in progress further actions are refused rather than queued.
- Dynamic lists (unlocked rides, candidate sites, coaster elements, fixes) live in numbered prompt state rather than churning schema `enum`s.
- Stale choices are rejected via `menu_id` / `step_id` guards.
- Destructive actions (`demolish_ride`, `scrap_coaster`) are separated from routine edits (`update_ride`), and schemas remain flat and unambiguous.

The tables below are the full design. Parameter names match the implemented schemas (`director/schemas.ts`); money is always in dollars with a `_dollars` suffix. Items marked *(planned)* are not implemented yet.

### Mode 1: `PARK_DIRECTOR` (Main Management Mode)

| Action | Schema Parameters | Purpose |
|---|---|---|
| `inspect_park` | `topic: enum["finances", "guests", "rides", "staff", "research", "scenario", "zones", "scenery"]`, `page?: int`, `style?: string`, `search?: string` | Pulls a detailed numbered breakdown on demand (keeps idle context lean). |
| `start_build` | `category: enum["gentle_ride", "thrill_ride", "shop_stall", "facilities", "prebuilt_coaster", "custom_coaster", "transport_ride", "path_expansion"]`, `item_number?: int`, `sync_with_ride_id?: int` | Lists unlocked items as a numbered catalog (if `item_number` omitted) or scans valid sites for that item and transitions to `PLACEMENT_MODE` (or `COASTER_BUILDER`). |
| `update_ride` | `ride_id: int`, `status?: enum["open", "close", "test"]`, `price_dollars?: number`, `name?: string` | Open/close/test, reprice, or rename an existing ride or stall. |
| `demolish_ride` | `ride_id: int` | Tears down a ride/stall (isolated from `update_ride` for safety). |
| `manage_staff` | `action: enum["hire_handyman", "hire_mechanic", "hire_security", "hire_entertainer", "fire", "assign_patrol", "expand_patrol", "clear_patrol", "auto_patrol", "preview_patrol", "rebalance_cleaners", "clean_litter", "hire_cleanup"]`, `staff_id?: int`, `zone_id?: int` | Hires staff (patrol zones are assigned automatically or pinned to `zone_id`) or fires by ID. Supports patrol previews, balancing and emergency pickup and drop cleanup. |
| `manage_finances` | `loan_delta_dollars?: number`, `park_entry_fee_dollars?: number`, `research_focus?: enum["coasters", "thrill", "gentle", "shops", "transport", "water", "scenery"]`, `ad_campaign?: enum["free_entry", "ride_voucher", "half_price", "food_voucher", "park_ads"]`, `ride_id?: int` | Macro economy, R&D funding, and marketing campaigns (`ride_id` required for `ride_voucher`). |
| `furnish_area` | `target_type: enum["ride", "zone", "whole_park"]`, `target_id?: int`, `item: enum["benches", "bins", "benches_and_bins", "lamps", "queue_tvs", "repair_vandalism"]`, `budget_cap_dollars?: number` | Places/repairs path furnishings around a ride, zone, or entire park. |
| `decorate_area` | `target_type: enum["ride", "zone", "entrance"]`, `target_id?: int`, `style: string` (enum of unlocked scenario themes when loaded), `mode?: enum["add", "restyle", "recolor", "remove"]`, `color_theme?: ColorTheme`, `layout?: enum["auto", "border", "clusters", "centerpiece", "grove", "flowerbed", "avenue", "garden", "plaza", "promenade", "statue_garden", "gateway"]`, `creativity?: enum["coordinated", "playful", "eccentric"]`, `object_id?: string`, `quantity?: int (1–32)`, `placement?: enum["auto", "ground", "under", "above", "water", "stacked"]`, `sign_text?: string (1–32 characters)`, `density: enum["light", "medium", "lush"]`, `budget_cap_dollars?: number` | Arranges themed small scenery, borders, large landmarks, decorative buildings, signs and passable banners. |
| `terraform_zone` | `zone_id: int`, `operation: enum["flatten_for_building", "clear_trees", "dig_lake", "fill_water", "raise_hill", "paint_ground"]`, `ground_style?: enum["grass", "sand", "rock", "dirt", "ice", "checkerboard"]`, `budget_cap_dollars?: number` | Macro terrain, water, and ground-texture operations. |
| `focus_camera` | `target_type: enum["ride", "zone", "guest", "entrance"]`, `target_id?: int` | Pans `ui.mainViewport` for the stream and returns a local snapshot. |
| `guest_action` *(optional)* | `guest_id: int`, `action: enum["rename", "drop_in_water", "move_to_zone"]`, `name?: string`, `zone_id?: int` | Streamer-toggleable chaos hook (naming VIPs after chat/Vedal, moving to zones, or dropping complainers). |

### Mode 2: `PLACEMENT_MODE` (Sites, Prebuilts, Stalls, Transport & Paths)

| Action | Schema Parameters | Purpose |
|---|---|---|
| `choose_site` | `menu_id: int`, `choice: int`, `name?: string`, `price_dollars?: number`, `color_theme?: enum["classic", "neon", "pastel", "goth", "wood", "random"]` | Commits the chosen site, builds ride/station + auto-connected queue/exit paths, and returns to `PARK_DIRECTOR`. |
| `preview_site` | `menu_id: int`, `choice: int` | Pans the camera directly over candidate `#choice` so Neuro and chat can inspect it first. |
| `cancel_build` | `{}` | Aborts placement and returns to `PARK_DIRECTOR`. |

A `resolve_event(event_id, choice)` action, valid in any mode, answers the event prompts described below.

### Mode 3: `COASTER_BUILDER` (Live Custom Coaster Drafting & Tuning)

| Action | Schema Parameters | Purpose |
|---|---|---|
| `add_element` | `step_id: int`, `choice: int` | Appends one pre-simulated macro element (or starred attractor/duel/interlock move) to the track. |
| `undo_elements` | `count: int` *(1..5)* | Removes recent elements to backtrack and try another branch. |
| `tune_coaster` | `lift_speed_mph?: int`, `launch_speed_mph?: int`, `trains?: int`, `cars_per_train?: int`, `mode?: enum["continuous_circuit", "powered_launch", "reverse_incline"]` | Updates train/launch config and immediately re-runs the C++ virtual sim. |
| `apply_fix` | `step_id: int`, `fix_id: int` | Applies a simulator-diagnosed repair (e.g., bank turn, add trim brakes, lower crest). |
| `finish_coaster` | `name: string`, `price_dollars?: number`, `color_theme?: enum[...]`, `open_immediately: bool`, `save_td6?: bool` | Runs final full-lap E/I/N simulation, connects entrance/exit paths, optionally saves `.td6`, and returns to `PARK_DIRECTOR`. *(Unfinished launch allowed only if chaos toggle is enabled.)* |
| `scrap_coaster` | `{}` | Demolishes the draft coaster and returns to `PARK_DIRECTOR`. |

### Event-Driven `actions/force` Triggers
High-drama events trigger timed `actions/force` prompts with sensible defaults without requiring a separate mode:
- **Weather:** Rain begins -> prompt to raise umbrella prices or open/close outdoor rides.
- **Emergencies:** Ride breakdown/crash or stuck train -> inspect, fix, or demolish/reopen.
- **Economy:** Park rating drops below threshold or loan nears cap.

---

## 5. Streaming, Multiplayer & Testing

- **Native SDL2 Window & In-Window Viewer HUD (`evil-boom` style):** OpenRCT2 renders directly in its native cross-platform SDL2 window (software or OpenGL), so OBS captures one window cleanly with zero browser video streaming. Neuro's live status, active menus, action feed, guest-thought ticker, and coaster telemetry (`COASTER_BUILDER` speed, G-forces, E/I/N) render inside the native window (via OpenRCT2's built-in `ui.openWindow` retro panel and/or a docked SDL2/OpenGL stream column), working identically on Linux, Windows, and macOS for both local viewing and single-window OBS capture.
- **Auto-Director Camera:** Automatically pans `ui.mainViewport` to active builds, coaster test runs, VIP guests, or breaking incidents when Neuro isn't explicitly overriding with `focus_camera`.
- **Streamer Web Console (+ Optional Overlay):** Browser-based operator console (mirroring `evil-boom console`) for setup, chaos toggles, sim pacing (auto-pause or slow during modal builds), inspecting what Neuro is told and does, and manual overrides — plus an optional transparent OBS browser-source overlay URL if richer CSS/canvas graphics are ever desired on top.
- **Multiplayer (Co-op & Neuro vs. Evil):** Because all edits execute via OpenRCT2 `GameAction`, a human player or a second Neuro instance (e.g., Evil Neuro via `--versus` / `--attach`) can build in the same park simultaneously — competing on ride profits/guest counts or building dueling coasters side-by-side. The plugin attributes every `map_dirty` rectangle and created ride to its acting agent or OpenRCT2 player (`register_agent` + `e.player`/`network.players`), soft-reserves tiles while an agent's placement menu, build, or coaster draft is open (`reserve_site` / `list_reservations` with automatic disconnect cleanup), and keeps `WorldModel.changedSince` + same-site replanning (`commit.ts`, reporting who edited a lost site via `actorsSince`) as the hard safety net. The streamer web console and overlay show per-agent rides/riders/profits, independent chaos/nudge/override controls, and camera spotlight switching (`Auto` or per-agent).
- **Headless Test Bench (`openrct2-cli`):** Automated mock-director runs against an RCT2 scenario (*Crazy Castle* today) with a scorecard of checks: attractions built, every ride connected, staff hired, park rating, no lost-guest trap, a transport loop, furnished paths, scenery, and no rejected actions. Measuring win rate and coaster E/I/N quality over multi-year runs is *(planned)*; at the game's top speed three years take about 21 minutes.

---

## 6. Phased Roadmap

### Phase 1 — MVP (Plugin + External Bridge + Classic Park Loop)
- OpenRCT2 plugin IPC bridge + external orchestrator + Neuro SDK WebSocket client.
- `PARK_DIRECTOR` & `PLACEMENT_MODE` for flat rides, shops/stalls, facilities, staff, economy, and `.td6` prebuilt coasters.
- Spatial site scanner (`queryAction`) + terrain-aware A\* auto-pathing with queue/exit hygiene.
- In-window viewer HUD inside OpenRCT2's native SDL2 window, auto-director camera, streamer web console, and headless mock-director benchmark on *Crazy Castle*.

### Phase 1.5 — Human Motor & Visual Presence Engine ([phase-1.5-plan.md](docs/phase-1.5-plan.md))
- Surgical `v0.5.7` OpenRCT2 UI patch (`src/openrct2-ui/scripting/NeuroMotor.*`) rendering Neuro's own 60fps virtual RCT2 cursor overlay (`UiContext::Draw`) without hijacking the OS mouse.
- Hybrid choreography: virtual cursor glides along Fitts's-Law Bezier paths to real native Ride, Staff, Finances, Research, New Ride, and Footpaths windows/widgets with click ripple + audio (`SoundId::click1`), backed by verified `GameAction`s.
- Human-paced piece-by-piece building, smooth camera drags/zooms/rotations, idle presence while thinking, and live-adjustable `motorSpeed` (default `1.0` in GUI, instant `0` in `bench`/headless).

### Phase 2 — Custom Coaster Engine (Surgical C++ Patch + Live Drafting)
- Minimal C++ patch exposing headless scratch `Vehicle::UpdateTrackMotion` + `RideRatings` pre-simulation across partial and full tracks.
- 3D track-piece A\* return-to-station solver guaranteeing closable circuits.
- `COASTER_BUILDER` mode (`add_element`, `undo_elements`, `tune_coaster`, `apply_fix`, `finish_coaster`) with real-time speed/G-force/stall diagnostics and `.td6` export.

### Phase 3 — Advanced Tactics, Polish & Multiplayer ([phase-3-plan.md](docs/phase-3-plan.md))
*Complete across Milestones 3.1–3.4 (see [phase-3-plan.md](docs/phase-3-plan.md) for the exact scope of 3.2's single-ride simulation timing vs. simultaneous two-ride stepping).*
- Multi-station transport ride routing (Miniature Railway, Monorail, Chairlift).
- Synchronized launches, mirrored twins, and tick-accurate (`entryTick / 40`) dueling near-miss detection.
- Geometric spatial attractors for interlocking loops, thread-the-loop maneuvers, headchoppers, and lake skims.
- `furnish_area`, `decorate_area` (scenario-aware scenery themes), and `terraform_zone`.
- Native multiplayer co-op and twin-Neuro ("Neuro vs. Evil") mode with edit attribution, soft site reservations, and dedicated stream console scoreboard & camera spotlight controls.

---

## 7. Technical Questions, Resolved

1. **C++ isolation boundary.** `Vehicle::UpdateTrackMotion` cannot run apart from the game state: it reads globals and file-scope variables. The patch therefore runs the game's own physics and `RideRatings` on a scratch `GameState_t` swapped in with `swapGameState`, leaving the live park untouched.
2. **Plugin vs. C++ patch split.** The plugin API covers everything except three things: scratch coaster simulation and `.td6` export (patch `0002`), and the on-screen cursor (patch `0001`). `.td6` placement needs no patch, because the designs are parsed in TypeScript and placed with ordinary `trackplace` actions.
3. **IPC protocol.** Versioned NDJSON over local TCP, typed end to end from one method/event map; see [docs/protocol.md](docs/protocol.md). Plugin sockets are string-only, so map data uses columnar JSON arrays plus dirty-rectangle updates, not a binary format.
4. **Orchestrator language.** TypeScript (Node 22+). The planners are pure functions over `TileGrid`, so one could be moved behind the same interface if a search ever proves too slow.
