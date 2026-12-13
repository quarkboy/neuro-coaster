import assert from "node:assert/strict";
import { recordDirectActions, withMotorSession } from "../tests/helpers/motor-session.ts";

await withMotorSession(
  {
    agentId: "land-test",
    agentName: "Land Test",
    ipcPort: 21666,
    hostPort: 11666,
    userDir: "run/test-land-motor",
    scenario: "Asia - Japanese Coastal Reclaim.SC6",
  },
  async ({ client, engine }) => {
    const fallback = recordDirectActions(client);
    for (const kind of ["land", "rights"]) {
      const survey = await engine.manageLand({ action: "survey" });
      console.log(survey.message);
      const match = survey.message.match(new RegExp("#([0-9]+) " + kind + " 3×3"));
      assert.ok(match);
      const bought = await engine.manageLand({ action: "buy", quote: Number(match[1]), cap: 10000 });
      console.log(bought, fallback);
      assert.ok(bought.ok);
    }
    assert.deepEqual(fallback, []);
  },
);
