import { isLargeTree, rotateXY, worldToTile, type EngineActionCall, type EditActor, type SceneryFeature } from "@neuro-coaster/protocol";
import { capturedAgent } from "./motor.ts";
import { readWall } from "./wall.ts";

type Element = LargeSceneryElement | BannerElement | WallElement;
const key = (type: string, x: number, y: number, z: number, dir: number) => `feature_${type}_${x}_${y}_${z}_${dir}`;

export function readFeature(x: number, y: number, el: Element, agent?: string): SceneryFeature {
  const record = agent && context.getParkStorage().get<{ agent: string; object: number }>(
    key(el.type, x, y, el.baseZ, el.direction));
  const owned = el.type === "wall" ? readWall(x, y, el, agent).owned :
    !!record && record.agent === agent && record.object === el.object;
  return { x, y, type: el.type, object: el.object, direction: el.direction, z: el.baseZ, owned,
    primaryColour: el.primaryColour, secondaryColour: el.secondaryColour,
    tertiaryColour: el.type === "banner" ? 0 : el.tertiaryColour,
    ...(el.bannerIndex != null ? { bannerId: el.bannerIndex, text: el.bannerText ?? "" } : {}),
    ...(el.type === "banner" ? { noEntry: el.isNoEntry } : {}) };
}

export function noteFeature(action: string, args: Record<string, unknown>, actor: EditActor) {
  if (typeof args.x !== "number" || typeof args.y !== "number" || (Number(args.flags) & 64)) return;
  const agent = actor.kind === "agent" ? actor.id : actor.playerId === undefined ? capturedAgent() : undefined;
  const x = worldToTile(args.x), y = worldToTile(args.y), direction = Number(args.direction);
  const type = action.startsWith("banner") ? "banner" : "large_scenery";
  const storage = context.getParkStorage();
  if (action.endsWith("place")) {
    const el = map.getTile(x, y).elements.find(e => e.type === type && !e.isGhost &&
      (e.type === "banner" || e.sequence === 0) && e.direction === direction && e.object === args.object &&
      (type !== "banner" || e.baseZ === Number(args.z) + 16));
    if (el) storage.set(key(type, x, y, el.baseZ, direction), agent ? { agent, object: args.object } : null);
  } else if (!agent || action.endsWith("remove")) {
    storage.set(key(type, x, y, Number(args.z), direction), null);
  }
}

// The native action may clear scenery. Check every rotated tile again, including
// distant ones outside the normal map delta, before letting the placement run.
export function freeFootprint(call: EngineActionCall) {
  const { object, x, y, direction } = call.args;
  if (typeof object !== "number" || typeof x !== "number" || typeof y !== "number" || typeof direction !== "number") return false;
  const o = objectManager.getObject("large_scenery", object);
  return !!o && o.tiles.every(t => {
    const off = rotateXY(t.offset.x, t.offset.y, direction);
    const tile = map.getTile(worldToTile(x + off.x), worldToTile(y + off.y));
    return tile.elements.every(e => e.isGhost || (e.type === "surface" && e.hasOwnership && !e.waterHeight && !e.slope));
  });
}

export function matchesFeature(call: EngineActionCall, agent?: string) {
  const old = call.expectedFeature!;
  const { x, y, z, direction, type } = old;
  const toggle = call.action === "bannersetstyle" && type === "banner" && call.args.type === 2 &&
    call.args.parameter === (old.noEntry ? 0 : 1) && old.bannerId !== undefined && call.args.id === old.bannerId;
  const clearing = call.clearLargeTree === true;
  if (!agent || (!old.owned && !clearing) || (old.noEntry && !toggle)) return false;
  if (clearing && (type !== "large_scenery" || call.action !== "largesceneryremove" || old.owned ||
      context.getParkStorage().get(key(type, x, y, z, direction)))) return false;
  if (toggle) {
    // Checked by ID above and by coordinates and complete feature snapshot below.
  } else if (call.action === "signsetname" || call.action === "bannersetname") {
    if (old.bannerId === undefined || call.args.id !== old.bannerId || (type === "banner") !== (call.action === "bannersetname")) return false;
  } else if (call.args.x !== x * 32 || call.args.y !== y * 32 || call.args.z !== z || call.args.direction !== direction ||
    (type === "large_scenery" && call.args.tileIndex !== 0)) return false;
  const el = map.getTile(x, y).elements.find(e => e.type === type && !e.isGhost && e.baseZ === z &&
    e.direction === direction && (e.type !== "large_scenery" || e.sequence === 0));
  if (!el || (el.type !== "large_scenery" && el.type !== "banner" && el.type !== "wall")) return false;
  const current = readFeature(x, y, el, agent);
  if (!(Object.keys(current) as (keyof SceneryFeature)[]).every(k => current[k] === old[k])) return false;
  if (el.type !== "large_scenery") return true;
  const obj = objectManager.getObject("large_scenery", el.object);
  if (clearing && (!obj || !isLargeTree(obj.identifier))) return false;
  return !!obj && obj.tiles.every((t, i) => {
    const off = rotateXY(t.offset.x, t.offset.y, direction);
    return map.getTile(x + off.x / 32, y + off.y / 32).elements.some(e =>
      e.type === "large_scenery" && !e.isGhost && e.direction === direction && e.object === old.object &&
      e.baseZ === z + t.offset.z && e.sequence === i && e.primaryColour === old.primaryColour &&
      e.secondaryColour === old.secondaryColour && e.tertiaryColour === old.tertiaryColour);
  });
}
