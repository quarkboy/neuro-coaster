import { foodVouchers } from "../world/food-vouchers.ts";
import { AdCampaignType, TILE_SIZE, type EngineActionCall, type MotorActionEntry, type RideSummary } from "@neuro-coaster/protocol";
import { MOTOR_TIMING } from "./trajectories.ts";
import { UiFlowError } from "./ui-gestures.ts";
import { num, resultOf, type FlowOutcome } from "./ui-operator.ts";

import { argEquals, spinTo, type ManagementContext } from "./management-controls.ts";

const FINANCES_PAGE_SUMMARY = 0;
const FINANCES_PAGE_MARKETING = 4;
const RESEARCH_PAGE_FUNDING = 1;
const PARK_PAGE_ENTRANCE = 0;
const PARK_PAGE_PRICE = 3;
/** Research priority checkboxes, by bit. */
const PRIORITY_KEYS = [
  "priority_transport",
  "priority_gentle",
  "priority_roller_coasters",
  "priority_thrill",
  "priority_water",
  "priority_shops",
  "priority_scenery",
] as const;

/** What the game's New Campaign window starts at. */
const CAMPAIGN_DEFAULT_WEEKS = 2;

export function parkFlows({ operator: op, link }: ManagementContext) {
  async function setLoan(call: EngineActionCall, signal: AbortSignal): Promise<FlowOutcome> {
    const target = num(call.args.value);
    if (target === undefined) return null;
    const current = (await link.getSnapshot()).bankLoan;
    await op.openFromToolbar("finances", "finances", signal);
    await op.selectTab("finances", undefined, FINANCES_PAGE_SUMMARY, signal);
    return spinTo(
      op,
      {
        kind: "finances",
        number: undefined,
        value: "loan",
        up: "loan_increase",
        down: "loan_decrease",
        action: "parksetloan",
        arg: "value",
        current,
        target,
        step: 10_000,
        typable: false,
      },
      signal,
    );
  }

  async function buyParcel(call: EngineActionCall, signal: AbortSignal): Promise<FlowOutcome> {
    const { x1, y1, x2, y2, setting } = call.args;
    if (
      typeof x1 !== "number" ||
      typeof y1 !== "number" ||
      typeof x2 !== "number" ||
      typeof y2 !== "number" ||
      call.landZ === undefined ||
      x2 - x1 !== y2 - y1 ||
      (setting !== 0 && setting !== 1)
    )
      return null;
    const key = setting === 0 ? "land" : "rights";
    await op.openFromToolbar("park", "park", signal);
    await op.selectTab("park", undefined, PARK_PAGE_ENTRANCE, signal);
    op.adopt("land_rights");
    await op.click("park", undefined, "buy_land_rights", signal);
    await op.need("land rights window", () => op.inspect("land_rights"), signal);
    if ((await op.engine.uiState())?.tool?.key !== key) await op.click("land_rights", undefined, key, signal);
    if (!(await op.setToolSize("land_rights", 1 + (x2 - x1) / TILE_SIZE, signal))) return null;
    const spot = await op.sight.aim({ x: (x1 + x2) / 2 + 16, y: (y1 + y2) / 2 + 16, z: call.landZ }, signal);
    await op.engine.moveCursor(spot, { cursor: "arrow", targetWidth: 16 }, signal);
    await op.engine.wait(MOTOR_TIMING.hoverMaxMs, signal);
    const mark = await op.engine.actionMark();
    // Terrain projection can miss on a slope. Never click a different parcel.
    const state = await op.engine.uiState();
    const box = state?.land;
    if (
      state?.tool?.window !== "land_rights" ||
      state.tool.key !== key ||
      box?.x1 !== x1 ||
      box.y1 !== y1 ||
      box.x2 !== x2 ||
      box.y2 !== y2
    )
      return null;
    await op.engine.cursorAction("click", { holdMs: MOTOR_TIMING.pressMs }, signal);
    await op.engine.wait(MOTOR_TIMING.pressMs + MOTOR_TIMING.releaseMs, signal);
    const entry = await op.awaitAction(mark, "landbuyrights", signal);
    return entry ? resultOf(entry) : null;
  }

  async function setEntranceFee(call: EngineActionCall, signal: AbortSignal): Promise<FlowOutcome> {
    const target = num(call.args.value);
    if (target === undefined) return null;
    const current = (await link.getSnapshot()).entranceFee;
    await op.openFromToolbar("park", "park", signal);
    await op.selectTab("park", undefined, PARK_PAGE_PRICE, signal);
    return spinTo(
      op,
      {
        kind: "park",
        number: undefined,
        value: "price",
        up: "price_increase",
        down: "price_decrease",
        action: "parksetentrancefee",
        arg: "value",
        current,
        target,
        step: 10,
        typable: true,
      },
      signal,
    );
  }

  async function setResearch(call: EngineActionCall, signal: AbortSignal): Promise<FlowOutcome> {
    const priorities = num(call.args.priorities);
    const funding = num(call.args.fundingAmount);
    if (priorities === undefined || funding === undefined) return null;
    await op.openFromToolbar("research", "research", signal);
    await op.selectTab("research", undefined, RESEARCH_PAGE_FUNDING, signal);

    let last: MotorActionEntry | null = null;
    const ran = async (mark: number): Promise<MotorActionEntry> => {
      const entry = await op.awaitAction(mark, "parksetresearchfunding", signal);
      if (!entry || !entry.ok) throw new UiFlowError("the research settings did not change");
      return entry;
    };

    if ((await link.getResearch()).funding !== funding) {
      if (!(await op.clickable("research", undefined, "research_funding_dropdown"))) return null;
      const mark = await op.engine.actionMark();
      if (
        !(await op.chooseFromDropdown("research", undefined, "research_funding_dropdown", { index: funding }, signal))
      ) {
        throw new UiFlowError("the funding level is not offered");
      }
      last = await ran(mark);
      // At zero funding the game disables priority checkboxes. The funding
      // action already carries the preserved priorities, so trust its receipt.
      if (argEquals(last, "priorities", priorities) && argEquals(last, "fundingAmount", funding)) return resultOf(last);
    }
    for (let bit = 0; bit < PRIORITY_KEYS.length; bit++) {
      const key = PRIORITY_KEYS[bit];
      const wanted = (priorities & (1 << bit)) !== 0;
      const box = await op.widget("research", undefined, key);
      if (!box || (box.isPressed === true) === wanted) continue;
      if (box.isDisabled) throw new UiFlowError(`"${key}" cannot be changed`);
      const mark = await op.engine.actionMark();
      await op.click("research", undefined, key, signal);
      last = await ran(mark);
    }
    if (!last) return null;
    return argEquals(last, "priorities", priorities) && argEquals(last, "fundingAmount", funding)
      ? resultOf(last)
      : null;
  }

  async function startCampaign(call: EngineActionCall, signal: AbortSignal): Promise<FlowOutcome> {
    const type = num(call.args.type);
    const item = num(call.args.item);
    const weeks = num(call.args.duration);
    if (type === undefined || type < 0 || type > 5 || weeks === undefined) return null;
    const food = type === AdCampaignType.food_voucher;
    const unavailable = { ok: false, error: 1, cost: 0, errorMessage: "Food voucher item unavailable. Check open stalls." };
    const needsRide = type === AdCampaignType.ride_voucher || type === AdCampaignType.ride_ads;
    let ride: RideSummary | undefined;
    if (needsRide) {
      if (item === undefined) return null;
      ride = (await link.getRides()).find((r) => r.id === item);
      if (!ride) return null;
    }

    await op.openFromToolbar("finances", "finances", signal);
    await op.selectTab("finances", undefined, FINANCES_PAGE_MARKETING, signal);
    const button = `campaign_${type + 1}`;
    // A campaign that is already running has no button; the direct action says so properly.
    if (!(await op.clickable("finances", undefined, button))) return null;
    await op.click("finances", undefined, button, signal);
    await op.need("the campaign window opening", () => op.inspect("new_campaign"), signal);
    op.adopt("new_campaign");

    if (food) {
      if (!link.getObjects || item === undefined) return unavailable;
      const { menu } = foodVouchers(await link.getRides(), (await link.getObjects("ride")).objects);
      const index = menu.indexOf(item);
      if (index < 0 || !(await op.chooseFromDropdown("new_campaign", undefined, "ride_dropdown", { index }, signal)))
        return unavailable;
    } else if (ride) {
      if (!(await op.clickable("new_campaign", undefined, "ride_dropdown"))) return null;
      if (!(await op.chooseFromDropdown("new_campaign", undefined, "ride_dropdown", { text: ride.name }, signal))) {
        throw new UiFlowError(`ride "${ride.name}" is not offered in the campaign list`);
      }
    }

    const extra = weeks - CAMPAIGN_DEFAULT_WEEKS;
    if (extra > 0) {
      if (!(await op.choreographer.hoverWidget("new_campaign", undefined, "weeks_increase", signal))) return null;
      for (let i = 0; i < extra; i++) {
        await op.engine.cursorAction("click", { holdMs: MOTOR_TIMING.quickPressMs }, signal);
        await op.engine.wait(MOTOR_TIMING.quickPressMs * 2, signal);
      }
    }
    await op.engine.wait(MOTOR_TIMING.readPauseMs / 2, signal);
    const entry = await op.clickForAction("new_campaign", undefined, "start", "parkmarketing", signal, (e) =>
      argEquals(e, "type", type),
    );
    if (food && (!entry || (entry.ok && (!argEquals(entry, "item", item) || !argEquals(entry, "duration", weeks)))))
      return { ...unavailable, errorMessage: "Food voucher campaign unconfirmed. Check finances before retrying." };
    if (!entry) return null;
    return !entry.ok || (argEquals(entry, "duration", weeks) && (!ride || argEquals(entry, "item", item)))
      ? resultOf(entry)
      : null;
  }

  return { setLoan, buyParcel, setEntranceFee, setResearch, startCampaign };
}
