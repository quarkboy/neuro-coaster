import { dragPatrol, patrolBrushes, patrolTarget } from "./patrol-strokes.ts";
import {
  PeepPickupType,
  StaffType,
  TILE_SIZE,
  tileToWorld,
  worldToTile,
  type EngineActionCall,
  type EngineActionResult,
  type MotorActionEntry,
  type StaffSummary,
} from "@neuro-coaster/protocol";
import { MOTOR_TIMING } from "./trajectories.ts";
import { finiteNumber as num, resultOf, UiFlowError, type FlowOutcome } from "./ui-operator.ts";

import { argEquals, finish, type ManagementContext } from "./management-controls.ts";

const STAFF_PAGE_OVERVIEW = 0;
const STAFF_PAGE_ORDERS = 1;
const GUEST_PAGE_OVERVIEW = 0;

/** Tab of the staff list for each kind of staff, which is also the game's own numbering. */
const STAFF_TAB: Record<StaffSummary["staffType"], number> = {
  handyman: StaffType.HANDYMAN,
  mechanic: StaffType.MECHANIC,
  security: StaffType.SECURITY,
  entertainer: StaffType.ENTERTAINER,
};

/** How long the patrol areas stay lit, at speed 1. */
const PATROL_SHOW_MS = 1600;

export function peopleFlows({ operator: op, link, note }: ManagementContext) {
  // --- Staff ---------------------------------------------------------------

  async function hireStaff(call: EngineActionCall, signal: AbortSignal): Promise<FlowOutcome> {
    const staffType = num(call.args.staffType);
    if (staffType === undefined || staffType < 0 || staffType > 3) return null;
    await op.openFromToolbar("staff", "staff_list", signal);
    await op.selectTab("staff_list", undefined, staffType, signal);
    const before = new Set((await link.getStaff()).map((s) => s.id));
    let entry: MotorActionEntry | null = null;
    try {
      entry = await op.clickForAction("staff_list", undefined, "hire", "staffhire", signal, (e) =>
        argEquals(e, "staffType", staffType),
      );
    } catch (err) {
      if (!(err instanceof UiFlowError)) throw err;
    }
    if (entry && !entry.ok) return resultOf(entry);

    // A lost action notification is not proof that the click failed. Replaying a
    // successful hire would leave a second employee on the payroll.
    const added = (await link.getStaff()).filter((s) => STAFF_TAB[s.staffType] === staffType && !before.has(s.id));
    if (!entry && !added.length) return null;
    const member =
      entry?.peep !== undefined ? added.find((s) => s.id === entry.peep) : added.length === 1 ? added[0] : undefined;
    if (!member) {
      note("Unable to identify the new employee. Skipping order changes.");
      return entry ? resultOf(entry) : { ok: false, error: 1, cost: 0, errorMessage: "Ambiguous staff hire." };
    }
    const { id, orders } = member;
    op.adopt("staff", id);
    const wanted = num(call.args.staffOrders);
    if (wanted !== undefined && orders !== wanted) {
      try {
        await op.need("new staff window", () => op.inspect("staff", id), signal);
        await tickOrders(id, orders, wanted, signal);
      } catch (err) {
        if (!(err instanceof UiFlowError)) throw err;
        signal.throwIfAborted();
        const res = await link.executeBatch([{ action: "staffsetorders", args: { id, staffOrders: wanted } }], true);
        note(res.results[0]?.ok ? `Set orders for #${id} directly.` : `Hired #${id}, but could not set orders.`);
      }
    }
    return { ok: true, error: 0, cost: entry?.cost ?? 0, data: { peep: id } };
  }

  /** Gets a member of staff's window open: from the staff list, as a player finds them. */
  async function openStaff(id: number, signal: AbortSignal): Promise<void> {
    op.adopt("staff", id);
    if (await op.inspect("staff", id)) return;
    const member = (await link.getStaff()).find((s) => s.id === id);
    if (!member) throw new UiFlowError(`staff #${id} is not in the park`);
    await op.openFromToolbar("staff", "staff_list", signal);
    await op.selectTab("staff_list", undefined, STAFF_TAB[member.staffType], signal);
    const list = await op.inspect("staff_list");
    if (list?.widgets?.quick_fire?.isPressed) {
      // A row click would fire them on the spot.
      await op.setChecked("staff_list", undefined, "quick_fire", false, signal);
    }
    await op.clickListRow({ kind: "staff_list", id }, signal);
    await op.need(`the window of staff #${id} opening`, () => op.inspect("staff", id), signal);
  }

  async function fireStaff(call: EngineActionCall, signal: AbortSignal): Promise<FlowOutcome> {
    const id = num(call.args.id);
    if (id === undefined) return null;
    await openStaff(id, signal);
    await op.selectTab("staff", id, STAFF_PAGE_OVERVIEW, signal);
    await op.click("staff", id, "fire", signal);
    await op.need("the fire prompt opening", () => op.inspect("staff_fire_prompt"), signal);
    await op.engine.wait(MOTOR_TIMING.readPauseMs / 2, signal);
    const entry = await op.clickForAction("staff_fire_prompt", undefined, "confirm", "stafffire", signal, (e) =>
      argEquals(e, "id", id),
    );
    if (!entry) return null;
    if (entry.ok) await op.engine.waitFor(async () => !(await op.inspect("staff", id)), 800, signal);
    return resultOf(entry);
  }

  async function setStaffOrders(call: EngineActionCall, signal: AbortSignal): Promise<FlowOutcome> {
    const id = num(call.args.id);
    const wanted = num(call.args.staffOrders);
    if (id === undefined || wanted === undefined) return null;
    const member = (await link.getStaff()).find((s) => s.id === id);
    if (!member) return null;
    await openStaff(id, signal);
    const entry = await tickOrders(id, member.orders, wanted, signal);
    return entry ? resultOf(entry) : null;
  }

  /** Ticks and clears order checkboxes until the member has `wanted`. Returns the last action, if any ran. */
  async function tickOrders(
    id: number,
    current: number,
    wanted: number,
    signal: AbortSignal,
  ): Promise<MotorActionEntry | null> {
    await op.selectTab("staff", id, STAFF_PAGE_ORDERS, signal);
    let orders = current;
    let last: MotorActionEntry | null = null;
    for (let bit = 0; bit < 4; bit++) {
      const mask = 1 << bit;
      if ((orders & mask) === (wanted & mask)) continue;
      const key = `checkbox_${bit + 1}`;
      if (!(await op.clickable("staff", id, key)))
        throw new UiFlowError(`order ${bit + 1} cannot be changed for staff #${id}`);
      const entry = await op.clickForAction("staff", id, key, "staffsetorders", signal, (e) => argEquals(e, "id", id));
      if (!entry || !entry.ok) throw new UiFlowError(`order ${bit + 1} did not change for staff #${id}`);
      orders = num(entry.args.staffOrders) ?? orders ^ mask;
      last = entry;
    }
    if (orders !== wanted) throw new UiFlowError(`staff #${id} ended up with orders ${orders}, not ${wanted}`);
    return last;
  }

  /** The first tile pressed determines set/unset. Re-read before any corrective strokes. */
  async function paintPatrol(batch: EngineActionCall[], signal?: AbortSignal, progress?: (detail: string) => void) {
    const id = num(batch[0]?.args.id);
    if (id === undefined) return null;
    const member = (await link.getStaff()).find((s) => s.id === id);
    if (!member?.patrol) return null;
    const initial = member.patrol;
    const target = patrolTarget(initial, batch);
    let started = false;
    try {
      return await op.engine.run(async (s) => {
        await op.prepare(s);
        await openStaff(id, s);
        await op.selectTab("staff", id, STAFF_PAGE_OVERVIEW, s);
        if (!(await op.clickable("staff", id, "patrol"))) return null;
        if (!(await op.chooseFromDropdown("staff", id, "patrol", { index: 0 }, s))) return null;
        try {
          await op.need("patrol tool", async () => (await op.engine.uiState())?.patrolStaffId === id, s);
          started = true;
          // An older plugin can reject the new window kind before the
          // game even inspects it. It still supports single-tile drags.
          const canResize = await op.clickable("patrol_area", undefined, "size_increase").catch((error) => {
            if (String(error).includes("Unknown window kind 'patrol_area'")) return false;
            throw error;
          });
          const maxSize = canResize ? 16 : 1;
          let strokes = patrolBrushes(initial, target, maxSize);
          let activeSize = (await op.engine.uiState())?.land?.size ?? 1;
          for (let pass = 0; strokes.length && pass < 3; pass++) {
            for (const [index, { size, stroke }] of strokes.entries()) {
              const checkpoint = () =>
                progress?.(`Painting #${id}, stroke ${index + 1}/${strokes.length}, pass ${pass + 1}.`);
              checkpoint();
              if (activeSize !== size) {
                await op.engine.setPlacement(null);
                if (!(await op.setToolSize("patrol_area", size, s)))
                  throw new UiFlowError("Cannot resize patrol brush");
                activeSize = size;
              }
              await dragPatrol(op.engine, id, stroke, s, size, checkpoint);
            }
            const actual = (await link.getStaff()).find((worker) => worker.id === id)?.patrol;
            if (!actual) throw new UiFlowError("Staff disappeared during painting");
            strokes = patrolBrushes(actual, target, 1);
          }
          if (strokes.length) throw new UiFlowError("Patrol tiles did not match after painting");
          return finish(batch.map(() => ({ ok: true, error: 0, cost: 0 })));
        } finally {
          await op.engine.setPlacement(null);
          if ((await op.engine.uiState())?.tool) {
            await op.chooseFromDropdown("staff", id, "patrol", { index: 0 }, s).catch(() => false);
          }
        }
      }, signal);
    } catch (err) {
      if (!(err instanceof UiFlowError)) throw err;
      if (started) throw err;
      note("Patrol tool unavailable. " + err.message);
      return null;
    }
  }

  /** Lights up the patrol areas for a moment, so a reassignment can be seen. Never fails the batch. */
  async function showPatrolAreas(signal?: AbortSignal): Promise<void> {
    try {
      await op.engine.run(async (s) => {
        await op.prepare(s);
        await op.openFromToolbar("staff", "staff_list", s);
        await op.selectTab("staff_list", undefined, STAFF_TAB.handyman, s);
        if (!(await op.clickable("staff_list", undefined, "show_patrol_area"))) return;
        await op.click("staff_list", undefined, "show_patrol_area", s);
        try {
          await op.engine.wait(PATROL_SHOW_MS, s);
        } finally {
          // Its tool would otherwise swallow the next click in the park.
          if ((await op.engine.uiState().catch(() => null))?.tool?.key === "show_patrol_area") {
            await op.choreographer.clickWidget("staff_list", undefined, "show_patrol_area", {}).catch(() => false);
          }
        }
      }, signal);
    } catch (err) {
      if (!(err instanceof UiFlowError)) throw err;
    }
  }

  // --- Guests --------------------------------------------------------------

  async function openGuest(id: number, signal: AbortSignal): Promise<void> {
    op.adopt("guest", id);
    if (await op.inspect("guest", id)) return;
    const guest = (await link.getGuestsSummary()).sampleGuests.find((g) => g.id === id);
    let opened = false;
    if (guest && !(await op.engine.uiState())?.tool) {
      // Guests walk, so look again right before the click.
      const spot = await op.findInWorld(guest, (p) => p.entity === id, signal, { entities: true, reach: 12 });
      if (spot) {
        await op.clickAt(spot, signal);
        opened = (await op.engine.waitFor(() => op.inspect("guest", id), 1000, signal)) !== null;
      }
    }
    if (!opened && !(await op.engine.openWindow({ kind: "guest", id }))) {
      throw new UiFlowError(`the window of guest #${id} did not open`);
    }
  }

  async function renameGuest(call: EngineActionCall, signal: AbortSignal): Promise<FlowOutcome> {
    const id = num(call.args.peep);
    const name = call.args.name;
    if (id === undefined || typeof name !== "string") return null;

    await openGuest(id, signal);
    await op.selectTab("guest", id, GUEST_PAGE_OVERVIEW, signal);
    const mark = await op.engine.actionMark();
    await op.click("guest", id, "rename", signal);
    await op.typeAndConfirm(name, signal);
    const entry = await op.awaitAction(mark, "guestsetname", signal, (e) => argEquals(e, "peep", id));
    return entry && (!entry.ok || entry.args.name === name) ? resultOf(entry) : null;
  }

  async function runPairFlow(
    pickupCall: EngineActionCall,
    placeCall: EngineActionCall,
    signal?: AbortSignal,
  ): Promise<EngineActionResult[] | null> {
    try {
      return await op.engine.run(async (s) => {
        await op.prepare(s);
        const result = await movePeepPair(pickupCall, placeCall, s);
        if (!result) note(`Pickup for #${pickupCall.args.id} was unconfirmed. Using direct pickup and placement.`);
        return result;
      }, signal);
    } catch (err) {
      if (!(err instanceof UiFlowError)) throw err;
      note(`peeppickup: not done through the game's windows (${err.message}); done directly.`);
      return null;
    }
  }

  async function movePeepPair(
    pickupCall: EngineActionCall,
    placeCall: EngineActionCall,
    signal: AbortSignal,
  ): Promise<EngineActionResult[] | null> {
    const id = num(pickupCall.args.id);
    const destX = num(placeCall.args.x);
    const destY = num(placeCall.args.y);
    const destZ = num(placeCall.args.z);
    if (id === undefined || destX === undefined || destY === undefined || destZ === undefined) return null;

    const staff = (await link.getStaff()).some((s) => s.id === id);
    const kind = staff ? "staff" : "guest";
    if (staff) await openStaff(id, signal);
    else await openGuest(id, signal);
    await op.selectTab(kind, id, staff ? STAFF_PAGE_OVERVIEW : GUEST_PAGE_OVERVIEW, signal);
    // The native patch keeps Pickup disabled during the fall and landing after hire/drop.
    // A tool for this exact employee is also evidence of success if the receipt went missing.
    const holding = async () => {
      const tool = (await op.engine.uiState())?.tool;
      return tool?.window === kind && tool.windowNumber === id && tool.key === "pickup";
    };
    let pickupResult: EngineActionResult = { ok: true, error: 0, cost: 0 };
    if (!staff || !(await holding())) {
      if (staff) {
        await op.need("staff pickup becoming available", () => op.clickable(kind, id, "pickup"), signal);
      } else if (!(await op.clickable(kind, id, "pickup"))) return null;

      const entry = await op.clickForAction(
        kind,
        id,
        "pickup",
        "peeppickup",
        signal,
        (e) => argEquals(e, "id", id) && argEquals(e, "type", PeepPickupType.PICKUP),
      );
      if (entry) pickupResult = resultOf(entry);
      else if (!staff || !(await holding())) return null;
    }
    if (!pickupResult.ok) {
      return [pickupResult, { ok: false, error: 1, cost: 0, errorMessage: "Person could not be picked up." }];
    }

    // A missed drop must never repeat pickup or leave the person in hand.
    const placeDirectly = async (): Promise<EngineActionResult[]> => {
      note(`Already holding #${id}. Using direct placement only.`);
      const fallback = await link.executeBatch([placeCall], true);
      const placeResult = fallback.results[0] ?? { ok: false, error: 1, cost: 0 };
      return [pickupResult, placeResult];
    };

    try {
      await op.need(
        "pickup tool arming",
        async () => {
          const tool = (await op.engine.uiState())?.tool;
          return tool?.window === kind && tool.key === "pickup" && (!staff || tool.windowNumber === id) ? tool : null;
        },
        signal,
      );
      // Staff jobs pass tile origins. Guest zone targets already use tile centres.
      const centre = (v: number) => tileToWorld(worldToTile(v)) + TILE_SIZE / 2;
      const targetPoint = { x: centre(destX), y: centre(destY), z: destZ };
      const spot = await op.findInWorld(
        targetPoint,
        (p) => p.type === "footpath" || p.type === "water" || p.type === "terrain",
        signal,
        { reach: 16, strict: true },
      );
      if (!spot) {
        return await placeDirectly();
      }
      // OpenRCT2 `Guest.cpp` checks coordinates 16px below the pointer when placing a held guest.
      const clickPoint = { x: spot.x, y: Math.max(1, spot.y - 16) };
      const mark = await op.engine.actionMark();
      await op.clickAt(clickPoint, signal);
      const placeEntry = await op.awaitAction(
        mark,
        "peeppickup",
        signal,
        (e) => argEquals(e, "id", id) && argEquals(e, "type", PeepPickupType.PLACE),
      );
      if (!placeEntry) {
        return await placeDirectly();
      }
      return [pickupResult, resultOf(placeEntry)];
    } catch (err) {
      if (err instanceof UiFlowError) {
        return await placeDirectly();
      }
      await placeDirectly().catch(() => {});
      throw err;
    }
  }

  return { hireStaff, fireStaff, setStaffOrders, paintPatrol, showPatrolAreas, renameGuest, runPairFlow };
}
