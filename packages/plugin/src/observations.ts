import type { RetentionSummary } from "@neuro-coaster/protocol";

// Match GuestWindow::onDrawStats. Thresholds are our interpretation of the bars.
function bar(value: number, max: number, min = 0) {
  return Math.max(min, Math.min(100, Math.floor(value * 100 / max)));
}

export function guestNeeds(g: { hunger: number; thirst: number; toilet: number; energy: number; nausea: number }) {
  return {
    hungry: 100 - bar(g.hunger - 32, 158) >= 70,
    thirsty: 100 - bar(g.thirst - 32, 158) >= 70,
    toilet: bar(g.toilet - 64, 178) >= 60,
    tired: bar(g.energy - 32, 96, 3) <= 25,
    nauseous: bar(g.nausea - 32, 223) >= 55,
  };
}

export function navigationComplaint(t: { type: string }): boolean {
  return t.type === "lost" || t.type === "cant_find" || t.type === "cant_find_exit";
}

type Seen = { generation: number; first: number; observationId: number };

export class LitterObservations {
  private previous = new Map<number, Seen>();
  private serial = 0;
  private lastTick = 0;

  observe<T extends { id: number | null; creationTick: number }>(items: T[], tick: number) {
    const next = new Map<number, Seen>();
    const result = items.map(item => {
      const id = item.id;
      if (id == null) return {};
      const prior = this.previous.get(id);
      // Creation tick only distinguishes recycled entity slots. Never derive age from it.
      const seen = prior && tick >= this.lastTick && prior.generation === item.creationTick
        ? prior : { generation: item.creationTick, first: tick, observationId: ++this.serial };
      next.set(id, seen);
      return { observationId: seen.observationId, observedTicks: tick - seen.first };
    });
    this.previous = next;
    this.lastTick = tick;
    return result;
  }
}

type Feedback = RetentionSummary["rideFeedback"][number];

export class GuestFeedback {
  private rides = new Map<number, Feedback>();
  private targets = new Map<number, number>();
  private navigation = { lost: 0, exit: 0, destination: 0, unhappy: 0, hungry: 0, thirsty: 0, wantHome: 0,
    unhappyHungry: 0, unhappyHome: 0 };
  private products = new Map<string, number>();
  private counts = { unhappy: 0, happy: 0, noCash: 0, lowCash: 0, wantHome: 0, longWait: 0,
    cannotAfford: 0, priceObjections: 0 };

  add(happiness: number, cash: number, thoughts: { type: string; item: number }[], needs: { hungry: boolean; thirsty: boolean }) {
    const c = this.counts;
    const mood = bar(happiness, 255, 3);
    if (mood <= 25) c.unhappy++;
    if (mood >= 75) c.happy++;
    if (cash <= 0) c.noCash++;
    else if (cash < 50) c.lowCash++;
    const seen = new Set<string>();
    let expensive = false, broke = false, home = false, waiting = false;
    for (const { type, item } of thoughts) {
      if (type === "go_home") home = true;
      if (type === "cant_afford_item" || type === "cant_afford_ride") broke = true;
      if (type.endsWith("_much")) {
        expensive = true;
        if (!seen.has(type)) this.products.set(type, (this.products.get(type) ?? 0) + 1);
        seen.add(type);
        continue;
      }
      const field = type === "bad_value" || type === "not_paying" ? "expensive" :
        type === "good_value" ? "goodValue" : type === "cant_afford_ride" ? "unaffordable" :
        type === "queuing_ages" ? "waits" : undefined;
      if (!field) continue;
      if (field === "expensive") expensive = true;
      if (field === "waits") waiting = true;
      const key = field + "/" + item;
      if (seen.has(key)) continue;
      seen.add(key);
      const row = this.rides.get(item) ?? { id: item, expensive: 0, unaffordable: 0, goodValue: 0, waits: 0 };
      row[field]++;
      this.rides.set(item, row);
    }
    const n = this.navigation;
    const lost = thoughts.some(t => t.type === "lost");
    const exit = thoughts.some(t => t.type === "cant_find_exit");
    const targets = new Set(thoughts.filter(t => t.type === "cant_find").map(t => t.item));
    if (lost) n.lost++;
    if (exit) n.exit++;
    if (targets.size) n.destination++;
    for (const id of targets) this.targets.set(id,(this.targets.get(id) ?? 0)+1);
    if (lost || exit || targets.size) {
      if (mood <= 25) n.unhappy++;
      if (needs.hungry) n.hungry++;
      if (needs.thirsty) n.thirsty++;
      if (home) n.wantHome++;
    }
    if (mood <= 25 && needs.hungry) n.unhappyHungry++;
    if (mood <= 25 && home) n.unhappyHome++;
    if (expensive) c.priceObjections++;
    if (broke) c.cannotAfford++;
    if (home) c.wantHome++;
    if (waiting) c.longWait++;
  }

  result(): RetentionSummary {
    return { ...this.counts, navigation: { ...this.navigation,
      targets: [...this.targets].sort((a,b) => b[1]-a[1]).map(([id,count]) => ({id,count})) },
      rideFeedback: [...this.rides.values()],
      products: [...this.products].sort((a,b) => b[1]-a[1]).slice(0,3)
        .map(([type, count]) => ({ product: type.slice(0,-5), count })) };
  }
}
