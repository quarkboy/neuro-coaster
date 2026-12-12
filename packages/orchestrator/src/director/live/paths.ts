import { describeEngineError, tileToWorld, type EngineActionCall, type SceneryFeature, type TileXY } from "@neuro-coaster/protocol";
import { pathAccess, type Gate } from "../../world/path-access.ts";
import { executeStagedSteps } from "../../stage/run-steps.ts";
import type { LiveContext } from "./context.ts";

const place = (g: Gate, object: number): EngineActionCall => ({
  action: "bannerplace",
  args: { x: tileToWorld(g.x), y: tileToWorld(g.y), z: g.z, direction: g.direction, object, primaryColour: 28 },
});

async function edit(ctx: LiveContext, tile: TileXY, z: number, call: EngineActionCall) {
  const result = await executeStagedSteps(ctx.client, ctx.stage,
    [{ kind: "scenery", tile, z, call, usesRide: false }], true);
  if (!result.results[0]?.ok) throw new Error(describeEngineError(result.results));
}

async function read(ctx: LiveContext, p: TileXY, direction: number) {
  return (await ctx.world.getGrid()).get(p.x,p.y)?.features?.find(f =>
    f.type === "banner" && f.direction === direction && f.owned && f.bannerId !== undefined);
}

async function toggle(ctx: LiveContext, f: SceneryFeature) {
  await edit(ctx, f, f.z, { action: "bannersetstyle", expectedFeature: f,
    args: { id: f.bannerId, type: 2, parameter: f.noEntry ? 0 : 1 } });
  const current = await read(ctx, f, f.direction);
  if (!current || current.bannerId !== f.bannerId || current.noEntry === f.noEntry) throw new Error("Sign toggle unverified.");
  return current;
}

async function remove(ctx: LiveContext, old: SceneryFeature) {
  const current = await read(ctx, old, old.direction);
  if (!current || current.bannerId !== old.bannerId || old.object !== current.object) throw new Error("Sign changed.");
  const f = current.noEntry ? await toggle(ctx, current) : current;
  await edit(ctx, f, f.z, { action: "bannerremove", expectedFeature: f,
    args: { x: tileToWorld(f.x), y: tileToWorld(f.y), z: f.z, direction: f.direction } });
}

export async function managePaths(ctx: LiveContext, action: "close" | "reopen", id: string) {
  const survey = async () => pathAccess(await ctx.world.getGrid(), await ctx.client.getRides());
  const before = await survey();
  const fail = (message: string) => ({ ok: false, message });
  const added: SceneryFeature[] = [];
  try {
    if (action === "reopen") {
      const f = before.signed.find(f => String(f.bannerId) === id);
      if (!f) return fail("Inspect paths for a current owned no-entry sign ID.");
      await remove(ctx,f);
    } else {
      const route = before.detours.find(d => d.id === id);
      if (!route) return fail("Detour changed or unavailable. Inspect paths again.");
      const banner = (await ctx.client.getObjects("banner")).objects.filter(o => o.availableToBuild)
        .sort((a,b) => (a.price ?? 0) - (b.price ?? 0))[0];
      if (!banner) return fail("No researched path banners available.");
      const reservations = await ctx.client.listReservations();
      const reserved = new Set(reservations.reservations.flatMap(r => r.tiles.map(t => t.x+","+t.y)));
      if (route.gates.some(g => reserved.has(g.x+","+g.y))) return fail("A proposed sign overlaps a reserved build site.");
      const calls = route.gates.map(g => place(g,banner.index));
      const dry = await ctx.client.queryBatch(calls);
      if (dry.results.length !== calls.length || dry.results.some(r => !r.ok)) return fail(describeEngineError(dry.results));
      const snap = await ctx.client.getSnapshot();
      if (dry.results.reduce((n,r) => n + r.cost,0) > snap.cash) return fail("Insufficient cash for all signs.");
      // Place every sign before allowing the first one to restrict traffic.
      for (const [i,g] of route.gates.entries()) {
        await edit(ctx,g,g.z,calls[i]);
        const f = await read(ctx,g,g.direction);
        if (!f || f.noEntry || f.z !== g.z+16 || f.object !== banner.index) throw new Error("Cannot verify new banner.");
        added.push(f);
      }
      // Other agents may have built a ride during the graphical placement.
      const fresh = pathAccess(await ctx.world.getGrid(), await ctx.client.getRides(), added);
      if (!fresh.detours.some(d => d.id === route.id)) throw new Error("Detour changed during placement.");
      for (const f of added) await toggle(ctx,f);
      if ((await survey()).active !== before.active-route.count) throw new Error("Guest access differs from preview.");
    }
    const after = await survey();
    return { ok: true, message: `${action === "close" ? "Placed no-entry signs " + added.map(f=>f.bannerId).join(", ") : "Reopened sign " + id}. Guest paths ${before.active} to ${after.active}. Use rebalance_cleaners to update patrols.` };
  } catch (error) {
    const left: number[] = [];
    for (const f of added.reverse()) {
      try { await remove(ctx,f); } catch { left.push(f.bannerId!); }
    }
    return fail(String(error) + (left.length ? " Check remaining banners " + left.join(", ") : ""));
  }
}
