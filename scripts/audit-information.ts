/** Read-only SDK survey. Pass a populated .park to exercise staff, litter and ride reports.
 * Output contains game text, so keep captures out of version control. */
import assert from "node:assert/strict";
import path from "node:path";
import { withLiveDirector } from "../tests/helpers/live-session.ts";

await withLiveDirector({
  userDir: "run/audit-information", ipcPort: 21669, hostPort: 11669,
  scenarioPath: process.argv[2] ? path.resolve(process.argv[2]) : undefined,
}, async ({ srv }) => {
  const registration = await srv.waitForFrame(f => f.command === "actions/register");
  const actions = registration.data?.actions as { name: string; schema?: {properties?: {topic?: {enum: string[]}}} }[];
  const topics = actions.find(a => a.name === "inspect_park")?.schema?.properties?.topic?.enum;
  assert.ok(topics && topics.length > 0);
  for (const topic of topics) {
    const from = srv.frames.length;
    const id = "audit-" + topic;
    srv.sendAction(id, "inspect_park", {topic});
    const ack = await srv.waitForFrame(f => f.command === "action/result" && f.data?.id === id, from);
    assert.equal(ack.data?.success, true, String(ack.data?.message));
    const report = await srv.waitForFrame(f => f.command === "context" && f.data?.silent === true,
      srv.frames.indexOf(ack) + 1, 15000);
    assert.doesNotMatch(String(report.data?.message), /Failed to complete inspect_park/);
  }
  for (const frame of srv.frames) console.log(JSON.stringify(frame));
});
