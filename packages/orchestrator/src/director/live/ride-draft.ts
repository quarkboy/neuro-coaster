import {
  RideType, RideModifyType, TILE_SIZE, TrackElemType, describeEngineError, type InventedRideInfo,
} from "@neuro-coaster/protocol";
import { bindStep, withRideOptions, type BuildPlan, type BuildStep } from "../../solver/build-plan.ts";
import { towerTypes } from "../../solver/custom-rides.ts";
import { designRide, draftTokens } from "../../solver/ride-design.ts";
import { designTrackSteps, layoutTd6, planTd6AtSite, td6BuildPlan } from "../../solver/td6-placement.ts";
import { translatePiece, walkTrack } from "../../solver/track-walker.ts";
import type { TileGrid } from "../../world/tile-grid.ts";
import type { StagedBuild } from "../../stage/stage.ts";
import type { CommitSiteFeedback, CommitSiteOptions } from "../engine.ts";
import { runBuildPlan } from "../build-executor.ts";
import type { StaticCatalog } from "./catalog.ts";
import type { LiveContext } from "./context.ts";
import type { BuildPlanPayload } from "./proposals.ts";

export interface RideDraftView {
  stepId: number;
  rideId: number;
  name: string;
  position: string;
  history: string[];
  choices: string[];
}

/** Owns the construction window from station placement until opening or demolition.
 * The preset supplied the site and initial station length only. */
export class RideDraft {
  private readonly ctx: LiveContext;
  private readonly ride: InventedRideInfo;
  private readonly catalog: StaticCatalog;
  private readonly grid: TileGrid;
  private readonly supported: number[];
  private readonly opts: CommitSiteOptions;
  private readonly plan: BuildPlan;
  private readonly stationLength: number;
  private readonly release: () => void;
  private staged: StagedBuild | null = null;
  private rideId = -1;
  get id() { return this.rideId; }
  private history: string[] = [];
  private steps: BuildStep[] = [];
  private stepId = 1;
  private closed = false;

  private constructor(ctx: LiveContext, ride: InventedRideInfo, catalog: StaticCatalog, grid: TileGrid,
    supported: number[], opts: CommitSiteOptions, plan: BuildPlan) {
    this.ctx = ctx;
    this.ride = ride;
    this.catalog = catalog;
    this.grid = grid;
    this.supported = supported;
    this.opts = opts;
    this.stationLength = plan.steps.findIndex(s => s.call.args.trackType === TrackElemType.END_STATION) + 1;
    this.plan = { ...plan, steps: [], queueTiles: 0, exitTiles: 0 };
    this.release = ctx.stage.hold("ride draft");
  }

  static async start(ctx: LiveContext, payload: BuildPlanPayload, opts: CommitSiteOptions) {
    const ride = payload.interactive!;
    const catalog = await ctx.catalog.load();
    const spec = await ctx.catalog.coasterSpec(ride.rideType, ride.objectIndex);
    const grid = (await ctx.world.getGrid()).withSimulatedPaths([]);
    const plan = payload.replan(grid);
    if (!plan || !spec) throw new Error("Draft site is no longer available.");
    const session = new RideDraft(ctx, ride, catalog, grid, spec.supportedTrackTypes, opts, plan);
    try {
      session.steps = session.prefix([]).steps;
      session.plan.steps = session.steps;
      session.staged = ctx.stage.instant ? null : await ctx.stage.beginBuild?.(session.plan, opts.signal) ?? null;
      const result = await runBuildPlan(ctx.client, session.plan, ctx.stage, opts, session.staged);
      if (!result.ok || result.rideId === undefined) throw new Error(result.error ?? "Failed to start ride.");
      session.rideId = result.rideId;
      return { session, feedback: await session.feedback("Placed the starting pieces. Choose the next move.") };
    } catch (error) {
      if (session.rideId >= 0) await session.scrap();
      else await session.close();
      throw error;
    }
  }

  private design(history: string[], partial: boolean, auto = false) {
    const type = this.ride.rideType;
    const text = towerTypes.has(type) ? String(history.length)
      : type === RideType.MAZE ? history.join("")
      : [`station${this.stationLength}`, ...history, ...(auto ? ["auto"] : [])].join(" ");
    const design = designRide(type, text, this.supported, this.catalog.segmentsByType, partial);
    if (partial && type === RideType.LIFT) design.trackElements.pop(); // Upper landing on finish.
    return design;
  }

  private prefix(history: string[]) {
    const design = this.design(history, true);
    const { site, rotation, baseZ } = this.plan;
    const layout = layoutTd6(design, rotation, this.catalog.segmentsByType, true)!;
    const pieces = layout.pieces.map(p => translatePiece(p, site.x, site.y, baseZ));
    const steps = designTrackSteps(design, this.ride, layout, pieces);
    for (const p of pieces.slice(this.steps.length)) for (const t of p.tiles) {
      const tile = this.grid.get(t.x,t.y);
      if (!tile?.owned || tile.hasTrack || tile.hasEntrance || tile.hasPath || tile.hasScenery ||
          (layout.dock && tile.waterHeight !== baseZ)) throw new Error("Blocked tile.");
    }
    return { design, steps };
  }

  private async feedback(message: string, ok = true): Promise<CommitSiteFeedback> {
    const type = this.ride.rideType;
    const candidates = draftTokens(type, this.supported).flatMap(token => {
      try {
        const steps = this.prefix([...this.history,token]).steps.slice(this.steps.length);
        return [{ token, calls: steps.map(s => bindStep(s,this.rideId)) }];
      } catch { return []; }
    });
    const calls = candidates.flatMap(c => c.calls);
    const results = calls.length ? (await this.ctx.client.queryBatch(calls)).results : [];
    let offset = 0;
    const choices = candidates.filter(c => {
      const start = offset;
      offset += c.calls.length;
      return c.calls.every((_,i) => results[start+i]?.ok);
    }).map(c => c.token);
    if (this.history.length) choices.push("undo");
    const design = this.design(this.history, true);
    const last = design.trackElements.at(-1)!;
    const head = walkTrack(design.trackElements.map(t => t.type), this.catalog.segmentsByType,
      {x:0,y:0,z:0,direction:this.plan.rotation})?.end;
    const position = type === RideType.MAZE
      ? `Half-tile (${last.mazeX},${last.mazeY}). Finish on an east wall at odd X. @ moves, - fills.`
      : towerTypes.has(type) ? `${this.history.length} vertical sections`
      : head ? `From start (${head.x / TILE_SIZE},${head.y / TILE_SIZE}), height change ${head.z}, heading ${["W","S","E","N","SW","SE","NE","NW"][head.direction]}` : "";
    try {
      this.design(this.history, false);
      choices.push("finish");
    } catch {
      if (head && !head.z && !(head.direction & 4) && this.history.length && !towerTypes.has(type)
          && (type !== RideType.MINI_GOLF || design.trackElements.some(p => p.type >= TrackElemType.MINI_GOLF_HOLE_A && p.type <= TrackElemType.MINI_GOLF_HOLE_E))
          && type !== RideType.MAZE && type !== RideType.CHAIRLIFT) choices.push("auto");
    }
    choices.push("scrap");
    return { ok, message, rideDraft: { name: this.ride.name, rideId: this.rideId,
      stepId: this.stepId, history: [...this.history], choices, position } };
  }

  private async place(steps: BuildStep[], originals?: BuildStep[]): Promise<void> {
    this.plan.steps = steps;
    const done: BuildStep[] = [];
    for (const [index, step] of steps.entries()) {
      const call = bindStep(step, this.rideId);
      const context = {index, total: steps.length, signal: this.opts.signal};
      let result = await this.staged?.step(index, call, context);
      if (!result) {
        if (!this.ctx.stage.instant) await this.ctx.stage.presentBuildStep(step, context);
        result = (await this.ctx.client.executeBatch([call])).results[0];
      }
      if (!result?.ok) {
        // A second station spans several tiles. Never leave a partial station.
        if (done.length) {
          const restore = originals ? originals.slice(-done.length) : done.reverse().map(s => this.reverse(s));
          await this.ctx.client.executeBatch(restore.map(s => bindStep(s,this.rideId)));
        }
        throw new Error(result ? describeEngineError([result]) : "No result from game.");
      }
      done.push(step);
    }
  }

  private reverse(step: BuildStep): BuildStep {
    const a = step.call.args;
    return { ...step, kind: "demolish", usesRide:false, call: {action:"trackremove", args: {
      x:a.x, y:a.y, z:a.z, direction:a.direction, trackType:a.trackType, sequence:0,
    }}};
  }

  async edit(stepId: number, move: string, name?: string): Promise<CommitSiteFeedback> {
    if (this.closed) return {ok:false,message:"Draft closed."};
    if (stepId !== this.stepId) return this.feedback("Stale step_id.", false);
    if (move === "scrap") return this.scrap();
    try {
      if (move === "finish" || move === "auto") return await this.finish(move === "auto", name);
      const undo = move === "undo";
      if (undo && !this.history.length) throw new Error("Already at the starting piece.");
      if (!undo && !draftTokens(this.ride.rideType,this.supported).includes(move)) throw new Error("Unknown piece.");
      const history = undo ? this.history.slice(0,-1) : [...this.history,move];
      const {steps} = this.prefix(history);
      if (undo && this.ride.rideType === RideType.MAZE) {
        const last = this.steps.at(-1)!.call.args;
        const prev = steps.at(-1)!;
        const mode = this.design(this.history,true).trackElements.at(-1)!.undoMode;
        await this.place([{...prev,call:{action:"mazesettrack",args:{...prev.call.args,
          direction:(Number(last.direction)+2)&3, mode, isInitialPlacement:false}}}]);
      } else {
        const removed = this.steps.slice(steps.length);
        if (undo) await this.place([...removed].reverse().map(s => this.reverse(s)), removed);
        else await this.place(steps.slice(this.steps.length));
      }
      this.steps = steps;
      this.history = history;
      this.stepId++;
      return await this.feedback(undo ? "Undid the last piece." : `Placed ${move}.`);
    } catch (error) {
      if (this.closed) throw error;
      return this.feedback(String(error),false);
    }
  }

  private async finish(auto: boolean, name = this.opts.name): Promise<CommitSiteFeedback> {
    const { site, rotation, baseZ } = this.plan;
    const design = this.design(this.history,false,auto);
    const layout = layoutTd6(design,rotation,this.catalog.segmentsByType);
    const fitted = layout && planTd6AtSite(this.grid,layout,site,undefined,baseZ);
    if (!layout || !fitted) throw new Error("No room for this return or station paths. Undo or extend the draft.");
    const full = withRideOptions(td6BuildPlan(design,this.ride,layout,site,fitted,this.catalog.pathStyle), {...this.opts, name});
    this.plan.steps = full.steps.slice(this.steps.length);
    const res = await runBuildPlan(this.ctx.client,this.plan,this.ctx.stage,this.opts,this.staged,this.rideId);
    if (!res.ok) return this.feedback(res.error ?? "Could not finish here. Undo or extend the draft.", false);
    await this.close();
    return {ok:true,rideId:this.rideId,message:`Opened ${res.name ?? this.ride.name} #${this.rideId}.`};
  }

  async scrap(): Promise<CommitSiteFeedback> {
    const res = await this.ctx.client.executeBatch([{action:"ridedemolish",args:{ride:this.rideId,modifyType:RideModifyType.DEMOLISH}}]);
    if (!res.results[0]?.ok) return this.feedback(describeEngineError(res.results),false);
    await this.close();
    return {ok:true,message:`Scrapped ${this.ride.name} draft.`};
  }

  private async close() {
    this.closed = true;
    this.release();
    await this.staged?.end().catch(() => {});
  }
}
