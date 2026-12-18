import { existsSync } from "node:fs";
import path from "node:path";

/**
 * Test options for a test that starts OpenRCT2 or reads the licensed game
 * files. `npm run test:offline` sets NEURO_COASTER_OFFLINE and skips these,
 * so every other test in the same file still runs where there is no game.
 * A plain `npm test` never skips for a missing game: the test fails instead.
 *
 * Pass a scenario from an expansion pack to also skip the test when that
 * pack is not installed.
 */
export function needsGame(expansionScenario?: string): { skip: string | false } {
  if (process.env.NEURO_COASTER_OFFLINE === "1") return { skip: "needs the game" };
  if (expansionScenario && !existsSync(expansionScenario)) {
    return { skip: path.basename(expansionScenario) + " is not installed" };
  }
  return { skip: false };
}
