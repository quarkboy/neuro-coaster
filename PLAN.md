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
  External Orchestrator (TypeScript or Rust)
    ├── Neuro SDK Client (modes, action schemas, state compression, forces)
    ├── Spatial & Pathing Solver (site scanner, A* paths, furnishings, scenery)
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
   - Adds clean `.td6` track design load/save hooks and `openrct2-cli` headless test hooks if not exposed to plugins.
3. **External Orchestrator (TypeScript or Rust)**
   - Compresses 1,000+ guests and hundreds of tiles into concise, actionable text state for the LLM.
   - Runs spatial search, A\* pathing/track-closing, mock-director benchmarks, Neuro SDK transport, and the streamer web console (plus an optional transparent overlay endpoint).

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
- **Theme Landscaping (`decorate_area`):** Restricts `style` to scenery groups actually loaded/unlocked in the current scenario (`forest`, `gardens`, `spooky`, `pirate`, `medieval`, `sci_fi`, `fountains`, etc.). Scatters coherent props/trees hugging coaster track and stations to maximize RCT2's scenery Excitement bonus while avoiding blocking future path junctions, then reports total cost and resulting Excitement bump.
- **Terrain & Water (`terraform_zone` + implicit edits):**
  - *Implicit (~90% of use):* Site proposals and coaster tunnels automatically bundle pad leveling, tree clearing, and tunnel excavation costs into the candidate option (`queryAction`-verified).
  - *Explicit:* Macro landscaping operations (`flatten_for_building`, `clear_trees`, `dig_lake`, `fill_water`, `raise_hill`, `paint_ground`) operate on named zones and report unlocked buildable sites or cost.

### 3.4 Advanced RCT2 Tactics
All three classic expert RCT2 tactics integrate cleanly without complicating the core schemas:

1. **Transport Rides for Guest Distribution:**
   - `start_build(category="transport_ride")` (or proactive prompts when guest thoughts report `"My feet hurt"` or under-visited back zones) proposes 2–4 multi-station routes (Miniature Railway, Monorail, Chairlift) in `PLACEMENT_MODE`.
   - Uses the same 3D track-piece A\* router with elevated clearances over paths/rides and defaults ticket prices low/free to encourage guest redistribution.
2. **Synchronized Launches & Dueling Coasters:**
   - `start_build(category="custom_coaster", sync_with_ride_id=...)` locks the new station alongside an existing coaster (when a parallel lane is open) and sets `Synchronise with adjacent stations`.
   - Supports **mirrored/offset twin coasters** (verified with `queryAction`) and **true asymmetric dueling**: the C++ scratch simulator ticks *both* trains simultaneously from `t = 0`, highlighting synchronized near-miss crossings in `add_element` (e.g., *"★ Banked swoop over 'Neuro's Revenge' — trains pass within 2 tiles at t=14.2s"*).
3. **Interlocking Loops, Headchoppers & Water Skims:**
   - During `COASTER_BUILDER`, the solver tracks high-value nearby **spatial attractors** — the geometric "eye" `(x, y, z, axis)` of existing vertical loops, busy midways (headchoppers), lake surfaces (water skims), and neighboring tracks.
   - Whenever the track head has a valid 3–6 piece approach into an attractor (`queryAction` + C++ sim verified for clearance and speed), it surfaces as a starred option in `add_element` (e.g., *"★ Thread through 'Mega Screamer's loop (+0.6 est. Excitement)"*, *"★ Build an interlocking vertical loop (+0.8 est. Excitement)"*, or a self-interlocking loop macro).

---

## 4. Neuro SDK Modes & Action Schemas

Following Neuro SDK best practices:
- Only **3 registered modes** (`PARK_DIRECTOR`, `PLACEMENT_MODE`, `COASTER_BUILDER`) — `actions/register` / `actions/unregister` run **only** on mode transitions.
- Dynamic lists (unlocked rides, candidate sites, coaster elements, fixes) live in numbered prompt state rather than churning schema `enum`s.
- Stale choices are rejected via `menu_id` / `step_id` guards.
- Destructive actions (`demolish_ride`, `scrap_coaster`) are separated from routine edits (`update_ride`), and schemas remain flat and unambiguous.

### Mode 1: `PARK_DIRECTOR` (Main Management Mode)

| Action | Schema Parameters | Purpose |
|---|---|---|
| `inspect_park` | `topic: enum["finances", "guests", "rides", "staff", "research", "scenario"]` | Pulls a detailed numbered breakdown on demand (keeps idle context lean). |
| `start_build` | `category: enum["gentle_ride", "thrill_ride", "shop_stall", "transport_ride", "prebuilt_coaster", "custom_coaster", "path_expansion", "facilities"]`, `item?: string`, `sync_with_ride_id?: int` | Lists unlocked items (if `item` omitted) or scans valid sites and transitions to `PLACEMENT_MODE` (or `COASTER_BUILDER`). |
| `update_ride` | `ride_id: int`, `status?: enum["open", "close", "test"]`, `price?: number`, `name?: string` | Open/close/test, reprice, or rename an existing ride or stall. |
| `demolish_ride` | `ride_id: int` | Tears down a ride/stall (isolated from `update_ride` for safety). |
| `manage_staff` | `action: enum["hire_handyman", "hire_mechanic", "hire_security", "hire_entertainer", "fire"]`, `zone_id?: int`, `staff_id?: int` | Hires staff into an auto-assigned patrol zone or fires by ID. |
| `manage_finances` | `loan_delta?: int`, `park_entry_fee?: number`, `research_focus?: enum["coasters", "thrill", "gentle", "shops", "scenery"]`, `ad_campaign?: enum["free_entry", "half_price", "ride_voucher", "food_voucher"]` | Macro economy, R&D funding, and marketing campaigns. |
| `furnish_area` | `target_type: enum["ride", "zone", "whole_park"]`, `target_id?: int`, `item: enum["benches", "bins", "benches_and_bins", "lamps", "queue_tvs", "repair_vandalism"]`, `budget_cap?: int` | Places/repairs path furnishings around a ride, zone, or entire park. |
| `decorate_area` | `target_type: enum["ride", "zone", "entrance"]`, `target_id?: int`, `style: enum[...unlocked_themes...]`, `density: enum["light", "medium", "lush"]`, `budget_cap?: int` | Scatters scenario-unlocked themed scenery to boost Excitement and aesthetics. |
| `terraform_zone` | `zone_id: int`, `operation: enum["flatten_for_building", "clear_trees", "dig_lake", "fill_water", "raise_hill", "paint_ground"]`, `ground_style?: enum["grass", "sand", "rock", "dirt", "ice", "checkerboard"]`, `budget_cap?: int` | Macro terrain, water, and ground-texture operations. |
| `focus_camera` | `target_type: enum["ride", "zone", "guest", "entrance"]`, `target_id?: int` | Pans `ui.mainViewport` for the stream and returns a local snapshot. |
| `guest_action` *(optional)* | `guest_id: int`, `action: enum["rename", "move_to_zone", "drop_in_water"]`, `name?: string` | Streamer-toggleable chaos hook (naming VIPs after chat/Vedal, moving/dropping complainers). |

### Mode 2: `PLACEMENT_MODE` (Sites, Prebuilts, Stalls, Transport & Paths)

| Action | Schema Parameters | Purpose |
|---|---|---|
| `choose_site` | `menu_id: int`, `choice: int`, `name?: string`, `price?: number`, `color_theme?: enum["classic", "neon", "pastel", "goth", "wood", "random"]` | Commits the chosen site, builds ride/station + auto-connected queue/exit paths, and returns to `PARK_DIRECTOR`. |
| `preview_site` | `menu_id: int`, `choice: int` | Pans the camera directly over candidate `#choice` so Neuro and chat can inspect it first. |
| `cancel_build` | `{}` | Aborts placement and returns to `PARK_DIRECTOR`. |

### Mode 3: `COASTER_BUILDER` (Live Custom Coaster Drafting & Tuning)

| Action | Schema Parameters | Purpose |
|---|---|---|
| `add_element` | `step_id: int`, `choice: int` | Appends one pre-simulated macro element (or starred attractor/duel/interlock move) to the track. |
| `undo_elements` | `count: int` *(1..5)* | Removes recent elements to backtrack and try another branch. |
| `tune_coaster` | `lift_speed_mph?: int`, `launch_speed_mph?: int`, `trains?: int`, `cars_per_train?: int`, `mode?: enum["continuous_circuit", "powered_launch", "reverse_incline"]` | Updates train/launch config and immediately re-runs the C++ virtual sim. |
| `apply_fix` | `step_id: int`, `fix_id: int` | Applies a simulator-diagnosed repair (e.g., bank turn, add trim brakes, lower crest). |
| `finish_coaster` | `name: string`, `price?: number`, `color_theme?: enum[...]` , `open_immediately: bool` | Runs final full-lap E/I/N simulation, connects entrance/exit paths, optionally saves `.td6`, and returns to `PARK_DIRECTOR`. *(Unfinished launch allowed only if chaos toggle is enabled.)* |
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
- **Multiplayer (Co-op & Neuro vs. Evil):** Because all edits execute via OpenRCT2 `GameAction`, a human player or a second Neuro instance (e.g., Evil Neuro) can build in the same park simultaneously — competing on ride profits/guest counts or building dueling coasters side-by-side.
- **Headless Test Bench (`openrct2-cli`):** Automated mock-director runs against classic scenarios (e.g., *Forest Frontiers*, *Dynamite Dunes*) to measure win rate, coaster E/I/N quality, pathfinding health, and regression parity on every change.

---

## 6. Phased Roadmap

### Phase 1 — MVP (Plugin + External Bridge + Classic Park Loop)
- OpenRCT2 plugin IPC bridge + external orchestrator + Neuro SDK WebSocket client.
- `PARK_DIRECTOR` & `PLACEMENT_MODE` for flat rides, shops/stalls, facilities, staff, economy, and `.td6` prebuilt coasters.
- Spatial site scanner (`queryAction`) + terrain-aware A\* auto-pathing with queue/exit hygiene.
- In-window viewer HUD inside OpenRCT2's native SDL2 window, auto-director camera, streamer web console, and headless mock-director benchmark on *Forest Frontiers*.

### Phase 1.5 — Human Motor & Visual Presence Engine ([phase-1.5-plan.md](docs/phase-1.5-plan.md))
- Surgical `v0.5.7` OpenRCT2 UI patch (`src/openrct2-ui/scripting/NeuroMotor.*`) rendering Neuro's own 60fps virtual RCT2 cursor overlay (`UiContext::Draw`) without hijacking the OS mouse.
- Hybrid choreography: virtual cursor glides along Fitts's-Law Bezier paths to real native Ride, Staff, Finances, Research, New Ride, and Footpaths windows/widgets with click ripple + audio (`SoundId::click1`), backed by verified `GameAction`s.
- Human-paced piece-by-piece building, smooth camera drags/zooms/rotations, idle presence while thinking, and live-adjustable `motorSpeed` (default `1.0` in GUI, instant `0` in `bench`/headless).

### Phase 2 — Custom Coaster Engine (Surgical C++ Patch + Live Drafting)
- Minimal C++ patch exposing headless scratch `Vehicle::UpdateTrackMotion` + `RideRatings` pre-simulation across partial and full tracks.
- 3D track-piece A\* return-to-station solver guaranteeing closable circuits.
- `COASTER_BUILDER` mode (`add_element`, `undo_elements`, `tune_coaster`, `apply_fix`, `finish_coaster`) with real-time speed/G-force/stall diagnostics and `.td6` export.

### Phase 3 — Advanced Tactics, Polish & Multiplayer
- Multi-station transport ride routing (Miniature Railway, Monorail, Chairlift).
- Synchronized launches, mirrored twins, and simultaneous two-train C++ dueling near-miss detection.
- Geometric spatial attractors for interlocking loops, thread-the-loop maneuvers, headchoppers, and lake skims.
- `furnish_area`, `decorate_area` (scenario-aware scenery themes), and `terraform_zone`.
- Native multiplayer co-op and twin-Neuro ("Neuro vs. Evil") mode with dedicated stream split/camera controls.

---

## 7. Open Technical Questions to Investigate Next

1. **C++ Isolation Boundary:** How cleanly can OpenRCT2's `Vehicle::UpdateTrackMotion` and `RideRatings::Calculate` run against a scratch `Ride` / track-list struct without touching global park/entity state or triggering UI/sound side effects?
2. **Plugin vs. C++ Patch Split:** Which operations work reliably inside OpenRCT2's JS/TS plugin API (`GameAction`, `map`, `network`, `ui.mainViewport`) versus what strictly belongs in the C++ patch (`.td6` placement/export, scratch coaster physics, CLI headless runner hooks)?
3. **IPC Protocol:** Define a crisp, versioned local TCP/JSON-RPC (or length-prefixed) protocol between OpenRCT2 and the external orchestrator that survives headless `openrct2-cli` runs as well as GUI builds.
4. **Orchestrator Language:** Decide between **TypeScript (Node 22+)** (fast iteration, shares SDK/OBS web patterns with `neuro-es` and `neuro-strudel`) vs. **Rust** (high-speed 3D track A\* search, single-binary release packaging like `evil-boom`).
