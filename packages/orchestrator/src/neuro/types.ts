export interface NeuroActionSchema {
  type: "object";
  properties: Record<string, unknown>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface NeuroActionDef {
  name: string;
  description: string;
  schema?: NeuroActionSchema;
}

export interface NeuroActionCall {
  id: string;
  name: string;
  rawArgs: unknown;
}

export type NeuroForcePriority = "low" | "medium" | "high" | "critical";

export interface NeuroForceOptions {
  actionNames: string[];
  state: string;
  query: string;
  ephemeralContext?: boolean;
  priority?: NeuroForcePriority;
  timeoutMs?: number;
  onTimeout?: () => void | Promise<void>;
}

export interface NeuroClientOptions {
  wsUrl: string;
  game?: string;
  reconnectDelayMs?: number;
  handshakeTimeoutMs?: number;
  /** Allow late answers to retired prompts before resetting the SDK connection. */
  staleForceGraceMs?: number;
  /** Maximum number of unsent context messages kept while disconnected (default 20). */
  maxQueuedContexts?: number;
  onShutdownGraceful?: (wantsShutdown: boolean) => void;
  onLog?: (msg: string) => void;
}
