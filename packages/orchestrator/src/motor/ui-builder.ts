import {
  RideModifyType,
  tileKey,
  type EngineActionCall,
  type EngineActionResult,
  type MotorWindowKind,
} from "@neuro-coaster/protocol";
import type { IpcClient } from "../bridge/ipc-client.ts";
import type { BuildPlan } from "../solver/build-plan.ts";
import type { BuildStepContext, StagedBuild } from "../stage/stage.ts";
import type { Choreographer } from "./choreographer.ts";
import type { MotorEngine } from "./engine.ts";
import { UiFlowError } from "./ui-operator.ts";
import { ConstructionView } from "./construction-view.ts";
import { WorldSight } from "./world-sight.ts";

import { pathPlacement } from "./build-paths.ts";
import { ridePlacement } from "./build-rides.ts";

export { exitHeight, pitchFor, type PathPiece } from "./build-paths.ts";

/** Windows a build may leave behind, innermost first. */
const BUILD_WINDOWS: readonly MotorWindowKind[] = [
  "dropdown",
  "track_place",
  "track_list",
  "construct_ride",
  "ride_construction",
  "footpath",
];

/** Windows that are part of the build and are never closed for being in the way. */
const KEEP_OPEN: ReadonlySet<MotorWindowKind> = new Set<MotorWindowKind>([
  "top_toolbar",
  "track_place",
  "ride_construction",
  "footpath",
  "dropdown",
]);

/** View turns one build may spend getting things out of the way before it switches to see-through. */
const MAX_TURNS = 4;

/**
 * One build carried out through the game's own windows, the way a player
 * would: New Ride on the toolbar, the ride picked from its list, a design
 * picked from the track list, the preview moved over the site, rotated and
 * clicked into place, then the entrance, the exit and the paths with their
 * own tools.
 *
 * Every click is a real click (pointer capture), so what gets built is
 * decided by the game. Each one is therefore checked against the action log:
 * a click that built exactly the planned thing completes the step, and one
 * that did nothing hands the step back to the caller, who runs the planned
 * action directly. The plan stays the single source of truth either way.
 */
export class UiBuild implements StagedBuild {
  private readonly view: ConstructionView;
  settings?: import("./ui-management.ts").UiManagement;
  construction?: import("./ui-coaster-builder.ts").UiCoasterBuilder;
  private readonly rides: ReturnType<typeof ridePlacement>;
  private readonly paths: ReturnType<typeof pathPlacement>;

  get rideId() {
    return this.rides.receipt.rideId;
  }
  get cost() {
    return this.rides.receipt.cost;
  }
  get done(): ReadonlySet<number> {
    return this.rides.receipt.done;
  }

  private readonly engine: MotorEngine;
  private readonly plan: BuildPlan;
  private readonly note: (message: string) => void;
  /** Set once the windows stopped cooperating; the rest of the build goes by direct action. */
  private abandoned = false;
  private ending?: Promise<void>;
  /** Tiles the plan builds on; what stands there is the build's own business, not an obstacle. */
  private readonly worldSight: WorldSight;

  private constructor(
    engine: MotorEngine,
    choreographer: Choreographer,
    client: IpcClient,
    plan: BuildPlan,
    note: (message: string) => void,
  ) {
    this.note = note;
    this.engine = engine;
    this.plan = plan;
    const ownTiles = new Set(plan.footprint.map((t) => tileKey(t.x, t.y)));
    this.worldSight = new WorldSight(engine, choreographer, {
      keepOpen: KEEP_OPEN,
      ownTiles,
      maxTurns: MAX_TURNS,
    });
    this.view = new ConstructionView(engine, this.worldSight, client);
    const tools = { engine, choreographer, worldSight: this.worldSight };
    this.rides = ridePlacement(tools, plan);
    this.paths = pathPlacement(tools, client, this.view);
  }

  /**
   * Starts a build: for a plan with a ride, opens New Ride and gets as far as
   * the game allows in one go (a track design is placed whole, a flat ride is
   * created and left waiting for its placement click). Returns null when the
   * game cannot be driven this way; nothing has been built then.
   */
  static async begin(
    engine: MotorEngine,
    choreographer: Choreographer,
    client: IpcClient,
    plan: BuildPlan,
    note: (message: string) => void = () => {},
    signal?: AbortSignal,
  ): Promise<UiBuild | null> {
    if (!engine.canCapture || !engine.animating) return null;
    const build = new UiBuild(engine, choreographer, client, plan, note);
    try {
      await engine.run(async (s) => {
        if (!(await engine.capture(true))) throw new UiFlowError("pointer capture refused");
        await build.view.begin();
        await build.clearStrayWindows();
        await build.rides.begin(s);
      }, signal);
      return build;
    } catch (err) {
      const stranded = build.rideId;
      await build.end();
      if (!(err instanceof UiFlowError)) throw err;
      note(`"${plan.label}": not built through the game's windows (${err.message}); building it directly.`);
      // A ride the windows created but could not place must not be left behind.
      if (stranded !== undefined) {
        await client
          .executeBatch(
            [
              {
                action: "ridedemolish",
                args: { ride: stranded, modifyType: RideModifyType.DEMOLISH },
              },
            ],
            false,
          )
          .catch(() => {});
      }
      return null;
    }
  }

  async step(index: number, call: EngineActionCall, ctx: BuildStepContext): Promise<EngineActionResult | null> {
    const step = this.plan.steps[index];
    if (this.ending || !step || !this.engine.animating) return null;
    if (this.abandoned) {
      await this.engine.run((s) => this.view.follow(call, s), ctx.signal);
      return null;
    }
    try {
      return await this.engine.run(async (s) => {
        if (!(await this.engine.capture(true))) throw new UiFlowError("pointer capture refused");
        if (step.kind !== "path" && step.kind !== "queue") await this.paths.putAwayPathTool(s);
        if (this.settings && (step.kind === "configure" || step.kind === "open")) {
          try {
            return await this.settings.buildSetting(call, s);
          } catch (error) {
            if (!(error instanceof UiFlowError)) throw error;
            this.note(`${call.action}: ${error.message}. Applying the setting directly.`);
            return null;
          }
        }
        if (
          this.construction &&
          (step.kind === "track" || step.kind === "demolish" || step.kind === "entrance" || step.kind === "exit")
        ) {
          return this.construction.executeWindowStep({ ...step, call }, s, this.view);
        }
        switch (step.kind) {
          case "track":
            return await this.rides.placeFlatRide(step, call, s);
          case "entrance":
          case "exit":
            return await this.rides.placeHut(step, call, s);
          case "path":
          case "queue":
            return await this.paths.placePath(step, call, s);
          case "open":
            return await this.rides.openRide(call, s);
          default:
            return null;
        }
      }, ctx.signal);
    } catch (err) {
      if (!(err instanceof UiFlowError)) throw err;
      this.note(
        `"${this.plan.label}": left the game's windows at the ${step.kind} step (${err.message}); finishing directly.`,
      );
      await this.abandon();
      return null;
    }
  }

  /** Closes whatever the build left open and gives the mouse back. Safe to call twice. */
  end(): Promise<void> {
    return (this.ending ??= this.cleanup());
  }

  private async cleanup(): Promise<void> {
    try {
      await this.finishWindows();
    } finally {
      await this.view.restore();
      await this.engine.capture(false).catch(() => false);
    }
  }

  private async finishWindows(): Promise<void> {
    if (!this.engine.canCapture) return;
    await this.settings?.settle();
    const pinnedPieces = this.paths.takePinnedCount();
    if (pinnedPieces > 0) {
      this.note(
        `"${this.plan.label}": ${pinnedPieces} path piece(s) were out of reach of the path tools and were placed at a pinned height.`,
      );
    }
    if (this.worldSight.hasActiveSeeThrough && this.engine.animating) {
      // Put the view back the way it was found.
      await this.engine
        .run(async (s) => {
          if (await this.engine.capture(true)) await this.worldSight.restoreSeeThrough(s);
        })
        .catch(() => {});
    }
    try {
      await this.engine.setPlacement(null);
      await this.clearStrayWindows();
      // The game opens a finished ride's window by itself.
      if (this.rideId !== undefined && (await this.engine.inspectWindow("ride", this.rideId))) {
        await this.engine.closeWindow("ride", this.rideId);
      }
    } catch {
      // The link is going away; the game drops the capture by itself.
    }
  }

  private async clearStrayWindows(): Promise<void> {
    for (const kind of BUILD_WINDOWS) {
      if (await this.engine.inspectWindow(kind)) await this.engine.closeWindow(kind);
    }
  }

  /** Stops using the windows for this build; later clicks must not be real ones. */
  private async abandon(): Promise<void> {
    this.abandoned = true;
    await this.engine.setPlacement(null).catch(() => {});
    await this.engine.capture(false).catch(() => false);
  }
}
