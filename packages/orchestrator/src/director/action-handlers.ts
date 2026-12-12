import type { AdCampaign, ResearchFocus } from "@neuro-coaster/protocol";
import type {
  CoasterBuilderView,
  CoasterModeName,
  CoasterTuneOptions,
  ColorTheme,
  DecorateDensity,
  DecorateTargetType,
  FurnishItemKind,
  FurnishTargetType,
  GroundStyle,
  TerraformOperation,
} from "./options.ts";
import type { NeuroActionDef } from "../neuro/types.ts";
import type {
  ActionExecutionFeedback,
  CameraTargetType,
  CoasterDraftFeedback,
  CommitSiteOptions,
  CrisisEvent,
  DirectorEngine,
  GuestActionKind,
  PlacementMenu,
  RideStatusChange,
  SiteProposal,
  StaffAction,
} from "./engine.ts";
import { BUILD_CATALOG_PAGE_SIZE, formatBuildCatalog, formatInspectReport } from "./presenter.ts";
import type { DirectorWorldView } from "../world/world-view.ts";
import {
  ACTION_ADD_ELEMENT,
  ACTION_APPLY_FIX,
  ACTION_CANCEL_BUILD,
  ACTION_CHOOSE_SITE,
  ACTION_DECORATE_AREA,
  ACTION_DEMOLISH_RIDE,
  ACTION_FINISH_COASTER,
  ACTION_FOCUS_CAMERA,
  ACTION_FURNISH_AREA,
  ACTION_GUEST_ACTION,
  ACTION_INSPECT_PARK,
  ACTION_MANAGE_FINANCES,
  ACTION_MANAGE_STAFF,
  ACTION_PREVIEW_SITE,
  ACTION_RESOLVE_EVENT,
  ACTION_SCRAP_COASTER,
  ACTION_START_BUILD,
  ACTION_TERRAFORM_ZONE,
  ACTION_TUNE_COASTER,
  ACTION_UNDO_ELEMENTS,
  ACTION_UPDATE_RIDE,
  type BuildCategory,
  type DirectorMode,
  type InspectTopic,
} from "./schemas.ts";

/**
 * What handling an action decided, before anything slow happens.
 *
 * `message` goes straight back to Neuro as the `action/result`, so she is
 * never left waiting on the game. `run` is the slow part; the director
 * executes it afterwards, one action at a time, and reports the outcome as
 * context.
 */
export type PreparedAction =
  | { ok: false; message: string; /** Extra context sent after the failed result. */ context?: string }
  | { ok: true; message: string; run?: () => Promise<void> };

/** The director services a handler may use. Implemented by `ParkDirector`. */
export interface DirectorOps {
  readonly engine: DirectorEngine;
  chaosEnabled(): boolean;
  /** Last known world, refreshed only if there is none yet. */
  world(): Promise<DirectorWorldView>;
  refreshWorld(): Promise<DirectorWorldView>;
  menu(): PlacementMenu | null;
  coasterDraft(): CoasterBuilderView | null;
  crisis(): CrisisEvent | null;
  /** Records a line in the operator-facing activity log. */
  note(summary: string): void;
  /** Sends silent context to Neuro. */
  tell(message: string): void;
  /** Reports an engine outcome everywhere: world refresh, feed, activity log, Neuro, HUD. */
  report(feedback: ActionExecutionFeedback): Promise<void>;
  applyCoasterResult(feedback: CoasterDraftFeedback, kind: "update" | "finish"): Promise<void>;
  toast(message: string, title?: string): Promise<void>;
  openMenu(category: BuildCategory, itemName: string, proposals: SiteProposal[]): Promise<void>;
  /** Each `begin*` claims its target immediately and returns the work to run later. */
  beginCancel(menu: PlacementMenu): () => Promise<void>;
  beginBuild(menu: PlacementMenu, proposal: SiteProposal, opts: CommitSiteOptions): () => Promise<void>;
  beginScrapCoaster(): () => Promise<void>;
  beginCrisisResolution(crisis: CrisisEvent, choice: number): () => Promise<void>;
}

export interface ActionHandler {
  def: NeuroActionDef;
  /** Modes in which the action is accepted. */
  modes: readonly DirectorMode[];
  /**
   * Checks everything that can be checked up front. Arguments have already
   * been validated against `def.schema`, so they have the declared types.
   */
  prepare(ops: DirectorOps, args: Record<string, unknown>): PreparedAction | Promise<PreparedAction>;
}

const MANAGE: readonly DirectorMode[] = ["PARK_DIRECTOR"];
const PLACE: readonly DirectorMode[] = ["PLACEMENT_MODE"];
const COASTER: readonly DirectorMode[] = ["COASTER_BUILDER"];
const ANY: readonly DirectorMode[] = ["PARK_DIRECTOR", "PLACEMENT_MODE", "COASTER_BUILDER"];

function dollarsToTenths(value: unknown): number | undefined {
  return typeof value === "number" ? Math.round(value * 10) : undefined;
}

/** Runs one engine call and reports its outcome. */
function engineAction(
  ops: DirectorOps,
  message: string,
  call: () => Promise<ActionExecutionFeedback>,
): PreparedAction {
  return { ok: true, message, run: async () => ops.report(await call()) };
}

/** Resolves `menu_id` + `choice` against the open placement menu. */
function selectProposal(
  ops: DirectorOps,
  args: Record<string, unknown>,
): { ok: true; menu: PlacementMenu; proposal: SiteProposal } | { ok: false; message: string } {
  const menu = ops.menu();
  if (!menu) {
    return { ok: false, message: NO_MENU_MESSAGE };
  }
  if (args.menu_id !== menu.menuId) {
    return { ok: false, message: `Stale menu_id (active menu_id is ${menu.menuId}).` };
  }
  const proposal = menu.proposals.find((p) => p.choice === args.choice);
  if (!proposal) {
    return {
      ok: false,
      message: `Invalid choice ${String(args.choice)}; pick 1..${menu.proposals.length}.`,
    };
  }
  return { ok: true, menu, proposal };
}

export const NO_MENU_MESSAGE =
  "No placement menu is currently open. Call start_build(category, item_number) first.";
export const NO_COASTER_MESSAGE =
  'No custom coaster draft is active. Call start_build(category="custom_coaster", item_number) first.';

export const ACTION_HANDLERS: readonly ActionHandler[] = [
  {
    def: ACTION_INSPECT_PARK,
    modes: MANAGE,
    prepare(ops, args) {
      const topic = args.topic as InspectTopic;
      const page = args.page as number | undefined;
      return {
        ok: true,
        message: page && page > 1 ? `Inspecting ${topic} (page ${page}).` : `Inspecting ${topic}.`,
        run: async () => {
          const world = await ops.refreshWorld();
          ops.note(`Sent ${topic} report`);
          ops.tell(formatInspectReport(topic, world, page));
        },
      };
    },
  },

  {
    def: ACTION_START_BUILD,
    modes: MANAGE,
    async prepare(ops, args) {
      const category = args.category as BuildCategory;
      const itemNumber = args.item_number as number | undefined;
      const page = args.page as number | undefined;
      const syncWithRideId = args.sync_with_ride_id as number | undefined;
      const needsItem = category !== "path_expansion";
      const world = await ops.world();

      if (syncWithRideId !== undefined) {
        if (category !== "custom_coaster") {
          return {
            ok: false,
            message: 'sync_with_ride_id can only be used with category="custom_coaster".',
          };
        }
        if (!world.rides.some((r) => r.id === syncWithRideId)) {
          return {
            ok: false,
            message: `Unknown ride #${syncWithRideId} for sync_with_ride_id.`,
          };
        }
      }

      const catalog = await ops.engine.listBuildCatalog(category, world);

      if (needsItem && itemNumber === undefined) {
        if (page !== undefined && catalog.length > 0) {
          const totalPages = Math.ceil(catalog.length / BUILD_CATALOG_PAGE_SIZE);
          if (page > totalPages) {
            return {
              ok: false,
              message: `Only ${totalPages} page(s) available in ${category} (${catalog.length} items).`,
            };
          }
        }
        return {
          ok: true,
          message: page && page > 1 ? `Listing ${category} options (page ${page}).` : `Listing ${category} options.`,
          run: async () => {
            ops.note(`Listed ${catalog.length} options in ${category}`);
            ops.tell(formatBuildCatalog(category, catalog, page));
            await ops.toast(`Browsing ${category.replace("_", " ")} options...`);
          },
        };
      }

      const option = needsItem ? (catalog.find((o) => o.number === itemNumber) ?? null) : null;
      if (needsItem && !option) {
        return {
          ok: false,
          message: `Unknown item_number ${String(itemNumber)} in ${category}.`,
          context: formatBuildCatalog(category, catalog, page ?? 1),
        };
      }

      return {
        ok: true,
        message: `Scanning candidate sites for ${option?.label ?? "path expansion"}.`,
        run: async () => {
          if (ops.menu()) {
            ops.tell("Skipped start_build: a placement menu is already open.");
            return;
          }
          const latestWorld = await ops.refreshWorld();
          const { itemName, proposals } = await ops.engine.proposeSites(category, option, latestWorld, {
            syncWithRideId,
          });
          if (proposals.length === 0) {
            await ops.report({ ok: false, message: `No valid build sites found for ${itemName}.` });
            return;
          }
          await ops.openMenu(category, itemName, proposals);
        },
      };
    },
  },

  {
    def: ACTION_PREVIEW_SITE,
    modes: PLACE,
    prepare(ops, args) {
      const selected = selectProposal(ops, args);
      if (!selected.ok) return selected;
      const { menu, proposal } = selected;
      return {
        ok: true,
        message: `Previewing site #${proposal.choice}: ${proposal.summary}`,
        run: async () => {
          if (ops.menu()?.menuId !== menu.menuId) return;
          await ops.engine.previewSite(proposal);
          ops.tell(`Camera moved to site #${proposal.choice} for ${menu.itemName} (menu_id=${menu.menuId}).`);
          await ops.toast(`Previewing ${menu.itemName} (Site #${proposal.choice})`);
        },
      };
    },
  },

  {
    def: ACTION_CHOOSE_SITE,
    modes: PLACE,
    prepare(ops, args) {
      const selected = selectProposal(ops, args);
      if (!selected.ok) return selected;
      const { menu, proposal } = selected;
      return {
        ok: true,
        message: `Building ${menu.itemName} at site #${proposal.choice}.`,
        run: ops.beginBuild(menu, proposal, {
          name: args.name as string | undefined,
          priceTenths: dollarsToTenths(args.price_dollars),
          colorTheme: args.color_theme as ColorTheme | undefined,
        }),
      };
    },
  },

  {
    def: ACTION_CANCEL_BUILD,
    modes: PLACE,
    prepare(ops) {
      const menu = ops.menu();
      if (!menu) {
        return { ok: false, message: NO_MENU_MESSAGE };
      }
      return { ok: true, message: `Cancelled building ${menu.itemName}.`, run: ops.beginCancel(menu) };
    },
  },

  {
    def: ACTION_ADD_ELEMENT,
    modes: COASTER,
    prepare(ops, args) {
      const draft = ops.coasterDraft();
      if (!draft) {
        return { ok: false, message: NO_COASTER_MESSAGE };
      }
      if (args.step_id !== draft.stepId) {
        return { ok: false, message: `Stale step_id (expected ${draft.stepId}).` };
      }
      if (draft.isClosed) {
        return {
          ok: false,
          message: "Circuit is already closed. Call finish_coaster, tune_coaster, apply_fix, or undo_elements.",
        };
      }
      const choice = args.choice as number;
      const option = draft.options.find((o) => o.choice === choice);
      if (!option) {
        return {
          ok: false,
          message: `Invalid choice ${choice}; pick 1..${draft.options.length}.`,
        };
      }
      return {
        ok: true,
        message: `Adding "${option.label}" to ${draft.rideName}.`,
        run: async () => ops.applyCoasterResult(await ops.engine.addCoasterElement(choice), "update"),
      };
    },
  },

  {
    def: ACTION_UNDO_ELEMENTS,
    modes: COASTER,
    prepare(ops, args) {
      const draft = ops.coasterDraft();
      if (!draft) {
        return { ok: false, message: NO_COASTER_MESSAGE };
      }
      if (draft.sectionCount <= 0) {
        return { ok: false, message: "Nothing to undo (only the station is placed)." };
      }
      const count = args.count as number;
      return {
        ok: true,
        message: `Undoing ${Math.min(count, draft.sectionCount)} track section(s).`,
        run: async () => ops.applyCoasterResult(await ops.engine.undoCoasterElements(count), "update"),
      };
    },
  },

  {
    def: ACTION_TUNE_COASTER,
    modes: COASTER,
    prepare(ops, args) {
      const draft = ops.coasterDraft();
      if (!draft) {
        return { ok: false, message: NO_COASTER_MESSAGE };
      }
      const tune: CoasterTuneOptions = {
        liftSpeedMph: args.lift_speed_mph as number | undefined,
        launchSpeedMph: args.launch_speed_mph as number | undefined,
        trains: args.trains as number | undefined,
        carsPerTrain: args.cars_per_train as number | undefined,
        mode: args.mode as CoasterModeName | undefined,
      };
      if (Object.values(tune).every((v) => v === undefined)) {
        return {
          ok: false,
          message: "Provide at least one of lift_speed_mph, launch_speed_mph, trains, cars_per_train, or mode.",
        };
      }
      return {
        ok: true,
        message: `Tuning "${draft.rideName}" settings.`,
        run: async () => ops.applyCoasterResult(await ops.engine.tuneCoaster(tune), "update"),
      };
    },
  },

  {
    def: ACTION_APPLY_FIX,
    modes: COASTER,
    prepare(ops, args) {
      const draft = ops.coasterDraft();
      if (!draft) {
        return { ok: false, message: NO_COASTER_MESSAGE };
      }
      if (args.step_id !== draft.stepId) {
        return { ok: false, message: `Stale step_id (expected ${draft.stepId}).` };
      }
      const fixId = args.fix_id as number;
      const fix = draft.fixes.find((f) => f.fixId === fixId);
      if (!fix) {
        return {
          ok: false,
          message:
            draft.fixes.length === 0
              ? "No fixes are currently suggested."
              : `Invalid fix_id ${fixId}; active fix_ids: ${draft.fixes.map((f) => f.fixId).join(", ")}.`,
        };
      }
      return {
        ok: true,
        message: `Applying fix #${fixId}: ${fix.summary}`,
        run: async () => ops.applyCoasterResult(await ops.engine.applyCoasterFix(fixId), "update"),
      };
    },
  },

  {
    def: ACTION_FINISH_COASTER,
    modes: COASTER,
    prepare(ops, args) {
      const draft = ops.coasterDraft();
      if (!draft) {
        return { ok: false, message: NO_COASTER_MESSAGE };
      }
      const name = args.name as string;
      const priceTenths = dollarsToTenths(args.price_dollars);
      const colorTheme = args.color_theme as ColorTheme | undefined;
      const openImmediately = args.open_immediately as boolean;
      const saveTd6 = args.save_td6 as boolean | undefined;
      return {
        ok: true,
        message: `Finishing coaster "${name}".`,
        run: async () =>
          ops.applyCoasterResult(
            await ops.engine.finishCoaster({
              name,
              priceTenths,
              colorTheme,
              openImmediately,
              saveTd6,
              chaosEnabled: ops.chaosEnabled(),
            }),
            "finish",
          ),
      };
    },
  },

  {
    def: ACTION_SCRAP_COASTER,
    modes: COASTER,
    prepare(ops) {
      const draft = ops.coasterDraft();
      if (!draft) {
        return { ok: false, message: NO_COASTER_MESSAGE };
      }
      return {
        ok: true,
        message: `Scrapping custom coaster draft "${draft.rideName}".`,
        run: ops.beginScrapCoaster(),
      };
    },
  },

  {
    def: ACTION_RESOLVE_EVENT,
    modes: ANY,
    prepare(ops, args) {
      const crisis = ops.crisis();
      if (!crisis) {
        return { ok: false, message: "No active event to resolve." };
      }
      if (args.event_id !== crisis.eventId) {
        return { ok: false, message: `Stale or invalid event_id (expected ${crisis.eventId}).` };
      }
      const choice = args.choice as number;
      if (!crisis.options.some((o) => o.choice === choice)) {
        return { ok: false, message: "Invalid choice number for active event." };
      }
      return {
        ok: true,
        message: `Resolving event #${crisis.eventId} with option ${choice}.`,
        run: ops.beginCrisisResolution(crisis, choice),
      };
    },
  },

  {
    def: ACTION_UPDATE_RIDE,
    modes: MANAGE,
    prepare(ops, args) {
      const rideId = args.ride_id as number;
      const status = args.status as RideStatusChange | undefined;
      const priceTenths = dollarsToTenths(args.price_dollars);
      const name = args.name as string | undefined;
      if (status === undefined && priceTenths === undefined && name === undefined) {
        return { ok: false, message: "Provide at least one of status, price_dollars or name." };
      }
      return engineAction(ops, `Updating ride #${rideId}.`, () =>
        ops.engine.updateRide({ rideId, status, priceTenths, name }),
      );
    },
  },

  {
    def: ACTION_DEMOLISH_RIDE,
    modes: MANAGE,
    prepare(ops, args) {
      const rideId = args.ride_id as number;
      return engineAction(ops, `Demolishing ride #${rideId}.`, () => ops.engine.demolishRide(rideId));
    },
  },

  {
    def: ACTION_MANAGE_STAFF,
    modes: MANAGE,
    prepare(ops, args) {
      const action = args.action as StaffAction;
      const staffId = args.staff_id as number | undefined;
      const zoneId = args.zone_id as number | undefined;
      if (action === "fire" && staffId === undefined) {
        return { ok: false, message: "staff_id is required when firing staff." };
      }
      if (action === "fire" && zoneId !== undefined) {
        return { ok: false, message: "zone_id can only be used when hiring staff." };
      }
      return engineAction(ops, `Executing staff action ${action}.`, async () =>
        ops.engine.manageStaff({ action, staffId, zoneId, world: await ops.world() }),
      );
    },
  },

  {
    def: ACTION_MANAGE_FINANCES,
    modes: MANAGE,
    async prepare(ops, args) {
      const adCampaign = args.ad_campaign as AdCampaign | undefined;
      const rideId = args.ride_id as number | undefined;
      if (adCampaign === "ride_voucher" && rideId === undefined) {
        return { ok: false, message: 'ride_id is required when ad_campaign is "ride_voucher".' };
      }
      if (rideId !== undefined && adCampaign !== "ride_voucher") {
        return { ok: false, message: 'ride_id can only be used with ad_campaign="ride_voucher".' };
      }
      if (adCampaign === "ride_voucher" && rideId !== undefined) {
        const world = await ops.world();
        if (!world.rides.some((r) => r.id === rideId)) {
          return { ok: false, message: `Unknown ride #${rideId} for ride_voucher campaign.` };
        }
      }
      const change = {
        loanDeltaTenths: dollarsToTenths(args.loan_delta_dollars),
        parkEntryFeeTenths: dollarsToTenths(args.park_entry_fee_dollars),
        researchFocus: args.research_focus as ResearchFocus | undefined,
        adCampaign,
        rideId,
      };
      if (Object.values(change).every((v) => v === undefined)) {
        return {
          ok: false,
          message:
            "Provide at least one of loan_delta_dollars, park_entry_fee_dollars, research_focus or ad_campaign.",
        };
      }
      return engineAction(ops, "Updating park finances.", () => ops.engine.manageFinances(change));
    },
  },

  {
    def: ACTION_FURNISH_AREA,
    modes: MANAGE,
    prepare(ops, args) {
      const targetType = args.target_type as FurnishTargetType;
      const targetId = args.target_id as number | undefined;
      const item = args.item as FurnishItemKind;
      const budgetCapTenths = dollarsToTenths(args.budget_cap_dollars);
      if ((targetType === "ride" || targetType === "zone") && targetId === undefined) {
        return { ok: false, message: `target_id is required when target_type is "${targetType}".` };
      }
      return engineAction(ops, `Furnishing ${targetType} with ${item}.`, async () =>
        ops.engine.furnishArea({ targetType, targetId, item, budgetCapTenths, world: await ops.world() }),
      );
    },
  },

  {
    def: ACTION_DECORATE_AREA,
    modes: MANAGE,
    prepare(ops, args) {
      const targetType = args.target_type as DecorateTargetType;
      const targetId = args.target_id as number | undefined;
      const style = args.style as string;
      const density = args.density as DecorateDensity;
      const budgetCapTenths = dollarsToTenths(args.budget_cap_dollars);
      if ((targetType === "ride" || targetType === "zone") && targetId === undefined) {
        return { ok: false, message: `target_id is required when target_type is "${targetType}".` };
      }
      return engineAction(ops, `Decorating ${targetType} (${style}, ${density}).`, async () =>
        ops.engine.decorateArea({ targetType, targetId, style, density, budgetCapTenths, world: await ops.world() }),
      );
    },
  },

  {
    def: ACTION_TERRAFORM_ZONE,
    modes: MANAGE,
    prepare(ops, args) {
      const zoneId = args.zone_id as number;
      const operation = args.operation as TerraformOperation;
      const groundStyle = args.ground_style as GroundStyle | undefined;
      const budgetCapTenths = dollarsToTenths(args.budget_cap_dollars);
      return engineAction(ops, `Terraforming zone #${zoneId} (${operation}).`, async () =>
        ops.engine.terraformZone({ zoneId, operation, groundStyle, budgetCapTenths, world: await ops.world() }),
      );
    },
  },

  {
    def: ACTION_FOCUS_CAMERA,
    modes: MANAGE,
    prepare(ops, args) {
      const targetType = args.target_type as CameraTargetType;
      const targetId = args.target_id as number | undefined;
      return {
        ok: true,
        message: `Focusing camera on ${targetType}.`,
        run: async () => {
          const res = await ops.engine.focusCamera({ targetType, targetId, world: await ops.world() });
          ops.note(res.message);
          ops.tell(res.message);
          await ops.toast(res.message, "Camera Focus");
        },
      };
    },
  },

  {
    def: ACTION_GUEST_ACTION,
    modes: MANAGE,
    prepare(ops, args) {
      if (!ops.chaosEnabled()) {
        return { ok: false, message: "guest_action is disabled by stream settings." };
      }
      const guestId = args.guest_id as number;
      const action = args.action as GuestActionKind;
      const name = args.name as string | undefined;
      const zoneId = args.zone_id as number | undefined;
      if (action === "rename" && !name) {
        return { ok: false, message: "name is required when renaming a guest." };
      }
      if (action === "move_to_zone" && zoneId === undefined) {
        return { ok: false, message: "zone_id is required when moving a guest to a zone." };
      }
      return engineAction(ops, `Running ${action} on guest #${guestId}.`, async () =>
        ops.engine.guestAction({ guestId, action, name, zoneId, world: await ops.world() }),
      );
    },
  },
];
