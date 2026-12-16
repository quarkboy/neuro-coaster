import type { IpcClient } from "../bridge/ipc-client.ts";

/** Only for construction. A deliberate rename of an existing ride must remain exact. */
export async function availableRideName(client: IpcClient, requested: string, self?: number): Promise<string> {
  const rides = await client.getRides();
  const taken = new Set(rides.filter(r => r.id !== self).map(r => r.name.trim().toLowerCase()));
  const base = Array.from(requested.trim());
  for (let i = 1; ; i++) {
    const suffix = i === 1 ? "" : " " + i;
    const candidate = base.slice(0, 32 - suffix.length).join("").trimEnd() + suffix;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}
