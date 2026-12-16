import { markAction } from "../action-timing.ts";
import { executeBuildPlan } from "../build-executor.ts";
import { CoasterDraftSession, type CoasterTuneOptions } from "../../coaster/index.ts";
import type { ColorTheme } from "../../solver/color-themes.ts";
import type {
  ActionExecutionFeedback,
  CoasterDraftFeedback,
  CommitSiteFeedback,
  CommitSiteOptions,
  PlacementMenu,
  SiteProposal,
} from "../engine.ts";
import { currentStationSite, stationPlacementFailure } from "./commit.ts";
import type { LiveContext } from "./context.ts";
import { requestPatrols } from "./patrols.ts";
import type { CoasterStationPayload } from "./proposals.ts";
import { buildMessages } from "../messages.ts";

const NO_DRAFT: CoasterDraftFeedback = { ok: false, message: buildMessages.noDraft() };

/**
 * The custom coaster being drafted, if any. There is at most one: the
 * director is in `COASTER_BUILDER` for exactly as long as it exists. The
 * drafting itself is `CoasterDraftSession`; this holds it, keeps the stage
 * held while it is open, and turns its results into engine feedback.
 */
export class CoasterDrafts {
  private readonly ctx: LiveContext;
  private readonly savedTracksDir: string | undefined;
  private readonly draftReservationId: string;
  private draft: CoasterDraftSession | null = null;
  private hasDraftReservation = false;
  /** Keeps the auto-camera off the draft for as long as it is open. */
  private releaseHold: (() => void) | null = null;

  constructor(ctx: LiveContext, savedTracksDir?: string) {
    this.ctx = ctx;
    this.savedTracksDir = savedTracksDir;
    this.draftReservationId = `draft:${ctx.agentId ?? "default"}`;
  }

  get rideId() { return this.draft?.rideId; }

  /** Places the station of a chosen site and opens a draft on it. */
  async start(
    menu: PlacementMenu,
    proposal: SiteProposal,
    payload: CoasterStationPayload,
    opts: CommitSiteOptions,
  ): Promise<CommitSiteFeedback> {
    const { ctx } = this;
    const release = ctx.stage.hold("coaster station");
    try {
      await ctx.stage.setHighlight([]);
      await ctx.stage.focus(proposal.focus);

      // Another player or a human may have built here since the menu was shown.
      const current = await currentStationSite(ctx, menu, proposal, payload);
      if (!current.ok) return current;

      const catalog = await ctx.catalog.load();
      const started = await CoasterDraftSession.start(
        {
          client: ctx.client,
          getGrid: () => ctx.world.getGrid(),
          stage: ctx.stage,
          onRideCreated: opts.onRideCreated,
          buildStation: ctx.stage.beginBuild && !ctx.stage.instant
            ? plan => executeBuildPlan(ctx.client, plan, ctx.stage, { signal: opts.signal, onRideCreated: opts.onRideCreated })
            : undefined,
          segmentsByType: catalog.segmentsByType,
          pathStyle: catalog.pathStyle,
          readSurroundings: async () => {
            const [tracks, guests] = await Promise.all([ctx.client.getRideTracks(), ctx.client.getGuestsSummary()]);
            return { tracks: tracks.pieces, heatCells: guests.heatCells };
          },
          syncPartner: payload.syncPartner,
        },
        current.site,
        { name: opts.name, priceTenths: opts.priceTenths, colorTheme: opts.colorTheme },
      );
      if (!started.ok) {
        return {
          ok: false,
          message: await stationPlacementFailure(ctx, menu, proposal, payload, current.site, started.error),
        };
      }

      this.draft = started.session;
      this.releaseHold ??= ctx.stage.hold("coaster builder", "waiting");
      if (typeof ctx.client.reserveSite === "function") {
        this.hasDraftReservation = true;
        await ctx.client
          .reserveSite({
            reservationId: this.draftReservationId,
            tiles: [
              ...current.site.stationTiles,
              current.site.entrance,
              current.site.exit,
              ...current.site.queue,
              ...current.site.exitPath,
            ],
            label: `coaster draft: ${started.view.rideName}`,
            ttlMs: 180_000,
          })
          .catch(() => {});
      }
      return {
        ok: true,
        rideId: started.view.rideId,
        message: buildMessages.stationPlaced(started.view.rideName, started.view.rideId),
        coasterDraft: started.view,
      };
    } finally {
      release();
    }
  }

  addElement(choice: number): Promise<CoasterDraftFeedback> {
    return this.edit("coaster track", (d) => d.addElement(choice));
  }

  undoElements(count: number): Promise<CoasterDraftFeedback> {
    return this.edit("coaster undo", (d) => d.undoElements(count));
  }

  tune(opts: CoasterTuneOptions): Promise<CoasterDraftFeedback> {
    return this.edit("coaster tune", (d) => d.tune(opts));
  }

  applyFix(fixId: number): Promise<CoasterDraftFeedback> {
    return this.edit("coaster fix", (d) => d.applyFix(fixId));
  }

  /** Runs one edit on the open draft with the stage held. */
  private async edit(
    reason: string,
    run: (draft: CoasterDraftSession) => Promise<CoasterDraftFeedback>,
  ): Promise<CoasterDraftFeedback> {
    if (!this.draft) return NO_DRAFT;
    const release = this.ctx.stage.hold(reason);
    try {
      return await run(this.draft);
    } finally {
      release();
    }
  }

  /** Closes the circuit if need be, opens the ride, and ends the draft. A refused finish leaves it open. */
  async finish(opts: {
    name: string;
    priceTenths?: number;
    colorTheme?: ColorTheme;
    openImmediately: boolean;
    saveTd6?: boolean;
    chaosEnabled?: boolean;
  }): Promise<CoasterDraftFeedback> {
    if (!this.draft) return NO_DRAFT;
    const { ctx } = this;
    const release = ctx.stage.hold("coaster finish");
    try {
      const res = await this.draft.finish({ ...opts, savedTracksDir: this.savedTracksDir });
      if (!res.ok) return res;
      this.close();
      markAction("confirmed");
      res.message += await requestPatrols(ctx);
      await ctx.stage.settle?.().catch(() => {});
      return res;
    } finally {
      release();
    }
  }

  /** Demolishes the draft ride and ends the draft. */
  async scrap(): Promise<ActionExecutionFeedback> {
    const draft = this.draft;
    this.close();
    if (!draft) return NO_DRAFT;
    const res = await draft.scrap();
    await this.ctx.stage.settle?.().catch(() => {});
    return res;
  }

  private close(): void {
    this.draft = null;
    this.releaseHold?.();
    this.releaseHold = null;
    if (this.hasDraftReservation) {
      this.hasDraftReservation = false;
      if (typeof this.ctx.client.releaseSite === "function") {
        void this.ctx.client.releaseSite(this.draftReservationId).catch(() => {});
      }
    }
  }
}
