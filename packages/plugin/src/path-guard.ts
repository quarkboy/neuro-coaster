import {
  PATH_OCCUPIED,
  DIR_DELTAS,
  FootpathConstructFlag,
  worldToTile,
  type EngineActionCall,
} from "@neuro-coaster/protocol";
import { readFeature } from "./feature.ts";
import { readWall } from "./wall.ts";
import { listReservations } from "./multiplayer.ts";

/** Only the refusal crosses the bridge. Never expose individual guest locations. */
export function guardPathEdit(call: EngineActionCall, executing: boolean, agent?: string): string | undefined {
  const { args, pathRemoval, relayEdges, openFence } = call;
  if (!pathRemoval && relayEdges === undefined && !openFence) return;
  const x = worldToTile(Number(args.x)),
    y = worldToTile(Number(args.y));
  const elements = map.getTile(x, y).elements.filter((e) => !e.isGhost);
  if (!elements.some((e) => e.type === "surface" && e.hasOwnership)) return "Path ownership changed.";
  if (openFence) {
    const wall = elements.find((e) => e.type === "wall" && e.baseZ === args.z && e.direction === args.direction);
    if (
      call.action !== "wallremove" ||
      wall?.type !== "wall" ||
      wall.bannerIndex != null ||
      objectManager.getObject("wall", wall.object)?.identifier !== "rct2.scenery_wall.wmfg"
    )
      return "Fence changed.";
    const live = readWall(x, y, wall, agent);
    if ((Object.keys(live) as (keyof typeof live)[]).some((k) => live[k] !== openFence[k])) return "Fence changed.";
    return;
  }
  const paths = elements.filter((e) => e.type === "footpath");
  const p = paths[0];
  if (
    paths.length !== 1 ||
    p.type !== "footpath" ||
    p.baseZ !== args.z ||
    p.isQueue ||
    p.addition !== null ||
    elements.some((e) => e.type === "banner" || e.type === "entrance" || e.type === "track")
  )
    return "Path changed or protected.";
  if (relayEdges !== undefined) {
    if (call.action !== "footpathplace" || p.edges !== relayEdges || p.slopeDirection !== null)
      return "Path connection changed.";
    // Reapply the same surface to let the game recalculate its edges.
    args.object = p.object ?? p.surfaceObject;
    args.railingsObject = p.railingsObject ?? 0;
    args.constructFlags = p.object !== null ? FootpathConstructFlag.LEGACY_PATH_OBJECT : 0;
    return;
  }
  if (
    !pathRemoval ||
    call.action !== "footpathremove" ||
    (pathRemoval.diversion ? pathRemoval.area.length !== 1 : !pathRemoval.signs.length) ||
    !pathRemoval.area.some((t) => t.x === x && t.y === y && t.z === args.z)
  )
    return "Invalid path removal.";
  // The director verified connectivity after building the bypass. Reject
  // stale edges even when an occupant caused the removal to be retried.
  for (const t of pathRemoval.diversion ?? []) {
    const deck = map.getTile(t.x, t.y).elements.find(e => !e.isGhost && e.type === "footpath" && e.baseZ === t.z);
    if (deck?.type !== "footpath" || deck.isQueue || deck.edges !== t.edges || deck.slopeDirection !== t.slope)
      return "Replacement path changed.";
  }
  for (const s of pathRemoval.signs) {
    const el = map
      .getTile(s.x, s.y)
      .elements.find(
        (e) =>
          e.type === "banner" &&
          !e.isGhost &&
          e.direction === s.direction &&
          e.baseZ === s.z &&
          e.bannerIndex === s.bannerId,
      );
    if (el?.type !== "banner" || !el.isNoEntry || !readFeature(s.x, s.y, el, agent).owned)
      return "Closure changed.";
  }
  // During execution the prefix has already been removed. A new edge,
  // deck, queue or addition anywhere in the rest of the work invalidates it.
  const index = executing ? pathRemoval.area.findIndex((t) => t.x === x && t.y === y) : 0;
  const removed = new Set(pathRemoval.area.slice(0, index).map((t) => t.x + "," + t.y));
  for (const t of pathRemoval.area.slice(index)) {
    const tile = map.getTile(t.x, t.y).elements.filter((e) => !e.isGhost);
    const decks = tile.filter((e) => e.type === "footpath");
    const deck = decks[0];
    let edges = t.edges;
    for (const d of DIR_DELTAS) {
      if (removed.has(t.x + d.dx + "," + (t.y + d.dy))) edges &= ~(1 << d.dir);
    }
    if (
      decks.length !== 1 ||
      deck.type !== "footpath" ||
      deck.baseZ !== t.z ||
      deck.edges !== edges ||
      deck.slopeDirection !== t.slope ||
      deck.isQueue ||
      deck.addition !== null ||
      !tile.some((e) => e.type === "surface" && e.hasOwnership) ||
      tile.some((e) => e.type === "banner" || e.type === "entrance" || e.type === "track")
    )
      return "Path layout changed during removal.";
  }
  const area = new Set(pathRemoval.area.map((t) => t.x + "," + t.y));
  if (listReservations(-1).reservations.some((r) =>
    !(pathRemoval.diversion && agent && r.agentId === agent && r.reservationId.startsWith("build:")) && r.tiles.some((t) => area.has(t.x + "," + t.y))))
    return "Build site reserved.";
  const inside = (person: { x: number; y: number }) =>
    area.has(worldToTile(person.x) + "," + worldToTile(person.y));
  if (map.getAllEntities("guest").some(inside) || map.getAllEntities("staff").some(inside)) return PATH_OCCUPIED;
}
