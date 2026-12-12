# Neuro Integration

How Neuro-Coaster talks to Neuro: the SDK frames it sends and expects, every action with its arguments and replies, the state texts Neuro is shown, and the rules that decide what is accepted when. It describes the code as it is; [PLAN.md](../PLAN.md) §4 holds the high-level design.

"Neuro" here means whatever is on the other end of the Neuro SDK socket: Neuro-sama, Gary, or the built-in `MockDirector`.

Contents:

1. [The connection](#1-the-connection)
2. [The conversation model](#2-the-conversation-model)
3. [Modes](#3-modes)
4. [Actions](#4-actions)
5. [What Neuro is shown](#5-what-neuro-is-shown)
6. [Park events](#6-park-events)
7. [The streamer's side](#7-the-streamers-side)
8. [Testing against the integration](#8-testing-against-the-integration)
9. [Known limits](#9-known-limits)
10. [Where the code is](#10-where-the-code-is)

---

## 1. The connection

The orchestrator is a Neuro SDK **game client**. It opens a WebSocket to the SDK server (`--sdk=<url>` or `NEURO_SDK_WS_URL`, default `ws://127.0.0.1:8000`) and speaks SDK v1 JSON frames. Every frame it sends carries `"game": "RollerCoaster Tycoon 2"`.

### Frames sent

| Command | When | Data |
|---|---|---|
| `startup` | On every (re)connect, first. | none |
| `actions/register` | After `startup`; again when the chaos setting changes; and in answer to `actions/reregister_all`. | `{ actions: [{ name, description, schema? }] }` |
| `actions/unregister` | When an action is withdrawn (the chaos action being turned off), or before re-registering one whose definition changed. | `{ action_names }` |
| `context` | Reports, results of work, operator notes. | `{ message, silent }` |
| `action/result` | Once per received `action`, as soon as it has been checked. | `{ id, success, message }` |
| `actions/force` | A placement menu, a coaster builder step, or a park event. | `{ action_names, state, query, ephemeral_context, priority }` |
| `shutdown/ready` | After a graceful shutdown request has been honoured. | none |

### Frames handled

| Command | What happens |
|---|---|
| `action` | `data.id` and `data.name` are required. `data.data` is the arguments as a JSON **string**; empty or absent means `{}`. Unparseable JSON is answered at once with `success: false`, "Arguments must be valid JSON." |
| `actions/reregister_all` | All current actions are registered again. |
| `shutdown/graceful` | With `wants_shutdown: true`: an open placement menu is cancelled, an open coaster draft is scrapped, queued work finishes, then `shutdown/ready` is sent and the process exits. |

Anything else is ignored.

### Reconnecting

If the socket drops, the client retries every 1.2 seconds until it is closed. While disconnected, `sendContext` messages (work outcomes and reports) are queued in a bounded buffer (latest 20 by default). On reconnect it sends `startup`, registers all actions, flushes any queued context messages, re-sends the force that was active, if any, and asks the director to refresh the park state and send a fresh brief (§5.1). Actions that were awaiting an `action/result` when the socket dropped are forgotten; their immediate acks are not sent later.

`watch` and `headless` do not wait for Neuro: the game starts, the HUD says "Waiting for Neuro SDK...", and the brief goes out when the connection is made. With `--mock` the session waits for the built-in mock, which is there at once.

---

## 2. The conversation model

### Answer first, then act

Every `action` gets its `action/result` immediately, before anything slow happens in the game. The result says whether the action was **accepted**, not whether it worked. What it did arrives afterwards as a `context` message.

```
Neuro  -> action        update_ride {"ride_id": 3, "price_dollars": 2.5}
game   -> action/result success=true  "Updating ride #3."
game   -> context       "Updated ride #3."            (silent)
```

So `success: true` means "valid, and now queued". A later context can still report failure ("Ride #3 update failed: ..."). If accepted work throws unexpectedly, Neuro is told "Failed to complete <action>: <reason>".

`success: false` means nothing was done. The message says why, and where possible what to do instead.

### One thing at a time

Accepted work runs on a single queue, in the order it was accepted, so the game is only ever doing one thing. Three limits follow:

- **While a ride is being built, every action is refused** with "Ride construction is currently in progress; wait until building completes." This starts the moment `choose_site` is accepted and ends when the build has finished or failed.
- **At most four accepted actions may be waiting or running.** A fifth is refused with "Earlier actions are still in progress; wait for their results before sending more."
- Operator overrides from the console and event timeouts take their turn on the same queue.

### Checks, in order

An incoming action is refused at the first of these that fails:

1. The director is stopped.
2. The action name is unknown.
3. A build is in progress.
4. The action is not valid in the current mode (§3).
5. Four actions are already pending.
6. The arguments do not match the action's schema (§4.1).
7. The action's own checks (stale `menu_id`, unknown ride, and so on).

### Stale choices

Numbered choices are only meaningful against the list they came from, so each list carries an id that must be sent back:

| Id | Guards | Changes when |
|---|---|---|
| `menu_id` | `choose_site`, `preview_site` | Every new placement menu. |
| `step_id` | `add_element`, `apply_fix` | Every change to the coaster draft. |
| `event_id` | `resolve_event` | Every new park event. |

A wrong id is refused and the reply names the current one, for example "Stale menu_id (active menu_id is 7)."

### Context messages

Almost all context is sent with `silent: true`: it informs Neuro without prompting her to speak (including periodic idle brief refreshes). Context sent with `silent: false` is: the startup brief, a reconnect brief when idle in `PARK_DIRECTOR`, and a note typed by the streamer.

---

## 3. Modes

The director is always in one of three modes. **All actions stay registered in every mode**; the mode decides which are accepted. Re-registering per mode was tried and dropped, because it churned Neuro's action list.

| Mode | Entered by | Accepted actions | Left by |
|---|---|---|---|
| `PARK_DIRECTOR` | Start, and the end of the other two. | `inspect_park`, `start_build`, `update_ride`, `demolish_ride`, `manage_staff`, `manage_finances`, `furnish_area`, `decorate_area`, `terraform_zone`, `focus_camera`, `guest_action` (if enabled) | `start_build` finding sites. |
| `PLACEMENT_MODE` | `start_build` with an item, once sites are found. | `choose_site`, `preview_site`, `cancel_build` | `choose_site`, `cancel_build`, or an operator override. |
| `COASTER_BUILDER` | `choose_site` on a `custom_coaster` menu, once the station is placed. | `add_element`, `undo_elements`, `tune_coaster`, `apply_fix`, `finish_coaster`, `scrap_coaster` | `finish_coaster` succeeding, `scrap_coaster`, or an operator override. |

`resolve_event` is accepted in every mode.

An action sent in the wrong mode is refused with a message naming what is open:

- In `PLACEMENT_MODE`: `Placement menu #7 for Merry-Go-Round is open. Call choose_site, preview_site, or cancel_build first.`
- In `COASTER_BUILDER`: `Coaster builder is active for "Custom Wooden Roller Coaster" (step_id=4). Call add_element, undo_elements, tune_coaster, apply_fix, finish_coaster, or scrap_coaster.`
- A placement action with no menu: `No placement menu is currently open. Call start_build(category, item_number) first.`
- A coaster action with no draft: `No custom coaster draft is active. Call start_build(category="custom_coaster", item_number) first.`

`PLACEMENT_MODE` and `COASTER_BUILDER` are also steered with `actions/force` (§5), which is dropped when the mode is left.

With the `--auto-pause` setting on, the simulation is paused while a menu or a draft is open and resumed when it closes.

---

## 4. Actions

### 4.1 Argument rules

Arguments are validated against the same JSON schema that is registered with Neuro, so the schema is the whole statement of what is accepted.

- Schemas are flat: an object of scalar properties. No nesting, no arrays.
- Unknown arguments are refused: `Unknown argument "colour"; allowed: menu_id, choice, name, price_dollars, color_theme.`
- `null` and absent mean the same thing.
- Strings are trimmed before length checks. Names are 1 to 32 characters.
- Integers must be whole numbers; `3.0` passes, `3.5` does not.
- Money is always in **dollars**, in arguments ending `_dollars`, and is rounded to ten cents.
- Dynamic lists (unlocked rides, sites, coaster elements, fixes) are never schema enums. They are numbered lists in a context or state text, chosen by number.

Validation messages are of the form "`x` must be an integer.", "`x` must be one of: a, b, c.", "`x` must be at least 1.", "Missing required argument "x"."

### 4.2 Park management (`PARK_DIRECTOR`)

Each row gives the arguments (required ones in bold), the immediate result, and the context that follows.

| Action | Arguments | Result on acceptance | Then |
|---|---|---|---|
| `inspect_park` | **`topic`**: `finances`, `guests`, `rides`, `staff`, `research`, `scenario`, `zones`; `page` ≥ 1 | "Inspecting rides." | The report (§5.2), paginated for long `rides`, `staff`, `research`, or `zones` lists. |
| `start_build` | **`category`**: `gentle_ride`, `thrill_ride`, `shop_stall`, `facilities`, `prebuilt_coaster`, `custom_coaster`, `transport_ride`, `path_expansion`; `item_number` ≥ 1; `page` ≥ 1; `sync_with_ride_id` | Without `item_number`: "Listing thrill_ride options." With it: "Scanning candidate sites for Twist." | Without: the numbered catalog (§5.3), paginated when > 12 items. With: a placement menu (§5.4), or "No valid build sites found for Twist." |
| `update_ride` | **`ride_id`**; `status`: `open`, `close`, `test`; `price_dollars` 0 to 50; `name` | "Updating ride #3." | "Updated ride #3." or "Ride #3 update failed: ..." |
| `demolish_ride` | **`ride_id`** | "Demolishing ride #3." | "Demolished ride #3." or the failure. |
| `manage_staff` | **`action`**: `hire_handyman`, `hire_mechanic`, `hire_security`, `hire_entertainer`, `fire`; `staff_id`; `zone_id` ≥ 1 | "Executing staff action hire_mechanic." | "Hired a new Mechanic and assigned park patrol zones." / "Hired a new Mechanic patrolling West Sector." / "Fired staff #12." or the failure. |
| `manage_finances` | `loan_delta_dollars`; `park_entry_fee_dollars` 0 to 100; `research_focus`: `transport`, `gentle`, `coasters`, `thrill`, `water`, `shops`, `scenery`; `ad_campaign`: `free_entry`, `ride_voucher`, `half_price`, `food_voucher`, `park_ads`; `ride_id` ≥ 0 | "Updating park finances." | "Updated park finances/campaigns." or "Finance update failed: ..." |
| `furnish_area` | **`target_type`**: `ride`, `zone`, `whole_park`; `target_id`; **`item`**: `benches`, `bins`, `benches_and_bins`, `lamps`, `queue_tvs`, `repair_vandalism`; `budget_cap_dollars` 0 to 50,000 | "Furnishing zone with benches_and_bins." | "Furnished 14 tile(s) (benches_and_bins) in Central zone for $210." / "Nothing to furnish in ..." / "Budget cap ($50) too low (needs $210)." |
| `decorate_area` | **`target_type`**: `ride`, `zone`, `entrance`; `target_id`; **`style`** (scenario-unlocked enum when loaded, else 1 to 32 chars); **`density`**: `light`, `medium`, `lush`; `budget_cap_dollars` | "Decorating ride (gardens, medium)." | "Decorated ... (gardens, 22 items) for $330." If it cannot start, the reason followed by "Available styles: ...". |
| `terraform_zone` | **`zone_id`** ≥ 1; **`operation`**: `flatten_for_building`, `clear_trees`, `dig_lake`, `fill_water`, `raise_hill`, `paint_ground`; `ground_style`: `grass`, `sand`, `rock`, `dirt`, `ice`, `checkerboard`; `budget_cap_dollars` | "Terraforming zone #2 (clear_trees)." | A description with the operation count and cost, or "Nothing to terraform in ..." / "Terraform clear_trees in ... failed: ..." |
| `focus_camera` | **`target_type`**: `ride`, `zone`, `guest`, `entrance`; `target_id` | "Focusing camera on ride." | "Focused camera on ride "Twist 1"." |
| `guest_action` | **`guest_id`**; **`action`**: `rename`, `drop_in_water`, `move_to_zone`; `name`; `zone_id` ≥ 1 | "Running rename on guest #41." | "Renamed guest #41 to "Vedal"." / "Moved "Guest 41" to East Sector." / "Dropped "Vedal" into the water!" or the failure. |

Checks beyond the schema:

- `start_build`: `shop_stall` covers food/drink/souvenir stalls while `facilities` covers Toilets, Information Kiosks, ATMs and First Aid. When omitting `item_number`, optional `page` (default `1`, 12 items per page) pages large catalogs while keeping global `item_number`s so any listed item can be selected directly. `sync_with_ride_id` is only allowed with `custom_coaster` and must name an existing ride. An unknown `item_number` is refused, and the catalog is sent as context so the next try can pick a real number. `path_expansion` has no catalog and needs no `item_number`.
- `update_ride`: at least one of `status`, `price_dollars`, `name`.
- `manage_staff`: `staff_id` is required for `fire`; `zone_id` is allowed only on hire. Without `zone_id`, patrol zones are balanced automatically across unpinned staff; with `zone_id`, the hired staff member is pinned to that zone's patrol area.
- `manage_finances`: at least one argument. `loan_delta_dollars` is a change, positive to borrow and negative to repay. `ride_id` is required when `ad_campaign` is `ride_voucher` (targeting an existing ride) and disallowed for other campaigns.
- `furnish_area`, `decorate_area`: `target_id` is required when `target_type` is `ride` or `zone`.
- `decorate_area`: when the park's scenery objects have loaded at startup, `style` is registered as an enum of the scenario's available styles (e.g. `auto`, `trees`, `gardens`, `spooky`).
- Every `budget_cap_dollars` is checked against a dry run of the whole job before anything is placed.
- `guest_action` is only registered while the streamer has chaos enabled. Sent while disabled it is refused with "guest_action is disabled by stream settings." `rename` needs `name`; `move_to_zone` needs `zone_id`. Guest ids come from the `guests` report's sample.

Ids for rides, staff, guests and zones come from the `inspect_park` reports.

### 4.3 Placement (`PLACEMENT_MODE`)

| Action | Arguments | Result on acceptance | Then |
|---|---|---|---|
| `choose_site` | **`menu_id`**, **`choice`**; `name`; `price_dollars` 0 to 50; `color_theme`: `classic`, `neon`, `pastel`, `goth`, `wood`, `random` | "Building Twist at site #2." | The build outcome (below). |
| `preview_site` | **`menu_id`**, **`choice`** | "Previewing site #2: ..." | "Camera moved to site #2 for Twist (menu_id=7)." The menu stays open. |
| `cancel_build` | none | "Cancelled building Twist." | Nothing further. |

What `choose_site` leads to:

- **Success:** `Built and opened "Twist 1" (#5) for $1240 [neon theme] (already open).` Coasters and transport rides say "coaster" or "transport ride" before the name. A path expansion says "Extended park footpath (9 tiles)."
- **Custom coaster:** `Placed 4-tile station for "Custom Wooden Roller Coaster" (#6) and entered COASTER_BUILDER.` followed by the first builder force (§5.5).
- **The site changed since the menu was shown** (someone else built there): the same build is planned again at the same site. If it no longer fits: `Could not build Twist at site #2: the site changed and is no longer buildable.` A build is never moved to a different site.
- **The game refused:** `Could not build Twist at site #2: <reason>.` Anything already placed is removed.

In every case the director is back in `PARK_DIRECTOR` (or in `COASTER_BUILDER`) by the time the message arrives. A failed build does not reopen the menu; call `start_build` again.

### 4.4 Coaster builder (`COASTER_BUILDER`)

| Action | Arguments | Result on acceptance | Then |
|---|---|---|---|
| `add_element` | **`step_id`**, **`choice`** | `Adding "Medium drop" to Custom Wooden Roller Coaster.` | "Added Medium drop." or "Added ... — circuit is now closed!", and the next force. |
| `undo_elements` | **`count`** 1 to 5 | "Undoing 2 track section(s)." | "Undid 2 sections (9 pieces removed)." and the next force. |
| `tune_coaster` | `lift_speed_mph` 3 to 30; `launch_speed_mph` 5 to 100; `trains` 1 to 8; `cars_per_train` 1 to 12; `mode`: `continuous_circuit`, `powered_launch`, `reverse_incline` | `Tuning "..." settings.` | "Tuned coaster settings (lift=6mph, trains=2)." and the next force. |
| `apply_fix` | **`step_id`**, **`fix_id`** | "Applying fix #1: ..." | "Applied fix: ...." and the next force. |
| `finish_coaster` | **`name`**, **`open_immediately`**; `price_dollars`; `color_theme`; `save_td6` | `Finishing coaster "Neuro's Revenge".` | The finish message, and a return to `PARK_DIRECTOR`. |
| `scrap_coaster` | none | `Scrapping custom coaster draft "...".` | `Scrapped custom coaster draft "..." (#6).` |

Checks beyond the schema:

- `add_element` is refused once the circuit is closed ("Circuit is already closed. Call finish_coaster, tune_coaster, apply_fix, or undo_elements.").
- `undo_elements` never removes the station; with only the station placed it is refused.
- `tune_coaster` needs at least one argument. A mode the ride type does not support is reported after acceptance (`Mode "powered_launch" is not supported by Wooden Roller Coaster.`).
- `apply_fix` needs a `fix_id` from the current list.

`finish_coaster`:

- If the circuit is still open it is closed automatically along the route the builder has been keeping available. If that fails: "Could not auto-close circuit: ...".
- With only a station: "Cannot finish a coaster with only a station — add track elements first."
- A coaster that stalls, crashes or has a fatal diagnostic is refused with "Coaster failed safety check before opening: ..." unless the streamer has chaos enabled.
- Success: `Finished & opened custom coaster "Neuro's Revenge" (#6) [E=6.12 I=5.40 N=3.02] [goth theme].` With `open_immediately: false` it says "placed in test mode". A synchronized partner and a saved design are noted in the same message.

After any coaster action that fails once accepted, the draft stays open and the force is sent again with the failure as context, so Neuro can try something else.

Custom coasters need the patched OpenRCT2 build. On a stock build `choose_site` reports "Custom coaster builder requires the patched OpenRCT2 build".

### 4.5 Any mode

| Action | Arguments | Result on acceptance | Then |
|---|---|---|---|
| `resolve_event` | **`event_id`**, **`choice`** | "Resolving event #3 with option 1." | The outcome (§6). |

---

## 5. What Neuro is shown

All texts are plain lines, with numbered lists for anything to choose from. The examples use invented values.

### 5.1 The park brief

Sent as non-silent context when the connection is first made, re-sent on reconnect (`silent: false` when idle in `PARK_DIRECTOR`, `silent: true` during an active modal or force), and refreshed silently (`silent: true`) every `briefRefreshDays` game days (default `14`) while idle in `PARK_DIRECTOR`.

```
Park: Crazy Castle (OPEN) | Mar 1, Yr 1
Cash: $10000 (Loan: $10000/$30000) | Rating: 0/999 | Guests: 0
Rides/Stalls: 0 | Weather: sunny (18C)
Objective: guestsBy (by Yr 4, status=inProgress)
Top guest thoughts: hungry (x4), cantFindRide (x2)
Scenery styles: auto, trees, gardens, fountains
Controls: start_build(category[, item_number]) builds gentle_ride, thrill_ride, shop_stall, facilities, prebuilt_coaster, custom_coaster (optional sync_with_ride_id for dueling), transport_ride, or path_expansion; choose_site/finish_coaster accept color_theme.
Park ops: manage_staff (optional zone_id), manage_finances (loan, entry fee, research, ads incl. ride_voucher), update_ride, demolish_ride, furnish_area, decorate_area, terraform_zone, focus_camera, inspect_park.
```

The fifth line is `Alerts: ...` (up to three problems the park analysis found) when there are any, otherwise the top three guest thoughts, otherwise absent. `Scenery styles:` appears once scenery objects are loaded. The final two lines summarize all build categories and management actions so Neuro sees what she can do upfront.

### 5.2 Inspect reports

Sent as silent context after `inspect_park`.

- **`finances`**: cash, loan and its limit, park and company value, entry fee.
- **`guests`**: totals for lost, hungry, thirsty, toilet, tired and nauseous; the top five thoughts with the ride they are about; a sample of guests as `#id "name"`, marked `[LOST]` where true.
- **`rides`**: one line each, `#5 "Twist 1" [ride, open] price=$2.50 profit=$310 riders=412 | E=3.20 I=4.10 N=3.90`. Stalls count `sales` and facilities `visitors`.
- **`staff`**: `#12 "Handyman 1" (handyman) at tile (48,52)`.
- **`research`**: funding level, priorities, and up to fifteen invented rides.
- **`scenario`**: name, status, objective and its targets.
- **`zones`**: up to eight, `#2 North-East at (72,24) — buildable=140 tiles, traffic=12, rides=[5,6]`, plus `Available scenery styles: ...`. Zone ids are what `manage_staff`, `guest_action`, `terraform_zone`, `furnish_area`, `decorate_area` and `focus_camera` take.

### 5.3 Build catalog

Sent as silent context after `start_build` without `item_number`.

```
Available thrill_ride options (call start_build with category="thrill_ride" and item_number):
1. Twist
2. Swinging Ship
```

Coaster types read `Wooden Roller Coaster (max 110ft, loops)`, saved designs `Name (ride, 12x9, E=6.1)`, and transport rides `Monorail (2-station transport loop)`. An empty category says "No unlocked or placeable options currently available in ...".

### 5.4 Placement menu

Sent as an `actions/force` naming `choose_site`, `preview_site` and `cancel_build`, with priority `medium`.

```
state:
PLACEMENT_MODE (menu_id=7) for "Twist":
1. Tile (44,51), 2 tiles from path (score=83)
2. Tile (60,38), 1 tiles from path (elevated Z=128) (score=77)
Call choose_site(menu_id=7, choice=1..2), preview_site, or cancel_build.

query:
Choose a site for Twist (menu_id=7), preview one, or cancel.
```

There are at most five sites. Every one has already been checked against the game: the ride fits and its queue and exit paths can reach the park's paths. Site lines differ by category: a coaster station reads `Station at (40,22) facing East, 3 tiles from path, 310 clear build tiles, Z=112`; a synchronized one is prefixed `Parallel to "<partner>" —`; a path extension reads `Extend 9 path tiles from (30,40) toward (30,49) ($108)`.

### 5.5 Coaster builder state

Sent as an `actions/force` naming all six coaster actions, with priority `medium`, after every change to the draft.

```
state:
COASTER_BUILDER (step_id=4) for "Custom Wooden Roller Coaster" (Wooden Roller Coaster, OPEN ENDED, 14 tiles to station):
Sections: 3 (17 pcs, 204m) | Head: 31 mph, +22ft | Max speed: 44 mph
G-forces: +2.8G / -0.4G vert, 1.6G lat | Lift: 5 mph | Trains: 1x4 | Mode: continuous_circuit
Diagnostics:
- [WARNING] Train enters the left turn at 44 mph (2.6G lateral).
Suggested Fixes (call apply_fix(step_id=4, fix_id=<N>)):
  fix_id=1: Bank the turn
Next Elements (call add_element(step_id=4, choice=1..5)):
1. Medium drop — exit 46 mph, -30ft, 5 pcs
2. ★ Water skim — Gentle left turn — exit 29 mph, +0ft, 3 pcs
3. Small hill — exit 18 mph, +16ft, 4 pcs [WARN: stalls]
4. Close circuit back to station (+11 pcs, w/ brakes) — E=5.20 I=4.80 N=2.90

query:
Add next element to "Custom Wooden Roller Coaster" (step_id=4, sections=3).
```

How to read it:

- Every number comes from simulating the real track with the game's own physics: speed and height at the open end, the fastest point, and the G-forces so far.
- Each option's preview is the result of simulating the track **with that element added**. A `[WARN: ...]` means the simulation with it stalls, crashes, overspeeds the station or pulls dangerous lateral G.
- Every option offered still leaves a route back to the station. The closing option appears when such a route exists from where the track is now.
- A `★` marks an element that passes close to something worth passing: "Thread vertical loop", "Track near-miss", "Midway headchopper", "Water skim", or a dueling near-miss with the synchronized partner.
- Up to eight elements are offered at a time, ordered by how well they suit the draft.
- Once the circuit is closed, a `Simulated Ratings` line appears, the element list is replaced by "Circuit is closed! Call finish_coaster(...)", and the query becomes `Circuit closed for "..." (step_id=9). Tune/fix or call finish_coaster.`
- If no element fits: "No forward elements available from here; call undo_elements or scrap_coaster."

### 5.6 Forces in general

- Every force is sent with `ephemeral_context: true`.
- Only one force is active at a time; a new one replaces the old.
- If an action is still awaiting its result when a force is raised, the force frame is held back until that result has gone out, so the two never arrive out of order.
- Leaving `PLACEMENT_MODE` or `COASTER_BUILDER` drops the force on the game's side. No frame is sent to cancel it.

---

## 6. Park events

Some things interrupt Neuro with a question. Each is an `actions/force` naming only `resolve_event`, with two numbered answers and a default.

```
state:
PARK EVENT (event_id=3): Ride #5 broke down (brakes failure)!
1. Send/hire a mechanic and focus camera
2. Close the ride for now
Call resolve_event(event_id=3, choice=1..2).

query:
Respond to event #3 by calling resolve_event.
```

| Event | Raised when | Priority | Choice 1 | Choice 2 | Default |
|---|---|---|---|---|---|
| Ride breakdown | The game reports a ride broke down. | `high` | Hires a mechanic and focuses the camera on the broken ride. | Closes the ride. | 1 |
| Vehicle crash | The game reports a crash (with `rideId` resolved from the car when available). | `high` | Closes/resets crashed ride(s) (double close) and focuses camera. | Focuses camera and sends the `rides` inspection report. | 1 |
| Rain | Checked once a game day: rain, heavy rain or thunder. | `medium` | Sets umbrella prices to $20 at every Information Kiosk. | Nothing. | 1 |
| Low rating | Checked once a game day: rating under 450 with the park open. | `low` | Hires a handyman. | Nothing. | 1 |
| Low cash | Checked once a game day: cash under $200 with at least $2,000 of loan headroom. | `low` | Borrows $2,000. | Nothing. | 2 |
| Transport opportunity | Checked once a game day: transport ride invented & none built, and either ≥25% of guests are tired (≥20 guests) or a far low-traffic zone exists. | `low` | Scans 2-station transport routes and opens `PLACEMENT_MODE`. | Skips for now. | 2 |

Rules:

- **Events only interrupt a quiet park.** Nothing is raised while a menu or draft is open, a build is running, actions are pending, another force is active, or another event is unanswered. An event that cannot be raised is dropped, not held.
- **Superseding mode transitions dismiss unanswered events.** If Neuro enters `PLACEMENT_MODE` or `COASTER_BUILDER` while an event is open, `activeCrisis` is cleared cleanly alongside the replaced force so it cannot linger or block future events.
- **Timeout.** If no `resolve_event` arrives within 15 seconds, the default is applied and Neuro is told: `[Event #3 timed out -> default #1] Hired a new mechanic and assigned park patrol zones. Focused camera on ride "...".`
- **Cooldown.** The same kind of event is not raised again for 60 seconds (per ride, for breakdowns and identified crashes).
- The outcome is sent as silent context, the same sentence the matching action would produce.

---

## 7. The streamer's side

What the streamer does in the web console reaches Neuro in these ways:

| Console action | What Neuro receives |
|---|---|
| A typed note | Non-silent context: `[Stream note]: <text>` |
| Chaos on or off | `guest_action` is registered or unregistered. |
| Override: choose a site | Silent context: `Operator built Twist: <build outcome>` |
| Override: cancel placement | Silent context: `Operator cancelled placing Twist.` The force is dropped. |
| Override: scrap the coaster | Silent context with the scrap message. The force is dropped. |
| Override: open or close a ride, hire staff, open the park, pause, game speed | Nothing. These appear in the console's activity log only. |

Overrides run on the same queue as Neuro's actions. The console also shows whether Neuro is connected and a log of every action received, every reply, and every engine outcome.

Chaos mode changes two things for Neuro: `guest_action` exists, and `finish_coaster` will open a coaster that fails its safety check.

When running in Twin-Neuro (`--versus`, `--evil-sdk`, `--mock-evil`) or `--attach` mode, each agent runs its own `ParkDirector` with identical Neuro SDK action schemas while sharing the park: menu/draft sites are soft-reserved between agents (`reserve_site`), ride breakdown/crash events route to the agent that owns the ride, and the web console adds per-agent chaos toggles, targeted/broadcast nudges, ride ownership attribution, and camera spotlight controls.

---

## 8. Testing against the integration

- **`MockDirector`** (`--mock`, and the benchmark) is a Neuro SDK **server** in the same process. The orchestrator connects to it exactly as it would to Neuro, so it uses no private route into the director. It plays a fixed opening and then loops: browse, build, hire, borrow, advertise, furnish, decorate, inspect. It answers every force.
- **Gary** is started with `scripts/gary.sh` and listens on port 8000.
- **`tests/helpers/mock-neuro-server.ts`** is the test double: it records every frame, sends actions (`sendAction(id, name, args)`), and waits for a frame matching a predicate. `tests/neuro-director.test.ts` and `tests/coaster-builder.test.ts` cover registration, mode rules, argument handling, ordering and reconnects; the live tests drive whole builds through it.

To watch the exchange by hand, run `npm start -- watch --mock` and open the console at `http://127.0.0.1:4185`: its activity log shows each action in, each result out, and each report.

---

## 9. Known limits

- **Offline context queue is bounded.** When the Neuro socket drops, up to `maxQueuedContexts` (20 by default) unsent `context` messages are buffered and flushed on reconnect; older queued messages are dropped if a disconnect lasts long enough to exceed the buffer, and in-flight `action/result` replies from before the drop are never resent.
- **Guest actions target sampled guests only.** `guest_action` requires a `guest_id` that appears in the `inspect_park("guests")` sample (up to 8 guests, prioritized by urgent needs or lost status) and fails with `Guest #id not found in recent sample` otherwise.
- **`ride_breakdown` choice 1 always hires a new mechanic.** It does not dispatch an already-hired mechanic specifically to the broken ride (the game engine dispatches nearby mechanics automatically).
- **Non-square landscaping surface paints and addition removals fall back to direct execution.** Supported single-tile/square landscaping (`clear_scenery`, `land`, `water`, `scenery`), `ride_voucher` campaigns (`new_campaign.ride_dropdown`), and `guest` pickup/placement (`move_to_zone`, `drop_in_water`, with a direct-`PLACE` safety net if the world click misses) all drive OpenRCT2's native windows; non-square `surfacesetstyle` patches and `footpathadditionremove` fall back directly.

---

## 10. Where the code is

Paths are under `packages/orchestrator/src/`.

| Concern | File |
|---|---|
| SDK frames, reconnect, force bookkeeping | `neuro/client.ts`, `neuro/types.ts` |
| Action names, descriptions, schemas | `director/schemas.ts` |
| Argument validation | `director/validate.ts` |
| Each action's checks and what it runs | `director/action-handlers.ts` |
| Modes, queues, forces, events, operator overrides | `director/park-director.ts` |
| Brief, reports, catalog, menu and builder state texts | `director/presenter.ts` |
| Result sentences | `director/messages.ts`, `coaster/messages.ts` |
| What the actions do in the game | `director/live-engine.ts`, `director/live/` |
| The mock Neuro | `director/mock.ts` |

To add or change an action, follow [development-guide.md](development-guide.md) §5.1.
