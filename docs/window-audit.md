# Window audit: what the motor can operate, and what Neuro can reach

<!-- Generated from packages/orchestrator/src/motor/controls.ts by `npm run audit:windows`. Edit that file, not this one. -->

This registry describes named widget bindings. See the [UI sweep](ui-sweep.md) for the workflows,
direct actions and remaining gaps, and the [native inventory](ui-inventory.md) for unbound widgets.
The **Neuro** column identifies associated SDK actions. **Used by us** describes automatic gestures.
A binding alone does not guarantee a working gesture or a visible control on every page.

Roles: **setting** changes the park, **tool** arms something that is then used in the park, **view** changes
only what is shown, **nav** gets around.

## Settings and tools without a dedicated SDK mapping

Named controls without an SDK mapping. Entries marked *(we use it)* are operated
by the orchestrator automatically, so Neuro has no say in them.

- **Top toolbar**
  - Pause — `pause`
  - Game speed — `fastforward`
  - Footpaths *(we use it)* — `path`
- **Ride**
  - Simulate (grey light) (Main) — `simulate_light`
  - Vehicle type (Vehicle) — `vehicle_type_dropdown`
  - Reversed trains (Vehicle) — `reversed_trains`
  - Circuits per ride (Operating) — `circuits`
  - Leave if another train arrives (Operating) — `leave_when_another_arrives`
  - Synchronise with adjacent stations (Operating) *(we use it)* — `synchronise`
  - Ride type (cheat) (Operating) — `ride_type_dropdown`
  - Force a breakdown (debug) (Maintenance) — `force_breakdown`
  - Paint an individual area with the scheme (Colour) — `paint_individual_area`
  - Random colour for the item sold (Colour) — `random_item_colour`
  - Maze wall style (Colour) — `maze_style_dropdown`
  - Ride visibility (Colour) — `visibility_dropdown`
  - Entrance and exit style (Colour) — `entrance_style_dropdown`
  - Vehicle colours: all the same, per train, per car (Colour) — `vehicle_colour_scheme_dropdown`
  - Randomise vehicle colours (Colour) — `randomise_vehicle_colours`
  - Play music (Music) — `play_music`
  - Music style (Music) — `music_dropdown`
  - Select scenery to save with the design (Measurements) — `select_nearby_scenery`
  - Same price throughout the park (Income) — `primary_price_same_throughout_park`
  - Second price (on-ride photo, second item) (Income) — `secondary_price`
  - Same second price throughout the park (Income) — `secondary_price_same_throughout_park`
- **Rides list**
  - Open all / close all — `open_close_all`
  - Close all — `close_light`
  - Open all — `open_light`
  - Quick demolish (a row click demolishes) — `quick_demolish`
- **Staff list**
  - Uniform colour of this kind of staff — `uniform_colour`
  - Quick fire (a row click fires) — `quick_fire`
- **Patrol area**
  - Patrol brush size *(we use it)* — `size`
- **Staff member**
  - Rename (Overview) — `rename`
  - Order 1: sweep footpaths (handyman) / inspect rides (mechanic) (Orders) *(we use it)* — `checkbox_1`
  - Order 2: water gardens (handyman) / fix rides (mechanic) (Orders) *(we use it)* — `checkbox_2`
  - Order 3: empty litter bins (handyman) (Orders) *(we use it)* — `checkbox_3`
  - Order 4: mow grass (handyman) (Orders) *(we use it)* — `checkbox_4`
  - Entertainer costume (Orders) — `costume_dropdown`
- **Park information**
  - Open or close the park (Entrance) — `open_or_close`
  - Close the park (Entrance) — `close_light`
  - Open the park (Entrance) — `open_light`
  - Rename the park (Entrance) — `rename`
- **Guest**
  - Report this guest's actions in the messages (Overview) — `track`
- **Track designs**
  - Place the design's scenery too *(we use it)* — `toggle_scenery`
- **Place track design**
  - Rotate the design *(we use it)* — `rotate`
  - Mirror the design — `mirror`
- **Ride construction**
  - Place the entrance *(we use it)* — `entrance`
  - Place the exit *(we use it)* — `exit`
  - Rotate *(we use it)* — `rotate`
  - Increase brake or booster target speed *(we use it)* — `speed_up`
  - Decrease brake or booster target speed *(we use it)* — `speed_down`
- **Footpaths**
  - Path surface *(we use it)* — `footpath_type`
  - Queue surface *(we use it)* — `queue_type`
  - Railings — `railings_type`
  - Build piece by piece (bridges, tunnels, ramps) *(we use it)* — `construct_bridge_or_tunnel`
  - Drag out an area of path — `construct_drag_area`
  - Direction: screen north-west *(we use it)* — `direction_nw`
  - Direction: screen north-east *(we use it)* — `direction_ne`
  - Direction: screen south-west *(we use it)* — `direction_sw`
  - Direction: screen south-east *(we use it)* — `direction_se`
  - Slope down *(we use it)* — `slope_down`
  - Level *(we use it)* — `level`
  - Slope up *(we use it)* — `slope_up`
  - Build this piece *(we use it)* — `construct`
  - Remove the last piece — `remove`
- **Land rights**
  - Increase parcel size — `size_increase`
  - Decrease parcel size — `size_decrease`
- **Land**
  - Cliff edge to paint — `wall`
- **Scenery**
  - Pick an object from the park — `eyedropper`
  - Scatter a cluster — `build_cluster`

Neuro has partial control over the following settings.

- Ride status supports open, close and test. Simulation mode has no SDK choice.
- Research accepts one focus category at a time. Changing only the funding level preserves mixed priorities.
- Six campaign types run for two to six weeks.
- Loan changes use dollars and respect the scenario limit.
- Neuro can hire and fire staff, manage patrols and dispatch a handyman to litter. The game or director handles orders, costumes and names.

## Not in the motor yet

Parts of keyed windows that have no key or no playbook:

- **Rides list:** Typing into the search box (the motor types into the text prompt only).
- **Guests list:** Finding a guest's row (the list has no locator yet; a guest window is opened by a click in the park).
- **New ride:** The Research page's funding controls (the same ones are keyed in the Research and Finances windows).
- **Track designs:** The filter box.
- **Land:** Square patches raise, lower and paint through the Land window; non-square zone surface paints fall back to direct action.
- **Scenery:** Typing into the filter box; tab switching and grid selection locate objects directly.
- **Map:** The scenario editor's map size, land rights and entrance tools.
- **Recent messages:** The notification checkboxes of the Options page, and the buttons on each message.

Examples of windows with no dedicated keys

- **Options:** Display, audio, controls and gameplay settings of the game itself (not of the park).
- **Cheats:** Money, guest, ride and park cheats.
- **Scenario options / objective:** Scenario editor settings.
- **Tile inspector, object selection, inventions list:** Editing tools.
- **Scatter scenery:** Cluster size and density.
- **View clipping, transparency:** Cut-away view settings.
- **Save, load and track design management prompts:** File dialogs.
- **Bottom toolbar (cash, guests, date, news ticker):** Shortcuts into Finances, Guests, Park and Recent messages.

## Window by window

### Top toolbar (`top_toolbar`)

Opened by: Always on screen.

| Key | Control | Page | Widget | Role | Game action | Neuro | Used by us | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `pause` | Pause |  | toggle | setting | `pausetoggle` |  |  | Console, SDK clock and draft auto-pause. |
| `fastforward` | Game speed |  | dropdown | setting | `gamesetspeed` |  |  | Console, SDK clock and temporary maintenance slowdown. |
| `file_menu` | File menu (load, save, options, quit) |  | dropdown | nav |  |  |  |  |
| `mute` | Mute |  | toggle | view |  |  |  |  |
| `zoom_out` | Zoom out |  | button | view |  |  |  |  |
| `zoom_in` | Zoom in |  | button | view |  |  |  |  |
| `rotate_anti_clockwise` | Rotate view anticlockwise |  | button | view |  |  | Builds turn the view to see a spot. |  |
| `rotate_clockwise` | Rotate view clockwise |  | button | view |  |  | Builds turn the view to see a spot. |  |
| `view_menu` | View options (see-through, heights, underground) |  | dropdown | view |  |  | Builds use see-through options for obstructions and underground view for buried track, paths and queues. |  |
| `map` | Map |  | button | nav |  |  |  |  |
| `land` | Land tool |  | button | tool |  | terraform_zone |  |  |
| `water` | Water tool |  | button | tool |  | terraform_zone.operation=dig_lake\|fill_water |  |  |
| `scenery` | Scenery |  | button | tool |  | furnish_area / decorate_area / manage_paths |  |  |
| `clear_scenery` | Clear scenery |  | button | tool | `footpathadditionremove` | terraform_zone.operation=clear_trees / furnish_area.mode=remove |  |  |
| `path` | Footpaths |  | button | tool |  |  | Builds open it for paths and queues. |  |
| `construct_ride` | New ride |  | button | nav |  | start_build / choose_site |  |  |
| `rides` | Rides list |  | button | nav |  | update_ride / demolish_ride |  |  |
| `park` | Park information |  | button | nav |  | manage_finances.park_entry_fee_dollars |  |  |
| `staff` | Staff list |  | button | nav |  | manage_staff |  |  |
| `guests` | Guests list |  | button | nav |  |  |  |  |
| `finances` | Finances |  | button | nav |  | manage_finances |  |  |
| `research` | Research |  | button | nav |  | manage_finances.research_focus |  |  |
| `news` | Recent messages |  | button | nav |  |  |  |  |
| `cheats` | Cheats menu |  | dropdown | nav |  |  |  |  |
| `debug` | Debug menu |  | dropdown | nav |  |  |  |  |
| `network` | Multiplayer menu |  | dropdown | nav |  |  |  |  |
| `chat` | Chat |  | button | nav |  |  |  |  |

### Ride (`ride`)

Opened by: Click the ride in the park, or its row in the Rides list.

| Key | Control | Page | Widget | Role | Game action | Neuro | Used by us | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `close` | Close box |  | button | nav |  |  |  |  |
| `tab_1` | Main tab |  | tab | nav |  |  |  |  |
| `tab_2` | Vehicle tab |  | tab | nav |  |  |  |  |
| `tab_3` | Operating tab |  | tab | nav |  |  |  |  |
| `tab_4` | Maintenance tab |  | tab | nav |  |  |  |  |
| `tab_5` | Colour tab |  | tab | nav |  |  |  |  |
| `tab_6` | Music tab |  | tab | nav |  |  |  |  |
| `tab_7` | Measurements tab |  | tab | nav |  |  |  |  |
| `tab_8` | Graphs tab |  | tab | nav |  |  |  |  |
| `tab_9` | Income tab |  | tab | nav |  |  |  |  |
| `tab_10` | Customers tab |  | tab | nav |  |  |  |  |
| `view` | Viewport subject (overall view, a train, a station) (current choice) | Main | dropdown | view |  |  |  |  |
| `view_dropdown` | Viewport subject (overall view, a train, a station) | Main | dropdown | view |  |  |  |  |
| `open` | Status dropdown (close, simulate, test, open) | Main | dropdown | setting | `ridesetstatus` | update_ride.status |  | Simulate is not offered to Neuro. |
| `close_light` | Close (red light) | Main | light | setting | `ridesetstatus` | update_ride.status |  |  |
| `simulate_light` | Simulate (grey light) | Main | light | setting | `ridesetstatus` |  |  |  |
| `test_light` | Test (amber light) | Main | light | setting | `ridesetstatus` | update_ride.status |  |  |
| `open_light` | Open (green light) | Main | light | setting | `ridesetstatus` | update_ride.status | Builds open a new ride with it. |  |
| `construction` | Construction (reopen the builder) | Main | button | nav |  |  |  |  |
| `rename` | Rename | Main | button | setting | `ridesetname` | update_ride.name |  |  |
| `locate` | Locate (scroll the main view to it) | Main | button | view |  |  |  |  |
| `demolish` | Demolish | Main | button | setting | `ridedemolish` | demolish_ride |  |  |
| `vehicle_type` | Vehicle type (current choice) | Vehicle | dropdown | view |  |  |  |  |
| `vehicle_type_dropdown` | Vehicle type | Vehicle | dropdown | setting | `ridesetvehicle` |  |  |  |
| `reversed_trains` | Reversed trains | Vehicle | checkbox | setting | `ridesetvehicle` |  |  |  |
| `trains` | Number of trains | Vehicle | spinner | setting | `ridesetvehicle` | service_ride / tune_coaster |  |  |
| `trains_increase` | Number of trains + | Vehicle | button | setting | `ridesetvehicle` | service_ride / tune_coaster |  |  |
| `trains_decrease` | Number of trains - | Vehicle | button | setting | `ridesetvehicle` | service_ride / tune_coaster |  |  |
| `cars_per_train` | Cars per train | Vehicle | spinner | setting | `ridesetvehicle` | service_ride / tune_coaster |  |  |
| `cars_per_train_increase` | Cars per train + | Vehicle | button | setting | `ridesetvehicle` | service_ride / tune_coaster |  |  |
| `cars_per_train_decrease` | Cars per train - | Vehicle | button | setting | `ridesetvehicle` | service_ride / tune_coaster |  |  |
| `mode` | Operating mode (current choice) | Operating | dropdown | view |  |  |  |  |
| `mode_dropdown` | Operating mode | Operating | dropdown | setting | `ridesetsetting` | tune_coaster.mode |  |  |
| `mode_tweak` | Mode setting (launch speed, laps, swings, time limit) | Operating | spinner | setting | `ridesetsetting` | tune_coaster.launch_speed_mph |  |  |
| `mode_tweak_increase` | Mode setting (launch speed, laps, swings, time limit) + | Operating | button | setting | `ridesetsetting` | tune_coaster.launch_speed_mph |  |  |
| `mode_tweak_decrease` | Mode setting (launch speed, laps, swings, time limit) - | Operating | button | setting | `ridesetsetting` | tune_coaster.launch_speed_mph |  |  |
| `lift_hill_speed` | Lift hill speed | Operating | spinner | setting | `ridesetsetting` | tune_coaster.lift_speed_mph |  |  |
| `lift_hill_speed_increase` | Lift hill speed + | Operating | button | setting | `ridesetsetting` | tune_coaster.lift_speed_mph |  |  |
| `lift_hill_speed_decrease` | Lift hill speed - | Operating | button | setting | `ridesetsetting` | tune_coaster.lift_speed_mph |  |  |
| `circuits` | Circuits per ride | Operating | spinner | setting | `ridesetsetting` |  |  |  |
| `circuits_increase` | Circuits per ride + | Operating | button | setting | `ridesetsetting` |  |  |  |
| `circuits_decrease` | Circuits per ride - | Operating | button | setting | `ridesetsetting` |  |  |  |
| `load_checkbox` | Wait for load | Operating | checkbox | setting | `ridesetsetting` | service_ride |  |  |
| `load` | Load to wait for (quarter, half, three quarters, full, any) (current choice) | Operating | dropdown | view |  |  |  |  |
| `load_dropdown` | Load to wait for (quarter, half, three quarters, full, any) | Operating | dropdown | setting | `ridesetsetting` | service_ride |  |  |
| `leave_when_another_arrives` | Leave if another train arrives | Operating | checkbox | setting | `ridesetsetting` |  |  |  |
| `minimum_length_checkbox` | Minimum waiting time on/off | Operating | checkbox | setting | `ridesetsetting` | service_ride |  |  |
| `minimum_length` | Minimum waiting time | Operating | spinner | setting | `ridesetsetting` | service_ride |  |  |
| `minimum_length_increase` | Minimum waiting time + | Operating | button | setting | `ridesetsetting` | service_ride |  |  |
| `minimum_length_decrease` | Minimum waiting time - | Operating | button | setting | `ridesetsetting` | service_ride |  |  |
| `maximum_length_checkbox` | Maximum waiting time on/off | Operating | checkbox | setting | `ridesetsetting` | service_ride |  |  |
| `maximum_length` | Maximum waiting time | Operating | spinner | setting | `ridesetsetting` | service_ride |  |  |
| `maximum_length_increase` | Maximum waiting time + | Operating | button | setting | `ridesetsetting` | service_ride |  |  |
| `maximum_length_decrease` | Maximum waiting time - | Operating | button | setting | `ridesetsetting` | service_ride |  |  |
| `synchronise` | Synchronise with adjacent stations | Operating | checkbox | setting | `ridesetsetting` |  | Synchronised coaster openings. |  |
| `ride_type` | Ride type (cheat) (current choice) | Operating | dropdown | view |  |  |  |  |
| `ride_type_dropdown` | Ride type (cheat) | Operating | dropdown | setting | `ridesetsetting` |  |  |  |
| `inspection_interval` | Inspection interval (current choice) | Maintenance | dropdown | view |  |  |  |  |
| `inspection_interval_dropdown` | Inspection interval | Maintenance | dropdown | setting | `ridesetsetting` | service_ride |  |  |
| `locate_mechanic` | Locate the nearest mechanic | Maintenance | button | view |  |  |  |  |
| `refurbish` | Refurbish | Maintenance | button | setting | `ridedemolish` | service_ride |  | Confirmed in the same prompt as Demolish. |
| `force_breakdown` | Force a breakdown (debug) | Maintenance | dropdown | setting |  |  |  |  |
| `colour_scheme` | Track colour scheme to edit (current choice) | Colour | dropdown | view |  |  |  |  |
| `colour_scheme_dropdown` | Track colour scheme to edit | Colour | dropdown | view |  |  |  |  |
| `main_colour` | Track main colour | Colour | colour | setting | `ridesetappearance` | choose_site / finish_coaster (ride colour theme) |  |  |
| `additional_colour` | Track additional colour | Colour | colour | setting | `ridesetappearance` | choose_site / finish_coaster (ride colour theme) |  |  |
| `support_colour` | Supports colour | Colour | colour | setting | `ridesetappearance` | choose_site / finish_coaster (ride colour theme) |  |  |
| `paint_individual_area` | Paint an individual area with the scheme | Colour | toggle | tool | `ridesetcolourscheme` |  |  |  |
| `random_item_colour` | Random colour for the item sold | Colour | checkbox | setting | `ridesetappearance` |  |  |  |
| `maze_style` | Maze wall style (current choice) | Colour | dropdown | view |  |  |  |  |
| `maze_style_dropdown` | Maze wall style | Colour | dropdown | setting | `ridesetappearance` |  |  |  |
| `visibility_dropdown` | Ride visibility | Colour | dropdown | setting |  |  |  |  |
| `entrance_style` | Entrance and exit style (current choice) | Colour | dropdown | view |  |  |  |  |
| `entrance_style_dropdown` | Entrance and exit style | Colour | dropdown | setting | `ridesetappearance` |  |  |  |
| `vehicle_colour_scheme` | Vehicle colours: all the same, per train, per car (current choice) | Colour | dropdown | view |  |  |  |  |
| `vehicle_colour_scheme_dropdown` | Vehicle colours: all the same, per train, per car | Colour | dropdown | setting | `ridesetappearance` |  |  |  |
| `vehicle_colour_index` | Which train or car to colour (current choice) | Colour | dropdown | view |  |  |  |  |
| `vehicle_colour_index_dropdown` | Which train or car to colour | Colour | dropdown | view |  |  |  |  |
| `vehicle_body_colour` | Vehicle body colour | Colour | colour | setting | `ridesetappearance` | choose_site / finish_coaster (ride colour theme) |  |  |
| `vehicle_trim_colour` | Vehicle trim colour | Colour | colour | setting | `ridesetappearance` | choose_site / finish_coaster (ride colour theme) |  |  |
| `vehicle_tertiary_colour` | Vehicle third colour | Colour | colour | setting | `ridesetappearance` | choose_site / finish_coaster (ride colour theme) |  |  |
| `randomise_vehicle_colours` | Randomise vehicle colours | Colour | button | setting | `ridesetappearance` |  |  |  |
| `play_music` | Play music | Music | checkbox | setting | `ridesetsetting` |  |  |  |
| `music` | Music style (current choice) | Music | dropdown | view |  |  |  |  |
| `music_dropdown` | Music style | Music | dropdown | setting | `ridesetsetting` |  |  |  |
| `save_track_design` | Save track design | Measurements | dropdown | nav |  |  |  |  |
| `select_nearby_scenery` | Select scenery to save with the design | Measurements | toggle | tool |  |  |  |  |
| `reset_selection` | Reset the scenery selection | Measurements | button | nav |  |  |  |  |
| `save_design` | Save the design | Measurements | button | nav |  |  |  |  |
| `cancel_design` | Cancel saving | Measurements | button | nav |  |  |  |  |
| `graph_velocity` | Velocity graph | Graphs | button | view |  |  |  |  |
| `graph_altitude` | Altitude graph | Graphs | button | view |  |  |  |  |
| `graph_vertical` | Vertical G graph | Graphs | button | view |  |  |  |  |
| `graph_lateral` | Lateral G graph | Graphs | button | view |  |  |  |  |
| `primary_price` | Ride price (or the price of the item sold) | Income | spinner | setting | `ridesetprice` | update_ride.price_dollars |  |  |
| `primary_price_increase` | Ride price (or the price of the item sold) + | Income | button | setting | `ridesetprice` | update_ride.price_dollars |  |  |
| `primary_price_decrease` | Ride price (or the price of the item sold) - | Income | button | setting | `ridesetprice` | update_ride.price_dollars |  |  |
| `primary_price_same_throughout_park` | Same price throughout the park | Income | checkbox | setting | `parksetparameter` |  |  |  |
| `secondary_price` | Second price (on-ride photo, second item) | Income | spinner | setting | `ridesetprice` |  |  | Only the rain event's umbrella price changes it, and that goes by direct action. |
| `secondary_price_increase` | Second price (on-ride photo, second item) + | Income | button | setting | `ridesetprice` |  |  | Only the rain event's umbrella price changes it, and that goes by direct action. |
| `secondary_price_decrease` | Second price (on-ride photo, second item) - | Income | button | setting | `ridesetprice` |  |  | Only the rain event's umbrella price changes it, and that goes by direct action. |
| `secondary_price_same_throughout_park` | Same second price throughout the park | Income | checkbox | setting | `parksetparameter` |  |  |  |
| `show_guests_thoughts` | Guests' thoughts about this ride | Customers | button | nav |  |  |  |  |
| `show_guests_on_ride` | Guests on this ride | Customers | button | nav |  |  |  |  |
| `show_guests_queuing` | Guests queuing for this ride | Customers | button | nav |  |  |  |  |

### Rides list (`ride_list`)

Opened by: Rides button on the toolbar.

| Key | Control | Page | Widget | Role | Game action | Neuro | Used by us | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `close` | Close box |  | button | nav |  |  |  |  |
| `tab_1` | Rides tab |  | tab | nav |  |  |  |  |
| `tab_2` | Shops and stalls tab |  | tab | nav |  |  |  |  |
| `tab_3` | Kiosks and facilities tab |  | tab | nav |  |  |  |  |
| `list` | The rides; a row opens that ride's window |  | list | nav |  | update_ride / demolish_ride |  |  |
| `open_close_all` | Open all / close all |  | dropdown | setting | `ridesetstatus` |  |  |  |
| `close_light` | Close all |  | light | setting | `ridesetstatus` |  |  |  |
| `open_light` | Open all |  | light | setting | `ridesetstatus` |  |  |  |
| `quick_demolish` | Quick demolish (a row click demolishes) |  | toggle | setting | `ridedemolish` |  |  |  |
| `search` | Search box |  | text | view |  |  |  |  |
| `search_clear` | Clear the search |  | button | view |  |  |  |  |
| `header_name` | Sort by name |  | button | view |  |  |  |  |
| `header_other` | Sort by the shown column |  | button | view |  |  |  |  |
| `header_customise` | Which column to show |  | dropdown | view |  |  |  |  |

### Demolish / refurbish prompt (`ride_prompt`)

Opened by: Demolish or Refurbish in a ride window.

| Key | Control | Page | Widget | Role | Game action | Neuro | Used by us | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `close` | Close box |  | button | nav |  |  |  |  |
| `confirm` | Demolish / Refurbish |  | button | setting | `ridedemolish` | demolish_ride / service_ride.action=refurbish |  |  |
| `cancel` | Cancel |  | button | nav |  |  |  |  |

### Staff list (`staff_list`)

Opened by: Staff button on the toolbar.

| Key | Control | Page | Widget | Role | Game action | Neuro | Used by us | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `close` | Close box |  | button | nav |  |  |  |  |
| `tab_1` | Handymen tab |  | tab | nav |  |  |  |  |
| `tab_2` | Mechanics tab |  | tab | nav |  |  |  |  |
| `tab_3` | Security guards tab |  | tab | nav |  |  |  |  |
| `tab_4` | Entertainers tab |  | tab | nav |  |  |  |  |
| `handymen_tab` | Handymen tab (same as tab_1) |  | tab | nav |  |  |  |  |
| `mechanics_tab` | Mechanics tab (same as tab_2) |  | tab | nav |  |  |  |  |
| `security_tab` | Security guards tab (same as tab_3) |  | tab | nav |  |  |  |  |
| `entertainers_tab` | Entertainers tab (same as tab_4) |  | tab | nav |  |  |  |  |
| `list` | The staff of this kind; a row opens that person's window |  | list | nav |  | manage_staff.action=fire |  |  |
| `hire` | Hire |  | button | setting | `staffhire` | manage_staff.action=hire_* |  |  |
| `uniform_colour` | Uniform colour of this kind of staff |  | colour | setting | `staffsetcolour` |  |  |  |
| `quick_fire` | Quick fire (a row click fires) |  | toggle | setting | `stafffire` |  |  |  |
| `show_patrol_area` | Show patrol areas |  | toggle | view |  |  | Fallback overview after direct patrol changes. |  |
| `map` | Show these staff on the map |  | button | nav |  |  |  |  |

### Patrol area (`patrol_area`)

Opened by: Set patrol area in the staff member's patrol dropdown.

| Key | Control | Page | Widget | Role | Game action | Neuro | Used by us | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `close` | Close box |  | button | nav |  |  |  |  |
| `size` | Patrol brush size |  | spinner | setting |  |  | Fits the changed patrol tiles. |  |
| `size_increase` | Patrol brush size + |  | button | setting |  |  | Fits the changed patrol tiles. |  |
| `size_decrease` | Patrol brush size - |  | button | setting |  |  | Fits the changed patrol tiles. |  |

### Staff member (`staff`)

Opened by: A row of the staff list, or a click on the person in the park. The game opens it by itself for a new hire.

| Key | Control | Page | Widget | Role | Game action | Neuro | Used by us | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `close` | Close box |  | button | nav |  |  |  |  |
| `tab_1` | Overview tab |  | tab | nav |  |  |  |  |
| `tab_2` | Orders tab |  | tab | nav |  |  |  |  |
| `tab_3` | Statistics tab |  | tab | nav |  |  |  |  |
| `pickup` | Pick up and put down somewhere else | Overview | button | tool | `peeppickup` | manage_staff.action=clean_litter\|hire_cleanup |  |  |
| `patrol` | Set or clear the patrol area | Overview | dropdown | tool | `staffsetpatrolarea` | manage_staff.action=assign_patrol, expand_patrol, clear_patrol, auto_patrol | Paints and erases with square brushes and connecting strokes. Clears a whole patrol from the staff dropdown. |  |
| `rename` | Rename | Overview | button | setting | `staffsetname` |  |  |  |
| `locate` | Locate | Overview | button | view |  |  |  |  |
| `fire` | Fire | Overview | button | setting | `stafffire` | manage_staff.action=fire |  |  |
| `checkbox_1` | Order 1: sweep footpaths (handyman) / inspect rides (mechanic) | Orders | checkbox | setting | `staffsetorders` |  | House rule only. |  |
| `checkbox_2` | Order 2: water gardens (handyman) / fix rides (mechanic) | Orders | checkbox | setting | `staffsetorders` |  | House rule only. |  |
| `checkbox_3` | Order 3: empty litter bins (handyman) | Orders | checkbox | setting | `staffsetorders` |  | House rule only. |  |
| `checkbox_4` | Order 4: mow grass (handyman) | Orders | checkbox | setting | `staffsetorders` |  | Handymen are hired with mowing off. |  |
| `costume` | Entertainer costume (current choice) | Orders | dropdown | view |  |  |  |  |
| `costume_dropdown` | Entertainer costume | Orders | dropdown | setting | `staffsetcostume` |  |  |  |

### Fire staff prompt (`staff_fire_prompt`)

Opened by: Fire in a staff window.

| Key | Control | Page | Widget | Role | Game action | Neuro | Used by us | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `close` | Close box |  | button | nav |  |  |  |  |
| `confirm` | Yes, fire |  | button | setting | `stafffire` | manage_staff.action=fire |  |  |
| `cancel` | Cancel |  | button | nav |  |  |  |  |

### Finances (`finances`)

Opened by: Finances button on the toolbar.

| Key | Control | Page | Widget | Role | Game action | Neuro | Used by us | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `close` | Close box |  | button | nav |  |  |  |  |
| `tab_1` | Summary tab |  | tab | nav |  |  |  |  |
| `tab_2` | Cash graph tab |  | tab | nav |  |  |  |  |
| `tab_3` | Park value graph tab |  | tab | nav |  |  |  |  |
| `tab_4` | Profit graph tab |  | tab | nav |  |  |  |  |
| `tab_5` | Marketing tab |  | tab | nav |  |  |  |  |
| `tab_6` | Research tab |  | tab | nav |  |  |  |  |
| `loan` | Loan | Summary | spinner | setting | `parksetloan` | manage_finances.loan_delta_dollars |  |  |
| `loan_increase` | Loan + | Summary | button | setting | `parksetloan` | manage_finances.loan_delta_dollars |  |  |
| `loan_decrease` | Loan - | Summary | button | setting | `parksetloan` | manage_finances.loan_delta_dollars |  |  |
| `campaign_1` | Start campaign: vouchers for free park entry | Marketing | button | nav |  | manage_finances.ad_campaign=free_entry |  |  |
| `campaign_2` | Start campaign: vouchers for a free ride | Marketing | button | nav |  | manage_finances.ad_campaign=ride_voucher |  |  |
| `campaign_3` | Start campaign: vouchers for half-price park entry | Marketing | button | nav |  | manage_finances.ad_campaign=half_price |  |  |
| `campaign_4` | Start campaign: vouchers for free food or drink | Marketing | button | nav |  | manage_finances.ad_campaign=food_voucher |  |  |
| `campaign_5` | Start campaign: advertise the park | Marketing | button | nav |  | manage_finances.ad_campaign=park_ads |  |  |
| `campaign_6` | Start campaign: advertise a ride | Marketing | button | nav |  | manage_finances.ad_campaign=ride_ads |  |  |
| `research_funding` | Research funding level (current choice) | Research | dropdown | view |  |  |  |  |
| `research_funding_dropdown` | Research funding level | Research | dropdown | setting | `parksetresearchfunding` | manage_finances.research_funding |  |  |
| `priority_transport` | Research priority: Transport rides | Research | checkbox | setting | `parksetresearchfunding` | manage_finances.research_focus |  | research_focus ticks exactly one category; any other combination is out of reach. |
| `priority_gentle` | Research priority: Gentle rides | Research | checkbox | setting | `parksetresearchfunding` | manage_finances.research_focus |  | research_focus ticks exactly one category; any other combination is out of reach. |
| `priority_roller_coasters` | Research priority: Roller coasters | Research | checkbox | setting | `parksetresearchfunding` | manage_finances.research_focus |  | research_focus ticks exactly one category; any other combination is out of reach. |
| `priority_thrill` | Research priority: Thrill rides | Research | checkbox | setting | `parksetresearchfunding` | manage_finances.research_focus |  | research_focus ticks exactly one category; any other combination is out of reach. |
| `priority_water` | Research priority: Water rides | Research | checkbox | setting | `parksetresearchfunding` | manage_finances.research_focus |  | research_focus ticks exactly one category; any other combination is out of reach. |
| `priority_shops` | Research priority: Shops and stalls | Research | checkbox | setting | `parksetresearchfunding` | manage_finances.research_focus |  | research_focus ticks exactly one category; any other combination is out of reach. |
| `priority_scenery` | Research priority: Scenery and theming | Research | checkbox | setting | `parksetresearchfunding` | manage_finances.research_focus |  | research_focus ticks exactly one category; any other combination is out of reach. |

### New marketing campaign (`new_campaign`)

Opened by: A campaign button on the Marketing page of Finances.

| Key | Control | Page | Widget | Role | Game action | Neuro | Used by us | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `close` | Close box |  | button | nav |  |  |  |  |
| `ride` | Which ride or which item the campaign is for (current choice) |  | dropdown | view |  |  |  |  |
| `ride_dropdown` | Which ride or which item the campaign is for |  | dropdown | setting | `parkmarketing` | manage_finances.ad_campaign=ride_voucher, ride_ads or food_voucher (ride_id) |  |  |
| `weeks` | Length in weeks (2 to 12) |  | spinner | setting | `parkmarketing` | manage_finances.campaign_weeks (2 to 6) |  |  |
| `weeks_increase` | Length in weeks (2 to 12) + |  | button | setting | `parkmarketing` | manage_finances.campaign_weeks (2 to 6) |  |  |
| `weeks_decrease` | Length in weeks (2 to 12) - |  | button | setting | `parkmarketing` | manage_finances.campaign_weeks (2 to 6) |  |  |
| `start` | Start this campaign |  | button | setting | `parkmarketing` | manage_finances.ad_campaign |  |  |

### Research (`research`)

Opened by: Research button on the toolbar.

| Key | Control | Page | Widget | Role | Game action | Neuro | Used by us | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `close` | Close box |  | button | nav |  |  |  |  |
| `tab_1` | Development tab |  | tab | nav |  |  |  |  |
| `tab_2` | Funding tab |  | tab | nav |  |  |  |  |
| `last_development` | Show the last invention | Development | button | nav |  |  |  |  |
| `research_funding` | Research funding level (current choice) | Funding | dropdown | view |  |  |  |  |
| `research_funding_dropdown` | Research funding level | Funding | dropdown | setting | `parksetresearchfunding` | manage_finances.research_funding |  |  |
| `priority_transport` | Research priority: Transport rides | Funding | checkbox | setting | `parksetresearchfunding` | manage_finances.research_focus |  | research_focus ticks exactly one category; any other combination is out of reach. |
| `priority_gentle` | Research priority: Gentle rides | Funding | checkbox | setting | `parksetresearchfunding` | manage_finances.research_focus |  | research_focus ticks exactly one category; any other combination is out of reach. |
| `priority_roller_coasters` | Research priority: Roller coasters | Funding | checkbox | setting | `parksetresearchfunding` | manage_finances.research_focus |  | research_focus ticks exactly one category; any other combination is out of reach. |
| `priority_thrill` | Research priority: Thrill rides | Funding | checkbox | setting | `parksetresearchfunding` | manage_finances.research_focus |  | research_focus ticks exactly one category; any other combination is out of reach. |
| `priority_water` | Research priority: Water rides | Funding | checkbox | setting | `parksetresearchfunding` | manage_finances.research_focus |  | research_focus ticks exactly one category; any other combination is out of reach. |
| `priority_shops` | Research priority: Shops and stalls | Funding | checkbox | setting | `parksetresearchfunding` | manage_finances.research_focus |  | research_focus ticks exactly one category; any other combination is out of reach. |
| `priority_scenery` | Research priority: Scenery and theming | Funding | checkbox | setting | `parksetresearchfunding` | manage_finances.research_focus |  | research_focus ticks exactly one category; any other combination is out of reach. |

### Park information (`park`)

Opened by: Park button on the toolbar, or a click on the park entrance.

| Key | Control | Page | Widget | Role | Game action | Neuro | Used by us | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `close` | Close box |  | button | nav |  |  |  |  |
| `tab_1` | Entrance tab |  | tab | nav |  |  |  |  |
| `tab_2` | Rating tab |  | tab | nav |  |  |  |  |
| `tab_3` | Guests tab |  | tab | nav |  |  |  |  |
| `tab_4` | Admission price tab |  | tab | nav |  |  |  |  |
| `tab_5` | Statistics tab |  | tab | nav |  |  |  |  |
| `tab_6` | Objective tab |  | tab | nav |  |  |  |  |
| `tab_7` | Awards tab |  | tab | nav |  |  |  |  |
| `open_or_close` | Open or close the park | Entrance | dropdown | setting | `parksetparameter` |  |  | Streamer console only. |
| `close_light` | Close the park | Entrance | light | setting | `parksetparameter` |  |  | Streamer console only. |
| `open_light` | Open the park | Entrance | light | setting | `parksetparameter` |  |  | Streamer console only. |
| `buy_land_rights` | Buy land or construction rights | Entrance | button | tool | `landbuyrights` | manage_land |  |  |
| `locate` | Locate the entrance | Entrance | button | view |  |  |  |  |
| `rename` | Rename the park | Entrance | button | setting | `parksetname` |  |  |  |
| `price` | Park entrance fee | Admission price | spinner | setting | `parksetentrancefee` | manage_finances.park_entry_fee_dollars |  |  |
| `price_increase` | Park entrance fee + | Admission price | button | setting | `parksetentrancefee` | manage_finances.park_entry_fee_dollars |  |  |
| `price_decrease` | Park entrance fee - | Admission price | button | setting | `parksetentrancefee` | manage_finances.park_entry_fee_dollars |  |  |
| `enter_name` | Enter a name for the scenario chart (once the objective is met) | Objective | button | nav |  |  |  |  |

### Guest (`guest`)

Opened by: A click on the guest in the park, or a row of the guests list.

| Key | Control | Page | Widget | Role | Game action | Neuro | Used by us | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `close` | Close box |  | button | nav |  |  |  |  |
| `tab_1` | Overview tab |  | tab | nav |  |  |  |  |
| `tab_2` | Needs tab |  | tab | nav |  |  |  |  |
| `tab_3` | Rides tab |  | tab | nav |  |  |  |  |
| `tab_4` | Cash tab |  | tab | nav |  |  |  |  |
| `tab_5` | Thoughts tab |  | tab | nav |  |  |  |  |
| `tab_6` | Items tab |  | tab | nav |  |  |  |  |
| `tab_7` | Debug tab |  | tab | nav |  |  |  |  |
| `pickup` | Pick up and put down somewhere else | Overview | button | tool | `peeppickup` | guest_action.action=drop_in_water\|move_to_zone (chaos mode) |  |  |
| `rename` | Rename | Overview | button | setting | `guestsetname` | guest_action.action=rename (chaos mode) |  |  |
| `locate` | Locate | Overview | button | view |  |  |  |  |
| `track` | Report this guest's actions in the messages | Overview | toggle | setting | `guestsetflags` |  |  |  |

### Guests list (`guest_list`)

Opened by: Guests button on the toolbar.

| Key | Control | Page | Widget | Role | Game action | Neuro | Used by us | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `close` | Close box |  | button | nav |  |  |  |  |
| `tab_1` | Individual guests tab |  | tab | nav |  |  |  |  |
| `tab_2` | Summarised tab |  | tab | nav |  |  |  |  |
| `page_dropdown` | Page of the list |  | dropdown | view |  |  |  |  |
| `info_type_dropdown` | Show actions or thoughts |  | dropdown | view |  |  |  |  |
| `map` | Show the guests on the map |  | button | nav |  |  |  |  |
| `filter_by_name` | Filter by name |  | toggle | view |  |  |  |  |
| `tracking` | Only guests being tracked |  | toggle | view |  |  |  |  |
| `list` | The guests; a row opens that guest's window |  | list | nav |  |  |  |  |

### Text prompt (`text_input`)

Opened by: Rename buttons, and a click on the value of a price or loan spinner.

| Key | Control | Page | Widget | Role | Game action | Neuro | Used by us | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `close` | Close box |  | button | nav |  |  |  |  |
| `ok` | OK |  | button | setting |  | update_ride.name, guest_action.name, and long price or loan changes |  |  |
| `cancel` | Cancel |  | button | nav |  |  |  |  |

### New ride (`construct_ride`)

Opened by: New ride button on the toolbar.

| Key | Control | Page | Widget | Role | Game action | Neuro | Used by us | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `close` | Close box |  | button | nav |  |  |  |  |
| `tab_1` | Transport tab |  | tab | nav |  |  |  |  |
| `tab_2` | Gentle tab |  | tab | nav |  |  |  |  |
| `tab_3` | Roller coasters tab |  | tab | nav |  |  |  |  |
| `tab_4` | Thrill tab |  | tab | nav |  |  |  |  |
| `tab_5` | Water tab |  | tab | nav |  |  |  |  |
| `tab_6` | Shops and stalls tab |  | tab | nav |  |  |  |  |
| `tab_7` | Research tab |  | tab | nav |  |  |  |  |
| `ride_list` | The rides; a click creates one and opens its builder |  | list | setting | `ridecreate` | start_build / choose_site | Builds pick the planned ride here. |  |

### Track designs (`track_list`)

Opened by: Picking a tracked ride in New ride.

| Key | Control | Page | Widget | Role | Game action | Neuro | Used by us | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `close` | Close box |  | button | nav |  |  |  |  |
| `back` | Back to New ride |  | button | nav |  |  |  |  |
| `track_list` | The designs; a click starts placing one |  | list | nav |  | choose_site | Builds pick the planned design here. |  |
| `rotate` | Rotate the preview |  | button | view |  |  |  |  |
| `toggle_scenery` | Place the design's scenery too |  | toggle | setting |  |  | Set as the build plan says. |  |

### Place track design (`track_place`)

Opened by: Picking a design in the track designs list.

| Key | Control | Page | Widget | Role | Game action | Neuro | Used by us | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `close` | Close box |  | button | nav |  |  |  |  |
| `rotate` | Rotate the design |  | button | setting |  |  | Turned to the planned direction. |  |
| `mirror` | Mirror the design |  | button | setting |  |  |  |  |
| `select_different_design` | Back to the designs list |  | button | nav |  |  |  |  |

### Ride construction (`ride_construction`)

Opened by: Creating a ride, or Construction in its window.

| Key | Control | Page | Widget | Role | Game action | Neuro | Used by us | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `close` | Close box |  | button | nav |  |  |  |  |
| `open_track` | Open slide |  | button | setting | `trackplace` | start_build.design |  |  |
| `covered_track` | Enclosed slide |  | button | setting | `trackplace` | start_build.design |  |  |
| `maze_build` | Build maze passages |  | button | setting | `mazesettrack` | start_build.design |  |  |
| `maze_move` | Move maze cursor |  | button | setting | `mazesettrack` | start_build.design |  |  |
| `maze_fill` | Fill maze passages |  | button | setting | `mazesettrack` | start_build.design |  |  |
| `maze_0` | Maze step NE |  | button | setting | `mazesettrack` | start_build.design |  |  |
| `maze_1` | Maze step SE |  | button | setting | `mazesettrack` | start_build.design |  |  |
| `maze_2` | Maze step SW |  | button | setting | `mazesettrack` | start_build.design |  |  |
| `maze_3` | Maze step NW |  | button | setting | `mazesettrack` | start_build.design |  |  |
| `left_curve_very_small` | Sharp left turn |  | button | setting | `trackplace` | add_element |  |  |
| `left_curve_small` | Small left turn |  | button | setting | `trackplace` | add_element |  |  |
| `left_curve` | Medium left turn |  | button | setting | `trackplace` | add_element |  |  |
| `left_curve_large` | Wide left turn |  | button | setting | `trackplace` | add_element |  |  |
| `straight` | Straight track |  | button | setting | `trackplace` | add_element |  |  |
| `right_curve_large` | Wide right turn |  | button | setting | `trackplace` | add_element |  |  |
| `right_curve` | Medium right turn |  | button | setting | `trackplace` | add_element |  |  |
| `right_curve_small` | Small right turn |  | button | setting | `trackplace` | add_element |  |  |
| `right_curve_very_small` | Sharp right turn |  | button | setting | `trackplace` | add_element |  |  |
| `special_track_dropdown` | Special track pieces (station, loops, helices, brakes) |  | dropdown | setting | `trackplace` | add_element |  |  |
| `slope_down_vertical` | Vertical down slope |  | button | setting | `trackplace` | add_element |  |  |
| `slope_down_steep` | Steep down slope |  | button | setting | `trackplace` | add_element |  |  |
| `slope_down` | Gentle down slope |  | button | setting | `trackplace` | add_element |  |  |
| `level` | Level track |  | button | setting | `trackplace` | add_element |  |  |
| `slope_up` | Gentle up slope |  | button | setting | `trackplace` | add_element |  |  |
| `slope_up_steep` | Steep up slope |  | button | setting | `trackplace` | add_element |  |  |
| `slope_up_vertical` | Vertical up slope |  | button | setting | `trackplace` | add_element |  |  |
| `chain_lift` | Chain lift hill |  | toggle | setting | `trackplace` | add_element |  |  |
| `bank_left` | Bank left |  | button | setting | `trackplace` | add_element |  |  |
| `bank_straight` | No roll / level banking |  | button | setting | `trackplace` | add_element |  |  |
| `bank_right` | Bank right |  | button | setting | `trackplace` | add_element |  |  |
| `construct` | Build this piece |  | button | setting | `trackplace` | add_element |  |  |
| `demolish` | Demolish the last track piece |  | button | setting | `trackremove` | undo_elements |  |  |
| `previous_section` | Step back along the track |  | button | nav |  |  |  |  |
| `next_section` | Step forward along the track |  | button | nav |  |  |  |  |
| `entrance` | Place the entrance |  | button | tool | `rideentranceexitplace` |  | Builds place the planned entrance with it. |  |
| `exit` | Place the exit |  | button | tool | `rideentranceexitplace` |  | Builds place the planned exit with it. |  |
| `rotate` | Rotate |  | button | setting |  |  | Flat rides and initial stations are turned to the planned direction. |  |
| `speed_up` | Increase brake or booster target speed |  | button | setting | `trackplace` |  | Matches the brake speed requested by the track step. |  |
| `speed_down` | Decrease brake or booster target speed |  | button | setting | `trackplace` |  | Matches the brake speed requested by the track step. |  |

### Footpaths (`footpath`)

Opened by: Footpaths button on the toolbar.

| Key | Control | Page | Widget | Role | Game action | Neuro | Used by us | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `close` | Close box |  | button | nav |  |  |  |  |
| `footpath_type` | Path surface |  | dropdown | setting |  |  | Builds choose the planned surface. |  |
| `queue_type` | Queue surface |  | dropdown | setting |  |  | Builds choose the planned queue. |  |
| `railings_type` | Railings |  | dropdown | setting |  |  |  |  |
| `construct_on_land` | Build on the land, a click per tile |  | toggle | tool | `footpathplace` | start_build(paths) / choose_site | Used for pieces on the ground. |  |
| `construct_bridge_or_tunnel` | Build piece by piece (bridges, tunnels, ramps) |  | toggle | tool | `footpathplace` |  | Used for pieces off the ground. |  |
| `construct_drag_area` | Drag out an area of path |  | toggle | tool | `footpathplace` |  |  |  |
| `direction_nw` | Direction: screen north-west |  | button | setting |  |  | Piece-by-piece building. |  |
| `direction_ne` | Direction: screen north-east |  | button | setting |  |  | Piece-by-piece building. |  |
| `direction_sw` | Direction: screen south-west |  | button | setting |  |  | Piece-by-piece building. |  |
| `direction_se` | Direction: screen south-east |  | button | setting |  |  | Piece-by-piece building. |  |
| `slope_down` | Slope down |  | button | setting |  |  | Piece-by-piece building. |  |
| `level` | Level |  | button | setting |  |  | Piece-by-piece building. |  |
| `slope_up` | Slope up |  | button | setting |  |  | Piece-by-piece building. |  |
| `construct` | Build this piece |  | button | setting | `footpathplace` |  | Piece-by-piece building. |  |
| `remove` | Remove the last piece |  | button | setting | `footpathremove` |  |  |  |

### Land rights (`land_rights`)

Opened by: Buy land rights on the park entrance tab.

| Key | Control | Page | Widget | Role | Game action | Neuro | Used by us | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `close` | Close box |  | button | nav |  |  |  |  |
| `land` | Buy land |  | toggle | tool | `landbuyrights` | manage_land |  |  |
| `rights` | Buy construction rights |  | toggle | tool | `landbuyrights` | manage_land |  |  |
| `size_increase` | Increase parcel size |  | button | setting |  |  |  |  |
| `size_decrease` | Decrease parcel size |  | button | setting |  |  |  |  |

### Land (`land`)

Opened by: Land button on the toolbar.

| Key | Control | Page | Widget | Role | Game action | Neuro | Used by us | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `close` | Close box |  | button | nav |  |  |  |  |
| `mountain_mode` | Mountain tool |  | toggle | setting |  | terraform_zone |  |  |
| `paint_mode` | Paint mode (surface only, no height) |  | toggle | setting |  | terraform_zone.operation=paint_ground |  |  |
| `size` | Tool size |  | spinner | setting |  | terraform_zone |  |  |
| `size_increase` | Tool size + |  | button | setting |  | terraform_zone |  |  |
| `size_decrease` | Tool size - |  | button | setting |  | terraform_zone |  |  |
| `floor` | Ground surface to paint |  | dropdown | setting | `surfacesetstyle` | terraform_zone.ground_style |  |  |
| `wall` | Cliff edge to paint |  | dropdown | setting | `surfacesetstyle` |  |  |  |

### Water (`water`)

Opened by: Water button on the toolbar.

| Key | Control | Page | Widget | Role | Game action | Neuro | Used by us | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `close` | Close box |  | button | nav |  |  |  |  |
| `size` | Tool size |  | spinner | setting |  | terraform_zone.operation=dig_lake\|fill_water |  |  |
| `size_increase` | Tool size + |  | button | setting |  | terraform_zone.operation=dig_lake\|fill_water |  |  |
| `size_decrease` | Tool size - |  | button | setting |  | terraform_zone.operation=dig_lake\|fill_water |  |  |

### Clear scenery (`clear_scenery`)

Opened by: Clear scenery button on the toolbar.

| Key | Control | Page | Widget | Role | Game action | Neuro | Used by us | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `close` | Close box |  | button | nav |  |  |  |  |
| `size` | Tool size |  | spinner | setting |  | terraform_zone.operation=clear_trees |  |  |
| `size_increase` | Tool size + |  | button | setting |  | terraform_zone.operation=clear_trees |  |  |
| `size_decrease` | Tool size - |  | button | setting |  | terraform_zone.operation=clear_trees |  |  |
| `small_scenery` | Clear small scenery |  | toggle | setting | `clearscenery` | terraform_zone.operation=clear_trees |  |  |
| `large_scenery` | Clear large scenery |  | toggle | setting | `clearscenery` | terraform_zone.operation=clear_trees |  |  |
| `footpath` | Clear footpaths |  | toggle | setting | `clearscenery` | terraform_zone.operation=clear_trees |  |  |
| `walls` | Clear walls |  | toggle | setting | `clearscenery` | terraform_zone.operation=clear_trees |  |  |
| `footpath_additions` | Clear path additions |  | toggle | setting | `clearscenery` | terraform_zone.operation=clear_trees |  |  |

### Sign or banner (`sign`)

Opened by: Right-click a sign or banner.

| Key | Control | Page | Widget | Role | Game action | Neuro | Used by us | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `close` | Close box |  | button | nav |  |  |  |  |
| `rename` | Edit the lettering |  | button | setting | `signsetname / bannersetname` | decorate_area |  |  |
| `remove_banner` | Remove a path banner |  | button | tool | `bannerremove` | decorate_area / manage_paths |  |  |
| `no_entry` | Block entry through a path banner |  | toggle | setting | `bannersetstyle` | manage_paths |  |  |
| `remove_sign` | Remove a sign |  | button | tool | `wallremove / largesceneryremove` | decorate_area |  |  |

### Scenery (`scenery`)

Opened by: Scenery button on the toolbar.

| Key | Control | Page | Widget | Role | Game action | Neuro | Used by us | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `close` | Close box |  | button | nav |  |  |  |  |
| `list` | The scenery of the open tab; a click arms the placement tool |  | list | tool | `smallsceneryplace / largesceneryplace / wallplace / footpathadditionplace / bannerplace` | furnish_area / decorate_area / manage_paths |  |  |
| `rotate` | Rotate the object |  | button | setting |  | decorate_area |  |  |
| `repaint` | Repaint scenery already placed |  | toggle | tool |  | decorate_area |  |  |
| `primary_colour` | First colour |  | colour | setting |  | decorate_area |  |  |
| `secondary_colour` | Second colour |  | colour | setting |  | decorate_area |  |  |
| `tertiary_colour` | Third colour |  | colour | setting |  | decorate_area |  |  |
| `eyedropper` | Pick an object from the park |  | toggle | tool |  |  |  |  |
| `build_cluster` | Scatter a cluster |  | toggle | tool |  |  |  |  |
| `filter` | Filter box |  | text | view |  |  |  |  |
| `filter_clear` | Clear the filter |  | button | view |  |  |  |  |

### Map (`map`)

Opened by: Map button on the toolbar.

| Key | Control | Page | Widget | Role | Game action | Neuro | Used by us | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `close` | Close box |  | button | nav |  |  |  |  |
| `tab_1` | People tab |  | tab | nav |  |  |  |  |
| `tab_2` | Rides tab |  | tab | nav |  |  |  |  |
| `map` | The map; a click scrolls the main view there |  | list | view |  |  |  |  |

### Recent messages (`news`)

Opened by: Recent messages button on the toolbar.

| Key | Control | Page | Widget | Role | Game action | Neuro | Used by us | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `close` | Close box |  | button | nav |  |  |  |  |
| `tab_1` | Messages tab |  | tab | nav |  |  |  |  |
| `tab_2` | Options tab |  | tab | nav |  |  |  |  |

