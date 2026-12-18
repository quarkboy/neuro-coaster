# Neuro Integration

How Neuro-Coaster talks to Neuro: the SDK frames it sends and expects, every action with its arguments and replies, the state texts Neuro is shown, and the rules that decide what is accepted when. It describes the code as it is; [PLAN.md](../PLAN.md) §4 holds the design in brief.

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
| `actions/register` | After `startup`, on availability or schema changes, and in answer to `actions/reregister_all`. | `{ actions: [{ name, description, schema? }] }` |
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
| `shutdown/graceful` | With `wants_shutdown: true`: queued work finishes, an open placement menu is cancelled, an open coaster draft is scrapped, then `shutdown/ready` is sent and the process exits. |

Anything else is ignored.

### Reconnecting

When actions are ready at connection time, the client waits up to 500 ms after startup for the peer to request registration. An early request completes that first registration. Later requests always receive the full current catalog. Context and forced choices follow registration.

If the socket drops, the client retries every 1.2 seconds until it is closed. While disconnected, `sendContext` messages (work outcomes and reports) are queued in a bounded buffer (latest 20 by default). On reconnect it sends `startup`, registers the active catalog, flushes any queued context messages, re-sends the force that was active, if any, and asks the director to refresh the park state and send a fresh brief (§5.1). Actions that were awaiting an `action/result` when the socket dropped are forgotten; their immediate acks are not sent later.

`watch` and `headless` do not wait for Neuro: the game starts, the HUD says "Waiting for Neuro SDK...", and the brief goes out when the connection is made. With `--mock` the session waits for the built-in mock, which is there at once.

---

## 2. The conversation model

### Answer first, then act

Every `action` gets its `action/result` immediately, before anything slow happens in the game. The result says whether the action was **accepted**, not whether it worked. What it did arrives afterwards as a `context` message.

```
Neuro  -> action        update_ride {"ride_id": 3, "price_dollars": 2.5}
game   -> action/result success=true  "Updating ride #3. Queued (1/4). Wait for done #a7 before sending more."
game   -> context       "Updated ride #3."            (silent)
game   -> context       "update_ride done #a7. 0 queued or executing. Check the outcome above." (silent)
game   -> context       "Motor ready. Queue empty. Choose your next action." (non-silent)
```

So `success: true` means "valid, and now queued". A later context can still report failure ("Ride #3 update failed: ..."). If accepted work throws unexpectedly, Neuro is told "Failed to complete <action>: <reason>".

`success: false` means nothing was done. The message says why, and where possible what to do instead.

For edits with a queue receipt, match the final `done` message to the SDK request ID before issuing dependent edits. The example uses request ID `a7`. Completion means the operation has ended, including when the game rejected the change. A report read while the edit is running can still show the previous state.

### One thing at a time

An outcome can arrive while the writer is still refreshing the park. Wait for readiness or the next menu before issuing a dependent edit. Automatic patrol work after construction, demolition and path repairs can start during a quiet interval after readiness. It yields to a queued action at a safe checkpoint and replans from the actual painted tiles. Its ordinary completion is silent.

See the [action completion audit](action-completion-audit.md) for measured timing, patrol delays and interruption limits.

Game edits, camera moves, operator overrides and event timeouts run one at a time. By default up to four independent SDK writes can wait or run. Only one request per group can be outstanding. The groups are staff, ride updates and service, finances, guests, camera and opening the park. One mechanic dispatch and one litter cleanup can queue behind each other. Other staff changes reserve both roles.

A valid answer to the active park event has one reserved slot even during exclusive work or when the queue is full. Acceptance cancels the timeout. The answer runs after earlier work and is skipped if a placement or builder menu opened first.

Other writes require an empty queue and reserve it through completion. This includes site searches, previews, construction, both draft editors, demolition, paths, land and scenery. A conflicting request receives an immediate failure and will never run. Wait for the result or next choice before trying again. For example, after choosing a lift, wait for the next builder prompt and choose from its new list. Never predict the next step number or reuse the previous menu. Operator actions that consume a placement or draft also refuse while work is pending.

`inspect_park` can read the park during a build, a menu or a maintenance job. Up to four inspections can run concurrently. Reports show the current state, including partially painted patrols, and leave any pending choice intact. `stop_work` bypasses the queue to request a cooperative stop. The next edit still waits for the active tool to finish its current gesture or dependent group.

### Checks, in order

An incoming action is refused at the first of these that fails:

1. The director is stopped.
2. The action name is unknown.
3. A build is in progress and the action needs the motor.
4. The action is not valid in the current mode (§3).
5. The applicable report or write limit has been reached, or the write conflicts with pending work.
6. The arguments do not match the action's schema (§4.1).
7. The action's own checks (stale `menu_id`, unknown ride, and so on).

### Stale choices

Numbered choices are only meaningful against the list they came from, so each list carries an id that must be sent back:

| Id | Guards | Changes when |
|---|---|---|
| `menu_id` | `choose_site`, `preview_site` | Every new placement menu. |
| `step_id` | `add_element`, `apply_fix`, `edit_ride` | Every change to the corresponding draft. |
| `event_id` | `resolve_event` | Every new park event. |

A wrong id is refused and the reply names the current one, for example "Stale menu_id (active menu_id is 7)."

### Context messages

After work finishes in park director mode, one non-silent `Motor ready. Queue empty. Choose your next action.` follows the last receipt once the motor, writers and reports are idle. A standalone inspection also prompts a follow-up. An active decision uses its existing force instead. Read the preceding outcome to distinguish success, failure and partial work.

Almost all context is sent with `silent: true`: it informs Neuro without prompting her to speak (including periodic idle brief refreshes). Other non-silent messages include the startup brief, a reconnect brief when idle in `PARK_DIRECTOR`, and a note typed by the streamer.

---

## 3. Modes

The director enforces four modes locally and registers three action catalogs. Park management and placement share one catalog so browsing, previewing, cancelling and ordinary builds leave registrations alone. Opening a custom draft switches to its builder catalog before the first forced choice. Finishing or scrapping restores the current park catalog. Each switch withdraws obsolete names and registers newly available definitions in batches. Shared actions stay registered. A piece, undo, failed finish, event or refreshed prompt alone never changes catalogs. Reconnects replay the current catalog before the outstanding force.

| Mode | Entered by | Accepted actions | Left by |
|---|---|---|---|
| `PARK_DIRECTOR` | Start, and the end of the other modes. | `set_game_speed`, `inspect_park`, `open_park`, `manage_paths`, `manage_land`, `stop_work`, `start_build`, `update_ride`, `service_ride`, `demolish_ride`, `manage_staff`, `manage_finances`, `furnish_area`, `decorate_area`, `terraform_zone`, `focus_camera`, `guest_action` (if enabled) | `start_build` finding sites. |
| `PLACEMENT_MODE` | `start_build` with an item, once sites are found. | `choose_site`, `preview_site`, `cancel_build` | `choose_site`, `cancel_build`, or an operator override. |
| `RIDE_BUILDER` | `choose_site` after selecting `custom_ride` with `design="draft"`. | `edit_ride` | Successful finish, scrap or operator scrap. |
| `COASTER_BUILDER` | `choose_site` on a `custom_coaster` menu, once the station is placed. | `add_element`, `undo_elements`, `tune_coaster`, `apply_fix`, `finish_coaster`, `scrap_coaster`, `manage_staff` | `finish_coaster` succeeding, `scrap_coaster`, or an operator override. |

`inspect_park` is accepted in every mode. `stop_work` applies only during maintenance.

An action sent in the wrong mode is refused with a message naming what is open:

- In `PLACEMENT_MODE`: `Placement menu #7 for Merry-Go-Round is open. Call choose_site, preview_site, or cancel_build first.`
- In `COASTER_BUILDER`: `Coaster builder is active for "Custom Wooden Roller Coaster" (step_id=4). Use the current builder choices.`
- A placement action with no menu: `No placement menu is currently open. Call start_build(category, item_number) first.`
- A coaster action with no draft: `No custom coaster draft is active. Call start_build(category="custom_coaster", item_number) first.`

`PLACEMENT_MODE`, `RIDE_BUILDER` and `COASTER_BUILDER` are also steered with `actions/force` (§5), which is dropped when the mode is left.

### Simulation clock

In park mode, `set_game_speed` uses the multiplier printed on the toolbar. For example, `{"multiplier":4}` requests 4×. A multiplier of 0 pauses the game. Choosing a positive multiplier resumes an SDK pause. Only the operator can release an external pause. The park brief and `inspect_park` scenario report show the current clock. Motor speed is independent.

For a numbered `custom_coaster`, time stops by default during site selection and between track decisions. To leave the clock running, send `{"category":"custom_coaster","item_number":1,"keep_running":true}` to `start_build`. Other placement menus and ride drafts follow `--auto-pause`. Committing a site releases an SDK pause. OpenRCT2 needs time to run during actual construction and staff work. The builder pauses again for the next decision, including a refused finish. Finishing, scrapping or cancelling releases the builder's pause. A console pause or resume takes precedence.

Outside building modes, a paused park gets a reminder after 30 real seconds, then after additional waits of 60, 120, 240, 480 and 600 seconds. Further reminders stay ten minutes apart. The regular world refresh checks the clock even when game days have stopped. Busy work, a pending choice or disconnection defers the reminder. An SDK pause gets a non-silent reminder so an agent with auto-act disabled can resume. External pauses get silent notices. The director never resumes the park on a timeout.

---

## 4. Actions

### 4.1 Argument rules

The director validates arguments against the registered JSON schema. Handlers also check combinations of fields, permissions and current park state. A valid request can still fail during planning or execution.

- Schemas are flat: an object of scalar properties. No nesting, no arrays.
- Unknown arguments are refused: `Unknown argument "colour"; allowed: menu_id, choice, name, price_dollars, color_theme.`
- `null` and absent mean the same thing. The director accepts unambiguous decimal and boolean strings for typed fields and unique case-insensitive enum matches. Names stay strings. Bounds, required fields and park rules still apply.
- Consecutive identical rejections get a retry count and a reminder to change the request. Each request still receives its own result. An accepted request or reconnect clears the count.
- Strings are trimmed before length checks. Names are 1 to 32 characters.
- Integers must be whole numbers; `3.0` passes, `3.5` does not.
- Money is always in **dollars**, in arguments ending `_dollars`, and is rounded to ten cents.
- Dynamic lists (unlocked rides, sites, coaster elements, fixes) are never schema enums. They are numbered lists in a context or state text, chosen by number.

Validation messages are of the form "`x` must be an integer.", "`x` must be one of: a, b, c.", "`x` must be at least 1.", "Missing required argument "x"."

### 4.2 Park management (`PARK_DIRECTOR`)

Each row gives the arguments (required ones in bold), the immediate result, and the context that follows.

| Action | Arguments | Result on acceptance | Then |
|---|---|---|---|
| `set_game_speed` | **`multiplier`** 0, 1, 2, 4 or 8 | Pausing game or changing game speed. | Checks the actual clock after execution. |
| `open_park` | none | Opening park. | Checks permission and verifies the gate. Only the operator can close the park. |
| `inspect_park` | **`topic`**: `finances`, `attendance`, `retention`, `guests`, `rides`, `operations`, `staff`, `paths`, `research`, `scenario`, `zones`, `scenery`; `page` ≥ 1, optional `style` and `search` for scenery | "Inspecting rides." | The report (§5.2), paginated for long `rides`, `staff`, `research`, `scenery`, or `zones` lists. |
| `start_build` | **`category`**: `gentle_ride`, `thrill_ride`, `shop_stall`, `facilities`, `custom_ride`, `prebuilt_coaster`, `custom_coaster`, `transport_ride`, `path_expansion`; `item_number` ≥ 1; `page` ≥ 1; `sync_with_ride_id`, `design`, `prefer_tunnels`, `keep_running` | Without `item_number`: "Listing thrill_ride options." With it: "Scanning candidate sites for Twist." | Without: the numbered catalog (§5.3), paginated when > 12 items. With: a placement menu (§5.4), or "No valid build sites found for Twist." |
| `update_ride` | **`ride_id`**; `status`: `open`, `close`, `test`; `price_dollars` 0 to 50; `name` | "Updating ride #3." | "Updated ride #3." or "Ride #3 update failed: ..." |
| `demolish_ride` | **`ride_id`** | "Demolishing ride #3." | "Demolished ride #3." or the failure. |
| `service_ride` | **`ride_id`**, **`action`**, `station`, `minutes`, `dispatch`, `trains`, `cars_per_train`, `max_cost_dollars` (see below) | Checking a ride | Reports station access, quotes a job or applies maintenance and capacity changes. |
| `manage_land` | **`action`** (`survey`, `buy` or `cancel`). Survey accepts `zone_id`. Buy requires `quote` and `max_cost_dollars`. | Land survey or purchase | Compares existing space with nearby parcels. A purchase reports verified ownership. |
| `manage_paths` | **`action`** (`close`, `reopen`, `remove` or `reconnect`) and **`id`** (string from the paths report) | Checking guest paths. | Reports changed access and sign IDs. |
| `stop_work` | `{}` | Acknowledges a stop request or reports no active job. | Completed edits remain in the park. |
| `manage_staff` | **`action`**: `hire_handyman`, `hire_mechanic`, `hire_security`, `hire_entertainer`, `fire`, `assign_patrol`, `expand_patrol`, `clear_patrol`, `auto_patrol`, `preview_patrol`, `rebalance_cleaners`, `clean_litter`, `hire_cleanup`, `dispatch_mechanic`; `count` (1–8 for automatic handyman hires), `ride_id`, `staff_id`; `zone_id` ≥ 1 | "Executing staff action hire_mechanic." | "Hired a new Mechanic and assigned park patrol zones." / "Hired a new Mechanic patrolling West Sector." / "Fired staff #12." or the failure. |
| `manage_finances` | `loan_delta_dollars`; `park_entry_fee_dollars` 0 to 100; `research_funding` 0 to 3, `research_focus`: `transport`, `gentle`, `coasters`, `thrill`, `water`, `shops`, `scenery`; `ad_campaign`: `free_entry`, `ride_voucher`, `half_price`, `food_voucher`, `park_ads`, `ride_ads`; `campaign_weeks` 2 to 6; `ride_id` ≥ 0 | "Updating park finances." | "Updated park finances/campaigns." or "Finance update failed: ..." |
| `furnish_area` | **`target_type`**: `ride`, `zone`, `whole_park`; `target_id`; **`item`**: `benches`, `bins`, `benches_and_bins`, `lamps`, `queue_tvs`, `fountains`, `repair_vandalism`. Optional `mode` (`add`, `restyle`, `remove`), `style` (`auto`, `classic`, `rustic`, `playful`), `density` (`light`, `medium`, `lush`), `priority` (`auto`, `comfort`, `cleanliness`); `budget_cap_dollars` 0 to 50,000 | "Furnishing zone with benches_and_bins." | "Furnished 14 tile(s) (benches_and_bins) in Central zone for $210." / "Nothing to furnish in ..." / "Budget cap ($50) too low (needs $210)." |
| `decorate_area` | **`target_type`**: `ride`, `zone`, `entrance`; `target_id`; **`style`** (scenario-unlocked enum when loaded, else 1 to 32 chars); optional `mode` (`add`, `restyle`, `recolor`, `remove`), `color_theme`, `layout` (`auto`, `border`, `clusters`, `centerpiece`, `grove`, `flowerbed`, `avenue`, `garden`, `plaza`, `promenade`, `statue_garden`, `gateway`), `creativity`, `object_id`, `quantity`, `placement` (`auto`, `ground`, `under`, `above`, `water`, `stacked`), `sign_text` (1–32 characters); **`density`**: `light`, `medium`, `lush`; `budget_cap_dollars` | "Decorating ride (gardens, medium)." | "Decorated ... (gardens, border, 20 items) for $330." If it cannot start, the reason followed by "Available styles: ...". |
| `terraform_zone` | **`zone_id`** ≥ 1; **`operation`**: `flatten_for_building`, `clear_plants`, `clear_trees`, `dig_lake`, `fill_water`, `raise_hill`, `paint_ground`; `ground_style`: `grass`, `sand`, `rock`, `dirt`, `ice`, `checkerboard`; `tile_x`, `tile_y`, `budget_cap_dollars` | "Terraforming zone #2 (clear_trees)." | A description with the operation count and cost, or "Nothing to terraform in ..." / "Terraform clear_trees in ... failed: ..." |
| `focus_camera` | **`target_type`**: `ride`, `zone`, `guest`, `entrance`; `target_id` | "Focusing camera on ride." | "Focused camera on ride "Twist 1"." |
| `guest_action` | **`guest_id`**; **`action`**: `rename`, `drop_in_water`, `move_to_zone`; `name`; `zone_id` ≥ 1 | "Running rename on guest #41." | "Renamed guest #41 to "Vedal"." / "Moved "Guest 41" to East Sector." / "Dropped "Vedal" into the water!" or the failure. |

Checks beyond the schema:

- `start_build`: `shop_stall` covers food/drink/souvenir stalls while `facilities` covers Toilets, Information Kiosks, ATMs and First Aid. When omitting `item_number`, optional `page` (default `1`, 12 items per page) pages large catalogs while keeping global `item_number`s so any listed item can be selected directly. `sync_with_ride_id` is only allowed with `custom_coaster` and must name an existing ride. An unknown `item_number` is refused, and the catalog is sent as context so the next try can pick a real number. `path_expansion` has no catalog and needs no `item_number`.
- `update_ride`: at least one of `status`, `price_dollars`, `name`.
- `inspect_park(topic="operations")` lists eight exceptions per page, most urgent first. It separates the walk to a queue from the route back from an exit. A station served only by another transport ride may lack a walking route by design. Check before building.
- The report flags two observed breakdowns in the last game month, downtime of at least 20%, reliability below 50%, and queues shorter than half their target. A wait of at least ten minutes plus fewer than five customers served over one to two weeks of open operation suggests low throughput. These are observations during the current session. Breakdowns between updates can be missed.
- Start with `service_ride(ride_id=3, action="inspect")` for maintenance, dispatch, vehicle counts, station numbers and queue details. Mini golf reports station access and queue details. It has no train, dispatch or inspection interval controls. Shops and facilities use `update_ride`.
- Set `action="inspection"` with `minutes` of 10, 20, 30, 45, 60 or 120. For tracked rides, `action="dispatch"` accepts `dispatch="quick"` (any load, 5–15 seconds), `"balanced"` (half, 10–30 seconds) or `"full"` (full, 15–60 seconds).
- Close and empty the ride before `trains` or `refurbish`. Quote `extend_queue` while open, then close the ride before building. Passengers can finish riding while the queue is extended. For tracked rides, supply `trains`, `cars_per_train` or both. Test or reopen separately with `update_ride` and inspect actual counts because station limits can reduce the request.
- `repair_entrance`, `repair_exit` and `extend_queue` accept a zero-based `station` (default 0). They add up to 24 tiles, leaving old paths and scenery in place. They cannot replace a missing building. For these jobs and `refurbish`, omit `max_cost_dollars` to get a quote. Repeat with a spending cap to authorize a fresh plan and cost check.
- For an overgrown sector use `terraform_zone(zone_id=15, operation="clear_plants", budget_cap_dollars=480)`. This targets eligible trees and shrubs throughout the sector. Each multi-tile tree belongs to the sector containing its origin. The spending cap can leave some plants standing. A local tree-removal ban disables both clearing operations.
- Site menus list vegetation removal counts and prices when a build requires them. Selecting such a site authorizes those removals, including a whole tree when the route crosses part of it. The game checks the path again once the plants are gone. Clearance costs are separate from construction and remain spent if construction fails. Ride access repairs first try preserving all scenery. If only a route through vegetation fits, the quote reports clearance separately, and the repair checks path cost against the remaining spending cap.
- For a plant blocking a proposed site, use `terraform_zone(zone_id=21, operation="clear_trees", tile_x=40, tile_y=60, budget_cap_dollars=240)`. The coordinates are map tiles. Neuro checks up to three tiles in each direction within that zone, nearest first, and clears up to 36 tiles containing only known trees or shrubs as small scenery. The brush skips paths, entrances, tracks, walls, mixed props and her own decorations. Each targeted request can also remove the nearest overlapping stock multi-tile tree as one object, including its parts beyond the patch on owned land. The plugin checks its identity and footprint again before removal. Omitting both coordinates keeps the broader zone tool, which can remove ornaments too. Scan for sites again after clearing.
- Use `manage_land(action="survey")` before expanding. An optional zone biases the search. Each quote covers one adjoining 1×1, 3×3 or 5×5 square of land or construction rights. The survey describes nearby dry, sloping and wet tiles. Distances are straight grid distances to paths or the gate. A parcel can still contain obstructions or need an access route.
- Use `manage_land(action="buy", quote=2, max_cost_dollars=400)` only after checking the current offer. A new survey or `manage_land(action="cancel")` discards prior offers. Cancel cannot reverse a completed purchase. Search again with `start_build` after buying. When the approach ends at the gate, try `start_build(category="path_expansion")` first.
- `dispatch_mechanic` requires `ride_id`. Omit `zone_id`. With one placed mechanic on repair duty covering a usable exit, `staff_id` is optional. With multiple candidates, select a listed ID. Dispatch rechecks breakdown status and coverage when the queued action runs. Other staff actions reject `ride_id`. A blocked exit drop can use a directly connected non-queue tile. Placement alone does not confirm a repair.
- `terraform_zone` accepts a pair of tile coordinates only for `clear_trees`. This limits vegetation removal to within three tiles of the obstruction. Without the pair this operation clears small scenery across the zone.
- To hire a crew, send `manage_staff` with `{"action":"hire_handyman","count":4}`. Each hire uses the staff window. Automatic routes are divided once after hiring. Omit `count` for one hire. A specific `zone_id` applies to a single hire. If the game refuses a hire, the batch stops and reports how many joined. Those workers stay hired and receive routes.
- Use `manage_staff` with `staff_id` to fire a worker or change a handyman’s patrol. Hire with an optional `zone_id` to pin a patrol. For handymen, `assign_patrol` replaces the patrol with the highest-workload connected paths in that zone. `expand_patrol` adds a zone and a shortest walking connection. Both require `zone_id`. A patrol needs two connected tiles to keep the worker inside. A lone path tile on the zone boundary includes one connected neighbor. Empty or unreachable sectors are rejected. `clear_patrol` lets the handyman roam and `auto_patrol` returns him to automatic assignment. These choices are stored in the park.
- The initial controls brief for a no-money park notes that there are no wages and gives the handyman batch limit. The game’s staff limit still applies.
- Use `preview_patrol` with a handyman and zone to see projected coverage and automatic route sizes before assigning. `rebalance_cleaners` takes no IDs. It first tries extending connected routes and splitting a busy route for a new hire. When this would leave a route above 130% of average workload or cannot cover the network, it repartitions automatic routes. Pinned and roaming choices are retained. The result compares actual tile assignments, including reroutes of the same size, and reports excluded workers and unchanged routes. Automatic workers may share connecting paths with pinned workers.
- `inspect_park(topic="staff")` reports up to three hotspots ranked by persistent items, recurrence and size. A recurring sector has at least three items in both samples roughly a week apart and at least one new observation. Staff reports show persistent items outside sweeping patrols, recent service and changes in each stable patrol’s backlog. A non-declining backlog of at least ten at both samples can surface an eligible roaming sweeper for optional automatic assignment. Persistence starts after 4,096 observed game ticks. Shared items count once in the park and once per covering patrol. The director warns when the backlog crosses above 40.
- While running, use `manage_staff(action="clean_litter", zone_id=19)` to move one sweeping handyman to up to six visible items, longest observed first, breaking ties by local density. A roaming worker is preferred and assigned workers stay in their patrol. Both IDs are optional. `hire_cleanup` explicitly hires a new roaming worker on regular wages when eligible targets exist. Repeat with `clean_litter` and the returned `staff_id` to avoid another hire. The worker remains employed until fired and can join automatic routes via `auto_patrol`. The result reports drops, observed target disappearances and the selected worker’s sweep counter separately. Other workers can remove targets too.
- Start with `inspect_park({"topic":"paths"})` before painting a large park. It ranks branches, loops and districts by navigation complaints in nearby map cells, then by area. Cells can overlap. A complaint near a path does not prove that path caused it. Check the number of signs, junctions and dead ends before closing anything.
- The planner follows individual path levels, slopes and one-way signs. It preserves outward and return routes for shops, facilities, ride access and queues, including closed rides. A redundant section can include a plaza. Each proposal excludes at least three tiles and needs at most twelve signs. The planner checks that guests already behind signs can still get out.
- `manage_paths({"action":"close","id":"<detour ID>"})` buys researched signs, rechecks the proposal, then blocks entry. If the observed coverage differs from the preview, the director attempts to undo the closure. Inspect paths again to compare nearby and park-wide complaints after guests have had time to move. Check weekly departures in `attendance` as well.
- `manage_paths({"action":"reopen","id":"<detour ID>"})` removes a complete group placed in this session. `manage_paths({"action":"reopen","id":"0"})` removes a single owned sign. A partial reopening or restart leaves the remaining signs individually accessible but discards the group comparison.
- Compare local counts and the park-wide complaint rate after at least one game week. The park brief recommends reviewing a closure if nearby complaints rise by more than three or the park-wide rate rises by more than two percentage points. These are decision aids. A guest can move into another cell without finding the exit. Neuro chooses whether to reopen.
- `manage_paths({"action":"remove","id":"<closure ID>"})` permanently removes an entire eligible closed section after the trial week. It requires the original signs, an unchanged route, no worsening warning and bare path tiles. A sign ID alone cannot authorize removal. The planner checks destinations again. The plugin checks for reservations, people anywhere in the section and changes to the remaining paths before each removal. If someone enters mid-job, Neuro waits up to four seconds in total and rechecks before retrying. Occupied previews stop immediately. A refusal leaves completed work in place and retains signs. Inspect paths before deciding whether to reopen. A successful job removes its signs.
- Saved coaster sites can cross existing paths where every track piece clears every deck. A site labelled `reroute paths` includes the replacement cost and tile counts. Choosing it authorizes up to four bare path removals and a bypass of up to twelve tiles. The builder lays the bypass first, checks actual guest routes in both directions and station access, then removes one unoccupied tile at a time. Completed path edits survive a failed ride build. Queues, multi-level paths, furnished paths and signed approaches are protected.
- If construction leaves a gap with a safe route, a single `manage_paths` force supplies a quoted `repair-…` ID after motor work finishes. Use `reconnect` with that ID. The route is checked again before execution. Inspect paths for a revised ID after a failed repair. Repair IDs are session-local. Successful repairs refresh staff patrols.
- `manage_paths({"action":"reconnect","id":"<fence ID>"})` opens a specific low mesh fence between adjacent level paths, then reapplies the same surface to refresh the edges. The survey offers either a missing station connection or two bare dead ends where the estimated walk to the gate drops by at least 24 steps. The latter requires a physical detour even when ignoring one-way signs. Connections are ranked by navigation complaints in cells centered within 12 tiles of the fence. A cell can count for multiple options. Inspect again after each opening. These are permanent fence removals. Inspect operations before opening the ride. If the second step fails the fence may already be gone. For longer gaps, request a `service_ride` quote for the indicated station by omitting `max_cost_dollars`. Recheck after each repair since one shared link may serve multiple rides.
- Staff can walk past no-entry banners. Coverage and automatic routes count guest-accessible paths. Emergency litter pickup can still target physically connected paths behind signs. The staff report highlights isolated litter by zone and items without a matching path height. A roaming cleaner can sweep isolated paths. If the last drop was isolated, the director attempts to return the cleaner to a connected path. Check the result before moving on. After closing or reopening, use `manage_staff({"action":"rebalance_cleaners"})` to repaint existing automatic routes.
- Progress messages begin with `Work:`. The first progress update explains how to interrupt. During the same job, later updates carry only the current checkpoint. Reconnecting during active work gives the latest checkpoint and reminder, unless a stop is already pending. Nested tasks share the outer job's reminder. Completion and queue readiness remain separate.
- With a single interruptible job in progress, a valid `clean_litter`, `hire_cleanup` or `dispatch_mechanic` request can reserve the next turn. The active gesture finishes before the new action starts. New rating or litter alerts can interrupt other maintenance. Handyman assignments from hires, manual painting and explicit rebalancing continue through those alerts. Background patrol updates still yield. Check the outcome for partial edits.
- A roaming sweeper can automatically make one temporary visit to persistent litter per park per game week. The visit leaves all patrol masks intact. Staff reports count previous litter items that disappeared from a sector even when assignments changed. Path edits can also remove litter.
- `stop_work` applies to patrol painting and larger furnishing, decoration and terrain jobs. A stop retains completed changes and can leave coverage gaps. Inspect staff, handle the emergency, then rerun `rebalance_cleaners` for automatic routes or repeat a manual assignment by worker and zone. Recheck the area before ordering more scenery. The console option **Normal Speed During Maintenance** defaults off. When enabled, accelerated play drops to normal for these jobs and returns to the previous speed on completion or interruption unless the game speed changed in the meantime.
- Automatic handymen split reachable park paths, including connected queues. Workload increases with guest density, litter, bins, food and drink outlets and high-nausea exits. Automatic routes avoid pinned paths except for walking connections needed for coverage or to correct a severe workload imbalance. Mechanics are assigned separately. When there are more isolated path networks than available workers, check the staff report for gaps.
- `manage_finances`: at least one argument. `loan_delta_dollars` is a change, positive to borrow and negative to repay. `ride_id` is required when `ad_campaign` is `ride_voucher`, `ride_ads` or `food_voucher` and silently ignored for explicit `park_ads`, `free_entry` or `half_price` campaigns. For example, `{"ad_campaign":"park_ads","ride_id":0}` advertises the park. Ride #0 remains a valid target for ride ads. A duration alone never starts a campaign. For `food_voucher`, select an open food or drink stall by its ride ID. The voucher covers that product at all sellers. Gate-priced parks can advertise rides even when rides are free. Campaigns default to two weeks and are paid up front. Setting only `research_funding` preserves the current priorities. Use 0 to stop spending, 1 for minimum, 2 for normal or 3 for maximum. Choosing a focus alone sets normal funding.
- `furnish_area`, `decorate_area`: `target_id` is required when `target_type` is `ride` or `zone`.
- Omit the optional settings to fill gaps at medium density. `auto` matches the most common variant of each furniture type in the target. `classic` favors standard park furniture, `rustic` favors log or stone benches and themed bins, and `playful` favors novelty designs. New placements fall back to available variants. The `fountains` item places jumping fountains, with jumping snowballs preferred for `playful` when unlocked.
- Use `mode="restyle"` with a named style to change existing furniture of the chosen kind in place. Already matching items and categories without a matching variant are skipped. `mode="remove"` removes the chosen kind across all styles in the target. Density only affects new placements. A lighter density leaves existing furniture alone.
- For `benches_and_bins`, omit `priority` or use `auto` to follow local demand. When both items fit, automatic jobs switch after at most two consecutive placements of one kind. Choose `comfort` for two benches then a bin, or `cleanliness` for two bins then a bench. The pattern repeats while both are eligible. Other jobs ignore this preference.
- Guest traffic guides placements. Tired or nauseous crowds, vomit, and exits of high-nausea rides raise seating priority. Litter and food or drink stalls raise bin priority. Queue TVs favor longer waits and longer queues. A ride-specific TV job follows its linked queue even beyond the station area.
- `furnish_area` plans up to 36 items per call. It measures spacing along connected paths, including ramps and furniture just outside the target. At medium density, two benches or two bins need four path steps between their positions. A bench and a bin need two. Lamps need three steps from other lamps and queue TVs need two from other TVs. Crossings on separate levels have independent coverage. Repeat the action to cover larger parks. Once no eligible gaps remain the job spends nothing.
- `repair_vandalism` restores each damaged item in place using its original object, including themed variants. It skips items whose object is unavailable.
- `decorate_area`: The style menu follows research and scenario restrictions. Each job rechecks the chosen style before placing anything. If the game cannot verify any buildable scenery styles, the action is hidden.
- To browse, send `inspect_park` with `{"topic":"scenery","style":"mine","search":"barrel"}`. Both filters are optional. Search matches any part of a row regardless of case. Each page lists up to ten unlocked objects with their roles, identifiers and estimated prices where available.
- For example, if the catalogue lists the barrel, send `decorate_area` with `{"target_type":"entrance","style":"auto","density":"light","object_id":"rct2.scenery_small.tbr1","quantity":2}`. An explicit ID selects that object even if it is a construction part. The planner never substitutes another object. Use a single-category layout and add mode. Quantity defaults to one and accepts 1–32. Space, density, category limits, research, watering access and budget can reduce the count. Stacking also requires a base per copy.
- For small scenery, automatic themes avoid loose construction parts. Choose `structures` to use them directly or `statues` for ornaments. Stacks favor plinths, then solid blocks. Lily pads normally require water.
- In add mode, `creativity` affects small props and planting in mixed layouts. The default `coordinated` repeats similar silhouettes, `playful` cycles through the palette, and `eccentric` repeats motifs with contrasting accents every fourth site when available. An explicit object choice takes priority.
- Try `grove` for close planting, `flowerbed` for flowers beside paths within watering reach, or `avenue` to line both sides of a path where space permits. Use `style: auto` for the default planting choices. The mixed layout `statue_garden` requires a statue and `gateway` requires a sign or banner. Set `sign_text` for custom lettering.
- The result summarizes completed changes by object name, number of distinct sites, first location and proximity to paths. A site is an anchor tile. Stacked items can share one site and a large object can extend beyond its anchor.
- Use `mode: add` (default) for new scenery. The optional `color_theme` takes the same palettes as ride construction (`classic`, `neon`, `pastel`, `goth`, `wood`, `random`). Paintable ride decorations default to the ride colors. Some props have fixed colors.
- For a mixed composition, use `mode: add` with automatic or ground placement. Choose `layout: garden` for planting around a fountain with a hedge or fence, `plaza` for a landmark with planting and borders, or `promenade` for a banner and a longer path border. These decorate existing spaces without laying paths.
- Choose `style: auto` or specify a preferred theme or component. For example, `style: hedges` selects the border for a plaza. Use `color_theme` across paintable pieces and `sign_text` to request a sign or banner. Each layer reserves its footprint. All layers share one budget and a limit of 10, 20 or 32 new items for light, medium or lush density. Research, space and budget can rule out individual components. To edit existing pieces, omit the mixed layout and select a style.
- Choose `landmarks` for large props and `buildings` for decorative structures. These use complete objects from the scenario. The planner tries four orientations on level, dry, owned land and checks every tile, including parts away from the anchor. Buildings have no ride or shop function.
- Choose `signs` for freestanding lettering or scrolling wall signs. Use `layout: border` for wall signs and `layout: centerpiece` for freestanding ones. Choose `banners` to span an existing connection between level paths. These stay passable. The planner leaves no-entry banners alone.
- Use `sign_text` for one line of up to 32 characters when adding or restyling signs or banners. New signs default to the ride name, the zone label or “Welcome!” at the park entrance. A job uses the same text for all its signs. Construction and lettering run separately. If the game accepts the sign but rejects the text, use `mode: restyle` to retry.
- These four styles target one, two or three whole objects with light, medium or lush density, including existing examples of that style in the area. Use automatic or ground placement. Recoloring and removal apply only to the agent's own objects. To replace a building or landmark, remove it and add another.
- Choose `fences`, `hedges` or `walls` for a ground-level border. Omit placement and layout, or use `ground` and `border`. Runs follow the target ride, paths, queues, planting and shorelines. Slopes require compatible pieces. Density counts existing segments on either side of an edge and the job caps apply per segment.
- Border jobs support `add`, `recolor` and `remove`. A palette favors paintable pieces. Fixed colors stay unchanged. To switch materials, remove the old border and add the new one. With `style: auto`, recolor and removal include the agent's own borders as well as its small scenery.
- For new small scenery, `placement` defaults to `auto`, which includes dry land beneath elevated paths and track. Choose `ground` for open dry land, `under` for space beneath a path or track, or `water` for compatible objects on the water surface. Ride jobs favor the requested track for `under` and `above`.
- Use `above` to fill existing support tops or place compatible overhead pieces above path and track clearance. Try `structures` when available. Use `stacked` to build a new support block and one ornament on flat dry ground. The budget must cover both pieces. A later `above` job can fill spare corners.
- The planner rotates pieces to fit and checks occupied quarters at the proposed height. An agent can recolor or remove its own props individually on shared tiles. Remove upper objects before their supports. Earlier saves without ownership records leave existing scenery protected. `restyle` uses the chosen style as the destination and can replace a lone prop on flat land with a compatible full-tile object. `recolor` requires a palette. For `recolor` and `remove`, style filters objects and `auto` matches all. Omit `layout` and `placement` for edits. Density limits the number of changes per job.
- The rides report uses published ratings. Decoration favors visible sites near guests and the ride. Withering flowers require a reachable watering patrol or roaming gardener. Reservations, path extensions and an available flat building pad in spacious zones are protected.
- With automatic layout, `under`, `above` and `water` use clusters. Otherwise `auto` gives entrances a centerpiece, rides with a track footprint a border, and other areas clusters. Choose `centerpiece` to arrange planting around a matching feature such as a fountain. Choose `border` to line a ride footprint or the paths in a zone or entrance. Choose `clusters` for spaced groups of taller and shorter objects. These single-category layouts stay within the selected style. The result reports the layout used.
- For small scenery, existing pieces count toward the local target. Light aims for 30% coverage with no orthogonally adjacent placements except in groves and flowerbeds, medium for 50%, and lush for 75%. The limits per job are 10, 20, and 32 pieces respectively. At a given level, light allows one prop per tile, medium two and lush up to four if their footprints fit. Terrain, clearances and budget can reduce those totals.
- Every `budget_cap_dollars` is checked against a dry run of the whole job before anything is placed.
- `guest_action` is only registered while the streamer has chaos enabled. Sent while disabled it is refused with "guest_action is disabled by stream settings." `rename` needs `name`; `move_to_zone` needs `zone_id`. Guest ids come from the `guests` report's sample.

Ids for rides, staff, guests and zones come from the `inspect_park` reports.

### 4.3 Placement (`PLACEMENT_MODE`)

| Action | Arguments | Result on acceptance | Then |
|---|---|---|---|
| `choose_site` | **`menu_id`**, **`choice`**; `name`; `price_dollars` 0 to 50; `color_theme`: `classic`, `neon`, `pastel`, `goth`, `wood`, `random` | "Building Twist at site #2." | The build outcome (below). |
| `preview_site` | **`menu_id`**, **`choice`** | "Previewing site #2: ..." | "Camera moved to site #2 for Twist (menu_id=7)." The menu stays open. After a preview consumes the prompt, the director waits for the motor and queue to finish and prompts once with the same menu ID and choices, even if the camera failed. |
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
  An unsupported mode rejects the entire tune request before any settings are sent. When the game accepts only some settings, the result lists the successful and failed settings separately.
- `apply_fix` needs a `fix_id` from the current list. The builder checks the replacement in simulation before offering it and again before changing track. If live placement fails, check the refreshed draft before retrying.

On Inverted Impulse, Reverse Freefall and Air Powered Vertical, choose one launch profile after placing the station. Heartline Twister offers complete reversing circuits with different roll directions and lengths. Use `undo_elements` to replace the section or tune and finish it.

`finish_coaster`:

- A high crest can offer a longer gentle descent within the existing eight choices. The builder tries the deepest fit first, checks a return route and simulates the descent. Heights use the track geometry. A drop counts as soon as the train reaches the bottom, even at the open end.
- Once the existing track meets its coaster type’s minimum rating requirements, one regular element slot is reserved for **Back toward station** when a suitable continuation fits. It adds just that element. No hidden thresholds are shown. A proposed automatic return does not count toward readiness.
- The close option flags eight or more consecutive flat straights, or a return of at least 20 pieces making up a third or more of the circuit. Both modes allow continuing the design or closing immediately.
- If the circuit is still open it is closed automatically along the route the builder has been keeping available. If that fails: "Could not auto-close circuit: ...".
- With only a station: "Cannot finish a coaster with only a station — add track elements first."
- A crash, a stall and track the game now refuses (something built across it) each appear as a fatal diagnostic naming the section. Assisted mode gives the section without the speed.
- A coaster that stalls, crashes or has a fatal diagnostic is refused with "Coaster failed safety check before opening: ..." unless the streamer has chaos enabled.
- Success: `Finished & opened custom coaster "Neuro's Revenge" (#6) [E=6.12 I=5.40 N=3.02] [goth theme].` With `open_immediately: false` it says "placed in test mode". A synchronized partner and a saved design (`Saved as "Neuro's Revenge" in the prebuilt_coaster list.`) are noted in the same message. A save never replaces an earlier design; a repeated name gets a number.

After any coaster action that fails once accepted, the draft stays open and the force is sent again with the failure as context, so Neuro can try something else.

Custom coasters need the patched OpenRCT2 build. On a stock build `choose_site` reports "Custom coaster builder requires the patched OpenRCT2 build".

### 4.5 Non-coaster builder (`RIDE_BUILDER`)

| Action | Arguments | Effect |
|---|---|---|
| `edit_ride` | **`step_id`**, **`piece`**, optional `name` | Apply the current ride-specific choice and refresh the draft or end construction. |

1. Browse with `start_build(category="custom_ride")`. Select an unlocked item with `start_build(category="custom_ride", item_number=3, design="draft")`. Use the actual item number from this park.
2. Use `choose_site` as usual. The preview shows the preset footprint and its estimated path cost. Only the station, tower base or initial maze cell is placed. The site, orientation, elevation and starting station length are fixed.
3. Read the latest force for the head position, recent edits, available pieces and `step_id`. Send one choice per call, e.g. `edit_ride(step_id=1, piece="flat")`. The next force carries the game result alongside the new choices. A reconnect replays this force. Each successful edit advances the step, including `undo`. Undo leaves the starting structure in place.
4. Use `finish` when offered. On a level circuit, `auto` attempts a return and finishes in the same action. Both accept an optional `name` to override the site choice. A failed return or path search keeps the draft editable. Use `scrap` to demolish it.

Towers use `section`. Maze moves use half tiles. Use `@e` to move east across an existing cell or `-w` to fill a dead end while stepping west. The interactive maze keeps moves reversible, so it does not carve shortcuts between existing cells. Use a full sequence for such layouts. See the [ride-specific options](development-guide.md#building-non-coaster-rides).

### 4.6 Any mode

| Action | Arguments | Result on acceptance | Then |
|---|---|---|---|
| `resolve_event` | **`event_id`**, **`choice`**, `price_dollars` (rain ended, choice 3 only) | "Resolving event #3 with option 1." | The outcome (§6). |

---

## 5. What Neuro is shown

All texts are plain lines, with numbered lists for anything to choose from. The examples use invented values.

### 5.1 The park brief

The first connection gets a non-silent park brief. On reconnect the brief is silent during a modal or force. Periodic briefs are silent and wait for an idle park director. The director defaults to 4,000 estimated tokens of outgoing history per refresh. The peer can also spend context on responses, formatting and internal instructions, so this is an estimate of SDK traffic only. Set the director option `briefRefreshTokens` to `0` to disable periodic briefs. Game time and simulation speed have no direct effect on this threshold.

Each client counts the UTF-8 bytes in each sent context message (including silent updates), action result message, force query and force state, dividing by four and rounding up per field. The refresh counter starts after each brief. Registration traffic is tracked separately because repeating the catalog need not append it to conversation history.

Open **Prompt & Action Feed → Estimated SDK tokens** or read `agents[].tokenUsage` from `GET /api/state`. The catalog shows the current action count and estimated cost of schemas, descriptions and remaining JSON. Session totals include each registration and the briefs themselves. Run `npm run audit:tokens` for a per-action breakdown and estimated registration costs for entering and leaving each builder.

These estimates exclude inbound model actions and protocol metadata. The SDK cannot observe the peer's tokenizer, hidden prompts, repeated inference inputs, truncation, caching or billing.

```
Park: Crazy Castle (OPEN) | Mar 1, Yr 1
Cash: $10000 (Loan: $10000/$35000) | Rating: 500/999 | Guests: 2
Rides/Stalls: 0 | Weather: sunny (18C)
Objective: guestsBy (status=inProgress) — guests 2/1500 (1498 short), rating 500/600 (100 short) by end of October, Year 4
Top guest thoughts: hungry (x4), cantFindRide (x2)
Scenery styles: auto, trees, gardens, fountains
Controls: start_build(category[, item_number]) builds gentle_ride, thrill_ride, shop_stall, facilities, prebuilt_coaster, custom_coaster, transport_ride, or path_expansion; choose_site/finish_coaster accept color_theme.
With custom_coaster, pick a station and shape the track around rides or over water. The builder suggests sections, simulates runs, offers fixes and can try to close the circuit.
Park ops: manage_staff (optional zone_id), manage_paths, stop_work, manage_finances (loan, entry fee, research, ads incl. ride_voucher), update_ride, demolish_ride, furnish_area, decorate_area, terraform_zone, focus_camera, inspect_park.
```

Periodic briefs omit the control list and scenery styles. They compare rating, guests, persistent litter and qualifying coaster counts with the last brief. After at least a game week with unchanged qualifying counts below target, the brief notes no net gain. Monthly goals include month-to-date earnings when available. Nonempty litter reports separate vomit from rubbish. The next line is `Alerts: ...` (up to three alerts of at most 96 characters each, ranked by severity, repetition and missing open services) when there are any, otherwise the top three guest thoughts, otherwise absent. `Scenery styles:` appears once scenery objects are loaded. On startup and reconnect the final two lines summarize all build categories and management actions so Neuro sees what she can do upfront.

The director sends context when a timed objective reaches its final month, attendance drops below a guest target, the rating crosses below the required minimum or its 150-point warning margin, or the game reports a change in scenario status. When idle, these notices prompt a response. During work or a pending choice they arrive silently, as do breakdown and crash alerts that cannot open a decision. Check current ride status before dispatching staff. The margin is an advisory threshold. The game determines completion.

### 5.2 Inspect reports

Sent as silent context after `inspect_park`. Page one carries park-wide summaries for staff and retention, research priorities and the list of scenery styles for zones. Later pages focus on the requested records. See the [report relevance audit](report-audit.md) for field selection, measurements and remaining recommendations.

- **`finances`** includes cash, loan and its limit, park and company value, entry fee, current and previous month operating results before construction and land, monthly marketing expenses and active campaigns with weekly prices and remaining weeks.
- **`attendance`** shows cumulative admissions and up to eight completed weeks of arrivals, estimated exits, net change, ending attendance and rating. Adjacent weeks with the same campaigns share a range, numbered from the most recent full week. Each week spans 4,096 game ticks from the first observation. Loading a park starts a new history. Estimated exits equal admissions gained minus attendance growth and may include deaths or other removals. A negative estimate is marked unknown. The brief includes the latest completed week.
- The advertising comparison averages entries during full weeks with and without ads. Weeks with campaign changes or closures are excluded. Other changes are noted, so differing averages do not prove an effect. Campaign details require OpenRCT2 patch 0007. A possible plateau requires three weeks with at least 100 guests, entries each week, weekly changes of at most 2% and a total attendance range within 3%. The report checks for changing park conditions and falling ratings before flagging a possible plateau.
- **`retention`** groups current guests by visible happiness bars and cash. High happiness starts at 75%, low at 25% or below. Separate counts cover price objections, inability to afford a purchase, long queues and wanting to go home. Guests count once per issue and can have several issues. Navigation complaints distinguish being lost, looking for the exit and looking for a named destination. The report shows how these complaints overlap with low happiness and other needs. A guest wanting to go home has not necessarily departed. Compare admissions and the change in guest count in `attendance` to estimate departures. Ride feedback lists five rides per page with current prices. The three busiest rides are ranked by gains in their customer counters over the last observed week. New or renamed rides need a comparable baseline.
- **`guests`** reports navigation complaints, estimated needs from guest bars, locations of hunger, thirst and navigation clusters, the top five thoughts and a sample of guests. Only ride-related thoughts include a ride name. Guests reporting navigation trouble are marked `[navigation complaint]`.
- **`rides`**: one line each, `#5 "Twist 1" [ride, open] price=$2.50 profit=$310 riders=412 | E=3.20 I=4.10 N=3.90`. Stalls count `sales` and facilities `visitors`. A ride being built or drafted is labelled `under construction`. Operations and park briefs defer its maintenance checks until the build finishes. Other rides remain eligible for warnings.
- **`staff`** reports assigned path coverage, shared tiles, up to three zones with actual gaps, and each handyman’s location, patrol, and cleaning totals. A roaming worker has no assigned coverage.
- **`operations`** lists ride and business exceptions, overdue tests and current construction.
- **`paths`** lists accessible paths, proposed detours and reconnections, signs and observed changes after a closure.
- **`scenery`** lists unlocked objects matching any style or search filters, with IDs for decoration.
- **`research`**: funding level, priorities, and up to fifteen invented rides.
- **`scenario`** includes the date, attendance, rating, status and applicable targets. For `guestsBy`, reach the specified attendance and a rating of at least 600 by the end of October in the target year. Early completion depends on game settings. For `guestsAndRating`, the minimum rating is 700. The report uses the four-week closure warning. The report also distinguishes park value, debt, monthly income and coaster objectives.
- **`zones`**: up to eight, `#2 North-East at (72,24) — buildable=140 tiles, drainable=7, traffic index=12, rides=[5,6]`, plus `Available scenery styles: ...`. Zone ids are what `manage_staff`, `guest_action`, `terraform_zone`, `furnish_area`, `decorate_area` and `focus_camera` take.

The `drainable` count excludes protected paths, tracks and entrances. A zone with zero eligible tiles cannot use `fill_water`. The scenario and operations reports flag open or testing coasters that have gone one observed game month without a rating. Inspect dispatch, access and train configuration. A long test alone cannot establish a stall.

### 5.3 Build catalog

Custom coaster entries use the supported track sections to describe layout options such as tight turns for narrow plots or steep drops on hillsides. The first page suggests ways to use the terrain. After two saved designs fail to fit, the result mentions the guided custom builder if there are eligible coasters. Further reminders are spaced five failed site searches apart. A viable site or a budget rejection resets the count. Browsing pages does not count. The player can keep using saved designs.

The prebuilt list holds the designs shipped with RCT2 and those saved in the game, whether by `finish_coaster` with `save_td6` or by a human from the ride window. The latter are marked `player-saved design` and appear without a restart. A rebuilt design keeps its saved operating settings, such as trains, waiting times and lift speed.

Sent as silent context after `start_build` without `item_number`. Numbers stay attached to each item within its category for the session. New unlocks append and unavailable entries leave gaps. For a named vehicle the saved coaster list requires that exact researched vehicle and includes TD6 length when recorded. For piece-by-piece placement the builder matches each door to its adjacent station track at the saved elevation. A ride can load and unload at different stations. Ten-coaster challenges flag short designs and mark duplicate qualifying entries as adding zero to the objective in both the catalog and site menu. Length and excitement can change during live testing. A failed site search can suggest completed rides that missed the targets for review. Demolition remains an explicit decision.

```
Available thrill_ride options (call start_build with category="thrill_ride" and item_number):
1. Twist
2. Swinging Ship
```

Coaster types read `Wooden Roller Coaster (max 110ft, loops)`, saved designs `Name (ride, 12x9, saved E=6.1)`, and transport rides `Monorail (2-station transport loop)`. An empty category says "No unlocked or placeable options currently available in ...".

### 5.4 Placement menu

Flat rides, facilities, stalls and custom tracked rides can stand on supports over water. Rail loops can also use low platforms offshore. The site finder checks access and offers these through the usual placement menu. “Crosses water” can refer to the approach paths alone. Boat docks sit at water level.

Sent as an `actions/force` naming `choose_site`, `preview_site` and `cancel_build`, with priority `medium`.

```
state:
PLACEMENT_MODE (menu_id=7) for "Twist":
1. Tile (44,51), 10 new path tiles (site fit points=83), queue 8 tiles
2. Tile (60,38), 7 new path tiles (elevated Z=128) (site fit points=77), queue 6 tiles

query:
Choose a site by number, preview one, or cancel.
```

There are at most five candidate sites. The planner checks the footprint and routes to existing paths. The patched engine supplies clearance and price data for each saved coaster track piece. The planner checks supports per tile and estimates track, support and connecting path costs with a $20 cash margin for unqueried steps. Clearing costs are shown separately. Older engines may show path costs alone. The game still validates construction at commit time.

When building a new ride, an occupied name gets a numeric suffix such as `Cobra 2`. If the game still rejects that name, construction continues with the existing ride name. Explicit `update_ride` renames report conflicts.

Site lines differ by category: a coaster station reads `Station at (40,22) facing East, 3 tiles from path, 310 clear build tiles, queue 10 tiles, Z=112`; a synchronized one is prefixed `Parallel to "<partner>" —`; a path extension reads `Extend 9 path tiles from (30,40) toward (30,49) ($108)`.

The queue count is part of the total new path count. Transport routes show each station’s queue separately. Walk-up stalls and facilities have no queue.

The planner aims for 2 tiles for the Spiral Slide, 4 for Mini Golf or Boat Hire, 6 for Dodgems, 8 for the Pirate Ship and 10 for the Ferris Wheel. Transport stations aim for 6 each. Custom coasters aim for 10, while saved designs use train length as a capacity estimate. Actual guest counts depend on the layout and operation of the ride.

The planner searches for switchbacks and elevated crossings, checking clearance against paths and track. It can offer shorter queues on constrained sites. A longer queue can also be necessary to reach the path network. The custom coaster builder reserves the proposed queue’s space and checks the route again against the finished track.

### 5.5 Coaster builder state

Ten-coaster challenges show the distinct qualifying count and both applicable requirements throughout drafting. Engineering mode compares simulated returns against those requirements. An incomplete simulation reports only distance traveled. Assisted mode keeps the objective visible while hiding numerical projections. The simulator allows up to 20,000 ticks per run. Finishing requests the simulated car and train counts, subject to station limits. Verify the operating configuration with `service_ride` and measured progress with `inspect_park` on the scenario topic. Only the game can confirm completion.

In **Stream Controls → Coaster simulator**, choose **Engineering** (default) or **Assisted**. The console sends `coasterMode` as `engineering` or `assisted` to `POST /api/settings`. The setting applies to all agents and lasts for the console session, including game restarts through that console. Switching updates the next builder prompt and any reconnect replay. It does not interrupt an unanswered choice. Previously delivered messages stay in history.

Both modes simulate the same choices and fixes. Assisted shows track geometry, controls, qualitative warnings and fixes. It omits predicted speeds, G values, rating previews and numerical excitement estimates from the builder, including the finish confirmation. Inspect rides after testing for measured ratings. Engineering adds the numerical predictions shown below.

The director sends a medium-priority `actions/force` with six coaster actions and `manage_staff` after each track edit. Between edits, Neuro can hire cleaners, move handymen or dispatch a mechanic. Once staff work finishes, the director repeats the same draft step with updated park conditions. Staff work cannot interrupt a track edit or a finish already in progress. Sweeping temporarily releases a builder auto-pause. An operator pause stays in effect.

Builder prompts include an active park closure countdown and flag persistent litter above the park warning threshold. During a countdown they also show smaller visible litter backlogs.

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
Choose the next element.
```

How to read it:

- Every number comes from simulating the real track with the game's own physics: speed and height at the open end, the fastest point, and the G-forces so far.
- Each option's preview is the result of simulating the track **with that element added**. A `[WARN: ...]` means the simulation with it stalls, crashes, overspeeds the station or pulls dangerous lateral G.
- Every option offered still leaves a route back to the station. The closing option appears when such a route exists from where the track is now.
- A `★` marks an element that passes close to something worth passing: "Thread vertical loop", "Track near-miss", "Midway headchopper", "Water skim", or a dueling near-miss with the synchronized partner.
- Up to eight elements are offered at a time, ordered by how well they suit the draft.
- Once the circuit is closed, a `Simulated Ratings` line appears, the element list is replaced by "Circuit is closed! Call finish_coaster(...)", and the query becomes `Finish or revise the design?`
- If no element fits: "No forward elements available from here; call undo_elements or scrap_coaster."

### 5.6 Forces in general

- Every force is sent with `ephemeral_context: true`.
- Only one force can be outstanding on a connection. Refreshing a choice updates its saved state for reconnect. An unrelated action or a rejected answer leaves the prompt outstanding. The SDK can retry rejected answers or abandon the prompt.
- The SDK has no cancellation frame. When a prompt expires or is superseded, the game holds the latest replacement until the peer answers the old prompt or reconnects. A late response to a retired prompt gets a successful acknowledgement explaining that no change was made. If the peer stays silent for 10 seconds after retirement, the client reconnects and sends only the current choice. Pending action acknowledgements defer this reset.
- If an action is still awaiting its result when a force is raised, the force frame is held back until that result has gone out, so the two never arrive out of order.
- Leaving `PLACEMENT_MODE` or `COASTER_BUILDER` drops the force on the game's side. No frame is sent to cancel it.

---

## 6. Park events

Some things interrupt Neuro with a question. Each is an `actions/force` naming only `resolve_event`, with numbered answers and a default.

```
state:
PARK EVENT (event_id=3): Ride #5 broke down!
1. Use existing mechanic coverage or hire if uncovered, and focus camera
2. Close the ride for now

query:
Respond with resolve_event(event_id, choice).
```

| Event | Raised when | Priority | Choice 1 | Choice 2 | Choice 3 | Default |
|---|---|---|---|---|---|---|
| Ride breakdown | The game reports a ride broke down. | `high` | Leaves the repair to a mechanic whose patrol covers the exit, or hires one if nobody does, and focuses the camera on the ride. | Closes the ride. | — | 1 |
| Vehicle crash | The game reports a crash (with `rideId` resolved from the car when available). | `high` | Closes/resets crashed ride(s) (double close) and focuses camera. | Focuses camera and sends the `rides` inspection report. | — | 1 |
| Rain | Rain, heavy rain or thunder in a money park with an Information Kiosk selling umbrellas below $20. | `medium` | Rechecks eligibility and raises prices below $20 to $20. | Nothing. | — | 1 |
| Rain ended | A dry day after a rain event raised umbrella prices, with at least one affected kiosk still at $20. | `medium` | Restores each previous price. | Keeps $20. | Sets `price_dollars` at affected kiosks. | 1 |
| Low rating | Open park below the objective minimum or the general threshold of 450. During the first March, a guestsBy park uses 450 until it reaches its guest goal or enters the deadline year. | `low` | Offers a hire only above 40 persistent litter items with some outside sweeping patrols. Otherwise continues without inspection. Rechecks the rating and backlog before hiring. | Sends the guest report. | — | 2 |
| Low cash | Checked once a game day: cash under $200 with at least $2,000 of loan headroom. | `low` | Borrows $2,000. | Nothing. | — | 2 |
| Transport opportunity | Open park with transport invented, none built and an open ride in a distant low-traffic zone. Offered once per session, at least 15 seconds after any motor-ready message. High fatigue adds context only. | `low` | Scans 2-station transport routes and opens `PLACEMENT_MODE`. | Skips for now. | — | 2 |

The director remembers umbrella prices for the current session. It skips kiosks that already charged $20 before the rain and those with a different price when the rain ends. For example, `resolve_event(event_id=4, choice=3, price_dollars=3.50)` sets affected kiosks to $3.50. Valid prices range from $0 to $20 in $0.10 increments. A weather change while awaiting a decision cancels the price change.

Rules:

- **Events only interrupt a quiet park.** Nothing is raised while a menu or draft is open, a build is running, actions are pending, another force is active, or another event is unanswered. During these periods a breakdown or crash sends an informational notice instead. Other forced prompts are skipped.
- **Superseding mode transitions dismiss unanswered events.** If Neuro enters `PLACEMENT_MODE` or `COASTER_BUILDER` while an event is open, `activeCrisis` is cleared and its default will not run. The next prompt follows the delivery rules in §5.6.
- **Timeout.** If no `resolve_event` arrives within 15 seconds, the default is applied and Neuro is told: `[Event #3 timed out -> default #1] Existing repair coverage from mechanic #12. Check progress in rides. Focused camera on ride "...".`
- **Cooldown.** The same kind of event is not raised again for 60 seconds (per ride, for breakdowns and identified crashes). Switching between wet and dry weather resets the previous weather event’s cooldown.
- The outcome is sent as silent context, the same sentence the matching action would produce.

---

## 7. The streamer's side

What the streamer does in the web console reaches Neuro in these ways:

| Console action | What Neuro receives |
|---|---|
| A typed note | Non-silent context: `[Stream note]: <text>` |
| Chaos on or off | `guest_action` changes in the park catalog, taking effect on return if drafting. |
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
- **Guest actions target sampled guests only.** `guest_action` requires a `guest_id` that appears in the `inspect_park("guests")` sample (up to 8 guests, prioritized by urgent needs or navigation complaints) and fails with `Guest #id not found in recent sample` otherwise.
- **`ride_breakdown` choice 1 does not move anyone.** It hires only when no placed mechanic covers the ride's exit, and otherwise leaves the call to the game. Use `manage_staff` with `dispatch_mechanic` to set a mechanic down at the exit.
- **Furniture clicks.** The motor selects the Scenery tab and object for placement, repairs and restyling. To remove an item it opens Clear Scenery and right-clicks the furniture at the requested height. Older motors and unreachable targets can fall back to direct actions. Non-square surface paints also use direct execution. Ride voucher campaigns and guest pickup use native windows, with direct placement if the guest drop misses.

---

## 10. Where the code is

Paths are under `packages/orchestrator/src/`.

| Concern | File |
|---|---|
| SDK frames, reconnect, force bookkeeping | `neuro/client.ts`, `neuro/types.ts` |
| Action names, descriptions, schemas | `director/schemas.ts` |
| Argument validation | `director/validate.ts` |
| Each action's checks and what it runs | `director/action-handlers.ts` |
| Validation, events and operator overrides | `director/park-director.ts` |
| Modes, forced decisions and modal pauses | `director/menus.ts` |
| Acknowledgements, queued writes and concurrent reports | `director/action-queue.ts` |
| Brief, reports, catalog, menu and builder state texts | `director/presenter.ts` |
| Result sentences | `director/messages.ts`, `coaster/messages.ts` |
| What the actions do in the game | `director/live-engine.ts`, `director/live/` |
| The mock Neuro | `director/mock.ts` |

To add or change an action, follow [development-guide.md](development-guide.md) §5.1.

### Play through Neuro's interface from a terminal

Run `node scripts/play-neuro.ts` in one terminal. In another terminal on a graphical desktop, launch the normal game client from the repository root.

```sh
npm start -- watch --sdk=ws://127.0.0.1:19887 --scenario="$PWD/vendor/rct2/Scenarios/Bumbly Bazaar.SC6"
```

The first terminal shows context messages, action acknowledgements and forced decisions. Type `?` for currently registered names or `? start_build choose_site` to see the SDK schemas. Send one action per line, for example `inspect_park {"topic":"scenario"}`. Wait for the outcome after the acknowledgement. Use the current menu ID when choosing a site.

The terminal accepts one game on loopback. Pass a different port as the first argument and change the SDK URL to match if necessary. It records both directions in `run/neuro-play-<timestamp>.jsonl` for review. It has no game IPC or console client and makes no decisions on its own. Close the game when done and use Ctrl+D to exit the terminal.
