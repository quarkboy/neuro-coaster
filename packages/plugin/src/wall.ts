import { dirDelta, worldToTile, type EngineActionCall, type WallSummary, type EditActor } from "@neuro-coaster/protocol";
import { capturedAgent } from "./motor.ts";

const key = (x: number, y: number, dir: number, z: number) => `wall_${x}_${y}_${dir}_${z}`;

export function readWall(x: number, y: number, el: WallElement, agent?: string): WallSummary {
  const record = agent && context.getParkStorage().get<{ agent: string; object: number }>(key(x, y, el.direction, el.baseZ));
  return { object: el.object, direction: el.direction, z: el.baseZ,
    owned: !!record && record.agent === agent && record.object === el.object,
    primaryColour: el.primaryColour, secondaryColour: el.secondaryColour, tertiaryColour: el.tertiaryColour };
}

export function noteWall(action: string, args: Record<string, unknown>, actor: EditActor) {
  if (typeof args.x !== "number" || typeof args.y !== "number" || (Number(args.flags) & 64)) return;
  const agent = actor.kind === "agent" ? actor.id : actor.playerId === undefined ? capturedAgent() : undefined;
  const x = worldToTile(args.x), y = worldToTile(args.y);
  const dir = Number(args.edge ?? args.direction);
  const storage = context.getParkStorage();
  if (action === "wallplace") {
    // A zero placement height follows the terrain, including sloped edges.
    const el = map.getTile(x, y).elements.find(e => e.type === "wall" && !e.isGhost &&
      e.direction === dir && e.object === args.object && (!args.z || e.baseZ === args.z));
    if (el) storage.set(key(x, y, dir, el.baseZ), agent ? { agent, object: args.object } : null);
  } else if (action === "wallremove" || !agent) {
    storage.set(key(x, y, dir, Number(args.z)), null);
  }
}

export function matchesWall(call: EngineActionCall, agent?: string) {
  const { x, y, z, direction } = call.args;
  const old = call.expectedWall!;
  if (!agent || !old.owned || typeof x !== "number" || typeof y !== "number" ||
    old.direction !== direction || old.z !== z) return false;
  const tx = worldToTile(x), ty = worldToTile(y);
  const el = map.getTile(tx, ty).elements.find(e => !e.isGhost && e.type === "wall" &&
    e.direction === direction && e.baseZ === z);
  if (el?.type !== "wall") return false;
  const current = readWall(tx, ty, el, agent);
  return (Object.keys(current) as (keyof WallSummary)[]).every(k => current[k] === old[k]);
}

// A player can extend a path or build from the opposite edge after the quote.
export function borderStillClear(call: EngineActionCall) {
  const { x, y, edge } = call.args;
  if (typeof x !== "number" || typeof y !== "number" || typeof edge !== "number") return false;
  const tx = worldToTile(x), ty = worldToTile(y);
  const { dx, dy } = dirDelta(edge);
  const land = map.getTile(tx, ty).elements;
  if (land.some(e => !e.isGhost && e.type !== "surface" && (e.type !== "wall" || e.direction === edge))) return false;
  const opposite = edge ^ 2;
  return !map.getTile(tx + dx, ty + dy).elements.some(e => !e.isGhost &&
    (e.type === "entrance" || (e.type === "wall" && e.direction === opposite) ||
      (e.type === "footpath" && (e.edges & (1 << opposite)))));
}
