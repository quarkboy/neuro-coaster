/** Test-only preload. Record successful named widget gestures, never text or park data. */
import { appendFileSync } from "node:fs";
import { basename } from "node:path";
import { Choreographer } from "../packages/orchestrator/src/motor/choreographer.ts";

const output = process.env.MOTOR_TRACE;
if (!output) throw new Error("Set MOTOR_TRACE to a JSON lines output file.");
const scenario = basename(process.argv[1]!).replace(/^test-|\-motor\.ts$/g, "");
const click = Choreographer.prototype.clickWidget;
Choreographer.prototype.clickWidget = async function (...args) {
  const ok = await click.apply(this, args);
  if (ok) appendFileSync(output, JSON.stringify([scenario, args[0], args[2]]) + "\n");
  return ok;
};
