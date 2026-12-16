import type { NeuroActionDef } from "./types.ts";

// SDK v1 does not expose the peer's tokenizer, transcript or prompt cache.
// Use one reproducible approximation for both live counters and offline comparisons.
export function estimateTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text, "utf8") / 4);
}

export function catalogCost(actions: NeuroActionDef[]) {
  const schemas = estimateTokens(actions.map(a => JSON.stringify(a.schema) ?? "").join(""));
  const descriptions = estimateTokens(actions.map(a => a.description).join(""));
  const total = actions.length ? estimateTokens(JSON.stringify(actions)) : 0;
  return { actions: actions.length, schemas, descriptions, other: total - schemas - descriptions, total };
}

/** Session totals count payloads sent, including re-registration, never every inference. */
export class TokenUsage {
  private active = catalogCost([]);
  private readonly sent = { contexts: 0, results: 0, forces: 0, registrations: 0, schemas: 0, descriptions: 0, other: 0 };
  private readonly listeners = new Set<() => void>();

  get historyTokens(): number {
    return this.sent.contexts + this.sent.results + this.sent.forces;
  }

  setCatalog(actions: NeuroActionDef[]): void {
    this.active = catalogCost(actions);
  }

  snapshot() {
    const total = this.historyTokens + this.sent.schemas + this.sent.descriptions + this.sent.other;
    return { catalog: { ...this.active }, sent: { ...this.sent, total } };
  }

  onHistory(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  record(command: string, data?: Record<string, unknown>): void {
    if (!data) return;
    if (command === "actions/register") {
      const cost = catalogCost(data.actions as NeuroActionDef[]);
      this.sent.registrations++;
      this.sent.schemas += cost.schemas;
      this.sent.descriptions += cost.descriptions;
      this.sent.other += cost.other;
      return;
    }
    if (command === "context" || command === "action/result") {
      this.sent[command === "context" ? "contexts" : "results"] += estimateTokens(String(data.message));
    } else if (command === "actions/force") {
      this.sent.forces += estimateTokens(String(data.state)) + estimateTokens(String(data.query));
    } else return;
    for (const listener of this.listeners) listener();
  }
}
