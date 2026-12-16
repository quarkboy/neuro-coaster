export const MOTOR_READY = "Motor ready. Queue empty. Choose your next action.";

/** Dispatch and litter pickup use different staff. Hiring, firing and
 * changing patrols reserve both roles, as can a full staff rebalance. */
export function writeGroup(group: string | undefined, action: unknown): string | undefined {
  if (group === "staff" && (action === "dispatch_mechanic" || action === "clean_litter")) {
    return "staff:" + action;
  }
  return group;
}

/** Acknowledgements stay ordered without waiting for game work. Writers,
 * operator overrides and timeouts share one lane. Reports and stop bypass it. */
export class ActionQueue {
  /** Serializes validation + `action/result`, so results go out in arrival order. */
  private ackChain: Promise<unknown> = Promise.resolve();
  /** Serializes everything that touches the game. */
  private execChain: Promise<unknown> = Promise.resolve();
  private accepting = 0;
  private readonly writers = new Set<{ group?: string }>();
  private readonly reports = new Set<Promise<void>>();
  private maintaining = false;
  private hadWork = false;
  private readonly onDrain?: () => void;

  constructor(onDrain?: () => void) {
    this.onDrain = onDrain;
  }

  private checkDrain(): void {
    if (!this.hadWork || this.busy || this.reporting) return;
    this.hadWork = false;
    this.onDrain?.();
  }

  get inMaintenance() { return this.maintaining; }
  get pending() { return this.writers.size; }
  get busy() { return this.maintaining || this.accepting > 0 || this.pending > 0; }

  /** Share the writer lane without reserving a player action or generating
   * a spurious decision on completion. Player writes can reserve behind it. */
  maintain(task: () => Promise<void>): Promise<void> | undefined {
    if (this.busy || this.reporting) return;
    this.maintaining = true;
    const run = this.execChain.then(task).finally(() => {
      this.maintaining = false;
      this.checkDrain();
    });
    this.execChain = run.then(noop, noop);
    return run;
  }

  requestDecision() {
    this.hadWork = true;
    this.checkDrain();
  }

  /** A missing group means exclusive. Only independent groups may wait behind one another. */
  canSchedule(group?: string): boolean {
    for (const writer of this.writers) {
      const other = writer.group;
      if (!group || !other || group === other) return false;
      if (group.startsWith(other + ":") || other.startsWith(group + ":")) return false;
    }
    return true;
  }

  get reporting() { return this.reports.size; }

  accept(acknowledge: () => Promise<{ done?: Promise<void> }>): Promise<void> {
    return this.inOrder(acknowledge).then(accepted => accepted.done);
  }

  /** Operator work joins the lane after earlier SDK calls have reserved their places. */
  operator<T>(task: () => Promise<T>): Promise<T> {
    return this.inOrder(() => ({ done: this.enqueue(task) })).then(accepted => accepted.done);
  }

  private inOrder<T>(acknowledge: () => T | Promise<T>): Promise<T> {
    this.accepting++;
    const acked = this.ackChain.then(acknowledge).finally(() => {
      this.accepting--;
      this.checkDrain();
    });
    this.ackChain = acked.then(noop, noop);
    return acked;
  }

  enqueue<T>(task: () => Promise<T>, group?: string, onFinish?: () => void): Promise<T> {
    this.hadWork = true;
    const writer = { group };
    this.writers.add(writer);
    const run = this.execChain.then(task).finally(() => {
      this.writers.delete(writer);
      onFinish?.();
      this.checkDrain();
    });
    this.execChain = run.then(noop, noop);
    return run;
  }

  immediate(execute: () => Promise<void>): Promise<void> {
    this.hadWork = true;
    const done = execute().finally(() => {
      this.reports.delete(done);
      this.checkDrain();
    });
    this.reports.add(done);
    return done;
  }

  /** Resolves once everything accepted so far has finished. */
  async idle(): Promise<void> {
    await this.ackChain;
    await Promise.all([this.execChain, ...this.reports]);
  }
}

function noop(): void {}
