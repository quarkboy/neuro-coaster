import { SmallSceneryFlag, sceneryShape, worldToTile, type EditActor, type EngineActionCall, type OwnedDecoration } from "@neuro-coaster/protocol";
import { capturedAgent } from "./motor.ts";

const key = (x: number, y: number) => `decoration_${x}_${y}`;
type RecordEntry = { agent: string; object: number; z: number; quadrant: number };
type Legacy = Pick<RecordEntry, "agent" | "object">;

function records(x: number, y: number, added?: Omit<RecordEntry, "agent">): RecordEntry[] {
  const stored = context.getParkStorage().get<RecordEntry[] | Legacy>(key(x, y));
  if (!stored) return [];
  if (Array.isArray(stored)) return stored;
  // A legacy record only identifies an object on a previously unshared tile.
  const small = map.getTile(x, y).elements.filter(e => !e.isGhost && e.type === "small_scenery" &&
    !(added && e.object === added.object && e.baseZ === added.z && e.quadrant === added.quadrant));
  const el = small[0];
  return small.length === 1 && el?.type === "small_scenery" && el.object === stored.object
    ? [{ ...stored, z: el.baseZ, quadrant: el.quadrant }] : [];
}

export function ownedDecorations(x: number, y: number, agent: string): OwnedDecoration[] {
  const mine = records(x, y).filter(r => r.agent === agent);
  if (!mine.length) return [];
  const result: OwnedDecoration[] = [];
  for (const el of map.getTile(x, y).elements) {
    if (el.isGhost || el.type !== "small_scenery") continue;
    if (mine.some(r => r.z === el.baseZ && r.object === el.object && r.quadrant === el.quadrant)) {
      result.push({ object: el.object, z: el.baseZ, quadrant: el.quadrant, direction: el.direction,
        primaryColour: el.primaryColour, secondaryColour: el.secondaryColour, tertiaryColour: el.tertiaryColour });
    }
  }
  return result;
}

export function noteDecoration(action: string, args: Record<string, unknown>, actor: EditActor) {
  if (typeof args.x !== "number" || typeof args.y !== "number" || (Number(args.flags) & 64)) return;
  const x = worldToTile(args.x), y = worldToTile(args.y);
  const agent = actor.kind === "agent" ? actor.id : actor.playerId === undefined ? capturedAgent() : undefined;
  const object = Number(args.object ?? args.sceneryType);
  const elements = map.getTile(x, y).elements.filter(e => e.type === "small_scenery" && !e.isGhost);
  let added: Omit<RecordEntry, "agent"> | undefined;
  if (action === "smallsceneryplace") {
    const obj = objectManager.getObject("small_scenery", object);
    if (!obj) return;
    const { quadrant } = sceneryShape(obj.flags, Number(args.direction), Number(args.quadrant));
    const placed = elements.find(e => e.type === "small_scenery" && e.object === object &&
      e.quadrant === quadrant && (!args.z || e.baseZ === args.z));
    if (placed) added = { object, z: placed.baseZ, quadrant };
  }
  // Exclude the new element when resolving the previous single-object ownership record.
  let next = records(x, y, added).filter(r => elements.some(e => e.type === "small_scenery" &&
    e.object === r.object && e.baseZ === r.z && e.quadrant === r.quadrant));
  if (added) {
    next = next.filter(r => r.z !== added.z || r.quadrant !== added.quadrant || r.object !== object);
    if (agent) next.push({ agent, ...added });
  } else if (action === "smallsceneryremove" || !agent) {
    next = next.filter(r => r.object !== object || r.z !== args.z || r.quadrant !== args.quadrant);
  }
  context.getParkStorage().set(key(x, y), next.length ? next : null);
}

export function matchesDecoration(call: EngineActionCall, agent: string | undefined, executing: boolean) {
  const { x, y } = call.args;
  if (!agent || typeof x !== "number" || typeof y !== "number") return false;
  const tx = worldToTile(x), ty = worldToTile(y);
  const old = call.expectedDecoration!;
  if (call.action !== "smallsceneryplace" && (call.args.z !== old.z || call.args.quadrant !== old.quadrant ||
    (call.args.object ?? call.args.sceneryType) !== old.object)) return false;
  if (executing && call.action === "smallsceneryremove") {
    const obj = objectManager.getObject("small_scenery", old.object);
    // The upper element might have failed removal after the batch was quoted.
    if (obj && (obj.flags & SmallSceneryFlag.SUPPORTS_ABOVE)) {
      const top = old.z + Math.ceil(obj.height / 8) * 8;
      if (map.getTile(tx, ty).elements.some(e => !e.isGhost && e.type !== "surface" && e.baseZ === top)) return false;
    }
  }
  // Track-design replacement can clear neighbours. Never allow it on a shared tile.
  if (call.action === "smallsceneryplace" && map.getTile(tx, ty).elements.some(e =>
    !e.isGhost && e.type !== "surface" && !(e.type === "small_scenery" && e.baseZ === old.z &&
      e.object === old.object && e.quadrant === old.quadrant))) return false;
  return ownedDecorations(tx, ty, agent).some(current =>
    (Object.keys(current) as (keyof OwnedDecoration)[]).every(k => current[k] === old[k]));
}
