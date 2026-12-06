# Neuro-Coaster — Phase 1.5 Plan: Human Motor & Visual Presence Engine

This document specifies **Phase 1.5**, inserted between Phase 1 (MVP) and Phase 2 (Custom Coaster Engine) in [PLAN.md](../PLAN.md). Its goal is to turn Neuro's instant, behind-the-scenes `GameAction` mutations into a natural, readable, human-paced *RollerCoaster Tycoon 2* viewing experience on stream.

---

## 1. UX Vision & Core Principles

In Phase 1, builds executed rapidly and management actions (`update_ride`, `manage_staff`, `manage_finances`) happened invisibly via `context.executeAction(...)`. Viewers only saw prices change or staff spawn without seeing Neuro open windows, move a cursor, switch tabs, or click buttons.

Phase 1.5 fixes this with five core design rules:

1. **Full-Spectrum Human Visuals:** Every visible action—panning/zooming/rotating the camera, opening build menus, hovering footprints, placing rides/entrances/exits/paths/track piece-by-piece, adjusting ride prices or statuses, hiring staff, unchecking *Mow Grass*, assigning patrol zones, taking/repaying loans, launching marketing, and changing research funding—has matching mouse movement, native window/tab navigation, click feedback, and click audio.
2. **Never Hijack the Streamer's Real Mouse:** Neuro gets her own **in-engine Virtual Cursor** rendered inside OpenRCT2's native SDL2 window, completely independent of the OS cursor, X11/Wayland focus, or WSLg window manager.
3. **Hybrid Choreography ("Real UI + Verified GameActions"):** The virtual cursor moves to real live screen coordinates of native OpenRCT2 windows and widgets, visually depresses buttons/tabs, and plays authentic UI click sounds, while park state changes execute through verified `GameAction`s at the click moment so builds never misclick, drift off-tile, or break multiplayer compatibility.
4. **Live-Adjustable Pacing (`motorSpeed`):** Defaults to `1.0` (relaxed human stream pace), exposed cleanly in config/CLI (`--motor-speed`, `MOTOR_SPEED`) and a live **Motor Speed** slider in the Streamer Web Console (`0.25x`–`3.0x`, plus `0` = Instant). `bench` and `headless` modes automatically run at `0` (zero wall-clock overhead).
5. **Neuro SDK Latency Preserved:** Keep the Phase 1 invariant—register actions once at startup, validate inputs immediately, and return `action/result` cleanly within `<500ms` (with serialized `MotorQueue` choreography running seamlessly alongside).

---

## 2. Architecture Overview

```text
  Orchestrator (packages/orchestrator/src/motor/)
    ├── MotorEngine       (serializes & cancels MotorSteps, scales timing by motorSpeed)
    ├── Choreographer     (turns park intents into cursor/camera/window playbooks)
    └── PresenceDirector  (gentle idle mouse drift & quick inspections during LLM think time)
                 ▲
                 │ TCP / NDJSON IPC (motor_move, motor_click, motor_pan, motor_open_window, ...)
                 ▼
  OpenRCT2 Plugin (packages/plugin/src/motor.ts)
    └── Headless-safe adapter calling `globalThis.neuroMotor` when present (no-op in stock/CLI)
                 ▲
                 │ QuickJS-NG native UI binding
                 ▼
  Surgical C++ Patch (src/openrct2-ui/scripting/NeuroMotor.{h,cpp})
    ├── UiContext::Draw() 60fps overlay (RCT2 CursorData bitmap + press/ripple + GfxSetDirtyBlocks)
    ├── 60fps Bezier cursor & smooth Viewport::viewPos interpolation (steady_clock)
    ├── Native window launcher & live Widget rect inspector (WindowManager / WindowBase)
    └── 3D-to-2D world-to-screen projection (Translate3DTo2DWithZ) + Audio::Play(click1/click2)
```

### Repository Additions

```text
neuro-coaster/
├── openrct2/
│   └── patches/
│       └── 0001-neuro-motor.patch          # Versioned surgical patch against v0.5.7
├── scripts/
│   └── build-openrct2.sh                   # Reproducible CMake+Ninja build into vendor/openrct2-build/
├── packages/
│   ├── protocol/src/actions.ts             # motor_* IPC method schemas & payload types
│   ├── plugin/src/motor.ts                 # QuickJS -> neuroMotor bridge (safe no-op if absent)
│   └── orchestrator/src/
│       ├── motor/
│       │   ├── trajectories.ts             # Fitts's-Law durations, Bezier arcs, speed scaling
│       │   ├── engine.ts                   # MotorQueue, cancellation, IPC batching
│       │   ├── motor-stage.ts              # Stage implementation backed by the motor (see §2.1)
│       │   ├── choreographer.ts            # Native window/build playbooks & tile framing
│       │   └── presence.ts                 # Idle human drift / casual peeking
│       └── console/                        # Live Motor Speed slider + current cursor/window status
└── docs/
    └── phase-1.5-plan.md                   # This document
```

### 2.1 How It Plugs into the Phase 1 Code

Phase 1 was refactored so the motor is an implementation of existing seams rather than a second mechanism beside them:

- **`Stage` is the integration point.** `stage/stage.ts` already owns the camera, the tile highlight, build-step pacing, and "is something scripted on screen" (`hold()` / `canAutoPan()`). `MotorStage` implements that interface: `focus()` becomes a smooth drag, `presentBuildStep()` walks the cursor to the step's tile and clicks, `setHighlight()` hovers footprints. `createSession()` picks `HeadlessStage`, `ViewportStage`, or `MotorStage`; nothing else changes.
- **Builds are already data.** Planners return a `BuildPlan` whose steps are tagged (`track`, `entrance`, `exit`, `path`, `queue`, `configure`, `open`) and carry their tile and Z. The build executor calls `stage.presentBuildStep(step)` before executing each one, so piece-by-piece choreography needs no changes in `solver/` or the executor.
- **Management actions** (`updateRide`, `manageStaff`, `manageFinances`, ...) go through `LiveDirectorEngine`, which holds the stage. The stage interface grows a `presentAction(intent)` hook for window playbooks; the `HeadlessStage` implementation stays a no-op.
- **`motor_*` IPC methods follow the protocol convention** ([protocol.md](protocol.md) §2): each request returns at once and the plugin reports completion with an event (`motor_done { id }`), so no request is held open for the length of an animation and cancelling is one more short request (`motor_cancel`). Adding them to `IpcMethodMap` / `IpcEventMap` forces the plugin handler and client method to exist.
- **`motorSpeed` is a `SettingsStore` field.** The CLI flag sets its initial value, the console slider updates it, and `MotorStage` reads it per step; `0` makes the stage `instant`, which the executor already uses to batch a whole build into one request.
- **`action/result` latency is already decoupled.** `ParkDirector` answers each action immediately and runs its effect afterwards on one queue, so choreography length never delays a result. `stop()` aborts a build in progress through an `AbortSignal` the stage honours, and the executor rolls back what was placed.

---

## 3. OpenRCT2 `v0.5.7` Surgical C++ Patch Details

Kept strictly inside `src/openrct2-ui/` so `libopenrct2` headless simulation remains untouched and cleanly diffed in `openrct2/patches/0001-neuro-motor.patch`. §3.1–3.3 are the design; **§3.4 is the API as built in Milestone 1.5.1** and is what the plugin adapter should be written against.

### 3.1 60fps Virtual Cursor & Ripple Renderer
- **Hook:** `UiContext::Draw(RenderTarget& rt)` in `src/openrct2-ui/UiContext.cpp` (executed after `de.PaintWindows()` and `Painter` overlays, covering both Software and OpenGL renderers).
- **Cursor Sprites:** Reuses OpenRCT2's built-in `OpenRCT2::Ui::getCursorData(CursorID)` (`src/openrct2-ui/CursorData.cpp`) for every tool cursor (`pathDown`, `houseDown`, `entranceDown`, `handOpen`, `handClosed`, `bulldozer`, `digDown`, `crossHair`, `picker`, `upDownArrow`), plus two embedded `constexpr CursorData` bitmaps for `arrow` and `handPoint` (since stock `kRawCursorData` leaves OS-provided `arrow`/`handPoint` as `nullptr`).
- **Press & Ripple Feedback:** On click, renders a brief sprite press offset (`+1px, +1px`), an expanding crisp pixel ring around the hotspot for ~180ms, and calls `GfxSetDirtyBlocks(...)` on both previous and current cursor bounding boxes so software rendering leaves zero cursor trails.

### 3.2 Native-Framerate Interpolation
- Rather than sending 60 IPC messages/sec over TCP, the orchestrator sends **keyframe segments** (`from -> to`, Bezier control offset, `durationMs`, `cursorId`, easing curve).
- `NeuroMotor` steps cursor motion and viewport camera drags at display refresh (`std::chrono::steady_clock`) inside `UiContext::Draw`, so curves remain silky-smooth even when in-game simulation is paused.

### 3.3 Native Window Launcher, Widget Resolver & Screen Projection
Registered as `globalThis.neuroMotor` in `src/openrct2-ui/scripting/UiExtensions.cpp`:

- **`openWindow(kind, opts)`:** Opens real native windows (`WindowClass`) without brittle icon-hunting if off-screen, or brings existing ones forward:
  - `"top_toolbar"` (locate existing `WindowClass::topToolbar`), `"ride"` (`RideId`), `"staff_list"` (plus tab), `"staff"` (`EntityId` -> `WindowClass::peep`), `"finances"` (plus tab), `"research"`, `"construct_ride"`, `"footpath"`, `"park"`.
- **`inspectWindow(windowClass, number)`:** Finds the active `WindowBase*`, reads `windowPos`, `width`/`height`, `page`, and resolves named target widgets (`windowPos + widget.{left, top, right, bottom}`) plus `isVisible`, `isDisabled`, `isPressed`.
- **Symbolic Widget Mapping (verified against `v0.5.7` sources):**
  - `TopToolbar.cpp`: `WIDX_ZOOM_OUT`, `WIDX_ZOOM_IN`, `WIDX_ROTATE_ANTI_CLOCKWISE`, `WIDX_ROTATE_CLOCKWISE`, `WIDX_PATH`, `WIDX_CONSTRUCT_RIDE`, `WIDX_RIDES`, `WIDX_PARK`, `WIDX_STAFF`, `WIDX_GUESTS`, `WIDX_FINANCES`, `WIDX_RESEARCH`.
  - `Ride.cpp`: `WIDX_CLOSE`, `WIDX_TAB_1..10`, `WIDX_OPEN`, `WIDX_RENAME`, `WIDX_LOCATE`, `WIDX_DEMOLISH`, `WIDX_CLOSE_LIGHT`, `WIDX_TEST_LIGHT`, `WIDX_OPEN_LIGHT`, and Income tab `WIDX_PRIMARY_PRICE_INCREASE`, `WIDX_PRIMARY_PRICE_DECREASE`, `WIDX_SECONDARY_PRICE_INCREASE`, `WIDX_SECONDARY_PRICE_DECREASE`.
  - `StaffList.cpp`: `WIDX_STAFF_LIST_CLOSE`, `WIDX_STAFF_LIST_HANDYMEN_TAB`..`ENTERTAINERS_TAB`, `WIDX_STAFF_LIST_HIRE_BUTTON`, `WIDX_STAFF_LIST_SHOW_PATROL_AREA_BUTTON`.
  - `Staff.cpp`: `WIDX_CLOSE`, `WIDX_TAB_1..3`, `WIDX_PATROL`, `WIDX_FIRE`, and Options tab `WIDX_CHECKBOX_1..4`.
  - `Finances.cpp` & `Research.cpp`: `WIDX_CLOSE`, `WIDX_TAB_1..6`, `WIDX_LOAN_INCREASE`, `WIDX_LOAN_DECREASE`, `WIDX_CAMPAIGN_1..6`, `WIDX_RESEARCH_FUNDING_DROPDOWN_BUTTON`.
- **`clickWidget(kind, number, widgetKey, opts)`:** Visually presses the widget (and optionally triggers safe UI navigation callbacks like tab switches, close `X`, patrol preview toggle, or zoom/rotate toolbar buttons) alongside `Audio::Play(SoundId::click1, ...)`.
- **`worldToScreen(x, y, z)`:** Projects tile/world `(x, y, z)` through `Translate3DTo2DWithZ(vp->rotation, ...)` and `ui.mainViewport` bounds/zoom into live window pixel coordinates so cursor clicks track isometric terrain elevation accurately even after camera pans/rotations.

### 3.4 `globalThis.neuroMotor` As Built (API version 1)

Present only in the patched GUI binary; `typeof neuroMotor === "undefined"` in stock builds and in `openrct2-cli`. All coordinates are screen pixels unless stated. Nothing here blocks: animations advance in `UiContext::Draw`, and the caller learns that one has finished by reading `state()`.

| Call | Behaviour |
|---|---|
| `version` | `1`. |
| `state()` | `{ visible, x, y, cursor, pressed, moving, moveId, panning, panId, widgetPressed, screenWidth, screenHeight }`. `moving` / `panning` turn false when the latest `moveTo` / `panTo` ends or is cancelled. |
| `setCursor({ visible?, x?, y?, cursor? })` | Sets any of these at once. Giving a position stops a running move. |
| `moveTo({ x, y, durationMs, controlX?, controlY?, easing?, cursor? })` | Quadratic Bezier from the current position; the control point is absolute and defaults to the midpoint (a straight line). Shows the cursor. Returns the move id. |
| `press({ sound? })`, `release()`, `click({ sound?, holdMs? })` | Press offset and ripple at the cursor, with `click1` unless `sound: false`. `click` releases by itself after `holdMs` (default 60). These never click anything in the game. |
| `panTo({ x, y, z, durationMs, easing? })` or `panTo({ left, top, ... })` | Glides the main viewport so the world position (world units, 32 per tile) is centred, or to a raw view position. Returns the pan id, or `null` without a main viewport. |
| `cancel()` | Stops the running move and pan where they are. |
| `openWindow(kind, { id?, tab? })` | Opens the window, or brings an open one forward without resetting its page. `tab` is a zero-based page and is switched the way a click on the tab would. Returns `{ kind, number, x, y, width, height, page }` or `null`. |
| `inspectWindow(kind, number?)` | The same fields plus `widgets`, keyed by name: `{ onPage, page?, index, left, top, right, bottom, isVisible, isDisabled, isPressed }`. Widget indices are reused between pages, so a widget of another page has `onPage: false` and no rectangle. `null` if the window is not open. |
| `clickWidget(kind, number, key, { activate?, sound?, holdMs? })` | Shows the widget pressed for `holdMs` (default 100) with `click1`. With `activate: true` it also runs the window's own mouse-down and mouse-up handlers, exactly as a real click would, **including any game action behind the button**; without it nothing but the look changes. Returns `false` if the window is closed or the widget is off-page, hidden or disabled. |
| `closeWindow(kind, number?)` | Closes it; `false` if it was not open. |
| `worldToScreen({ x, y, z })` | `{ x, y, visible }` for a world position in the main viewport. |

- **Cursor names:** `arrow`, `hand_point`, `hand_open`, `hand_closed`, `path_down`, `house_down`, `entrance_down`, `bulldozer`, `dig_down`, `water_down`, `cross_hair`, `picker`, `up_arrow`, `up_down_arrow`, `diagonal_arrows`, `tree_down`, `fountain_down`, `statue_down`, `bench_down`, `bin_down`, `lamppost_down`, `fence_down`, `flower_down`, `volcano_down`, `walk_down`, `paint_down`, `zzz`.
- **Easing names:** `minimum_jerk` (default), `linear`, `ease_out`, `ease_in_out`.
- **Window kinds:** `top_toolbar`, `ride` (`id` = ride id), `staff_list`, `staff` (`id` = entity id; guests are refused), `finances`, `research`, `construct_ride`, `footpath`, `park`. `number` is that same id for `ride` and `staff` and may be omitted for the others.
- **Widget keys** (each table lives next to the window's own widget enum, so a renamed or removed widget fails the build):
  - `top_toolbar`: `pause`, `zoom_out`, `zoom_in`, `rotate_anti_clockwise`, `rotate_clockwise`, `map`, `path`, `construct_ride`, `rides`, `park`, `staff`, `guests`, `finances`, `research`, `news`.
  - `ride`: `close`, `tab_1`…`tab_10`; main page `open`, `construction`, `rename`, `locate`, `demolish`, `close_light`, `simulate_light`, `test_light`, `open_light`; income page (8) `primary_price`, `primary_price_increase`, `primary_price_decrease`, `secondary_price`, `secondary_price_increase`, `secondary_price_decrease`.
  - `staff_list`: `close`, `tab_1`…`tab_4` (also `handymen_tab`, `mechanics_tab`, `security_tab`, `entertainers_tab`), `list`, `hire`, `show_patrol_area`, `map`.
  - `staff`: `close`, `tab_1`…`tab_3`; overview page `pickup`, `patrol`, `rename`, `locate`, `fire`; options page (1) `checkbox_1`…`checkbox_4`.
  - `finances`: `close`, `tab_1`…`tab_6`; summary page `loan`, `loan_increase`, `loan_decrease`; marketing page (4) `campaign_1`…`campaign_6`; research page (5) `research_funding`, `research_funding_dropdown`.
  - `research`: `close`, `tab_1`, `tab_2`; funding page (1) `research_funding`, `research_funding_dropdown`.
  - `construct_ride`, `footpath`, `park`: `close` only.
- **Notes for the choreographer:** a tab can be disabled (the income tab was for the self-test's trackless ride), and `openWindow` then leaves the page alone, so check the returned `page`. `activate` on a dropdown button opens the dropdown but leaves nobody to close it, so press those visually and apply the change through a game action. The cursor is only drawn while a park is being played. Frames follow the game's own frame rate, so the launcher should set `uncap_fps = true` for motion above 40 fps.

---

## 4. Human Motion & Action Choreography

All timings below reflect default `motorSpeed = 1.0` (linearly scaled by `1 / motorSpeed`, bypassed completely when `motorSpeed === 0` or `headless === true`):

### 4.1 Cursor Kinematics
- **Trajectory Shape:** Quadratic Bezier (`P0 -> P1 -> P2`) with perpendicular arc proportional to distance (`~4–12%` of travel) and minimum-jerk easing (`t^3 * (10 - 15t + 6t^2)`), plus occasional tiny overshoot + settle on long jumps (`>300px`).
- **Durations:** Fitts's-Law formula `clamp(130 + 18 * log2(dist / width + 1), 140, 440) ms`.
- **Hover & Click:** Brief pre-click hover dwell (`60–130ms`), cursor press (`60ms`) + ripple + `click1`, release (`40ms`).

### 4.2 Camera & Viewport Choreography
- **Smooth Drag or Glide:** Long pans can show the cursor switching to `handOpen` → `handClosed`, pulling the viewport smoothly (or smoothly interpolating `mainViewport`), instead of sudden camera teleports.
- **Toolbar Zoom & Rotation:** When zooming in/out for construction or rotating for clearer visibility, the cursor moves to the Top Toolbar's zoom/rotate icon and clicks it visibly.
- **Rolling Build Framing:** During long coaster or path builds, the camera gently tracks ahead before the cursor reaches the outer ~18% viewport margin, keeping construction centered cleanly.

### 4.3 Choreographed Action Playbooks
1. **Flat Rides & Stalls (`choose_site` / placement):**
   - Cursor clicks **New Ride** on the Top Toolbar → smooth pan/zoom to target site → cursor hovers the footprint (`~350ms`, cursor `houseDown`) and clicks to place → cursor moves to Entrance tile (`entranceDown`, click) and Exit tile (click) → builds queue and exit paths tile-by-tile (`pathDown`, `~200–280ms`/tile) → opens Ride Window → switches if needed and clicks green **Open** light → pauses briefly → clicks `X`.
2. **Prebuilt Coasters (`.td6`) & Path Expansions:**
   - Top Toolbar **New Ride** / **Footpaths** → smooth frame → builds track/path **piece-by-piece** (`~160–240ms`/piece so a full coaster spans ~6–10 seconds visibly, adjustable live by `motorSpeed`) with tile highlight + world-to-screen cursor tracking + rolling camera follow → Entrance/Exit/Queue/Exit paths → Ride Window → clicks **Open** → closes.
3. **Ride Management (`update_ride`, `demolish_ride`):**
   - Smooth pan to the ride → opens its **Ride Window** → switches to **Income** tab (for price edits) and visibly steps `+` / `-` arrows to the target price, or switches to **Main** tab to click the **Open / Test / Close** light, **Rename**, or **Demolish** → ~0.7–1.0s human read pause → clicks `X`.
4. **Staff Hiring & Patrol Zones (`manage_staff` + `rebalanceStaffPatrolZones`):**
   - Top Toolbar **Staff** button → switches to Handymen/Mechanics/Security/Entertainers tab → clicks **Hire** → opens staff window → Options tab visually unchecks *Mow Grass* for handymen → briefly toggles **Patrol Area** button so viewers see the blue zone overlay on the park map → clicks `X`.
5. **Finances, Marketing & Research (`manage_finances`):**
   - Top Toolbar **Finances** or **Research** → switches tab (Summary / Marketing / Research) → clicks Loan `+`/`-`, marketing campaign slot, or research funding dropdown → ~0.8s read pause → clicks `X`.
6. **Idle Human Presence (`PresenceDirector`):**
   - While waiting on LLM thinking (e.g. OpenRouter GLM 5.3 latency), gently drifts cursor near areas of interest or occasionally hovers a crowded path/ride, cancelling within `<20ms` as soon as a real Neuro action arrives.

---

## 5. Milestones & Verification Gates

### Milestone 1.5.1 — OpenRCT2 `v0.5.7` Source Build & `NeuroMotor` C++ Bridge
- Add `scripts/build-openrct2.sh` to compile `vendor/openrct2-src` (`v0.5.7`) into `vendor/openrct2-build/` via CMake + Ninja.
- Implement `src/openrct2-ui/scripting/NeuroMotor.{h,cpp}` (virtual cursor bitmap overlay in `UiContext::Draw`, 60fps Bezier/viewport interpolation, native window open/inspect/widget-click helpers, `Translate3DTo2DWithZ` projection, `SoundId::click1` audio) and wire into `UiExtensions.cpp`.
- Export clean patch to `openrct2/patches/0001-neuro-motor.patch` (never commit compiled binaries).
- **Gate:** `scripts/build-openrct2.sh` builds cleanly; launching `vendor/openrct2-build/openrct2` passes GUI plugin load + interactive `neuroMotor` self-test (`scripts/motor-selftest.sh`) showing virtual cursor, ripple, audio click, and native window inspect/click.

### Milestone 1.5.2 — Protocol, Plugin Adapter & Orchestrator `motor/` Core
- Extend `packages/protocol/src/actions.ts` and the `IpcMethodMap` / `IpcEventMap` in `ipc.ts` with `motor_*` RPCs (`motor_capabilities`, `motor_cursor`, `motor_pan`, `motor_open_window`, `motor_inspect_window`, `motor_click_widget`, `motor_world_to_screen`, `motor_idle`, `motor_cancel`) and the `motor_done` event. Animated calls return immediately and complete by event (§2.1).
- Implement `packages/plugin/src/motor.ts` with full headless / unpatched-binary graceful fallback.
- Implement `packages/orchestrator/src/motor/` (`trajectories.ts`, `engine.ts`, `motor-stage.ts`, `choreographer.ts`) with `motorSpeed` as a `SettingsStore` field (default `1.0`), serialized `MotorQueue`, and `AbortSignal` cancellation.
- **Gate:** `npm run build:plugin && npm run check && npm test` with offline unit tests covering Bezier/Fitts kinematics, `motorSpeed` scaling (`0` vs `0.5` vs `1.0` vs `2.0`), cancellation, and headless fallback.

### Milestone 1.5.3 — Full Choreography Wiring & Idle Presence
- Select `MotorStage` in `createSession()` and wire the choreographer behind it: site proposals and build steps arrive through the existing `Stage` calls (`setHighlight`, `focus`, `presentBuildStep`), management actions through a new `presentAction` hook called by `LiveDirectorEngine` (`updateRide`, `demolishRide`, `manageStaff`, `manageFinances`, patrol assignment feedback). `CameraDirector` already pans through the stage (smooth drag/glide & zoom/rotate come for free); add `PresenceDirector` for idle cursor behavior during LLM think time, gated by `stage.canAutoPan()`.
- Enforce SDK invariants: zero schema churn, `<500ms` `action/result` turnaround, clean cancellation on `cancel_build` / `shutdown/graceful` / speed=`0`.
- **Gate:** Integration tests verifying complete choreography sequences for placement, coaster construction, ride repricing, staff hire/patrol, finances, and instant bypass in `bench` (`motorSpeed = 0`).

### Milestone 1.5.4 — Config, Launcher, Streamer Console Speed Slider & Live Playtest
- Update `config.ts`, `cli.ts` (`--motor-speed`, as the initial `SettingsStore` value), `.env.example` (`MOTOR_SPEED`), `launcher.ts` (auto-prefer `vendor/openrct2-build/openrct2` when built, falling back to `OPENRCT2_BIN`), and `doctor.ts`.
- Add live **Motor Speed** slider (`0` Instant, `0.25x`–`3.0x`, default `1.0`) + live motor status indicator to the Streamer Web Console (`console/`).
- **Gate:** `npm run check && npm test && npm run doctor && npm run bench` all pass cleanly (`bench` unthrottled), plus end-to-end GUI playtest with `--mock` and Gary (`z-ai/glm-5.3`) verifying human-like cursor motion, native window clicks, coaster build pacing, and zero Gary protocol diagnostics.
