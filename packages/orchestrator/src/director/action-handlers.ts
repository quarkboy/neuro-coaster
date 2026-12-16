import { speedLevel } from "./clock.ts";
import { staffCountError } from "./engine.ts";
import { siteRecovery } from "./scenario.ts";
import { COMPOSITIONS } from "../solver/scenery.ts";
import type { GameSpeed, AdCampaign, ResearchFocus } from "@neuro-coaster/protocol";
import type {
  CoasterBuilderView,
  CoasterModeName,
  CoasterTuneOptions,
  ColorTheme,
  CreativeOptions,
  DecorateDensity,
  DecorateLayout,
  DecorateMode,
  DecoratePlacement,
  DecorateTargetType,
  FurnishItemKind,
  FurnishOptions,
  FurnishPriority,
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
  ACTION_EDIT_RIDE,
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
  ACTION_INSPECT_PARK, ACTION_STOP_WORK, ACTION_MANAGE_PATHS,
  ACTION_SET_GAME_SPEED, ACTION_OPEN_PARK, ACTION_MANAGE_LAND, ACTION_MANAGE_FINANCES,
  ACTION_MANAGE_STAFF,
  ACTION_PREVIEW_SITE,
  ACTION_RESOLVE_EVENT,
  ACTION_SCRAP_COASTER,
  ACTION_START_BUILD,
  ACTION_TERRAFORM_ZONE,
  ACTION_TUNE_COASTER,
  ACTION_UNDO_ELEMENTS,
  ACTION_UPDATE_RIDE, ACTION_SERVICE_RIDE,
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
  setSpeed(speed: GameSpeed | 0): Promise<ActionExecutionFeedback>;
  allowParkOpening(): boolean;
  chaosEnabled(): boolean;
  /** Last known world, refreshed only if there is none yet. */
  world(): Promise<DirectorWorldView>;
  refreshWorld(): Promise<DirectorWorldView>;
  menu(): PlacementMenu | null;
  editRide(stepId: number, piece: string, name?: string): PreparedAction;
  coasterDraft(): Omit<CoasterBuilderView, "sim" | "headSpeedMph" | "diagnostics"> | null;
  crisis(): CrisisEvent | null;
  /** Records a line in the operator-facing activity log. */
  note(summary: string): void;
  /** Sends silent context to Neuro. */
  tell(message: string): void;
  /** Reports an engine outcome everywhere: world refresh, feed, activity log, Neuro, HUD. */
  report(feedback: ActionExecutionFeedback): Promise<void>;
  applyCoasterResult(feedback: CoasterDraftFeedback, kind: "update" | "finish"): Promise<void>;
  toast(message: string, title?: string): Promise<void>;
  openMenu(category: BuildCategory, itemName: string, proposals: SiteProposal[], keepRunning?: boolean): Promise<void>;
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
  /** Opt in only for stable targets with repeatable, side-effect-free preparation.
   * Menus, drafts, quotes and
   * changes that can invalidate another target require an empty queue. */
  queueGroup?: "clock" | "staff" | "rides" | "finances" | "guests" | "camera" | "gate";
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
    def: ACTION_MANAGE_PATHS,
    modes: MANAGE,
    prepare(ops,args) {
      if (!ops.engine.managePaths) return { ok: false, message: "Path management unavailable." };
      return engineAction(ops, "Checking guest paths.", () =>
        ops.engine.managePaths!(args.action as "close" | "reopen" | "remove" | "reconnect", args.id as string));
    },
  },
  {
    def: ACTION_STOP_WORK,
    modes: [...ANY, "RIDE_BUILDER"],
    prepare: ops => ops.engine.work?.stop() ?? { ok: false, message: "No maintenance job." },
  },
  {
    def: ACTION_INSPECT_PARK,
    modes: [...ANY, "RIDE_BUILDER"],
    prepare(ops, args) {
      const topic = args.topic as InspectTopic;
      const style = (args.style as string | undefined)?.trim().toLowerCase();
      const search = (args.search as string | undefined)?.trim();
      if (topic !== "scenery" && (args.style !== undefined || args.search !== undefined)) {
        return { ok: false, message: "Style and search apply to the scenery catalog only." };
      }
      const page = args.page as number | undefined;
      return {
        ok: true,
        message: page && page > 1 ? `Inspecting ${topic} (page ${page}).` : `Inspecting ${topic}.`,
        run: async () => {
          const world = await ops.refreshWorld();
          ops.note(`Sent ${topic} report`);
          const rows = topic === "scenery" ? await ops.engine.listScenery?.(style) : undefined;
          const paths = topic === "paths" ? await ops.engine.listPaths?.() : undefined;
          const progress = ops.engine.work?.status;
          ops.tell((progress ? progress + "\n" : "") + formatInspectReport(topic, world, page, { rows, style, search, paths }));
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
      const design = args.design as string | undefined;
      if (design !== undefined && (category !== "custom_ride" || args.item_number === undefined)) {
        return { ok: false, message: "design needs a custom_ride item_number." };
      }
      const syncWithRideId = args.sync_with_ride_id as number | undefined;
      const preferTunnels = args.prefer_tunnels as boolean | undefined;
      if (preferTunnels && (category !== "custom_coaster" || itemNumber === undefined || syncWithRideId !== undefined)) {
        return { ok: false, message: "prefer_tunnels needs a numbered custom_coaster without sync_with_ride_id." };
      }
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
        message: `Scanning candidate sites for ${option?.label ?? "path expansion"}. Wait for the site menu or scan result before another build.`,
        run: async () => {
          if (ops.menu()) {
            ops.tell("Skipped start_build: a placement menu is already open.");
            return;
          }
          const latestWorld = await ops.refreshWorld();
          const selection = option && design !== undefined ? { ...option, design } : option;
          const { itemName, proposals, feedback } = await ops.engine.proposeSites(category, selection, latestWorld, {
            syncWithRideId, preferTunnels,
          });
          if (feedback) {
            ops.tell(feedback);
            return;
          }
          if (proposals.length === 0) {
            await ops.report({ ok: false, message: `No valid build sites found for ${itemName}. Try a compact layout or manage_land survey for nearby options.` + (category.endsWith("_coaster") ? siteRecovery(latestWorld) : "") });
            return;
          }
          await ops.openMenu(category, itemName, proposals, args.keep_running === true);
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
    async prepare(ops, args) {
      const selected = selectProposal(ops, args);
      if (!selected.ok) return selected;
      const { menu, proposal } = selected;
      if (args.price_dollars !== undefined && !["shop_stall", "facilities"].includes(menu.category)) {
        const rules = (await ops.world()).snapshot.rules;
        if (rules && !rules.ridePrices) return { ok: false, message: "Rides are free. Omit price_dollars." };
      }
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
    def: ACTION_EDIT_RIDE,
    modes: ["RIDE_BUILDER"],
    prepare: (ops, args) => ops.editRide(args.step_id as number, (args.piece as string).trim().toLowerCase(), args.name as string | undefined),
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
          message: draft.isShuttle
            ? "Shuttle already complete. Call finish_coaster, tune_coaster, or undo_elements."
            : "Circuit is already closed. Call finish_coaster, tune_coaster, or undo_elements.",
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
      let event = crisis;
      if (crisis.kind === "rain_ended" && choice === 3) {
        const price = args.price_dollars;
        if (typeof price !== "number" || !Number.isInteger(price * 10) || price < 0 || price > 20) {
          return { ok: false, message: "Supply price_dollars from $0 to $20 in $0.10 increments." };
        }
        event = { ...crisis, umbrellaPriceTenths: price * 10 };
      } else if (args.price_dollars !== undefined) {
        return { ok: false, message: "Only supply price_dollars when choosing a new umbrella price." };
      }
      return {
        ok: true,
        message: `Resolving event #${crisis.eventId} with option ${choice}.`,
        run: ops.beginCrisisResolution(event, choice),
      };
    },
  },

  {
    def: ACTION_SERVICE_RIDE,
    queueGroup: "rides",
    modes: MANAGE,
    prepare(ops, args) {
      if (!ops.engine.serviceRide) return { ok:false, message:"Ride service unavailable." };
      const request = args as unknown as import("./live/service.ts").ServiceRequest;
      const access = ["repair_entrance","repair_exit","extend_queue"].includes(request.action);
      if ((request.action === "inspection") !== (request.minutes !== undefined) ||
          (request.action === "dispatch") !== (request.dispatch !== undefined) ||
          (request.action === "trains") !== (request.trains !== undefined || request.cars_per_train !== undefined) ||
          (!access && (request.station !== undefined || (request.action !== "refurbish" && request.max_cost_dollars !== undefined)))) {
        return { ok:false, message:"Supply only settings for this service. Inspection needs minutes, dispatch needs a profile, trains needs trains or cars_per_train." };
      }
      return engineAction(ops, "Checking ride #"+request.ride_id+".", () => ops.engine.serviceRide!(request));
    },
  },

  {
    def: ACTION_UPDATE_RIDE,
    queueGroup: "rides",
    modes: MANAGE,
    async prepare(ops, args) {
      const rideId = args.ride_id as number;
      if (args.price_dollars !== undefined) {
        const {snapshot, rides} = await ops.world();
        if (snapshot.attendance?.noMoney || (snapshot.rules && !snapshot.rules.ridePrices &&
            rides.find(r => r.id === rideId)?.classification === "ride"))
          return { ok: false, message: "This price is locked by the scenario." };
      }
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
    queueGroup: "staff",
    modes: [...MANAGE, ...COASTER],
    prepare(ops, args) {
      const action = args.action as StaffAction;
      const count = args.count as number | undefined;
      const staffId = args.staff_id as number | undefined;
      const zoneId = args.zone_id as number | undefined;
      const countError = staffCountError(action, count, zoneId);
      if (countError) return { ok: false, message: countError };
      const rideId = args.ride_id as number | undefined;
      if (action === "dispatch_mechanic") {
        if (rideId === undefined || zoneId !== undefined)
          return { ok: false, message: "Supply ride_id for dispatch_mechanic. Omit zone_id. Use staff_id to choose among mechanics." };
      } else if (rideId !== undefined) return { ok: false, message: "Only dispatch_mechanic takes ride_id." };
      if (action === "hire_cleanup" && staffId !== undefined) {
        return { ok: false, message: "Use clean_litter with staff_id to reuse a handyman." };
      }
      if (action.endsWith("_patrol")) {
        if (staffId === undefined) return {ok:false,message:"Patrol changes require staff_id."};
        const needsZone = action === "preview_patrol" || action === "assign_patrol" || action === "expand_patrol";
        if (needsZone !== (zoneId !== undefined)) return {ok:false,message:"Supply zone_id for preview_patrol, assign_patrol and expand_patrol."};
      }
      if (action === "fire" && staffId === undefined) {
        return { ok: false, message: "staff_id is required when firing staff." };
      }
      if (action === "fire" && zoneId !== undefined) {
        return { ok: false, message: "zone_id can only be used when hiring staff." };
      }
      const message = count && count > 1 ? `Hiring ${count} handymen, then assigning routes.` : `Executing staff action ${action}.`;
      return engineAction(ops, message, async () =>
        ops.engine.manageStaff({ action, count, staffId, zoneId, ...(rideId !== undefined ? { rideId } : {}), world: await ops.world() }),
      );
    },
  },

  {
    def: ACTION_MANAGE_LAND,
    modes: MANAGE,
    async prepare(ops, args) {
      if (!ops.engine.manageLand) return { ok: false, message: "Land survey unavailable." };
      const action = args.action as "survey" | "buy" | "cancel";
      const quote = args.quote as number | undefined;
      const cap = args.max_cost_dollars === undefined ? undefined : Math.floor(Number(args.max_cost_dollars) * 10);
      if (action === "buy" ? quote === undefined || cap === undefined : quote !== undefined || cap !== undefined)
        return { ok: false, message: "Supply quote and max_cost_dollars only when buying." };
      const zone = args.zone_id === undefined ? undefined :
        (await ops.world()).analysis.zones.find(z => z.id === args.zone_id);
      if (args.zone_id !== undefined && (!zone || action !== "survey"))
        return { ok: false, message: "Use a valid zone_id with survey only." };
      const near = zone && { x: zone.centerX, y: zone.centerY };
      return engineAction(ops, "Land " + action + ".", () => ops.engine.manageLand!({ action, quote, cap, near }));
    },
  },

  {
    def: ACTION_SET_GAME_SPEED,
    queueGroup: "clock",
    modes: MANAGE,
    prepare(ops, args) {
      if (args.multiplier === 0) return engineAction(ops, "Pausing game.", () => ops.setSpeed(0));
      const speed = speedLevel(args.multiplier as number);
      if (!speed) return { ok: false, message: "Choose 1×, 2×, 4× or 8×." };
      return engineAction(ops, "Changing game speed.", () => ops.setSpeed(speed));
    },
  },

  {
    def: ACTION_OPEN_PARK,
    queueGroup: "gate",
    modes: MANAGE,
    prepare(ops) {
      if (!ops.allowParkOpening()) return { ok: false, message: "Park opening is operator-only." };
      return engineAction(ops, "Opening park.", async () => {
        if (!ops.allowParkOpening()) return { ok: false, message: "Park opening disabled." };
        if ((await ops.refreshWorld()).snapshot.parkOpen) return { ok: true, message: "Park already open." };
        const outcome = await ops.engine.setParkOpen(true);
        if (!outcome.ok) return outcome;
        return (await ops.refreshWorld()).snapshot.parkOpen ? outcome :
          { ok: false, message: "Park still closed. Check the entrance." };
      });
    },
  },

  {
    def: ACTION_MANAGE_FINANCES,
    queueGroup: "finances",
    modes: MANAGE,
    async prepare(ops, args) {
      const adCampaign = args.ad_campaign as AdCampaign | undefined;
      const rideId = args.ride_id as number | undefined;
      const targeted = adCampaign === "ride_voucher" || adCampaign === "ride_ads" || adCampaign === "food_voucher";
      if (args.campaign_weeks !== undefined && !adCampaign)
        return { ok: false, message: `Specify ad_campaign with campaign_weeks, e.g. {"ad_campaign":"park_ads","campaign_weeks":${args.campaign_weeks}}.` };
      if (targeted && rideId === undefined) {
        return { ok: false, message: adCampaign === "food_voucher"
          ? "Supply ride_id of an open food or drink stall. Inspect rides for IDs."
          : `Supply ride_id for ${adCampaign}. Inspect rides for IDs.` };
      }
      if (rideId !== undefined && !targeted) {
        return { ok: false, message: 'ride_id can only be used with ride_voucher, ride_ads or food_voucher.' };
      }
      if (targeted && rideId !== undefined) {
        const world = await ops.world();
        if (!world.rides.some((r) => r.id === rideId)) {
          return { ok: false, message: `Unknown ride #${rideId} for ${adCampaign} campaign.` };
        }
      }
      const { rules, attendance } = (await ops.world()).snapshot;
      if (attendance?.noMoney && (adCampaign || args.loan_delta_dollars !== undefined || args.park_entry_fee_dollars !== undefined))
        return { ok: false, message: "No-money park. Only research settings apply." };
      if (rules && !rules.gatePrice && args.park_entry_fee_dollars !== undefined)
        return { ok: false, message: "Admission is free. Set ride prices instead." };
      if (adCampaign && attendance?.marketingForbidden)
        return { ok: false, message: "Marketing is forbidden here." };
      if (rules && adCampaign === "ride_voucher" && !rules.ridePrices)
        return { ok: false, message: "Rides are free. Use gate vouchers instead." };
      if (rules && !rules.gatePrice && (adCampaign === "free_entry" || adCampaign === "half_price"))
        return { ok: false, message: "Gate vouchers require paid admission." };
      const change = {
        loanDeltaTenths: dollarsToTenths(args.loan_delta_dollars),
        parkEntryFeeTenths: dollarsToTenths(args.park_entry_fee_dollars),
        researchFunding: args.research_funding as number | undefined,
        campaignWeeks: args.campaign_weeks as number | undefined,
        researchFocus: args.research_focus as ResearchFocus | undefined,
        adCampaign,
        rideId,
      };
      if (Object.values(change).every((v) => v === undefined)) {
        return {
          ok: false,
          message:
            "Provide at least one of loan_delta_dollars, park_entry_fee_dollars, research_focus, research_funding or ad_campaign.",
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
      const priority = (args.priority ?? "auto") as FurnishPriority;
      const mode = (args.mode ?? "add") as FurnishOptions["mode"];
      const style = (args.style ?? "auto") as FurnishOptions["style"];
      const density = (args.density ?? "medium") as FurnishOptions["density"];
      if (item === "repair_vandalism" && mode !== "add") return { ok: false, message: "Use repair_vandalism by itself." };
      if (mode === "restyle" && style === "auto") return { ok: false, message: "Choose a style to restyle furniture." };
      const budgetCapTenths = dollarsToTenths(args.budget_cap_dollars);
      if ((targetType === "ride" || targetType === "zone") && targetId === undefined) {
        return { ok: false, message: `target_id is required when target_type is "${targetType}".` };
      }
      const description = mode === "remove" ? `Removing ${item} from ${targetType}.`
        : mode === "restyle" ? `Restyling ${item} in ${targetType} (${style}).` : `Furnishing ${targetType} with ${item}.`;
      return engineAction(ops, description, async () =>
        ops.engine.furnishArea({ targetType, targetId, item, priority, mode, style, density, budgetCapTenths, world: await ops.world() }),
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
      const mode = (args.mode ?? "add") as DecorateMode;
      const colorTheme = args.color_theme as ColorTheme | undefined;
      if (mode === "recolor" && !colorTheme) return { ok: false, message: "Choose color_theme to recolor decorations." };
      if (mode === "remove" && colorTheme) return { ok: false, message: "Omit color_theme when removing decorations." };
      if (mode !== "add" && args.layout !== undefined) return { ok: false, message: "Layout applies to new decorations only." };
      if (mode !== "add" && args.placement !== undefined) return { ok: false, message: "Placement applies to new decorations only." };
      const objectId = args.object_id as string | undefined;
      const quantity = args.quantity as number | undefined;
      const creativity = args.creativity as CreativeOptions["creativity"];
      const mixed = COMPOSITIONS.some(k => k === args.layout);
      if (mode !== "add" && (objectId || quantity || creativity)) {
        return { ok: false, message: "Use creativity, object_id and quantity only when adding scenery." };
      }
      if (quantity && !objectId) return { ok: false, message: "Quantity needs object_id." };
      if (objectId && mixed) return { ok: false, message: "Omit the mixed layout for individual objects." };
      const signText = (args.sign_text as string | undefined)?.trim();
      if (args.sign_text !== undefined && (!signText || (!["signs", "banners"].includes(style) && !mixed && !objectId) ||
        !["add", "restyle"].includes(mode) || /[\x00-\x1f\x7f]/.test(signText))) {
        return { ok: false, message: "Use one line of sign_text when adding or restyling signs or banners." };
      }
      const placement = (args.placement ?? "auto") as DecoratePlacement;
      const layout = (args.layout ?? "auto") as DecorateLayout;
      const budgetCapTenths = dollarsToTenths(args.budget_cap_dollars);
      if ((targetType === "ride" || targetType === "zone") && targetId === undefined) {
        return { ok: false, message: `target_id is required when target_type is "${targetType}".` };
      }
      const verb = { add: "Decorating", restyle: "Restyling", recolor: "Recoloring", remove: "Removing decorations from" }[mode];
      return engineAction(ops, `${verb} ${targetType} (${style}, ${density}).`, async () =>
        ops.engine.decorateArea({ targetType, targetId, style, density, layout, placement, signText, mode, objectId, quantity, creativity, colorTheme, budgetCapTenths, world: await ops.world() }),
      );
    },
  },

  {
    def: ACTION_TERRAFORM_ZONE,
    modes: MANAGE,
    async prepare(ops, args) {
      const flags = (await ops.world()).snapshot.rules?.restrictions ?? [];
      if ((args.operation === "clear_trees" || args.operation === "clear_plants") ? flags.includes("forbidTreeRemoval") : flags.includes("forbidLandscapeChanges"))
        return { ok: false, message: "Local authority prohibits this terrain operation." };
      const zoneId = args.zone_id as number;
      const operation = args.operation as TerraformOperation;
      if (operation === "fill_water") {
        const zones = (await ops.world()).analysis.zones;
        if (zones.find(z => z.id === zoneId)?.drainableTiles === 0) {
          const wet = zones.filter(z => z.drainableTiles).map(z => "#" + z.id);
          return { ok: false, message: `No drainable water in zone #${zoneId}. ` +
            (wet.length ? "Zones with drainable water: " + wet.join(", ") : "No other drainable zones reported.") };
        }
      }
      const targeted = args.tile_x !== undefined || args.tile_y !== undefined;
      if (targeted && (operation !== "clear_trees" || typeof args.tile_x !== "number" || typeof args.tile_y !== "number"))
        return { ok: false, message: "Supply both tile_x and tile_y with clear_trees only." };
      const plantFocus = targeted ? { x: args.tile_x as number, y: args.tile_y as number } : undefined;
      const groundStyle = args.ground_style as GroundStyle | undefined;
      const budgetCapTenths = dollarsToTenths(args.budget_cap_dollars);
      return engineAction(ops, `Terraforming zone #${zoneId} (${operation}).`, async () =>
        ops.engine.terraformZone({ zoneId, operation, groundStyle, plantFocus, budgetCapTenths, world: await ops.world() }),
      );
    },
  },

  {
    def: ACTION_FOCUS_CAMERA,
    queueGroup: "camera",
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
    queueGroup: "guests",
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
