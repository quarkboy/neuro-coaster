import assert from "node:assert/strict";
import test from "node:test";
import { draftMessages, optionMessages, returnAdvice } from "../packages/orchestrator/src/coaster/messages.ts";
import {
  buildMessages,
  landscapeMessages,
  siteMessages,
  staffMessages,
} from "../packages/orchestrator/src/director/messages.ts";

/**
 * The sentences Neuro reads, checked as sentences. Each depends only on the
 * facts passed in, so the optional parts can be tried one by one.
 */

test("build results say what was built, for how much, and name the theme only when there is one", () => {
  const base = { name: "Twister", rideId: 4, costTenths: 12345 };
  assert.equal(
    buildMessages.built({ ...base, kind: "attraction" }),
    'Built and opened "Twister" (#4) for $1234.50 (already open).',
  );
  assert.equal(
    buildMessages.built({ ...base, kind: "transport ride", colorTheme: "neon" }),
    'Built and opened transport ride "Twister" (#4) for $1234.50 [neon theme] (already open).',
  );
  // A changed site reads the same for a ride and for a coaster station, so one pattern recognises both.
  const gone = /: the site changed and is no longer buildable\.$/;
  assert.match(buildMessages.siteGone("build", "Monorail", 2), gone);
  assert.match(buildMessages.siteGone("place custom coaster station for", "Junior Coaster", 1), gone);
  assert.equal(
    buildMessages.siteGone("build", "Carousel", 1, "Evil"),
    "Could not build Carousel at site #1: the site changed (edited by Evil) and is no longer buildable.",
  );
  assert.equal(buildMessages.failed("Twist", 3, undefined), "Could not build Twist at site #3: unknown error.");
});

test("site and catalog lines mention elevation, loops and a dueling partner only when they apply", () => {
  const flat = { x: 10, y: 12, pathDist: 2, score: 41.6 };
  assert.equal(siteMessages.flatRide({ ...flat, pathTiles: 76 }), "Tile (10,12), 76 new path tiles (site fit points=42)");
  assert.equal(siteMessages.flatRide(flat), "Tile (10,12), 2 tiles from path (site fit points=42)");
  assert.equal(
    siteMessages.flatRide({ ...flat, elevatedZ: 144 }),
    "Tile (10,12), 2 tiles from path (elevated Z=144) (site fit points=42)",
  );
  assert.equal(siteMessages.coasterOption({ rideName: "Looping", maxHeightFt: 120, loops: true }), "Looping (max 120ft, loops)");
  assert.equal(siteMessages.coasterOption({ rideName: "Junior", maxHeightFt: 40, loops: false }), "Junior (max 40ft)");
  assert.equal(siteMessages.parallelTo("Duel A", "Station at (1,2)"), 'Parallel to "Duel A" — Station at (1,2)');
});

test("landscaping results count what was done and add the Excitement change only when it is known", () => {
  const done = { where: "West zone", style: "trees", items: 8, costTenths: 4000 };
  assert.equal(landscapeMessages.decorated(done), "Decorated West zone (trees, 8 items) for $400.");
  assert.equal(
    landscapeMessages.decorated({ ...done, excitement: { before: 512, after: 547 } }),
    "Decorated West zone (trees, 8 items) for $400 (Excitement 5.12 -> 5.47).",
  );
  assert.equal(
    landscapeMessages.cannotDecorate("West zone", undefined, ["auto", "trees"]),
    "Could not decorate West zone. Available styles: auto, trees.",
  );
  assert.equal(landscapeMessages.budgetTooLow(990, 1000), "Budget cap ($99) too low (needs $100).");
  assert.equal(staffMessages.hired("Mechanic", true), "Hired a new Mechanic and assigned park patrol zones.");
  assert.equal(staffMessages.hired("Mechanic", false), "Hired a new Mechanic.");
});

test("coaster draft results read correctly with every optional part on and off", () => {
  const ratings = { excitement: 612, intensity: 540, nausea: 302 };
  assert.equal(
    draftMessages.finished({ name: "Wild One", rideId: 9, opened: true, ratings: undefined }),
    'Finished & opened custom coaster "Wild One" (#9).',
  );
  assert.equal(
    draftMessages.finished({
      name: "Wild One",
      rideId: 9,
      opened: false,
      ratings,
      colorTheme: "goth",
      syncedWith: "Duel A",
      td6: { savedAs: "Wild One" },
    }),
    'Finished & placed in test mode custom coaster "Wild One" (#9) [E=6.12 I=5.40 N=3.02] [goth theme]. Synchronized with "Duel A". Saved as "Wild One" in the prebuilt_coaster list.',
  );
  assert.match(
    draftMessages.finished({ name: "W", rideId: 9, opened: true, ratings, td6: { skipped: "disabled" }, trainsRefused: true }),
    /\(\.td6 export skipped: disabled\) Train settings were not fully applied\./,
  );
  assert.equal(draftMessages.undone(1, 3), "Undid 1 section (3 pieces removed).");
  assert.equal(draftMessages.undone(2, 7), "Undid 2 sections (7 pieces removed).");
  assert.equal(draftMessages.added("Small drop", true), "Added Small drop — circuit is now closed!");
  assert.equal(optionMessages.macroPreview({ exitSpeedMph: 31.6, relHeightFt: -12, pieces: 4 }), "exit 32 mph, -12ft, 4 pcs");
  assert.equal(optionMessages.macroPreview({ exitSpeedMph: 8, relHeightFt: 20, pieces: 2 }), "exit 8 mph, +20ft, 2 pcs");
});

test("automatic returns flag long straights and disproportionate routes without treating brakes as flats", () => {
  const flats = Array(8).fill({ type: 0 });
  const brake = { type: 99 };
  assert.match(returnAdvice(flats, 60), /8 straight flat tiles/);
  assert.equal(returnAdvice([...flats.slice(1), brake, ...flats.slice(1)], 20), "");
  const winding = Array(10).fill([{ type: 43 }, { type: 0 }]).flat();
  assert.match(returnAdvice(winding, 40), /long automatic return/);
  assert.equal(returnAdvice(winding, 41), "");
});
