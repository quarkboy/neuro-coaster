import { PROTOCOL_VERSION } from "@neuro-coaster/protocol";
import { IpcClient } from "../bridge/ipc-client.ts";
import type { AppConfig } from "../config.ts";
import type { MotorStatus } from "../console/controller.ts";
import { MotorEngine } from "../motor/engine.ts";
import { MotorStage } from "../motor/motor-stage.ts";
import type { SettingsStore } from "../settings.ts";
import { HeadlessStage, type Stage } from "../stage/stage.ts";
import type { WorldModel } from "../world/world-model.ts";

interface RuntimeOptions {
  config: AppConfig;
  headless: boolean;
  launch?: { ipcPort?: number };
  ipcRequestTimeoutMs?: number;
}

export function createGameClient(options: RuntimeOptions) {
  return new IpcClient({
    host: options.config.ipcHost,
    port: options.launch?.ipcPort ?? options.config.ipcPort,
    ...(options.ipcRequestTimeoutMs ? { requestTimeoutMs: options.ipcRequestTimeoutMs } : {}),
  });
}

export async function connectAgent(ipc: IpcClient, world: WorldModel, agentId: string, agentName: string) {
  await ipc.connect();
  const ping = await ipc.ping();
  if (ping.protocolVersion !== PROTOCOL_VERSION) {
    throw new Error(
      `Plugin speaks IPC protocol v${ping.protocolVersion}, orchestrator expects v${PROTOCOL_VERSION}. Run "npm run build:plugin".`,
    );
  }
  await ipc.registerAgent({ agentId, agentName });
  world.attach();
  return ping;
}

/** One cursor per game. In versus mode the primary world becomes available after stage creation. */
export function createPresentation(
  ipc: IpcClient, headless: boolean, settings: SettingsStore,
  getWorld: () => WorldModel | undefined, log: (message: string) => void,
) {
  const motor = new MotorEngine({ client: ipc, getSpeed: () => settings.get().motorSpeed });
  const stage: Stage = headless
    ? new HeadlessStage()
    : new MotorStage(ipc, motor, {
        getParkBounds: () => getWorld()?.peekGrid()?.getOwnedBounds() ?? null,
        onNote: log,
      });
  async function initMotor() {
    if (headless) return;
    const capabilities = await motor.init();
    log(capabilities.available
      ? `Motor available (neuroMotor v${capabilities.version})`
      : `No motor (${capabilities.reason ?? "unknown"}). Using the plain viewport stage.`);
  }
  function getMotorStatus(): MotorStatus {
    if (!motor.available) return { state: "off", reason: motor.unavailableReason ?? "unknown" };
    const detail = { version: motor.version, management: motor.canOperate };
    if (motor.speed === 0) return { state: "instant", ...detail };
    return { state: motor.busy ? "working" : "ready", ...detail };
  }
  return { stage, motor, initMotor, getMotorStatus };
}
