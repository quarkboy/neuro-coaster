/** Acknowledgements stay ordered without waiting for game work. Writers,
 * operator overrides and timeouts share one lane. Reports and stop bypass it. */
export class ActionQueue {
  /** Serializes validation + `action/result`, so results go out in arrival order. */
  private ackChain: Promise<unknown> = Promise.resolve();
  /** Serializes everything that touches the game. */
  private execChain: Promise<unknown> = Promise.resolve();
  private pendingActions = 0;
  private readonly reports = new Set<Promise<void>>();

  get pending() { return this.pendingActions; }
  get reporting() { return this.reports.size; }

  accept(acknowledge: () => Promise<{ done?: Promise<void> }>): Promise<void> {
    const acked = this.ackChain.then(acknowledge);
    this.ackChain = acked.then(noop, noop);
    return acked.then((accepted) => accepted.done);
  }

  enqueue<T>(task: () => Promise<T>): Promise<T> {
    this.pendingActions++;
    const run = this.execChain.then(task).finally(() => {
      this.pendingActions--;
    });
    this.execChain = run.then(noop, noop);
    return run;
  }

  immediate(execute: () => Promise<void>): Promise<void> {
    const done = execute().finally(() => this.reports.delete(done));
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
