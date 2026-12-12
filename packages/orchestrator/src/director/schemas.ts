import { AdCampaignType, ResearchCategoryBit } from "@neuro-coaster/protocol";
import type { NeuroActionDef } from "../neuro/types.ts";
import {
  COLOR_THEMES,
  CREATIVITY,
  DECORATE_DENSITIES,
  DECORATE_LAYOUTS,
  DECORATE_MODES,
  DECORATE_PLACEMENTS,
  DECORATE_TARGET_TYPES,
  FURNISH_ITEMS,
  FURNISH_MODES,
  FURNISH_STYLES,
  FURNISH_PRIORITIES,
  FURNISH_TARGET_TYPES,
  GROUND_STYLES,
  TERRAFORM_OPERATIONS,
} from "./options.ts";
import { CAMERA_TARGETS, GUEST_ACTIONS, RIDE_STATUSES, STAFF_ACTIONS } from "./engine.ts";

export type DirectorMode = "PARK_DIRECTOR" | "PLACEMENT_MODE" | "COASTER_BUILDER" | "RIDE_BUILDER";

export type InspectTopic =
  | "attendance"
  | "retention"
  | "finances"
  | "guests"
  | "rides"
  | "staff"
  | "paths"
  | "research"
  | "scenario"
  | "scenery"
  | "zones";

export type BuildCategory =
  | "gentle_ride"
  | "thrill_ride"
  | "shop_stall"
  | "facilities"
  | "prebuilt_coaster"
  | "custom_coaster"
  | "custom_ride"
  | "transport_ride"
  | "path_expansion";

export interface SchemaOptions {
  chaosEnabled?: boolean;
  sceneryStyles?: readonly string[];
}

/** Longest ride or guest name the game accepts comfortably in its UI. */
const MAX_NAME_LENGTH = 32;
/** Upper bound on a ride or stall price, in dollars. */
const MAX_RIDE_PRICE_DOLLARS = 50;
/** Upper bound on the park entry fee, in dollars. */
const MAX_ENTRY_FEE_DOLLARS = 100;

const NAME_SCHEMA = { type: "string", minLength: 1, maxLength: MAX_NAME_LENGTH } as const;
const RIDE_PRICE_SCHEMA = { type: "number", minimum: 0, maximum: MAX_RIDE_PRICE_DOLLARS } as const;

const INSPECT_TOPICS: InspectTopic[] = [
  "finances",
  "attendance", "retention",
  "guests",
  "rides",
  "staff", "paths",
  "research",
  "scenario",
  "scenery",
  "zones",
];

const BUILD_CATEGORIES: BuildCategory[] = [
  "gentle_ride",
  "thrill_ride",
  "shop_stall",
  "facilities",
  "prebuilt_coaster",
  "custom_coaster",
  "custom_ride",
  "transport_ride",
  "path_expansion",
];

const COASTER_MODES = ["continuous_circuit", "powered_launch", "reverse_incline"] as const;

export const ACTION_MANAGE_PATHS: NeuroActionDef = {
  name: "manage_paths",
  description: "Inspect paths first. Close a detour by ID with one-way no-entry banners, preserving the route back. Reopen one owned sign by its sign ID. Rebalance cleaners afterwards.",
  schema: { type: "object", properties: {
    action: { type: "string", enum: ["close", "reopen"] },
    id: { type: "string", minLength: 1, maxLength: 16 },
  }, required: ["action", "id"], additionalProperties: false },
};

export const ACTION_STOP_WORK: NeuroActionDef = {
  name: "stop_work",
  description: "Stop patrol rebalancing or area maintenance after a safe step. Retain completed edits. Use rebalance_cleaners again to finish patrols.",
  schema: { type: "object", properties: {}, additionalProperties: false },
};

export const ACTION_INSPECT_PARK: NeuroActionDef = {
  name: "inspect_park",
  description: "Read park reports by topic and page. Attendance shows weekly flows, marketing and possible plateaus. Retention shows satisfaction, cash, pricing complaints and popular rides. For scenery, optionally filter by style or search by name to find unlocked object IDs.",
  schema: {
    type: "object",
    properties: {
      topic: { type: "string", enum: INSPECT_TOPICS },
      style: { type: "string", minLength: 1, maxLength: 32 },
      search: { type: "string", minLength: 1, maxLength: 80 },
      page: { type: "integer", minimum: 1 },
    },
    required: ["topic"],
    additionalProperties: false,
  },
};

export const ACTION_START_BUILD: NeuroActionDef = {
  name: "start_build",
  description:
    "Browse unlocked attractions in a category (omit item_number; optional page) or scan verified sites for a numbered item (including custom_ride for all buildable non-coasters, transport_ride or custom_coaster with optional sync_with_ride_id) and enter placement mode.",
  schema: {
    type: "object",
    properties: {
      category: { type: "string", enum: BUILD_CATEGORIES },
      item_number: { type: "integer", minimum: 1 },
      page: { type: "integer", minimum: 1 },
      design: { type: "string", description: "custom_ride only. Use draft for live piece-by-piece construction, ? for the selected ride's pieces or supply your own sequence. Omit for the preset." },
      sync_with_ride_id: { type: "integer", minimum: 0 },
    },
    required: ["category"],
    additionalProperties: false,
  },
};

export const ACTION_UPDATE_RIDE: NeuroActionDef = {
  name: "update_ride",
  description: "Open, close, test, rename, or set the ticket/item price in dollars for an existing ride or stall.",
  schema: {
    type: "object",
    properties: {
      ride_id: { type: "integer", minimum: 0 },
      status: { type: "string", enum: RIDE_STATUSES },
      price_dollars: RIDE_PRICE_SCHEMA,
      name: NAME_SCHEMA,
    },
    required: ["ride_id"],
    additionalProperties: false,
  },
};

export const ACTION_DEMOLISH_RIDE: NeuroActionDef = {
  name: "demolish_ride",
  description: "Permanently demolish an existing ride or stall by ride_id.",
  schema: {
    type: "object",
    properties: {
      ride_id: { type: "integer", minimum: 0 },
    },
    required: ["ride_id"],
    additionalProperties: false,
  },
};

export const ACTION_MANAGE_STAFF: NeuroActionDef = {
  name: "manage_staff",
  description:
    "Hire staff with optional zone_id or fire by staff_id. For a handyman use staff_id with assign_patrol or expand_patrol and zone_id (main connected paths), clear_patrol to roam or auto_patrol to rebalance. Use preview_patrol with staff_id and zone_id before assigning, or rebalance_cleaners to redistribute automatic routes. For visible litter, clean_litter reuses a sweeping handyman (optional staff_id), hire_cleanup hires one new roaming handyman. Both repeatedly drop the same worker on up to 6 visible litter targets, optionally within zone_id. Mechanics support clear_patrol and auto_patrol. For a breakdown use dispatch_mechanic with ride_id and a covering staff_id to drop a mechanic by the exit. The game assigns the repair.",
  schema: {
    type: "object",
    properties: {
      action: { type: "string", enum: STAFF_ACTIONS },
      ride_id: { type: "integer", minimum: 0 },
      staff_id: { type: "integer", minimum: 0 },
      zone_id: { type: "integer", minimum: 1 },
    },
    required: ["action"],
    additionalProperties: false,
  },
};

export const ACTION_MANAGE_FINANCES: NeuroActionDef = {
  name: "manage_finances",
  description:
    "Adjust bank loan (in dollars), park entry fee, research focus, or run an ad campaign (supply ride_id for ride_voucher).",
  schema: {
    type: "object",
    properties: {
      loan_delta_dollars: { type: "number" },
      park_entry_fee_dollars: { type: "number", minimum: 0, maximum: MAX_ENTRY_FEE_DOLLARS },
      research_focus: { type: "string", enum: Object.keys(ResearchCategoryBit) },
      ad_campaign: { type: "string", enum: Object.keys(AdCampaignType) },
      ride_id: { type: "integer", minimum: 0 },
    },
    additionalProperties: false,
  },
};

export const ACTION_FOCUS_CAMERA: NeuroActionDef = {
  name: "focus_camera",
  description: "Pan the game camera to a ride, zone, guest, or the park entrance.",
  schema: {
    type: "object",
    properties: {
      target_type: { type: "string", enum: CAMERA_TARGETS },
      target_id: { type: "integer", minimum: 0 },
    },
    required: ["target_type"],
    additionalProperties: false,
  },
};

export const ACTION_GUEST_ACTION: NeuroActionDef = {
  name: "guest_action",
  description: "Rename a guest (e.g., VIP chatter), move them to a park zone_id, or drop a guest in water.",
  schema: {
    type: "object",
    properties: {
      guest_id: { type: "integer", minimum: 0 },
      action: { type: "string", enum: GUEST_ACTIONS },
      name: NAME_SCHEMA,
      zone_id: { type: "integer", minimum: 1 },
    },
    required: ["guest_id", "action"],
    additionalProperties: false,
  },
};

export const ACTION_CHOOSE_SITE: NeuroActionDef = {
  name: "choose_site",
  description:
    "Build at the chosen numbered site (only call when a placement menu is open with a menu_id).",
  schema: {
    type: "object",
    properties: {
      menu_id: { type: "integer", minimum: 1 },
      choice: { type: "integer", minimum: 1 },
      name: NAME_SCHEMA,
      price_dollars: RIDE_PRICE_SCHEMA,
      color_theme: { type: "string", enum: [...COLOR_THEMES] },
    },
    required: ["menu_id", "choice"],
    additionalProperties: false,
  },
};

export const ACTION_PREVIEW_SITE: NeuroActionDef = {
  name: "preview_site",
  description:
    "Pan the camera over one of the candidate sites before deciding (only call when a placement menu is open with a menu_id).",
  schema: {
    type: "object",
    properties: {
      menu_id: { type: "integer", minimum: 1 },
      choice: { type: "integer", minimum: 1 },
    },
    required: ["menu_id", "choice"],
    additionalProperties: false,
  },
};

export const ACTION_CANCEL_BUILD: NeuroActionDef = {
  name: "cancel_build",
  description:
    "Cancel the current placement and return to park management (only call when a placement menu is open).",
};

export const ACTION_RESOLVE_EVENT: NeuroActionDef = {
  name: "resolve_event",
  description:
    "Pick one of the numbered responses for an active park event (only call when prompted with an event_id).",
  schema: {
    type: "object",
    properties: {
      event_id: { type: "integer", minimum: 1 },
      price_dollars: { type: "number", minimum: 0, maximum: 20, description: "Only for setting a new umbrella price after rain, in $0.10 increments." },
      choice: { type: "integer", minimum: 1 },
    },
    required: ["event_id", "choice"],
    additionalProperties: false,
  },
};

export const ACTION_EDIT_RIDE: NeuroActionDef = {
  name: "edit_ride",
  description: "In RIDE_BUILDER, place one listed piece, undo, finish, auto (return and finish), or scrap. Use the current step_id. Optionally name the ride on finish or auto.",
  schema: {
    type: "object",
    properties: {
      step_id: {type:"integer", minimum:1},
      piece: {type:"string"},
      name: NAME_SCHEMA,
    },
    required: ["step_id","piece"],
    additionalProperties: false,
  },
};

export const ACTION_ADD_ELEMENT: NeuroActionDef = {
  name: "add_element",
  description:
    "Append one of the numbered macro elements (or the close-circuit option) to the active custom coaster draft (only call in COASTER_BUILDER mode with the current step_id).",
  schema: {
    type: "object",
    properties: {
      step_id: { type: "integer", minimum: 1 },
      choice: { type: "integer", minimum: 1 },
    },
    required: ["step_id", "choice"],
    additionalProperties: false,
  },
};

export const ACTION_UNDO_ELEMENTS: NeuroActionDef = {
  name: "undo_elements",
  description:
    "Remove the last 1..5 drafted track sections (never removes the station) in COASTER_BUILDER mode.",
  schema: {
    type: "object",
    properties: {
      count: { type: "integer", minimum: 1, maximum: 5 },
    },
    required: ["count"],
    additionalProperties: false,
  },
};

export const ACTION_TUNE_COASTER: NeuroActionDef = {
  name: "tune_coaster",
  description:
    "Adjust lift hill speed, launch speed, train count, cars per train, or operating mode of the active custom coaster draft and re-simulate.",
  schema: {
    type: "object",
    properties: {
      lift_speed_mph: { type: "integer", minimum: 3, maximum: 30 },
      launch_speed_mph: { type: "integer", minimum: 5, maximum: 100 },
      trains: { type: "integer", minimum: 1, maximum: 8 },
      cars_per_train: { type: "integer", minimum: 1, maximum: 12 },
      mode: { type: "string", enum: [...COASTER_MODES] },
    },
    additionalProperties: false,
  },
};

export const ACTION_APPLY_FIX: NeuroActionDef = {
  name: "apply_fix",
  description:
    "Apply one of the suggested safety/thrill fixes (by fix_id) to the active custom coaster draft and re-simulate.",
  schema: {
    type: "object",
    properties: {
      step_id: { type: "integer", minimum: 1 },
      fix_id: { type: "integer", minimum: 1 },
    },
    required: ["step_id", "fix_id"],
    additionalProperties: false,
  },
};

export const ACTION_FINISH_COASTER: NeuroActionDef = {
  name: "finish_coaster",
  description:
    "Auto-close the custom coaster circuit if still open, place entrance/exit huts and paths, set name/price/status/colors, optionally save .td6, and return to park management.",
  schema: {
    type: "object",
    properties: {
      name: NAME_SCHEMA,
      price_dollars: RIDE_PRICE_SCHEMA,
      color_theme: { type: "string", enum: [...COLOR_THEMES] },
      open_immediately: { type: "boolean" },
      save_td6: { type: "boolean" },
    },
    required: ["name", "open_immediately"],
    additionalProperties: false,
  },
};

export const ACTION_SCRAP_COASTER: NeuroActionDef = {
  name: "scrap_coaster",
  description:
    "Demolish the active custom coaster draft and return to park management (only call in COASTER_BUILDER mode).",
};

const BUDGET_CAP_SCHEMA = { type: "number", minimum: 0, maximum: 50_000 } as const;

export const ACTION_FURNISH_AREA: NeuroActionDef = {
  name: "furnish_area",
  description:
    "Add furniture where needed (default auto style, medium density). Mixed jobs can favor comfort or cleanliness. Restyle needs a specific style. Remove affects only the chosen item. Use repair_vandalism by itself.",
  schema: {
    type: "object",
    properties: {
      target_type: { type: "string", enum: [...FURNISH_TARGET_TYPES] },
      target_id: { type: "integer", minimum: 0 },
      item: { type: "string", enum: [...FURNISH_ITEMS] },
      priority: { type: "string", enum: [...FURNISH_PRIORITIES] },
      mode: { type: "string", enum: [...FURNISH_MODES] },
      style: { type: "string", enum: [...FURNISH_STYLES] },
      density: { type: "string", enum: [...DECORATE_DENSITIES] },
      budget_cap_dollars: BUDGET_CAP_SCHEMA,
    },
    required: ["target_type", "item"],
    additionalProperties: false,
  },
};

export const ACTION_DECORATE_AREA: NeuroActionDef = {
  name: "decorate_area",
  description:
    "Add scenery (default), restyle your own props to a new style, recolor them with color_theme or remove them. For recolor/remove, style filters your props (auto = all). Density limits batch size. Use garden, plaza, promenade, gateway or statue_garden for mixed layouts with optional sign_text. Try grove, flowerbed or avenue for planting. Creativity ranges from coordinated to playful variety to eccentric repetition and contrasts. For a specific item use style auto and object_id from inspect_park scenery (one unless quantity given, add only). Style sets the theme. Use landmarks or buildings for large scenery. For signs or path banners set sign_text (restyle edits text). Border layout selects wall signs. Fences, hedges and walls use ground borders. Other placement can go under or above tracks and paths, on water, or stacked on a new base.",
  schema: {
    type: "object",
    properties: {
      target_type: { type: "string", enum: [...DECORATE_TARGET_TYPES] },
      target_id: { type: "integer", minimum: 0 },
      style: { type: "string", minLength: 1, maxLength: MAX_NAME_LENGTH },
      sign_text: NAME_SCHEMA,
      creativity: { type: "string", enum: [...CREATIVITY] },
      object_id: { type: "string", minLength: 1, maxLength: 256 },
      quantity: { type: "integer", minimum: 1, maximum: 32 },
      placement: { type: "string", enum: [...DECORATE_PLACEMENTS] },
      layout: { type: "string", enum: [...DECORATE_LAYOUTS] },
      mode: { type: "string", enum: [...DECORATE_MODES] },
      color_theme: { type: "string", enum: [...COLOR_THEMES] },
      density: { type: "string", enum: [...DECORATE_DENSITIES] },
      budget_cap_dollars: BUDGET_CAP_SCHEMA,
    },
    required: ["target_type", "style", "density"],
    additionalProperties: false,
  },
};

export const ACTION_TERRAFORM_ZONE: NeuroActionDef = {
  name: "terraform_zone",
  description:
    "Perform macro terraforming, tree clearing, water digging/filling, or ground painting in a park zone (protects existing paths, tracks, and entrances).",
  schema: {
    type: "object",
    properties: {
      zone_id: { type: "integer", minimum: 1 },
      operation: { type: "string", enum: [...TERRAFORM_OPERATIONS] },
      ground_style: { type: "string", enum: [...GROUND_STYLES] },
      budget_cap_dollars: BUDGET_CAP_SCHEMA,
    },
    required: ["zone_id", "operation"],
    additionalProperties: false,
  },
};

/**
 * Every action is registered once and stays registered; which ones are valid
 * right now is enforced by the director and steered with `actions/force`.
 * Re-registering per mode would churn Neuro's action list for no benefit.
 */
export function getStableActions(opts: SchemaOptions = {}): NeuroActionDef[] {
  const decorateAction: NeuroActionDef =
    opts.sceneryStyles && opts.sceneryStyles.length > 0
      ? {
          ...ACTION_DECORATE_AREA,
          schema: {
            ...ACTION_DECORATE_AREA.schema!,
            properties: {
              ...ACTION_DECORATE_AREA.schema!.properties,
              style: { type: "string", enum: [...opts.sceneryStyles] },
            },
          },
        }
      : ACTION_DECORATE_AREA;

  const actions: NeuroActionDef[] = [
    ACTION_INSPECT_PARK,
    ACTION_STOP_WORK, ACTION_MANAGE_PATHS,
    ACTION_START_BUILD,
    ACTION_CHOOSE_SITE,
    ACTION_PREVIEW_SITE,
    ACTION_CANCEL_BUILD,
    ACTION_EDIT_RIDE,
    ACTION_ADD_ELEMENT,
    ACTION_UNDO_ELEMENTS,
    ACTION_TUNE_COASTER,
    ACTION_APPLY_FIX,
    ACTION_FINISH_COASTER,
    ACTION_SCRAP_COASTER,
    ACTION_RESOLVE_EVENT,
    ACTION_UPDATE_RIDE,
    ACTION_DEMOLISH_RIDE,
    ACTION_MANAGE_STAFF,
    ACTION_MANAGE_FINANCES,
    ACTION_FURNISH_AREA,
    ...(opts.sceneryStyles?.length === 0 ? [] : [decorateAction]),
    ACTION_TERRAFORM_ZONE,
    ACTION_FOCUS_CAMERA,
  ];
  if (opts.chaosEnabled) {
    actions.push(ACTION_GUEST_ACTION);
  }
  return actions;
}
