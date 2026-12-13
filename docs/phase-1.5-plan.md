# Neuro-Coaster — Phase 1.5 Plan: Human Motor & Visual Presence Engine

> Historical milestone record. File lists, protocol versions and verification results describe this phase. For current behavior see the [development guide](development-guide.md), [IPC reference](protocol.md) and [action reference](neuro-integration.md).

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
- **A stage may build steps itself.** `Stage.beginBuild(plan)` can return a `StagedBuild`: the stage then creates the ride and carries out the steps it can through the game's own windows, reporting each one's real result, and hands back (`null`) any step it cannot do so the executor runs the planned action instead. The executor still owns the dry run, the cash check and the rollback. `MotorStage` does this with `UiBuild` whenever the build has pointer capture (§3.5); every other stage leaves `beginBuild` out and nothing changes.
- **Management actions** (`updateRide`, `manageStaff`, `manageFinances`, ...) go through `LiveDirectorEngine`, which holds the stage. It hands the game actions it has decided on to `stage.performActions(calls)`; `MotorStage` carries them out through the game's windows (`UiManagement`, §4.3 playbooks 3–5) and runs directly whatever it has no flow for, and every other stage leaves the hook out, so the actions run directly as in Phase 1.
- **`motor_*` IPC methods follow the protocol convention** ([protocol.md](protocol.md) §2): each request returns at once and the plugin reports completion with an event (`motor_done { id }`), so no request is held open for the length of an animation and cancelling is one more short request (`motor_cancel`). Adding them to `IpcMethodMap` / `IpcEventMap` forces the plugin handler and client method to exist.
- **`motorSpeed` is a `SettingsStore` field.** The CLI flag sets its initial value, the console slider updates it, and `MotorStage` reads it per step; `0` makes the stage `instant`, which the executor already uses to batch a whole build into one request.
- **`action/result` latency is already decoupled.** `ParkDirector` answers each action immediately and runs its effect afterwards on one queue, so choreography length never delays a result. `stop()` aborts a build in progress through an `AbortSignal` the stage honours, and the executor rolls back what was placed.

---

## 3. OpenRCT2 `v0.5.7` Surgical C++ Patch Details

Kept strictly inside `src/openrct2-ui/` so `libopenrct2` headless simulation remains untouched and cleanly diffed in `openrct2/patches/0001-neuro-motor.patch`. §3.1–3.3 are the design; **§3.4 is the API as built** (version 1 in Milestone 1.5.1, version 2 with §3.5, version 3 with §3.6) and is what the plugin adapter is written against.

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

### 3.4 `globalThis.neuroMotor` As Built (API version 2)

Present only in the patched GUI binary; `typeof neuroMotor === "undefined"` in stock builds and in `openrct2-cli`. All coordinates are screen pixels unless stated. Nothing here blocks: animations advance in `UiContext::Draw`, and the caller learns that one has finished by reading `state()`.

| Call | Behaviour |
|---|---|
| `version` | `2`. Version 1 had everything down to `worldToScreen`; the rows after it are version 2. |
| `state()` | `{ visible, x, y, cursor, pressed, moving, moveId, panning, panId, widgetPressed, screenWidth, screenHeight }`. `moving` / `panning` turn false when the latest `moveTo` / `panTo` ends or is cancelled. |
| `setCursor({ visible?, x?, y?, cursor? })` | Sets any of these at once. Giving a position stops a running move. |
| `moveTo({ x, y, durationMs, controlX?, controlY?, easing?, cursor? })` | Quadratic Bezier from the current position; the control point is absolute and defaults to the midpoint (a straight line). Shows the cursor. Returns the move id. |
| `press({ sound? })`, `release()`, `click({ sound?, holdMs? })` | Press offset and ripple at the cursor, with `click1` unless `sound: false`. `click` releases by itself after `holdMs` (default 60). Without pointer capture these never click anything in the game; with it they are real mouse presses at the cursor (§3.5). |
| `panTo({ x, y, z, durationMs, easing? })` or `panTo({ left, top, ... })` | Glides the main viewport so the world position (world units, 32 per tile) is centred, or to a raw view position. Returns the pan id, or `null` without a main viewport. |
| `cancel()` | Stops the running move and pan where they are. |
| `openWindow(kind, { id?, tab? })` | Opens the window, or brings an open one forward without resetting its page. `tab` is a zero-based page and is switched the way a click on the tab would. Returns `{ kind, number, x, y, width, height, page }` or `null`. |
| `inspectWindow(kind, number?)` | The same fields plus `widgets`, keyed by name: `{ onPage, page?, index, left, top, right, bottom, isVisible, isDisabled, isPressed }`. Widget indices are reused between pages, so a widget of another page has `onPage: false` and no rectangle. `null` if the window is not open. |
| `clickWidget(kind, number, key, { activate?, sound?, holdMs? })` | Shows the widget pressed for `holdMs` (default 100) with `click1`. With `activate: true` it also runs the window's own mouse-down and mouse-up handlers, exactly as a real click would, **including any game action behind the button**; without it nothing but the look changes. Returns `false` if the window is closed or the widget is off-page, hidden or disabled. |
| `closeWindow(kind, number?)` | Closes it; `false` if it was not open. |
| `worldToScreen({ x, y, z })` | `{ x, y, visible }` for a world position in the main viewport. |
| `capture(enabled)` | Turns pointer capture on or off and returns the new state. It lapses by itself 2 s after the last call, so a plugin that stops asking can never leave the mouse dead. |
| `setPlacement({ z?, pathSlope? })` | Pins the height construction tools build at (and, for footpaths, the slope: bit 2 = sloped, bits 0–1 = direction). No argument unpins. |
| `uiState()` | `{ captured, rotation, paused, tool: { window, widget, key } \| null, construction: { ride, direction, placing, hut } \| null, trackPlace: { direction } \| null, designScenery, currentRide, path: { queue, legacy, surface, queueSurface, railings, mode, from, direction, slope, ghost }, seeThrough: { rides, vehicles, vegetation, scenery, paths, supports }, dropdown: { count, defaultIndex } \| null, errorOpen, placement }`: what the game's build tools are doing right now. `path.mode` is `land`, `drag`, `bridge_pick` or `bridge` (null with Footpaths closed); `from` / `direction` / `slope` (0 level, 1 up, 2 down) describe piece-by-piece building; `ghost` is the one preview piece the game is showing (`slope` 0, or 4 + the direction it rises in). |
| `locate(kind, query)` | The rectangle of a list entry: a ride in New Ride (`{ rideType, rideObject }`), a design in the track list (`{ name }`), a dropdown entry (`{ index }`, `{ pathObject, legacy }`, or `{ viewOption }` for a see-through entry of the toolbar's view menu). `scroll: true` scrolls the list to it first. `null` if there is no such entry. |
| `pick({ x, y })` | What is under a screen point: `{ type, x, y, z, ghost, overWorld }`, plus `window` / `windowNumber` when a window of a known kind covers it. See-through things are not picked, exactly as the game's own tools ignore them. |

- **Cursor names:** `arrow`, `hand_point`, `hand_open`, `hand_closed`, `path_down`, `house_down`, `entrance_down`, `bulldozer`, `dig_down`, `water_down`, `cross_hair`, `picker`, `up_arrow`, `up_down_arrow`, `diagonal_arrows`, `tree_down`, `fountain_down`, `statue_down`, `bench_down`, `bin_down`, `lamppost_down`, `fence_down`, `flower_down`, `volcano_down`, `walk_down`, `paint_down`, `zzz`.
- **Easing names:** `minimum_jerk` (default), `linear`, `ease_out`, `ease_in_out`.
- **Window kinds:** `top_toolbar`, `ride` (`id` = ride id), `staff_list`, `staff` (`id` = entity id; guests are refused), `finances`, `research`, `construct_ride`, `footpath`, `park`, and, for inspecting only, `track_list`, `track_place`, `ride_construction`, `error`, `dropdown`. `number` is that same id for `ride` and `staff` and may be omitted for the others.
- **Widget keys** (each table lives next to the window's own widget enum, so a renamed or removed widget fails the build):
  - `top_toolbar`: `pause`, `zoom_out`, `zoom_in`, `rotate_anti_clockwise`, `rotate_clockwise`, `view_menu`, `map`, `path`, `construct_ride`, `rides`, `park`, `staff`, `guests`, `finances`, `research`, `news`.
  - `ride`: `close`, `tab_1`…`tab_10`; main page `open`, `construction`, `rename`, `locate`, `demolish`, `close_light`, `simulate_light`, `test_light`, `open_light`; income page (8) `primary_price`, `primary_price_increase`, `primary_price_decrease`, `secondary_price`, `secondary_price_increase`, `secondary_price_decrease`.
  - `staff_list`: `close`, `tab_1`…`tab_4` (also `handymen_tab`, `mechanics_tab`, `security_tab`, `entertainers_tab`), `list`, `hire`, `show_patrol_area`, `map`.
  - `staff`: `close`, `tab_1`…`tab_3`; overview page `pickup`, `patrol`, `rename`, `locate`, `fire`; options page (1) `checkbox_1`…`checkbox_4`.
  - `finances`: `close`, `tab_1`…`tab_6`; summary page `loan`, `loan_increase`, `loan_decrease`; marketing page (4) `campaign_1`…`campaign_6`; research page (5) `research_funding`, `research_funding_dropdown`.
  - `research`: `close`, `tab_1`, `tab_2`; funding page (1) `research_funding`, `research_funding_dropdown`.
  - `construct_ride`: `close`, `tab_1`…`tab_7`, `ride_list`.
  - `track_list`: `close`, `back`, `track_list`, `rotate`, `toggle_scenery`.
  - `track_place`: `close`, `rotate`, `mirror`, `select_different_design`.
  - `ride_construction`: `close`, `construct`, `entrance`, `exit`, `rotate`.
  - `footpath`: `close`, `footpath_type`, `queue_type`, `railings_type`, `construct_on_land`, `construct_bridge_or_tunnel`, `construct_drag_area`, `direction_nw`, `direction_ne`, `direction_sw`, `direction_se` (screen order: which one is a given map direction depends on the view rotation), `slope_down`, `level`, `slope_up`, `construct`, `remove`.
  - `park`: `close` only.
- **Notes for the choreographer:** a tab can be disabled (the income tab was for the self-test's trackless ride), and `openWindow` then leaves the page alone, so check the returned `page`. `activate` on a dropdown button opens the dropdown but leaves nobody to close it, so press those visually and apply the change through a game action. The cursor is only drawn while a park is being played. Frames follow the game's own frame rate, so the launcher sets `uncap_fps = true` for motion above 40 fps.

### 3.5 Pointer Capture & Pinned Placement (API version 2)

The first cut of 1.5.2 moved a cursor over a tile and then ran the game action directly: the cursor was decoration. Version 2 makes it the pointer.

- **Capture.** While captured, `UiContext::GetCursorState` / `GetCursorPosition` return the virtual cursor's position, SDL mouse motion, wheel and button events are dropped, and `press` / `release` / `click` feed real left-button events into the game's input queue. Hover highlights, tooltips, tool ghosts, window drags and dropdowns all behave as they do for a person, because to the game it is a person. The drawn cursor mirrors whatever cursor the game currently wants (tool cursors included).
- **Two leases.** Capture is given up 2 s after the last `capture(true)` (C++), and the plugin stops renewing it 5 s after the last IPC request, so a crashed orchestrator hands the mouse back to the streamer within seconds.
- **Pinned height.** A click in an isometric view is ambiguous: the pixel over a tile at height `z` is also the pixel of whatever stands in front of it. With `setPlacement({ z })` the ride and track-design tools resolve the cursor on that plane (`ScreenGetMapXYWithZ`, what holding Ctrl does for a person), so the piece lands on the planned tile at the planned height. The footpath tool can be pinned too (height and slope), but that is no longer how paths are built: it is the last resort for a piece the path tools cannot reach (below), and the session log counts every use.
- **Nothing is clicked through.** Pinning makes a click land right; it does not make it look right, since the cursor would still be clicking on a tree or on the ride itself. So before every click in the world the choreographer asks `pick` what is actually drawn at that pixel. If an object on another tile is there (or, for a click that must land on the ground or on a path, anything but that tile), it gets it out of the way first, the way a player does: for a ride, large scenery or a hill it clicks the toolbar's rotate button, up to three times per spot and four per build; for trees, walls and anything a turn did not clear it opens the toolbar's view menu and ticks the matching see-through option (press, slide, release). Options it ticked are unticked at the end of the build. The game itself also clears them whenever a construction window closes.
- **What is in the way.** `pick` says whether a screen point reaches the world at all and names the window covering it. The choreographer closes a stray window (the scenario objective, a ride someone had open), drags the Footpaths window to the left edge, re-centres the view when the cover has to stay, and moves the cursor onto the spot first when the cover is the game's own hover tooltip (which trails the cursor).
- **Proof, not hope.** The plugin logs every real game action (`action.execute`, previews and ghosts excluded) and the orchestrator reads it back (`motor_actions`) after each click: a click counts only if the expected action ran, succeeded, and hit the planned tile and direction.

### 3.6 Management Windows (API version 3)

Version 3 is what the management playbooks (§4.3, 3–5) need, plus a key for every control of every window they touch, whether or not anything uses it yet. The full list of windows, pages and keys, and which Neuro action reaches each, is generated into [window-audit.md](window-audit.md) from `motor/controls.ts`; a test fails if a key there and a key in the patch disagree.

- **New window kinds:** `guest` (`id` = entity id; it shares the game's window class with `staff` and is told apart by the entity), `guest_list`, `ride_list`, `new_campaign`, `text_input`, `ride_prompt` (the demolish and refurbish confirmation), `staff_fire_prompt`, `land`, `water`, `clear_scenery`, `scenery`, `news`, `map`. The four tool windows only exist while their tool is active, so they are opened the way the toolbar does it.
- **Full key tables** for `ride` (all ten pages), `staff`, `staff_list`, `finances`, `research`, `park` (all seven pages) and `top_toolbar`, replacing the short lists in §3.4.
- **`locate`:** `staff_list` and `ride_list` rows by `{ id }`; dropdown entries by `{ text }` or `{ value }`.
- **`uiState()`:** `dropdown.items` (`{ text, value, checked, disabled, separator }` each), `textInput: { text, maxLength } | null`, `speed`, and `tool.windowNumber`.
- **`pick({ x, y, entities: true })`** also answers with the `ride`, or the `entity` and `entityType` (guest or staff), under the point.
- **`typeText(text)`** replaces the contents of the open text prompt, as typing would; the caller then clicks **OK**.
- `inspectWindow` reports the selected tab as `page` for `staff_list`, `guest_list` and `map`, which do not keep it where the other windows do.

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
1. **Flat Rides & Stalls (`choose_site` / placement), through the game's windows:**
   - Click **New Ride** on the Top Toolbar → click the ride's tab → scroll to and click the ride in the list (this is what creates it) → the Ride Construction window opens with the placement tool → rotate with its **Rotate** button if the plan says so → move the ghost to the site and click → click **Entrance**, then the entrance tile on the side facing the station; the tool switches to **Exit** by itself → click the exit tile → paths (playbook 2a) → the ride window, green **Open** light → `X`.
2. **Prebuilt Designs (`.td6`), through the game's windows:**
   - **New Ride** → tab → the ride type → the game's track-design list opens → scenery toggle set as planned → hover the design by name until its preview has loaded → click it → the placement window opens with the ghost → **Rotate** to the planned direction → click the site (the game places track, entrance and exit in one go, as it does for a person) → paths (2a) → **Open** → `X`.
   - The piece-by-piece coaster builder (the Ride Construction window's track controls) is Phase 2; until then a `.td6` design is always placed whole, as above.
   - **2a. Footpaths (also `expand_paths`):** Top Toolbar **Footpaths** → the window is dragged by its title bar to the left edge if it opened over the site → the path or queue type is chosen from its dropdown (press, slide to the entry, release) → pieces are laid from the park's existing paths towards the hut (the plan's steps are in that order), each by whichever of the game's two ways applies → `X`.
     - *On the ground:* the click-to-place tool, one click per tile. The game reads height and slope off the land; the click is made only once the game's own preview piece matches the plan.
     - *Off the ground (ramps, raised paths, bridges):* the **bridge or tunnel** mode. Click an existing piece next to the target near the edge the path leaves by, set the direction arrow and the slope button (down / level / up), check the preview, click **Build**; the game moves on to the new piece, so a run of them is one arrow or slope change and one Build click each.
     - *Out of reach:* a piece with no existing path to continue from and not on the ground, or one that cannot be brought into view, is placed with the pinned tool (§3.5) and reported in the log.
   - **Fallback.** If any click does not produce the planned action (the game refuses, a window cannot be moved away, the spot cannot be brought on screen), the build lets go of the mouse and the remaining steps run as direct actions with the cursor walking tile to tile as in the first cut. The console log says where and why.
3. **Ride Management (`update_ride`, `demolish_ride`):**
   - The ride window is opened by clicking the ride itself in the park if it is on screen, else through the toolbar's **Rides** list (click its row), else directly.
   - *Price:* **Income** tab → the `+` / `-` arrows, one click per 10p, up to 12 clicks; a bigger change clicks the price itself and types the amount into the game's prompt → **OK**.
   - *Status:* the **Close / Test / Open** lights on the Main page. *Rename:* **Rename** → type → **OK**. *Demolish:* **Demolish** → **Demolish** in the confirmation prompt.
   - A short read pause, then `X`.
4. **Staff Hiring & Patrol Zones (`manage_staff` + `rebalanceStaffPatrolZones`):**
   - *Hire:* Top Toolbar **Staff** → the type's tab → **Hire** (the game opens the new member's window) → **Options** tab, tick or untick the orders until they match the house rules (handymen do not mow) → `X`.
   - *Patrol zones* use variable-size square brushes for solid rectangles and a one-tile brush along narrow paths. The cursor drags along connected additions and removals separately, lifting to pan or change height.
   - *Fire:* click the row in the staff list → **Fire** in the staff window → **Yes** in the prompt.
5. **Finances, Marketing & Research (`manage_finances`):**
   - Top Toolbar **Finances** → *Loan:* the `+` / `-` arrows on the Summary page ($1,000 a click; more than 12 clicks is applied directly, since the loan has no text prompt). *Research:* the Research page's funding dropdown (press, slide, release) and priority checkboxes. *Marketing:* the Marketing page's campaign button → the New Campaign window, pick the ride or shop item and the weeks → **Start**.
   - *Park entrance fee:* the Park window's Price page, arrows or the typed prompt as for a ride. In a pay-per-ride scenario the arrows are not there, so the action goes direct and the game refuses it, as it does on a stock build.
   - *Guest rename:* the guest's window → **Rename** → type → **OK**.
   - **Fallback, for 3–5.** Each game action is its own flow, confirmed from the action log like a build click. A flow that cannot finish (control disabled or missing, prompt did not open, the expected action did not run) closes what it opened and the action runs directly; the log says which and why. Opening or closing the park, game speed and pause stay direct.
6. **Idle Human Presence (`PresenceDirector`):**
   - While nothing scripted is on screen (`stage.canIdle()`: no build, proposal or management flow; waiting for Neuro's site choice does count as idle), the cursor drifts near where it stopped and now and then glances at a ride. Any real motor work aborts it at once.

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
- **As built:** the motor wire types live in `packages/protocol/src/motor.ts` (protocol v3; see [protocol.md](protocol.md) §3.1), with one method beyond the list above, `motor_close_window`, so an aborted sequence can always clear its window. `MotorEngine` is the queue and the steps, `Choreographer` composes them into gestures (click a spot in the world, click a widget, close a window by its X), and `MotorStage` implements `Stage` on top. `createSession()` now always uses `MotorStage` in GUI runs; it behaves exactly like the Phase 1 `ViewportStage` until `connect()` finds a patched build. `motor_idle` is implemented in the plugin; deciding when to use it is the `PresenceDirector` of 1.5.3. The console accepts `motorSpeed` already; its slider and the `--motor-speed` flag are 1.5.4.

### Milestone 1.5.2b — Building Through the Game's Own Windows
- Rides, stalls, prebuilt designs and footpaths are built by operating New Ride, the track-design list, the placement tools, the entrance/exit tools and the Footpaths window with a captured pointer (§3.5, §4.3 playbooks 1–2), instead of running the action while a cursor hovers the tile. The coaster builder's piece-by-piece track controls stay in Phase 2.
- **Patch (API version 2):** pointer capture in `UiContext.cpp`, `capture` / `setPlacement` / `uiState` / `locate` / `pick`, pinned-height hooks in `RideConstruction.cpp`, `TrackDesignPlace.cpp` and `Footpath.cpp`, list and dropdown locators in `NewRide.cpp`, `TrackList.cpp` and `Dropdown.cpp`.
- **Protocol v4:** `motor_capture`, `motor_placement`, `motor_ui_state`, `motor_locate`, `motor_pick`, `motor_actions` ([protocol.md](protocol.md) §3.1).
- **Orchestrator:** `motor/ui-builder.ts` (`UiBuild`, a `StagedBuild`), `Stage.beginBuild`, and the executor offering each step to the stage first.
- **Solver:** hut spots now respect the track piece's entrance connection sides (`hutSides` in `flat-rides.ts`). The bare action accepts a hut anywhere beside the station, but the game's tool does not: long thin rides (swinging ship, magic carpet, swinging inverter ship) take none at their ends, and the inverter ship loads from one side only.
- **Seeing what is clicked, and real path building:** obstacles are turned away from or made see-through before a click (§3.5), and paths use the land tool and the bridge/tunnel mode with its direction, slope and Build buttons instead of a pinned click (§4.3 2a). Path steps are now ordered from the park's paths towards the hut, in both the flat-ride and the `.td6` planner.
- **Gate:** `scripts/motor-selftest.sh` covers capture, a real click opening and closing New Ride, `pick`, `uiState`, `setPlacement`, a see-through option ticked through the view menu and the Footpaths mode buttons; offline tests cover the staged executor path, the hut sides, the path step order and the slope-button arithmetic; a `watch --mock` session on the patched build places a flat ride, a stall, a long thin ride and a `.td6` design with no fallback note in the log.
- **As built:** met. In that session a Merry-Go-Round, a Cotton Candy Stall, a Pirate Ship and a Squeaky Cycles design were each built end to end through the windows, on the planned tiles. A separate run on a hillside site built a five-piece exit path with three ramp pieces down from a raised walkway entirely with the bridge/tunnel controls, and a forest site was built with See-Through Vegetation ticked for the duration; neither needed a pinned path piece.

### Milestone 1.5.3 — Full Choreography Wiring & Idle Presence
- Select `MotorStage` in `createSession()` and wire the choreographer behind it: site proposals and build steps arrive through the existing `Stage` calls (`setHighlight`, `focus`, `presentBuildStep`), management actions through a new `presentAction` hook called by `LiveDirectorEngine` (`updateRide`, `demolishRide`, `manageStaff`, `manageFinances`, patrol assignment feedback). `CameraDirector` already pans through the stage (smooth drag/glide & zoom/rotate come for free); add `PresenceDirector` for idle cursor behavior during LLM think time, gated by `stage.canAutoPan()`.
- Enforce SDK invariants: zero schema churn, `<500ms` `action/result` turnaround, clean cancellation on `cancel_build` / `shutdown/graceful` / speed=`0`.
- **Gate:** Integration tests verifying complete choreography sequences for placement, coaster construction, ride repricing, staff hire/patrol, finances, and instant bypass in `bench` (`motorSpeed = 0`).
- **As built:** met, with these differences from the bullets above.
  - The hook is `Stage.performActions(calls, stopOnError, signal)` plus `Stage.settle()`, not `presentAction`: the stage carries the actions out itself and reports each real result, as `beginBuild` does for builds. `LiveDirectorEngine` routes `update_ride`, `demolish_ride`, `manage_staff`, the patrol rebalance, `manage_finances` and guest renames through it. Flows live in `motor/ui-management.ts` on top of `motor/ui-operator.ts` (open, tab, click-and-confirm, spinner, dropdown, text prompt, list row).
  - Patch API version 3 (§3.6) and protocol v5 (`motor_type_text`, the wider `motor_pick` / `motor_locate` / `motor_ui_state`).
  - **Window audit.** `motor/controls.ts` is a registry of every keyed control of every window: its role, page, the game action behind it, and the Neuro action that reaches it, if any. `npm run audit:windows` renders it to [window-audit.md](window-audit.md), whose first section lists the settings the motor can already operate but no SDK action exposes (ride vehicles, operating mode, colours, music, maintenance interval, staff costumes, land, water and scenery tools, and so on), and whose second lists what is not keyed yet. Tests keep the registry, the patch and the document in step.
  - `PresenceDirector` is gated by `stage.canIdle()` rather than `canAutoPan()`, so it keeps going while a site choice is pending.
  - Invariants: no SDK schema changed; results are still returned before any choreography starts; an abort or a speed of 0 mid-flow closes the windows the flow opened and the remaining actions run directly.
  - Verified by `tests/management.test.ts` against a scripted fake of the game (flows, fallbacks, stop-on-error, abort, bypass at speed 0 and on API 2, presence), the self-test (88 steps on API 3), and live runs on the patched build of every flow above, each ending with the pointer released and no window, tool, dropdown or prompt left open. A live audit resolved all 333 controls of the openable windows on their pages.

### Milestone 1.5.4 — Config, Launcher, Streamer Console Speed Slider & Live Playtest
- Update `config.ts`, `cli.ts` (`--motor-speed`, as the initial `SettingsStore` value), `.env.example` (`MOTOR_SPEED`), `launcher.ts` (auto-prefer `vendor/openrct2-build/openrct2` when built, falling back to `OPENRCT2_BIN`), and `doctor.ts`.
- Add live **Motor Speed** slider (`0` Instant, `0.25x`–`3.0x`, default `1.0`) + live motor status indicator to the Streamer Web Console (`console/`).
- **Gate:** `npm run check && npm test && npm run doctor && npm run bench` all pass cleanly (`bench` unthrottled), plus end-to-end GUI playtest with `--mock` and Gary (`z-ai/glm-5.3`) verifying human-like cursor motion, native window clicks, coaster build pacing, and zero Gary protocol diagnostics.
- **As built:**
  - `MOTOR_SPEED` (`.env`) and `--motor-speed` (0 to 4) set `AppConfig.motorSpeed`, the initial `SettingsStore` value; a value that is not a number in range stops the start with a message naming where it came from.
  - The binary is chosen in `loadConfig()`, not the launcher: an explicit `OPENRCT2_BIN` first, else `vendor/openrct2-build/openrct2` if it has been built, else the stock AppImage binary. Explicit wins, the other way round from the bullet above, so that pointing at another build keeps working; `.env.example` no longer sets it. `openrct2-cli` is not switched: the patch does not touch it.
  - The launcher writes `uncap_fps = true`.
  - `npm run doctor` reports the binary `watch` will run and the cursor speed, and notes (without failing) a missing patched build, a source tree that does not match the patch, or a binary older than the patched sources.
  - Console: a **Cursor Speed** slider (0 = Instant, 0.25x to 3x; the page sends it only when the slider itself moved, so a speed from the command line is not rounded to a step by an unrelated toggle) and a **Cursor** badge fed by `ConsoleStateSnapshot.motor` (`off` with its reason, `instant`, `working`, `ready`, plus a hint when the patched build is too old for management windows). The controller pushes a state as soon as the motor starts or stops work rather than waiting for the next refresh.
  - **Playtest fix.** The first full `watch --mock` session showed the staff list staying open after the patrol rebalance that follows a build, until some later action happened to close it. `LiveDirectorEngine` now treats any management action run outside a scene as a scene of its own, so the stage is always tidied when it ends.
  - **Gate:** `check`, `test` (73), `doctor` and `bench` pass. A four-minute `watch --mock` session on the patched build, started with `--motor-speed=1.5` and switched from the console to 2x, Instant and 1x on the way, built seven attractions (flat rides, stalls and two prebuilt designs) and ran its hires, loan and marketing through the windows with no fallback note in the log and no window left open between scenes. A four-minute session with Gary (`z-ai/glm-5.3`) built four attractions, hired staff, started a campaign, changed research and repriced a ride through the windows: 22 actions, each answered within the 500 ms budget, with no fallback note and no warning or error in Gary's log.
