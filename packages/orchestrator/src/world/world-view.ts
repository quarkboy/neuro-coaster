import type {
  GuestsSummary,
  ParkSnapshot,
  ResearchSummary,
  RideSummary,
  StaffSummary,
} from "@neuro-coaster/protocol";
import type { ParkAnalysis } from "./analyzer.ts";
import type { CleaningHistory } from "./cleaning-history.ts";
import type { cleaningCoverage } from "./handyman.ts";

/**
 * The park as read at one moment: what the game reports plus what the
 * analyzer makes of it. The director briefs Neuro from it and the planners
 * resolve rides and zones against it.
 */
export interface DirectorWorldView {
  snapshot: ParkSnapshot;
  rides: RideSummary[];
  guests: GuestsSummary;
  staff: StaffSummary[];
  research: ResearchSummary;
  analysis: ParkAnalysis;
  /** Assigned by the engine, including during station placement and interactive drafts. */
  constructionRideId?: number;
  operations?: string[];
  overdueTests?: number[];
  litterAccess?: string;
  pathWarning?: string;
  sanitation?: ReturnType<CleaningHistory["report"]>;
  cleaning?: ReturnType<typeof cleaningCoverage>;
  /** Scenario-unlocked scenery style keys accepted by `decorate_area` (sorted, `"auto"` first). */
  availableSceneryStyles?: string[];
}
