export const MOTOR_READY = "Motor ready. Queue empty. Choose your next action.";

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

  get pending() { return this.writers.size; }
  get busy() { return this.accepting > 0 || this.pending > 0; }

  /** A missing group means exclusive. Only independent groups may wait behind one another. */
  canSchedule(group?: string): boolean {
    for (const writer of this.writers) {
      if (!group || !writer.group || writer.group === group) return false;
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
