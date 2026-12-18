import { PERSISTENT_LITTER_TICKS, StaffOrders, worldToTile } from "@neuro-coaster/protocol";
import { inZone } from "../world/sectors.ts";
import type { DirectorWorldView } from "../world/world-view.ts";
import type { DirectorEngine } from "./engine.ts";
import { WorkYielded } from "./live/work.ts";
import type { ActionQueue } from "./action-queue.ts";

/** Give the actor first refusal after every decision. No separate motor,
 * stored paint commands or stale snapshots survive a yield. */
export class Maintenance {
  private timer?: NodeJS.Timeout;
  private dirty = false;
  private danger: "rating" | "litter" | undefined;
  private interrupted = false;
  private stopped = false;
  private lastDrop = -Infinity;
  private park?: string;
  private tick = -1;

  private readonly engine: DirectorEngine;
  private readonly queue: ActionQueue;
  private readonly current: () => DirectorWorldView | null;
  private readonly blocked: () => boolean;
  private readonly note: (message: string) => void;

  constructor(
    engine: DirectorEngine,
    queue: ActionQueue,
    current: () => DirectorWorldView | null,
    blocked: () => boolean,
    note: (message: string) => void,
  ) {
    this.engine = engine;
    this.queue = queue;
    this.current = current;
    this.blocked = blocked;
    this.note = note;
  }

  start() {
    this.stopped = false;
    const work = this.engine.work;
    if (work && this.engine.maintainPatrols) work.deferPatrols = () => { this.dirty = true; };
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.interrupted = this.dirty = false;
    if (this.engine.work) this.engine.work.deferPatrols = () => {};
  }

  decisionNote() {
    if (!this.interrupted) return "";
    this.interrupted = false;
    if (!this.danger) return "";
    return this.danger === "rating" ? " Maintenance interrupted for low park rating." :
      " Maintenance interrupted for persistent litter.";
  }

  /** A countdown must be able to wake an actor with auto-act disabled.
   * Repeated alerts during the same incident must not cancel its response. */
  observe(world: DirectorWorldView, danger: "rating" | "litter" | undefined) {
    const { parkName, date } = world.snapshot;
    if (this.park !== parkName || date.ticksElapsed < this.tick) {
      this.lastDrop = -Infinity;
      this.danger = undefined;
      this.interrupted = false;
    }
    this.park = parkName;
    this.tick = date.ticksElapsed;
    if (danger && (!this.danger || (danger === "rating" && this.danger === "litter"))) {
      if (this.queue.inMaintenance) {
        this.interrupted = true;
        this.queue.requestDecision();
      } else if (this.engine.work?.stopForAlert()) {
        this.interrupted = true;
      }
    }
    this.danger = danger;
    this.schedule();
  }

  private relief(world: DirectorWorldView) {
    if (!this.engine.assistHotspot || world.snapshot.date.ticksElapsed - this.lastDrop < PERSISTENT_LITTER_TICKS) return;
    const hot = world.sanitation?.hotspots.find(h => (h.old ?? 0) >= 6 &&
      (h.recurring || (h.previous !== undefined && h.count >= h.previous)));
    const zone = hot && world.analysis.zones.find(z => z.id === hot.id);
    if (!zone) return;
    // Do not take the only local help away from another dirty sector.
    const busy = world.analysis.zones.filter(z => world.sanitation?.hotspots.some(h =>
      h.id === z.id && (h.old ?? 0) >= 6));
    const worker = world.staff.find(s => s.staffType === "handyman" && s.patrolMode === "roam" &&
      !s.patrol?.length && (s.orders & StaffOrders.HANDYMAN_SWEEPING) && s.x >= 0 &&
      !busy.some(z => inZone({ x: worldToTile(s.x), y: worldToTile(s.y) }, z)));
    if (worker) return { worker, zone };
  }

  afterDecision() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.schedule();
  }

  private schedule() {
    const world = this.current();
    if (!this.engine.work || this.stopped || this.timer || !world || this.blocked() ||
        world.snapshot.paused || world.snapshot.scenario.status !== "inProgress" ||
        (!(this.dirty && !this.danger) && !this.relief(world))) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.stopped || this.blocked()) return;
      void this.queue.maintain(() => this.run())?.catch(err => this.note("Maintenance failed: " + String(err)))
        .finally(() => this.schedule());
    }, 1500);
    this.timer.unref();
  }

  private async run() {
    const world = this.current();
    const work = this.engine.work;
    if (!world || !work || this.stopped || this.queue.pending || world.snapshot.paused ||
        world.snapshot.scenario.status !== "inProgress") return;
    const help = this.relief(world);
    if (help && this.engine.assistHotspot) {
      this.lastDrop = world.snapshot.date.ticksElapsed;
      const result = await this.engine.assistHotspot(help.worker.id, help.zone);
      if (result) this.note(result);
      return;
    }
    if (!this.dirty || this.danger || !this.engine.maintainPatrols) return;
    this.dirty = false;
    const deadline = Date.now() + 12000;
    work.yieldRequested = () => {
      const snapshot = this.current()?.snapshot;
      return this.stopped || !!this.danger || this.queue.pending > 0 || Date.now() >= deadline ||
        snapshot?.scenario.status !== "inProgress" || snapshot.paused;
    };
    try {
      const warning = await this.engine.maintainPatrols();
      if (warning) this.note(warning);
    } catch (err) {
      if (!(err instanceof WorkYielded)) throw err;
      this.dirty = true;
    } finally {
      work.yieldRequested = undefined;
    }
  }
}
