import {
  tileKey,
  type EditActor,
  type ListReservationsResult,
  type RegisterAgentResult,
  type ReleaseSiteResult,
  type ReserveSiteParams,
  type ReserveSiteResult,
  type SiteReservationInfo,
  type TileXY,
} from "@neuro-coaster/protocol";

const DEFAULT_TTL_MS = 60_000;
const MIN_TTL_MS = 5_000;
const MAX_TTL_MS = 300_000;

interface PendingExecution {
  token: number;
  action: string;
  actor: EditActor;
  matched: boolean;
  demolitionRide?: number;
}

interface StoredReservation {
  clientId: number;
  reservationId: string;
  agentId: string;
  agentName: string;
  tiles: TileXY[];
  tileKeys: Set<string>;
  label?: string;
  expiresAt: number;
}

const clients = new Map<number, EditActor>();
const pendingExecutions: PendingExecution[] = [];
const rideOwners = new Map<number, EditActor>();
const reservations = new Map<string, StoredReservation>();
let nextExecToken = 1;

export function registerClientAgent(
  clientId: number,
  agentId: string,
  agentName: string,
): RegisterAgentResult {
  const cleanId = agentId.trim();
  const cleanName = agentName.trim();
  const actor: EditActor = {
    kind: "agent",
    id: cleanId,
    name: cleanName,
  };
  clients.set(clientId, actor);

  const seen = new Set<string>();
  const connectedAgents: Array<{ agentId: string; agentName: string }> = [];
  for (const registered of clients.values()) {
    if (seen.has(registered.id)) continue;
    seen.add(registered.id);
    connectedAgents.push({ agentId: registered.id, agentName: registered.name });
  }
  return {
    agentId: actor.id,
    agentName: actor.name,
    connectedAgents,
  };
}

export function getClientActor(clientId: number): EditActor {
  return (
    clients.get(clientId) ?? {
      kind: "agent",
      id: `client-${clientId}`,
      name: `Agent #${clientId}`,
    }
  );
}

export function unregisterClient(clientId: number): void {
  clients.delete(clientId);
  for (const [key, res] of reservations.entries()) {
    if (res.clientId === clientId) {
      reservations.delete(key);
    }
  }
}

export function pushPendingExecution(action: string, actor: EditActor, ride?: unknown): number {
  const token = nextExecToken++;
  const demolitionRide = action === "ridedemolish" && typeof ride === "number" ? ride : undefined;
  pendingExecutions.push({ token, action, actor, matched: false, demolitionRide });
  if (pendingExecutions.length > 64) {
    pendingExecutions.shift();
  }
  return token;
}

export function finishPendingExecution(token: number): void {
  const idx = pendingExecutions.findIndex((p) => p.token === token);
  if (idx !== -1) {
    pendingExecutions.splice(idx, 1);
  }
}

// RideDemolishAction emits many child hooks before its own hook. Track
// removals carry only CommandFlag::noSpend, maze fills include the ride ID.
// Leave the parent pending until the actual demolition arrives.
function demolitionActor(e: GameActionEventArgs): EditActor | undefined {
  if (e.action !== "trackremove" && e.action !== "mazesettrack") return;
  const args = e.args as { flags?: number; ride?: number };
  const noSpend = 1 << 5;
  if (e.action === "trackremove" && args.flags !== noSpend) return;
  return pendingExecutions.find(entry => !entry.matched && entry.demolitionRide !== undefined &&
    (e.action === "trackremove" || entry.demolitionRide === args.ride))?.actor;
}

function consumePendingExecution(action: string): EditActor | null {
  for (const entry of pendingExecutions) {
    if (!entry.matched && entry.action === action) {
      entry.matched = true;
      return entry.actor;
    }
  }
  return null;
}

export function readNetworkInfo(): {
  networkMode: "none" | "server" | "client";
  players: Array<{ id: number; name: string }>;
} {
  try {
    const mode = network.mode;
    if (mode === "none") {
      return { networkMode: "none", players: [] };
    }
    const players = (network.players ?? []).map((p) => ({
      id: p.id,
      name: p.name,
    }));
    return { networkMode: mode, players };
  } catch {
    return { networkMode: "none", players: [] };
  }
}

export function resolveActionActor(e: GameActionEventArgs, motorActor?: EditActor): EditActor {
  let mode: NetworkMode = "none";
  let localPlayerId: number | null = null;
  let localPlayerName = "Human";

  try {
    mode = network.mode;
    if (mode !== "none") {
      const cur = network.currentPlayer;
      if (cur && typeof cur.id === "number") {
        localPlayerId = cur.id;
        if (cur.name) localPlayerName = cur.name;
      }
    }
  } catch {
    // Keep a known network mode even if currentPlayer is unavailable.
  }

  if (mode !== "none" && typeof e.player === "number" && e.player >= 0) {
    if (e.player !== localPlayerId) {
      let playerName = `Player ${e.player}`;
      try {
        const player = network.getPlayer(e.player);
        if (player && player.name) {
          playerName = player.name;
        }
      } catch {
        try {
          const found = network.players.find((p) => p.id === e.player);
          if (found?.name) playerName = found.name;
        } catch {
          // Ignore lookup error.
        }
      }
      return {
        kind: "player",
        id: String(e.player),
        name: playerName,
        playerId: e.player,
      };
    }
  }

  // A remote player's edit wins even during capture. An explicit IPC batch
  // identifies its own author even when a different client has the mouse.
  const agentActor = demolitionActor(e) ?? consumePendingExecution(e.action) ?? motorActor;
  if (agentActor) return agentActor;

  return {
    kind: "player",
    id: localPlayerId !== null ? String(localPlayerId) : "local",
    name: localPlayerName,
    ...(localPlayerId !== null ? { playerId: localPlayerId } : {}),
  };
}

export function noteRideAction(
  action: string,
  args: Record<string, unknown>,
  result: Record<string, unknown>,
  ok: boolean,
  actor: EditActor,
): void {
  if (!ok) return;
  if ((action === "ridecreate" || action === "trackdesign") && typeof result.ride === "number") {
    rideOwners.set(result.ride, actor);
    return;
  }
  if (
    action === "ridedemolish" &&
    typeof args.ride === "number" &&
    (args.modifyType === undefined || args.modifyType === 0)
  ) {
    rideOwners.delete(args.ride);
  }
}

export function getRideOwner(rideId: number): EditActor | undefined {
  return rideOwners.get(rideId);
}

export function clearRideOwners(): void {
  rideOwners.clear();
}

export function pruneExpiredReservations(now = Date.now()): void {
  for (const [key, res] of reservations.entries()) {
    if (res.expiresAt <= now) {
      reservations.delete(key);
    }
  }
}

export function clearAllReservations(): void {
  reservations.clear();
}

function toPublicReservation(res: StoredReservation): SiteReservationInfo {
  return {
    reservationId: res.reservationId,
    agentId: res.agentId,
    agentName: res.agentName,
    tiles: res.tiles.map((t) => ({ x: t.x, y: t.y })),
    ...(res.label ? { label: res.label } : {}),
    expiresAt: res.expiresAt,
  };
}

export function reserveSite(clientId: number, params: ReserveSiteParams): ReserveSiteResult {
  const now = Date.now();
  pruneExpiredReservations(now);

  const actor = getClientActor(clientId);
  const rawTtl = typeof params.ttlMs === "number" && isFinite(params.ttlMs) ? params.ttlMs : DEFAULT_TTL_MS;
  const ttlMs = Math.max(MIN_TTL_MS, Math.min(MAX_TTL_MS, Math.round(rawTtl)));
  const expiresAt = now + ttlMs;

  const deduped: TileXY[] = [];
  const tileKeys = new Set<string>();
  for (const tile of params.tiles) {
    if (typeof tile?.x !== "number" || typeof tile?.y !== "number") continue;
    const key = tileKey(tile.x, tile.y);
    if (tileKeys.has(key)) continue;
    tileKeys.add(key);
    deduped.push({ x: tile.x, y: tile.y });
  }

  const conflicts: SiteReservationInfo[] = [];
  for (const existing of reservations.values()) {
    if (existing.agentId === actor.id) continue;
    let overlaps = false;
    for (const k of tileKeys) {
      if (existing.tileKeys.has(k)) {
        overlaps = true;
        break;
      }
    }
    if (overlaps) {
      conflicts.push(toPublicReservation(existing));
    }
  }

  const storeKey = `${clientId}:${params.reservationId}`;
  reservations.set(storeKey, {
    clientId,
    reservationId: params.reservationId,
    agentId: actor.id,
    agentName: actor.name,
    tiles: deduped,
    tileKeys,
    ...(params.label ? { label: params.label } : {}),
    expiresAt,
  });

  return {
    reserved: true,
    reservationId: params.reservationId,
    expiresAt,
    conflicts,
  };
}

export function releaseSite(clientId: number, reservationId?: string): ReleaseSiteResult {
  if (reservationId !== undefined) {
    const existed = reservations.delete(`${clientId}:${reservationId}`);
    return { released: existed ? 1 : 0 };
  }
  let released = 0;
  for (const [key, res] of reservations.entries()) {
    if (res.clientId === clientId) {
      reservations.delete(key);
      released++;
    }
  }
  return { released };
}

export function listReservations(clientId: number, excludeSelf = false): ListReservationsResult {
  pruneExpiredReservations();
  const caller = getClientActor(clientId);
  const items: SiteReservationInfo[] = [];
  for (const res of reservations.values()) {
    if (excludeSelf && res.agentId === caller.id) continue;
    items.push(toPublicReservation(res));
  }
  return { reservations: items };
}
