import assert from "node:assert/strict";
import { tileToWorld, type EngineActionCall } from "@neuro-coaster/protocol";
import type { IpcClient } from "../../packages/orchestrator/src/bridge/ipc-client.ts";
import { TileGrid } from "../../packages/orchestrator/src/world/tile-grid.ts";

/** Raise a five-tile ridge on empty, flat, owned land for the live tunnel tests. */
export async function prepareTunnelSite(client: IpcClient) {
  const apply = async (calls: EngineActionCall[]) => {
    const result = await client.executeBatch(calls);
    assert.ok(
      result.results.length === calls.length && result.results.every((r) => r.ok),
      JSON.stringify(result.results.filter((r) => !r.ok)),
    );
  };
  const initial = TileGrid.fromMapResult(await client.getMapTiles());
  let site: { x: number; y: number; z: number } | undefined;
  outer: for (let y = 3; y < initial.height - 8; y++)
    outerTile: for (let x = 3; x < initial.width - 10; x++) {
      if (initial.get(x + 3, y - 1)?.hasPath) continue;
      const z = initial.get(x, y)!.surfaceZ;
      for (let j = 0; j < 5; j++)
        for (let i = 0; i < 7; i++) {
          const t = initial.get(x + i, y + j)!;
          if (!t.owned || t.slope || t.waterHeight || t.surfaceZ !== z || t.spans?.length) continue outerTile;
        }
      site = { x, y, z };
      break outer;
    }
  assert.ok(site);
  const { x, y, z } = site;
  const read = async () => TileGrid.fromMapResult(await client.getMapTiles({ x0: x, y0: y, width: 7, height: 5 }));
  await apply(
    [0, 1, 2, 3, 4].map((j) => ({
      action: "landsetheight",
      args: { x: tileToWorld(x + 3), y: tileToWorld(y + j), height: z / 8 + 8, style: 0 },
    })),
  );
  return { x, y, z, read, apply };
}
