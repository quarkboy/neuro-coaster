import { AdCampaignType, ResearchCategoryBit } from "@neuro-coaster/protocol";
import type { NeuroActionDef } from "../neuro/types.ts";
import { CAMERA_TARGETS, GUEST_ACTIONS, RIDE_STATUSES, STAFF_ACTIONS } from "./engine.ts";

export type DirectorMode = "PARK_DIRECTOR" | "PLACEMENT_MODE" | "COASTER_BUILDER";

export type InspectTopic =
  | "finances"
  | "guests"
  | "rides"
  | "staff"
  | "research"
  | "scenario"
  | "zones";

export type BuildCategory =
  | "gentle_ride"
  | "thrill_ride"
  | "shop_stall"
  | "prebuilt_coaster"
  | "path_expansion";

export interface SchemaOptions {
  chaosEnabled?: boolean;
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
  "guests",
  "rides",
  "staff",
  "research",
  "scenario",
  "zones",
];

const BUILD_CATEGORIES: BuildCategory[] = [
  "gentle_ride",
  "thrill_ride",
  "shop_stall",
  "prebuilt_coaster",
  "path_expansion",
];

export const ACTION_INSPECT_PARK: NeuroActionDef = {
  name: "inspect_park",
  description: "Read detailed numbered information about a specific park area.",
  schema: {
    type: "object",
    properties: {
      topic: { type: "string", enum: INSPECT_TOPICS },
    },
    required: ["topic"],
    additionalProperties: false,
  },
};

export const ACTION_START_BUILD: NeuroActionDef = {
  name: "start_build",
  description:
    "Browse unlocked attractions in a category (omit item_number) or scan verified sites for a numbered item (or path_expansion) and enter placement mode.",
  schema: {
    type: "object",
    properties: {
      category: { type: "string", enum: BUILD_CATEGORIES },
      item_number: { type: "integer", minimum: 1 },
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
  description: "Hire a new staff member or fire an existing one by staff_id.",
  schema: {
    type: "object",
    properties: {
      action: { type: "string", enum: STAFF_ACTIONS },
      staff_id: { type: "integer", minimum: 0 },
    },
    required: ["action"],
    additionalProperties: false,
  },
};

export const ACTION_MANAGE_FINANCES: NeuroActionDef = {
  name: "manage_finances",
  description: "Adjust bank loan (in dollars), park entry fee, research focus, or run an ad campaign.",
  schema: {
    type: "object",
    properties: {
      loan_delta_dollars: { type: "number" },
      park_entry_fee_dollars: { type: "number", minimum: 0, maximum: MAX_ENTRY_FEE_DOLLARS },
      research_focus: { type: "string", enum: Object.keys(ResearchCategoryBit) },
      ad_campaign: { type: "string", enum: Object.keys(AdCampaignType) },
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
  description: "Rename a guest (e.g., VIP chatter) or drop a guest in water.",
  schema: {
    type: "object",
    properties: {
      guest_id: { type: "integer", minimum: 0 },
      action: { type: "string", enum: GUEST_ACTIONS },
      name: NAME_SCHEMA,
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
      choice: { type: "integer", minimum: 1 },
    },
    required: ["event_id", "choice"],
    additionalProperties: false,
  },
};

/**
 * Every action is registered once and stays registered; which ones are valid
 * right now is enforced by the director and steered with `actions/force`.
 * Re-registering per mode would churn Neuro's action list for no benefit.
 */
export function getStableActions(opts: SchemaOptions = {}): NeuroActionDef[] {
  const actions: NeuroActionDef[] = [
    ACTION_INSPECT_PARK,
    ACTION_START_BUILD,
    ACTION_CHOOSE_SITE,
    ACTION_PREVIEW_SITE,
    ACTION_CANCEL_BUILD,
    ACTION_RESOLVE_EVENT,
    ACTION_UPDATE_RIDE,
    ACTION_DEMOLISH_RIDE,
    ACTION_MANAGE_STAFF,
    ACTION_MANAGE_FINANCES,
    ACTION_FOCUS_CAMERA,
  ];
  if (opts.chaosEnabled) {
    actions.push(ACTION_GUEST_ACTION);
  }
  return actions;
}
