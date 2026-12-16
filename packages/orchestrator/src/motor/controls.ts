import type { MotorWindowKind } from "@neuro-coaster/protocol";

/**
 * Every control of the game's windows that the motor can name: the widget
 * keys of openrct2/patches/0001-neuro-motor.patch, what each one does, and
 * whether Neuro can reach it today.
 *
 * This is the source of truth for docs/window-audit.md (`npm run audit:windows`
 * rewrites it) and tests/management.test.ts holds it to the patch in both
 * directions: a key here that the patch lacks fails, and so does a key the
 * patch has that is not described here.
 */

export type ControlRole =
  /** Gets around: tabs, close boxes, lists that open something. */
  | "nav"
  /** Changes only what is shown. */
  | "view"
  /** Changes the park. These are the ones worth exposing. */
  | "setting"
  /** Arms a tool that is then used in the world. */
  | "tool";

export type ControlWidget =
  | "button"
  | "tab"
  | "checkbox"
  | "spinner"
  | "dropdown"
  | "colour"
  | "light"
  | "list"
  | "text"
  | "toggle";

export interface ControlSpec {
  key: string;
  widget: ControlWidget;
  role: ControlRole;
  /** What a player would call it. */
  label: string;
  /** Zero-based page of the window it is on; omitted when it is on every page. */
  page?: number;
  /** The game action it runs, for settings. */
  action?: string;
  /** The Neuro SDK action (and field) that reaches it today. */
  sdk?: string;
  /** Operated by the orchestrator on its own account: part of a build, or a house rule. */
  auto?: string;
  note?: string;
  /** Key of the control this one is an arrow of; the summary lists the pair once. */
  partOf?: string;
}

export interface WindowSpec {
  kind: MotorWindowKind;
  title: string;
  /** Page names, in order, for windows with tabs. */
  pages?: readonly string[];
  /** How a player opens it, which is how the motor does too. */
  opens: string;
  controls: readonly ControlSpec[];
  /** Things in the window the motor cannot operate yet. */
  missing?: readonly string[];
}

type Extra = Partial<Pick<ControlSpec, "page" | "action" | "sdk" | "auto" | "note" | "partOf">>;

function c(key: string, widget: ControlWidget, role: ControlRole, label: string, extra: Extra = {}): ControlSpec {
  return { key, widget, role, label, ...extra };
}

function tabs(names: readonly string[]): ControlSpec[] {
  return names.map((name, index) => c(`tab_${index + 1}`, "tab", "nav", `${name} tab`));
}

const close = c("close", "button", "nav", "Close box");

/** A spinner is three widgets: the value (which some windows let you click to type one in) and its two arrows. */
function spinner(key: string, label: string, extra: Extra, names: { up?: string; down?: string } = {}): ControlSpec[] {
  return [
    c(key, "spinner", "setting", label, extra),
    c(names.up ?? `${key}_increase`, "button", "setting", `${label} +`, { ...extra, partOf: key }),
    c(names.down ?? `${key}_decrease`, "button", "setting", `${label} -`, { ...extra, partOf: key }),
  ];
}

/** A dropdown is two widgets: the box showing the choice and the button that opens the list. */
function dropdown(key: string, label: string, extra: Extra, boxKey?: string): ControlSpec[] {
  return [
    ...(boxKey ? [c(boxKey, "dropdown", "view", `${label} (current choice)`, pageOnly(extra))] : []),
    c(key, "dropdown", "setting", label, extra),
  ];
}

function pageOnly(extra: Extra): Extra {
  return extra.page === undefined ? {} : { page: extra.page };
}

const RIDE_PAGES = [
  "Main",
  "Vehicle",
  "Operating",
  "Maintenance",
  "Colour",
  "Music",
  "Measurements",
  "Graphs",
  "Income",
  "Customers",
] as const;

const RESEARCH_PRIORITIES: ReadonlyArray<[string, string]> = [
  ["priority_transport", "Transport rides"],
  ["priority_gentle", "Gentle rides"],
  ["priority_roller_coasters", "Roller coasters"],
  ["priority_thrill", "Thrill rides"],
  ["priority_water", "Water rides"],
  ["priority_shops", "Shops and stalls"],
  ["priority_scenery", "Scenery and theming"],
];

function researchControls(page: number): ControlSpec[] {
  const funding: Extra = {
    page,
    action: "parksetresearchfunding",
    sdk: "manage_finances.research_funding",
  };
  return [
    ...dropdown("research_funding_dropdown", "Research funding level", funding, "research_funding"),
    ...RESEARCH_PRIORITIES.map(([key, label]) =>
      c(key, "checkbox", "setting", `Research priority: ${label}`, {
        page,
        action: "parksetresearchfunding",
        sdk: "manage_finances.research_focus",
        note: "research_focus ticks exactly one category; any other combination is out of reach.",
      }),
    ),
  ];
}

export const WINDOW_SPECS: readonly WindowSpec[] = [
  {
    kind: "top_toolbar",
    title: "Top toolbar",
    opens: "Always on screen.",
    controls: [
      c("pause", "toggle", "setting", "Pause", { action: "pausetoggle", note: "Console, SDK clock and draft auto-pause." }),
      c("fastforward", "dropdown", "setting", "Game speed", { action: "gamesetspeed", note: "Console, SDK clock and temporary maintenance slowdown." }),
      c("file_menu", "dropdown", "nav", "File menu (load, save, options, quit)"),
      c("mute", "toggle", "view", "Mute"),
      c("zoom_out", "button", "view", "Zoom out"),
      c("zoom_in", "button", "view", "Zoom in"),
      c("rotate_anti_clockwise", "button", "view", "Rotate view anticlockwise", { auto: "Builds turn the view to see a spot." }),
      c("rotate_clockwise", "button", "view", "Rotate view clockwise", { auto: "Builds turn the view to see a spot." }),
      c("view_menu", "dropdown", "view", "View options (see-through, heights, underground)", {
        auto: "Builds use see-through options for obstructions and underground view for buried track, paths and queues.",
      }),
      c("map", "button", "nav", "Map"),
      c("land", "button", "tool", "Land tool", { sdk: "terraform_zone" }),
      c("water", "button", "tool", "Water tool", { sdk: "terraform_zone.operation=dig_lake|fill_water" }),
      c("scenery", "button", "tool", "Scenery", { sdk: "furnish_area / decorate_area / manage_paths" }),
      c("clear_scenery", "button", "tool", "Clear scenery", { action: "footpathadditionremove", sdk: "terraform_zone.operation=clear_trees / furnish_area.mode=remove" }),
      c("path", "button", "tool", "Footpaths", { auto: "Builds open it for paths and queues." }),
      c("construct_ride", "button", "nav", "New ride", { sdk: "start_build / choose_site" }),
      c("rides", "button", "nav", "Rides list", { sdk: "update_ride / demolish_ride" }),
      c("park", "button", "nav", "Park information", { sdk: "manage_finances.park_entry_fee_dollars" }),
      c("staff", "button", "nav", "Staff list", { sdk: "manage_staff" }),
      c("guests", "button", "nav", "Guests list"),
      c("finances", "button", "nav", "Finances", { sdk: "manage_finances" }),
      c("research", "button", "nav", "Research", { sdk: "manage_finances.research_focus" }),
      c("news", "button", "nav", "Recent messages"),
      c("cheats", "dropdown", "nav", "Cheats menu"),
      c("debug", "dropdown", "nav", "Debug menu"),
      c("network", "dropdown", "nav", "Multiplayer menu"),
      c("chat", "button", "nav", "Chat"),
    ],
  },
  {
    kind: "ride",
    title: "Ride",
    pages: RIDE_PAGES,
    opens: "Click the ride in the park, or its row in the Rides list.",
    controls: [
      close,
      ...tabs(RIDE_PAGES),
      ...dropdown("view_dropdown", "Viewport subject (overall view, a train, a station)", { page: 0 }, "view").map((s) => ({
        ...s,
        role: "view" as const,
      })),
      c("open", "dropdown", "setting", "Status dropdown (close, simulate, test, open)", {
        page: 0,
        action: "ridesetstatus",
        sdk: "update_ride.status",
        note: "Simulate is not offered to Neuro.",
      }),
      c("close_light", "light", "setting", "Close (red light)", { page: 0, action: "ridesetstatus", sdk: "update_ride.status" }),
      c("simulate_light", "light", "setting", "Simulate (grey light)", { page: 0, action: "ridesetstatus" }),
      c("test_light", "light", "setting", "Test (amber light)", { page: 0, action: "ridesetstatus", sdk: "update_ride.status" }),
      c("open_light", "light", "setting", "Open (green light)", {
        page: 0,
        action: "ridesetstatus",
        sdk: "update_ride.status",
        auto: "Builds open a new ride with it.",
      }),
      c("construction", "button", "nav", "Construction (reopen the builder)", { page: 0 }),
      c("rename", "button", "setting", "Rename", { page: 0, action: "ridesetname", sdk: "update_ride.name" }),
      c("locate", "button", "view", "Locate (scroll the main view to it)", { page: 0 }),
      c("demolish", "button", "setting", "Demolish", { page: 0, action: "ridedemolish", sdk: "demolish_ride" }),

      ...dropdown("vehicle_type_dropdown", "Vehicle type", { page: 1, action: "ridesetvehicle" }, "vehicle_type"),
      c("reversed_trains", "checkbox", "setting", "Reversed trains", { page: 1, action: "ridesetvehicle" }),
      ...spinner("trains", "Number of trains", { sdk: "service_ride / tune_coaster", page: 1, action: "ridesetvehicle" }),
      ...spinner("cars_per_train", "Cars per train", { sdk: "service_ride / tune_coaster", page: 1, action: "ridesetvehicle" }),

      ...dropdown("mode_dropdown", "Operating mode", { sdk: "tune_coaster.mode", page: 2, action: "ridesetsetting" }, "mode"),
      ...spinner("mode_tweak", "Mode setting (launch speed, laps, swings, time limit)", { sdk: "tune_coaster.launch_speed_mph", page: 2, action: "ridesetsetting" }),
      ...spinner("lift_hill_speed", "Lift hill speed", { sdk: "tune_coaster.lift_speed_mph", page: 2, action: "ridesetsetting" }),
      ...spinner("circuits", "Circuits per ride", { page: 2, action: "ridesetsetting" }),
      c("load_checkbox", "checkbox", "setting", "Wait for load", { sdk: "service_ride", page: 2, action: "ridesetsetting" }),
      ...dropdown("load_dropdown", "Load to wait for (quarter, half, three quarters, full, any)", { sdk: "service_ride", page: 2, action: "ridesetsetting" }, "load"),
      c("leave_when_another_arrives", "checkbox", "setting", "Leave if another train arrives", { page: 2, action: "ridesetsetting" }),
      c("minimum_length_checkbox", "checkbox", "setting", "Minimum waiting time on/off", { sdk: "service_ride", page: 2, action: "ridesetsetting" }),
      ...spinner("minimum_length", "Minimum waiting time", { sdk: "service_ride", page: 2, action: "ridesetsetting" }),
      c("maximum_length_checkbox", "checkbox", "setting", "Maximum waiting time on/off", { sdk: "service_ride", page: 2, action: "ridesetsetting" }),
      ...spinner("maximum_length", "Maximum waiting time", { sdk: "service_ride", page: 2, action: "ridesetsetting" }),
      c("synchronise", "checkbox", "setting", "Synchronise with adjacent stations", { auto: "Synchronised coaster openings.", page: 2, action: "ridesetsetting" }),
      ...dropdown("ride_type_dropdown", "Ride type (cheat)", { page: 2, action: "ridesetsetting" }, "ride_type"),

      ...dropdown("inspection_interval_dropdown", "Inspection interval", { sdk: "service_ride", page: 3, action: "ridesetsetting" }, "inspection_interval"),
      c("locate_mechanic", "button", "view", "Locate the nearest mechanic", { page: 3 }),
      c("refurbish", "button", "setting", "Refurbish", { sdk: "service_ride", page: 3, action: "ridedemolish", note: "Confirmed in the same prompt as Demolish." }),
      c("force_breakdown", "dropdown", "setting", "Force a breakdown (debug)", { page: 3 }),

      ...dropdown("colour_scheme_dropdown", "Track colour scheme to edit", { page: 4 }, "colour_scheme").map((s) => ({ ...s, role: "view" as const })),
      c("main_colour", "colour", "setting", "Track main colour", { sdk: "choose_site / finish_coaster (ride colour theme)", page: 4, action: "ridesetappearance" }),
      c("additional_colour", "colour", "setting", "Track additional colour", { sdk: "choose_site / finish_coaster (ride colour theme)", page: 4, action: "ridesetappearance" }),
      c("support_colour", "colour", "setting", "Supports colour", { sdk: "choose_site / finish_coaster (ride colour theme)", page: 4, action: "ridesetappearance" }),
      c("paint_individual_area", "toggle", "tool", "Paint an individual area with the scheme", { page: 4, action: "ridesetcolourscheme" }),
      c("random_item_colour", "checkbox", "setting", "Random colour for the item sold", { page: 4, action: "ridesetappearance" }),
      ...dropdown("maze_style_dropdown", "Maze wall style", { page: 4, action: "ridesetappearance" }, "maze_style"),
      c("visibility_dropdown", "dropdown", "setting", "Ride visibility", { page: 4 }),
      ...dropdown("entrance_style_dropdown", "Entrance and exit style", { page: 4, action: "ridesetappearance" }, "entrance_style"),
      ...dropdown("vehicle_colour_scheme_dropdown", "Vehicle colours: all the same, per train, per car", { page: 4, action: "ridesetappearance" }, "vehicle_colour_scheme"),
      ...dropdown("vehicle_colour_index_dropdown", "Which train or car to colour", { page: 4 }, "vehicle_colour_index").map((s) => ({ ...s, role: "view" as const })),
      c("vehicle_body_colour", "colour", "setting", "Vehicle body colour", { sdk: "choose_site / finish_coaster (ride colour theme)", page: 4, action: "ridesetappearance" }),
      c("vehicle_trim_colour", "colour", "setting", "Vehicle trim colour", { sdk: "choose_site / finish_coaster (ride colour theme)", page: 4, action: "ridesetappearance" }),
      c("vehicle_tertiary_colour", "colour", "setting", "Vehicle third colour", { sdk: "choose_site / finish_coaster (ride colour theme)", page: 4, action: "ridesetappearance" }),
      c("randomise_vehicle_colours", "button", "setting", "Randomise vehicle colours", { page: 4, action: "ridesetappearance" }),

      c("play_music", "checkbox", "setting", "Play music", { page: 5, action: "ridesetsetting" }),
      ...dropdown("music_dropdown", "Music style", { page: 5, action: "ridesetsetting" }, "music"),

      c("save_track_design", "dropdown", "nav", "Save track design", { page: 6 }),
      c("select_nearby_scenery", "toggle", "tool", "Select scenery to save with the design", { page: 6 }),
      c("reset_selection", "button", "nav", "Reset the scenery selection", { page: 6 }),
      c("save_design", "button", "nav", "Save the design", { page: 6 }),
      c("cancel_design", "button", "nav", "Cancel saving", { page: 6 }),

      c("graph_velocity", "button", "view", "Velocity graph", { page: 7 }),
      c("graph_altitude", "button", "view", "Altitude graph", { page: 7 }),
      c("graph_vertical", "button", "view", "Vertical G graph", { page: 7 }),
      c("graph_lateral", "button", "view", "Lateral G graph", { page: 7 }),

      ...spinner("primary_price", "Ride price (or the price of the item sold)", { page: 8, action: "ridesetprice", sdk: "update_ride.price_dollars" }),
      c("primary_price_same_throughout_park", "checkbox", "setting", "Same price throughout the park", { page: 8, action: "parksetparameter" }),
      ...spinner("secondary_price", "Second price (on-ride photo, second item)", {
        page: 8,
        action: "ridesetprice",
        note: "Only the rain event's umbrella price changes it, and that goes by direct action.",
      }),
      c("secondary_price_same_throughout_park", "checkbox", "setting", "Same second price throughout the park", { page: 8, action: "parksetparameter" }),

      c("show_guests_thoughts", "button", "nav", "Guests' thoughts about this ride", { page: 9 }),
      c("show_guests_on_ride", "button", "nav", "Guests on this ride", { page: 9 }),
      c("show_guests_queuing", "button", "nav", "Guests queuing for this ride", { page: 9 }),
    ],
  },
  {
    kind: "ride_list",
    title: "Rides list",
    pages: ["Rides", "Shops and stalls", "Kiosks and facilities"],
    opens: "Rides button on the toolbar.",
    controls: [
      close,
      ...tabs(["Rides", "Shops and stalls", "Kiosks and facilities"]),
      c("list", "list", "nav", "The rides; a row opens that ride's window", { sdk: "update_ride / demolish_ride" }),
      c("open_close_all", "dropdown", "setting", "Open all / close all", { action: "ridesetstatus" }),
      c("close_light", "light", "setting", "Close all", { action: "ridesetstatus" }),
      c("open_light", "light", "setting", "Open all", { action: "ridesetstatus" }),
      c("quick_demolish", "toggle", "setting", "Quick demolish (a row click demolishes)", { action: "ridedemolish" }),
      c("search", "text", "view", "Search box"),
      c("search_clear", "button", "view", "Clear the search"),
      c("header_name", "button", "view", "Sort by name"),
      c("header_other", "button", "view", "Sort by the shown column"),
      c("header_customise", "dropdown", "view", "Which column to show"),
    ],
    missing: ["Typing into the search box (the motor types into the text prompt only)."],
  },
  {
    kind: "ride_prompt",
    title: "Demolish / refurbish prompt",
    opens: "Demolish or Refurbish in a ride window.",
    controls: [
      close,
      c("confirm", "button", "setting", "Demolish / Refurbish", { action: "ridedemolish", sdk: "demolish_ride / service_ride.action=refurbish" }),
      c("cancel", "button", "nav", "Cancel"),
    ],
  },
  {
    kind: "staff_list",
    title: "Staff list",
    pages: ["Handymen", "Mechanics", "Security guards", "Entertainers"],
    opens: "Staff button on the toolbar.",
    controls: [
      close,
      ...tabs(["Handymen", "Mechanics", "Security guards", "Entertainers"]),
      c("handymen_tab", "tab", "nav", "Handymen tab (same as tab_1)"),
      c("mechanics_tab", "tab", "nav", "Mechanics tab (same as tab_2)"),
      c("security_tab", "tab", "nav", "Security guards tab (same as tab_3)"),
      c("entertainers_tab", "tab", "nav", "Entertainers tab (same as tab_4)"),
      c("list", "list", "nav", "The staff of this kind; a row opens that person's window", { sdk: "manage_staff.action=fire" }),
      c("hire", "button", "setting", "Hire", { action: "staffhire", sdk: "manage_staff.action=hire_*" }),
      c("uniform_colour", "colour", "setting", "Uniform colour of this kind of staff", { action: "staffsetcolour" }),
      c("quick_fire", "toggle", "setting", "Quick fire (a row click fires)", { action: "stafffire" }),
      c("show_patrol_area", "toggle", "view", "Show patrol areas", { auto: "Fallback overview after direct patrol changes." }),
      c("map", "button", "nav", "Show these staff on the map"),
    ],
  },
  {
    kind: "patrol_area",
    title: "Patrol area",
    opens: "Set patrol area in the staff member's patrol dropdown.",
    controls: [
      close,
      ...spinner("size", "Patrol brush size", { auto: "Fits the changed patrol tiles." }, { up: "size_increase", down: "size_decrease" }),
    ],
    missing: [],
  },
  {
    kind: "staff",
    title: "Staff member",
    pages: ["Overview", "Orders", "Statistics"],
    opens: "A row of the staff list, or a click on the person in the park. The game opens it by itself for a new hire.",
    controls: [
      close,
      ...tabs(["Overview", "Orders", "Statistics"]),
      c("pickup", "button", "tool", "Pick up and put down somewhere else", { page: 0, action: "peeppickup", sdk: "manage_staff.action=clean_litter|hire_cleanup" }),
      c("patrol", "dropdown", "tool", "Set or clear the patrol area", {
        page: 0,
        action: "staffsetpatrolarea",
        sdk: "manage_staff.action=assign_patrol, expand_patrol, clear_patrol, auto_patrol",
        auto: "Paints and erases with square brushes and connecting strokes. Clears a whole patrol from the staff dropdown.",
      }),
      c("rename", "button", "setting", "Rename", { page: 0, action: "staffsetname" }),
      c("locate", "button", "view", "Locate", { page: 0 }),
      c("fire", "button", "setting", "Fire", { page: 0, action: "stafffire", sdk: "manage_staff.action=fire" }),
      c("checkbox_1", "checkbox", "setting", "Order 1: sweep footpaths (handyman) / inspect rides (mechanic)", {
        page: 1,
        action: "staffsetorders",
        auto: "House rule only.",
      }),
      c("checkbox_2", "checkbox", "setting", "Order 2: water gardens (handyman) / fix rides (mechanic)", {
        page: 1,
        action: "staffsetorders",
        auto: "House rule only.",
      }),
      c("checkbox_3", "checkbox", "setting", "Order 3: empty litter bins (handyman)", { page: 1, action: "staffsetorders", auto: "House rule only." }),
      c("checkbox_4", "checkbox", "setting", "Order 4: mow grass (handyman)", {
        page: 1,
        action: "staffsetorders",
        auto: "Handymen are hired with mowing off.",
      }),
      ...dropdown("costume_dropdown", "Entertainer costume", { page: 1, action: "staffsetcostume" }, "costume"),
    ],
  },
  {
    kind: "staff_fire_prompt",
    title: "Fire staff prompt",
    opens: "Fire in a staff window.",
    controls: [
      close,
      c("confirm", "button", "setting", "Yes, fire", { action: "stafffire", sdk: "manage_staff.action=fire" }),
      c("cancel", "button", "nav", "Cancel"),
    ],
  },
  {
    kind: "finances",
    title: "Finances",
    pages: ["Summary", "Cash graph", "Park value graph", "Profit graph", "Marketing", "Research"],
    opens: "Finances button on the toolbar.",
    controls: [
      close,
      ...tabs(["Summary", "Cash graph", "Park value graph", "Profit graph", "Marketing", "Research"]),
      ...spinner("loan", "Loan", { page: 0, action: "parksetloan", sdk: "manage_finances.loan_delta_dollars" }),
      c("campaign_1", "button", "nav", "Start campaign: vouchers for free park entry", { page: 4, sdk: "manage_finances.ad_campaign=free_entry" }),
      c("campaign_2", "button", "nav", "Start campaign: vouchers for a free ride", { page: 4, sdk: "manage_finances.ad_campaign=ride_voucher" }),
      c("campaign_3", "button", "nav", "Start campaign: vouchers for half-price park entry", { page: 4, sdk: "manage_finances.ad_campaign=half_price" }),
      c("campaign_4", "button", "nav", "Start campaign: vouchers for free food or drink", { page: 4, sdk: "manage_finances.ad_campaign=food_voucher" }),
      c("campaign_5", "button", "nav", "Start campaign: advertise the park", { page: 4, sdk: "manage_finances.ad_campaign=park_ads" }),
      c("campaign_6", "button", "nav", "Start campaign: advertise a ride", { page: 4, sdk: "manage_finances.ad_campaign=ride_ads" }),
      ...researchControls(5),
    ],
  },
  {
    kind: "new_campaign",
    title: "New marketing campaign",
    opens: "A campaign button on the Marketing page of Finances.",
    controls: [
      close,
      ...dropdown("ride_dropdown", "Which ride or which item the campaign is for", { action: "parkmarketing", sdk: "manage_finances.ad_campaign=ride_voucher, ride_ads or food_voucher (ride_id)" }, "ride"),
      ...spinner("weeks", "Length in weeks (2 to 12)", { action: "parkmarketing", sdk: "manage_finances.campaign_weeks (2 to 6)" }, {
        up: "weeks_increase",
        down: "weeks_decrease",
      }),
      c("start", "button", "setting", "Start this campaign", { action: "parkmarketing", sdk: "manage_finances.ad_campaign" }),
    ],
  },
  {
    kind: "research",
    title: "Research",
    pages: ["Development", "Funding"],
    opens: "Research button on the toolbar.",
    controls: [
      close,
      ...tabs(["Development", "Funding"]),
      c("last_development", "button", "nav", "Show the last invention", { page: 0 }),
      ...researchControls(1),
    ],
  },
  {
    kind: "park",
    title: "Park information",
    pages: ["Entrance", "Rating", "Guests", "Admission price", "Statistics", "Objective", "Awards"],
    opens: "Park button on the toolbar, or a click on the park entrance.",
    controls: [
      close,
      ...tabs(["Entrance", "Rating", "Guests", "Admission price", "Statistics", "Objective", "Awards"]),
      c("open_or_close", "dropdown", "setting", "Open or close the park", { page: 0, action: "parksetparameter", note: "Streamer console only." }),
      c("close_light", "light", "setting", "Close the park", { page: 0, action: "parksetparameter", note: "Streamer console only." }),
      c("open_light", "light", "setting", "Open the park", { page: 0, action: "parksetparameter", note: "Streamer console only." }),
      c("buy_land_rights", "button", "tool", "Buy land or construction rights", { page: 0, action: "landbuyrights", sdk: "manage_land" }),
      c("locate", "button", "view", "Locate the entrance", { page: 0 }),
      c("rename", "button", "setting", "Rename the park", { page: 0, action: "parksetname" }),
      ...spinner("price", "Park entrance fee", { page: 3, action: "parksetentrancefee", sdk: "manage_finances.park_entry_fee_dollars" }, {
        up: "price_increase",
        down: "price_decrease",
      }),
      c("enter_name", "button", "nav", "Enter a name for the scenario chart (once the objective is met)", { page: 5 }),
    ],
  },
  {
    kind: "guest",
    title: "Guest",
    pages: ["Overview", "Needs", "Rides", "Cash", "Thoughts", "Items", "Debug"],
    opens: "A click on the guest in the park, or a row of the guests list.",
    controls: [
      close,
      ...tabs(["Overview", "Needs", "Rides", "Cash", "Thoughts", "Items", "Debug"]),
      c("pickup", "button", "tool", "Pick up and put down somewhere else", { page: 0, action: "peeppickup", sdk: "guest_action.action=drop_in_water|move_to_zone (chaos mode)" }),
      c("rename", "button", "setting", "Rename", { page: 0, action: "guestsetname", sdk: "guest_action.action=rename (chaos mode)" }),
      c("locate", "button", "view", "Locate", { page: 0 }),
      c("track", "toggle", "setting", "Report this guest's actions in the messages", { page: 0, action: "guestsetflags" }),
    ],
  },
  {
    kind: "guest_list",
    title: "Guests list",
    pages: ["Individual guests", "Summarised"],
    opens: "Guests button on the toolbar.",
    controls: [
      close,
      ...tabs(["Individual guests", "Summarised"]),
      c("page_dropdown", "dropdown", "view", "Page of the list"),
      c("info_type_dropdown", "dropdown", "view", "Show actions or thoughts"),
      c("map", "button", "nav", "Show the guests on the map"),
      c("filter_by_name", "toggle", "view", "Filter by name"),
      c("tracking", "toggle", "view", "Only guests being tracked"),
      c("list", "list", "nav", "The guests; a row opens that guest's window"),
    ],
    missing: ["Finding a guest's row (the list has no locator yet; a guest window is opened by a click in the park)."],
  },
  {
    kind: "text_input",
    title: "Text prompt",
    opens: "Rename buttons, and a click on the value of a price or loan spinner.",
    controls: [
      close,
      c("ok", "button", "setting", "OK", { sdk: "update_ride.name, guest_action.name, and long price or loan changes" }),
      c("cancel", "button", "nav", "Cancel"),
    ],
  },
  {
    kind: "construct_ride",
    title: "New ride",
    pages: ["Transport", "Gentle", "Roller coasters", "Thrill", "Water", "Shops and stalls", "Research"],
    opens: "New ride button on the toolbar.",
    controls: [
      close,
      ...tabs(["Transport", "Gentle", "Roller coasters", "Thrill", "Water", "Shops and stalls", "Research"]),
      c("ride_list", "list", "setting", "The rides; a click creates one and opens its builder", {
        action: "ridecreate",
        sdk: "start_build / choose_site",
        auto: "Builds pick the planned ride here.",
      }),
    ],
    missing: ["The Research page's funding controls (the same ones are keyed in the Research and Finances windows)."],
  },
  {
    kind: "track_list",
    title: "Track designs",
    opens: "Picking a tracked ride in New ride.",
    controls: [
      close,
      c("back", "button", "nav", "Back to New ride"),
      c("track_list", "list", "nav", "The designs; a click starts placing one", { sdk: "choose_site", auto: "Builds pick the planned design here." }),
      c("rotate", "button", "view", "Rotate the preview"),
      c("toggle_scenery", "toggle", "setting", "Place the design's scenery too", { auto: "Set as the build plan says." }),
    ],
    missing: ["The filter box."],
  },
  {
    kind: "track_place",
    title: "Place track design",
    opens: "Picking a design in the track designs list.",
    controls: [
      close,
      c("rotate", "button", "setting", "Rotate the design", { auto: "Turned to the planned direction." }),
      c("mirror", "button", "setting", "Mirror the design"),
      c("select_different_design", "button", "nav", "Back to the designs list"),
    ],
  },
  {
    kind: "ride_construction",
    title: "Ride construction",
    opens: "Creating a ride, or Construction in its window.",
    controls: [
      close,
      c("open_track", "button", "setting", "Open slide", { action: "trackplace", sdk: "start_build.design" }),
      c("covered_track", "button", "setting", "Enclosed slide", { action: "trackplace", sdk: "start_build.design" }),
      c("maze_build", "button", "setting", "Build maze passages", { action: "mazesettrack", sdk: "start_build.design" }),
      c("maze_move", "button", "setting", "Move maze cursor", { action: "mazesettrack", sdk: "start_build.design" }),
      c("maze_fill", "button", "setting", "Fill maze passages", { action: "mazesettrack", sdk: "start_build.design" }),
      c("maze_0", "button", "setting", "Maze step NE", { action: "mazesettrack", sdk: "start_build.design" }),
      c("maze_1", "button", "setting", "Maze step SE", { action: "mazesettrack", sdk: "start_build.design" }),
      c("maze_2", "button", "setting", "Maze step SW", { action: "mazesettrack", sdk: "start_build.design" }),
      c("maze_3", "button", "setting", "Maze step NW", { action: "mazesettrack", sdk: "start_build.design" }),
      c("left_curve_very_small", "button", "setting", "Sharp left turn", { action: "trackplace", sdk: "add_element" }),
      c("left_curve_small", "button", "setting", "Small left turn", { action: "trackplace", sdk: "add_element" }),
      c("left_curve", "button", "setting", "Medium left turn", { action: "trackplace", sdk: "add_element" }),
      c("left_curve_large", "button", "setting", "Wide left turn", { action: "trackplace", sdk: "add_element" }),
      c("straight", "button", "setting", "Straight track", { action: "trackplace", sdk: "add_element" }),
      c("right_curve_large", "button", "setting", "Wide right turn", { action: "trackplace", sdk: "add_element" }),
      c("right_curve", "button", "setting", "Medium right turn", { action: "trackplace", sdk: "add_element" }),
      c("right_curve_small", "button", "setting", "Small right turn", { action: "trackplace", sdk: "add_element" }),
      c("right_curve_very_small", "button", "setting", "Sharp right turn", { action: "trackplace", sdk: "add_element" }),
      c("special_track_dropdown", "dropdown", "setting", "Special track pieces (station, loops, helices, brakes)", { action: "trackplace", sdk: "add_element" }),
      c("slope_down_vertical", "button", "setting", "Vertical down slope", { action: "trackplace", sdk: "add_element" }),
      c("slope_down_steep", "button", "setting", "Steep down slope", { action: "trackplace", sdk: "add_element" }),
      c("slope_down", "button", "setting", "Gentle down slope", { action: "trackplace", sdk: "add_element" }),
      c("level", "button", "setting", "Level track", { action: "trackplace", sdk: "add_element" }),
      c("slope_up", "button", "setting", "Gentle up slope", { action: "trackplace", sdk: "add_element" }),
      c("slope_up_steep", "button", "setting", "Steep up slope", { action: "trackplace", sdk: "add_element" }),
      c("slope_up_vertical", "button", "setting", "Vertical up slope", { action: "trackplace", sdk: "add_element" }),
      c("chain_lift", "toggle", "setting", "Chain lift hill", { action: "trackplace", sdk: "add_element" }),
      c("bank_left", "button", "setting", "Bank left", { action: "trackplace", sdk: "add_element" }),
      c("bank_straight", "button", "setting", "No roll / level banking", { action: "trackplace", sdk: "add_element" }),
      c("bank_right", "button", "setting", "Bank right", { action: "trackplace", sdk: "add_element" }),
      c("construct", "button", "setting", "Build this piece", { action: "trackplace", sdk: "add_element" }),
      c("demolish", "button", "setting", "Demolish the last track piece", { action: "trackremove", sdk: "undo_elements" }),
      c("previous_section", "button", "nav", "Step back along the track"),
      c("next_section", "button", "nav", "Step forward along the track"),
      c("entrance", "button", "tool", "Place the entrance", { action: "rideentranceexitplace", auto: "Builds place the planned entrance with it." }),
      c("exit", "button", "tool", "Place the exit", { action: "rideentranceexitplace", auto: "Builds place the planned exit with it." }),
      c("rotate", "button", "setting", "Rotate", { auto: "Flat rides and initial stations are turned to the planned direction." }),
      c("speed_up", "button", "setting", "Increase brake or booster target speed", { action: "trackplace", auto: "Matches the brake speed requested by the track step." }),
      c("speed_down", "button", "setting", "Decrease brake or booster target speed", { action: "trackplace", auto: "Matches the brake speed requested by the track step." }),
    ],
  },
  {
    kind: "footpath",
    title: "Footpaths",
    opens: "Footpaths button on the toolbar.",
    controls: [
      close,
      c("footpath_type", "dropdown", "setting", "Path surface", { auto: "Builds choose the planned surface." }),
      c("queue_type", "dropdown", "setting", "Queue surface", { auto: "Builds choose the planned queue." }),
      c("railings_type", "dropdown", "setting", "Railings"),
      c("construct_on_land", "toggle", "tool", "Build on the land, a click per tile", { action: "footpathplace", sdk: "start_build(paths) / choose_site", auto: "Used for pieces on the ground." }),
      c("construct_bridge_or_tunnel", "toggle", "tool", "Build piece by piece (bridges, tunnels, ramps)", { action: "footpathplace", auto: "Used for pieces off the ground." }),
      c("construct_drag_area", "toggle", "tool", "Drag out an area of path", { action: "footpathplace" }),
      c("direction_nw", "button", "setting", "Direction: screen north-west", { auto: "Piece-by-piece building." }),
      c("direction_ne", "button", "setting", "Direction: screen north-east", { auto: "Piece-by-piece building." }),
      c("direction_sw", "button", "setting", "Direction: screen south-west", { auto: "Piece-by-piece building." }),
      c("direction_se", "button", "setting", "Direction: screen south-east", { auto: "Piece-by-piece building." }),
      c("slope_down", "button", "setting", "Slope down", { auto: "Piece-by-piece building." }),
      c("level", "button", "setting", "Level", { auto: "Piece-by-piece building." }),
      c("slope_up", "button", "setting", "Slope up", { auto: "Piece-by-piece building." }),
      c("construct", "button", "setting", "Build this piece", { action: "footpathplace", auto: "Piece-by-piece building." }),
      c("remove", "button", "setting", "Remove the last piece", { action: "footpathremove" }),
    ],
  },
  {
    kind: "land_rights",
    title: "Land rights",
    opens: "Buy land rights on the park entrance tab.",
    controls: [
      close,
      c("land", "toggle", "tool", "Buy land", { action: "landbuyrights", sdk: "manage_land" }),
      c("rights", "toggle", "tool", "Buy construction rights", { action: "landbuyrights", sdk: "manage_land" }),
      c("size_increase", "button", "setting", "Increase parcel size"),
      c("size_decrease", "button", "setting", "Decrease parcel size"),
    ],
  },
  {
    kind: "land",
    title: "Land",
    opens: "Land button on the toolbar.",
    controls: [
      close,
      c("mountain_mode", "toggle", "setting", "Mountain tool", { sdk: "terraform_zone" }),
      c("paint_mode", "toggle", "setting", "Paint mode (surface only, no height)", { sdk: "terraform_zone.operation=paint_ground" }),
      ...spinner("size", "Tool size", { sdk: "terraform_zone" }, { up: "size_increase", down: "size_decrease" }),
      c("floor", "dropdown", "setting", "Ground surface to paint", { action: "surfacesetstyle", sdk: "terraform_zone.ground_style" }),
      c("wall", "dropdown", "setting", "Cliff edge to paint", { action: "surfacesetstyle" }),
    ],
    missing: [
      "Square patches raise, lower and paint through the Land window; non-square zone surface paints fall back to direct action.",
    ],
  },
  {
    kind: "water",
    title: "Water",
    opens: "Water button on the toolbar.",
    controls: [close, ...spinner("size", "Tool size", { sdk: "terraform_zone.operation=dig_lake|fill_water" }, { up: "size_increase", down: "size_decrease" })],
  },
  {
    kind: "clear_scenery",
    title: "Clear scenery",
    opens: "Clear scenery button on the toolbar.",
    controls: [
      close,
      ...spinner("size", "Tool size", { sdk: "terraform_zone.operation=clear_trees" }, { up: "size_increase", down: "size_decrease" }),
      c("small_scenery", "toggle", "setting", "Clear small scenery", { action: "clearscenery", sdk: "terraform_zone.operation=clear_trees" }),
      c("large_scenery", "toggle", "setting", "Clear large scenery", { action: "clearscenery", sdk: "terraform_zone.operation=clear_trees" }),
      c("footpath", "toggle", "setting", "Clear footpaths", { action: "clearscenery", sdk: "terraform_zone.operation=clear_trees" }),
      c("walls", "toggle", "setting", "Clear walls", { action: "clearscenery", sdk: "terraform_zone.operation=clear_trees" }),
      c("footpath_additions", "toggle", "setting", "Clear path additions", { action: "clearscenery", sdk: "terraform_zone.operation=clear_trees" }),
    ],
  },
  {
    kind: "sign",
    title: "Sign or banner",
    opens: "Right-click a sign or banner.",
    controls: [
      close,
      c("rename", "button", "setting", "Edit the lettering", { action: "signsetname / bannersetname", sdk: "decorate_area" }),
      c("remove_banner", "button", "tool", "Remove a path banner", { action: "bannerremove", sdk: "decorate_area / manage_paths" }),
      c("no_entry", "toggle", "setting", "Block entry through a path banner", { action: "bannersetstyle", sdk: "manage_paths" }),
      c("remove_sign", "button", "tool", "Remove a sign", { action: "wallremove / largesceneryremove", sdk: "decorate_area" }),
    ],
  },
  {
    kind: "scenery",
    title: "Scenery",
    opens: "Scenery button on the toolbar.",
    controls: [
      close,
      c("list", "list", "tool", "The scenery of the open tab; a click arms the placement tool", { action: "smallsceneryplace / largesceneryplace / wallplace / footpathadditionplace / bannerplace", sdk: "furnish_area / decorate_area / manage_paths" }),
      c("rotate", "button", "setting", "Rotate the object", { sdk: "decorate_area" }),
      c("repaint", "toggle", "tool", "Repaint scenery already placed", { sdk: "decorate_area" }),
      c("primary_colour", "colour", "setting", "First colour", { sdk: "decorate_area" }),
      c("secondary_colour", "colour", "setting", "Second colour", { sdk: "decorate_area" }),
      c("tertiary_colour", "colour", "setting", "Third colour", { sdk: "decorate_area" }),
      c("eyedropper", "toggle", "tool", "Pick an object from the park"),
      c("build_cluster", "toggle", "tool", "Scatter a cluster"),
      c("filter", "text", "view", "Filter box"),
      c("filter_clear", "button", "view", "Clear the filter"),
    ],
    missing: [
      "Typing into the filter box; tab switching and grid selection locate objects directly.",
    ],
  },
  {
    kind: "map",
    title: "Map",
    pages: ["People", "Rides"],
    opens: "Map button on the toolbar.",
    controls: [close, ...tabs(["People", "Rides"]), c("map", "list", "view", "The map; a click scrolls the main view there")],
    missing: ["The scenario editor's map size, land rights and entrance tools."],
  },
  {
    kind: "news",
    title: "Recent messages",
    pages: ["Messages", "Options"],
    opens: "Recent messages button on the toolbar.",
    controls: [close, ...tabs(["Messages", "Options"])],
    missing: ["The notification checkboxes of the Options page, and the buttons on each message."],
  },
];

/** Windows of the game that have no widget keys at all yet. */
export const UNKEYED_WINDOWS: ReadonlyArray<{ title: string; holds: string }> = [
  { title: "Options", holds: "Display, audio, controls and gameplay settings of the game itself (not of the park)." },
  { title: "Cheats", holds: "Money, guest, ride and park cheats." },
  { title: "Scenario options / objective", holds: "Scenario editor settings." },
  { title: "Tile inspector, object selection, inventions list", holds: "Editing tools." },
  { title: "Scatter scenery", holds: "Cluster size and density." },
  { title: "View clipping, transparency", holds: "Cut-away view settings." },
  { title: "Save, load and track design management prompts", holds: "File dialogs." },
  { title: "Bottom toolbar (cash, guests, date, news ticker)", holds: "Shortcuts into Finances, Guests, Park and Recent messages." },
];

export function findWindowSpec(kind: MotorWindowKind): WindowSpec | undefined {
  return WINDOW_SPECS.find((spec) => spec.kind === kind);
}

export function findControl(kind: MotorWindowKind, key: string): ControlSpec | undefined {
  return findWindowSpec(kind)?.controls.find((control) => control.key === key);
}

/** Settings of the park that no Neuro SDK action reaches, by window. */
export function unexposedSettings(): Array<{ window: WindowSpec; controls: ControlSpec[] }> {
  return WINDOW_SPECS.map((window) => ({
    window,
    controls: window.controls.filter(
      (control) => (control.role === "setting" || control.role === "tool") && !control.sdk && !control.partOf,
    ),
  })).filter((entry) => entry.controls.length > 0);
}

function cell(text: string | undefined): string {
  return (text ?? "").replace(/\|/g, "\\|");
}

/** docs/window-audit.md, generated. */
export function renderWindowAudit(): string {
  const lines: string[] = [
    "# Window audit: what the motor can operate, and what Neuro can reach",
    "",
    "<!-- Generated from packages/orchestrator/src/motor/controls.ts by `npm run audit:windows`. Edit that file, not this one. -->",
    "",
    "This registry describes named widget bindings. See the [UI sweep](ui-sweep.md) for the workflows,",
    "direct actions and remaining gaps, and the [native inventory](ui-inventory.md) for unbound widgets.",
    "The **Neuro** column identifies associated SDK actions. **Used by us** describes automatic gestures.",
    "A binding alone does not guarantee a working gesture or a visible control on every page.",
    "",
    "Roles: **setting** changes the park, **tool** arms something that is then used in the park, **view** changes",
    "only what is shown, **nav** gets around.",
    "",
    "## Settings and tools without a dedicated SDK mapping",
    "",
    "Named controls without an SDK mapping. Entries marked *(we use it)* are operated",
    "by the orchestrator automatically, so Neuro has no say in them.",
    "",
  ];
  for (const { window, controls } of unexposedSettings()) {
    lines.push(`- **${window.title}**`);
    for (const control of controls) {
      const where = control.page !== undefined && window.pages ? ` (${window.pages[control.page]})` : "";
      lines.push(`  - ${control.label}${where}${control.auto ? " *(we use it)*" : ""} — \`${control.key}\``);
    }
  }
  lines.push(
    "",
    "Neuro has partial control over the following settings.",
    "",
    "- Ride status supports open, close and test. Simulation mode has no SDK choice.",
    "- Research accepts one focus category at a time. Changing only the funding level preserves mixed priorities.",
    "- Six campaign types run for two to six weeks.",
    "- Loan changes use dollars and respect the scenario limit.",
    "- Neuro can hire and fire staff, manage patrols and dispatch a handyman to litter. The game or director handles orders, costumes and names.",
    "",
    "## Not in the motor yet",
    "",
    "Parts of keyed windows that have no key or no playbook:",
    "",
  );
  for (const window of WINDOW_SPECS) {
    for (const gap of window.missing ?? []) lines.push(`- **${window.title}:** ${gap}`);
  }
  lines.push("", "Examples of windows with no dedicated keys", "");
  for (const window of UNKEYED_WINDOWS) lines.push(`- **${window.title}:** ${window.holds}`);

  lines.push("", "## Window by window", "");
  for (const window of WINDOW_SPECS) {
    lines.push(`### ${window.title} (\`${window.kind}\`)`, "", `Opened by: ${window.opens}`, "");
    lines.push("| Key | Control | Page | Widget | Role | Game action | Neuro | Used by us | Notes |");
    lines.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
    for (const control of window.controls) {
      const page = control.page !== undefined && window.pages ? window.pages[control.page] : "";
      lines.push(
        `| \`${control.key}\` | ${cell(control.label)} | ${cell(page)} | ${control.widget} | ${control.role} | ${
          control.action ? `\`${cell(control.action)}\`` : ""
        } | ${cell(control.sdk)} | ${cell(control.auto)} | ${cell(control.note)} |`,
      );
    }
    lines.push("");
  }
  return lines.join("\n");
}
