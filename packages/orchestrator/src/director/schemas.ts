import type { NeuroActionDef } from "../neuro/types.ts";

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
  hasActiveCrisis?: boolean;
}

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
      status: { type: "string", enum: ["open", "close", "test"] },
      price_dollars: { type: "number", minimum: 0, maximum: 50 },
      name: { type: "string", minLength: 1, maxLength: 32 },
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
      action: {
        type: "string",
        enum: [
          "hire_handyman",
          "hire_mechanic",
          "hire_security",
          "hire_entertainer",
          "fire",
        ],
      },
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
      park_entry_fee_dollars: { type: "number", minimum: 0, maximum: 100 },
      research_focus: {
        type: "string",
        enum: ["coasters", "thrill", "gentle", "shops", "transport", "water", "scenery"],
      },
      ad_campaign: {
        type: "string",
        enum: ["free_entry", "half_price", "food_voucher", "park_ads"],
      },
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
      target_type: { type: "string", enum: ["ride", "zone", "guest", "entrance"] },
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
      action: { type: "string", enum: ["rename", "drop_in_water"] },
      name: { type: "string", minLength: 1, maxLength: 32 },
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
      name: { type: "string", minLength: 1, maxLength: 32 },
      price_dollars: { type: "number", minimum: 0, maximum: 50 },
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

export function getModeActions(_mode: DirectorMode, opts: SchemaOptions = {}): NeuroActionDef[] {
  return getStableActions(opts);
}

export function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

export function isInspectTopic(v: unknown): v is InspectTopic {
  return typeof v === "string" && (INSPECT_TOPICS as string[]).includes(v);
}

export function isBuildCategory(v: unknown): v is BuildCategory {
  return typeof v === "string" && (BUILD_CATEGORIES as string[]).includes(v);
}
