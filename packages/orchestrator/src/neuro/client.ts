import { TokenUsage } from "./token-usage.ts";
import WebSocket from "ws";
import { errorText } from "../errors.ts";
import type {
  NeuroActionCall,
  NeuroActionDef,
  NeuroClientOptions,
  NeuroForceOptions,
  NeuroForcePriority,
} from "./types.ts";

export type ActionHandler = (call: NeuroActionCall) => void | Promise<void>;

interface ActiveForce {
  actionNames: string[];
  state: string;
  query: string;
  ephemeralContext: boolean;
  priority: NeuroForcePriority;
  timer?: NodeJS.Timeout;
  onTimeout?: () => void | Promise<void>;
}

export class NeuroClient {
  readonly tokens = new TokenUsage();
  private readonly wsUrl: string;
  private readonly game: string;
  private readonly reconnectDelayMs: number;
  private readonly staleForceGraceMs: number;
  private staleForceTimer?: NodeJS.Timeout;
  private readonly handshakeTimeoutMs: number;
  private readonly maxQueuedContexts: number;
  private readonly onShutdownGraceful?: (wantsShutdown: boolean) => void;
  private readonly log: (msg: string) => void;

  private socket: WebSocket | null = null;
  private closed = false;
  private finishStartup?: () => void;
  private reconnectTimer: NodeJS.Timeout | undefined;
  private activeActions = new Map<string, NeuroActionDef>();
  private activeForce: ActiveForce | null = null;
  // SDK v1 has no cancellation message. A local dismissal does not retire
  // the prompt on the peer until a matching action succeeds or it reconnects.
  private sentForce: ActiveForce | null = null;
  private pendingActions = new Map<string, { answering: ActiveForce | null; name: string; args: unknown }>();
  private lastFailure?: { key: string; count: number };
  private wantsShutdown = false;
  private actionHandlers = new Set<ActionHandler>();
  private reconnectListeners = new Set<() => void>();
  private queuedContexts: Array<{ message: string | (() => string); silent: boolean }> = [];
  private hasConnectedOnce = false;
  private readonly connectWaiters: Array<() => void> = [];

  constructor(options: NeuroClientOptions) {
    this.wsUrl = options.wsUrl;
    this.game = options.game ?? "RollerCoaster Tycoon 2";
    this.reconnectDelayMs = options.reconnectDelayMs ?? 1200;
    this.staleForceGraceMs = options.staleForceGraceMs ?? 10_000;
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? 8000;
    this.maxQueuedContexts = Math.max(1, options.maxQueuedContexts ?? 20);
    this.onShutdownGraceful = options.onShutdownGraceful;
    this.log = options.onLog ?? (() => {});
  }

  isConnected(): boolean {
    return !this.finishStartup && this.socket !== null && this.socket.readyState === WebSocket.OPEN;
  }

  onAction(handler: ActionHandler): () => void {
    this.actionHandlers.add(handler);
    return () => {
      this.actionHandlers.delete(handler);
    };
  }

  onReconnect(listener: () => void): () => void {
    this.reconnectListeners.add(listener);
    return () => {
      this.reconnectListeners.delete(listener);
    };
  }

  connect(): Promise<void> {
    if (this.closed) {
      return Promise.reject(new Error("NeuroClient is closed"));
    }
    if (this.isConnected()) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.connectWaiters.push(resolve);
      this.openSocket();
    });
  }

  private openSocket(): void {
    if (this.closed) return;
    if (this.socket && (this.socket.readyState === WebSocket.CONNECTING || this.socket.readyState === WebSocket.OPEN)) {
      return;
    }

    const sock = new WebSocket(this.wsUrl, {
      handshakeTimeout: this.handshakeTimeoutMs,
      perMessageDeflate: false,
    });
    this.socket = sock;

    let registrationTimer: NodeJS.Timeout | undefined;
    const register = () => {
      if (this.socket !== sock || sock.readyState !== WebSocket.OPEN || this.closed) return;
      clearTimeout(registrationTimer);
      this.finishStartup = undefined;
      const registered = [...this.activeActions.values()];
      if (registered.length > 0) {
        this.sendRaw("actions/register", { actions: registered });
      }
      if (this.queuedContexts.length > 0) {
        for (const queued of this.queuedContexts.splice(0)) {
          this.sendContext(queued.message, queued.silent);
        }
      }
      this.flushForce();
      const isReconnect = this.hasConnectedOnce;
      this.hasConnectedOnce = true;
      for (const resolve of this.connectWaiters.splice(0)) resolve();
      if (isReconnect) {
        for (const listener of this.reconnectListeners) {
          try {
            listener();
          } catch (err) {
            this.log(`Reconnect listener error: ${errorText(err)}`);
          }
        }
      }
    };

    sock.on("open", () => {
      if (this.closed) return sock.close();
      this.sendRaw("startup");
      if (!this.activeActions.size) return register();
      // Gary asks for the entire catalog shortly after startup. Answer that
      // request once, or register proactively for peers that never ask.
      this.finishStartup = register;
      registrationTimer = setTimeout(register, 500);
    });

    sock.on("message", (raw) => {
      this.handleRawMessage(raw.toString("utf8"));
    });

    sock.on("error", (err) => {
      this.log(`Neuro SDK error: ${err.message}`);
    });

    sock.on("close", () => {
      clearTimeout(registrationTimer);
      if (this.socket === sock) {
        this.finishStartup = undefined;
        this.socket = null;
      }
      this.pendingActions.clear();
      this.lastFailure = undefined;
      this.releaseSentForce();
      if (!this.closed) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = setTimeout(() => {
          this.openSocket();
        }, this.reconnectDelayMs);
        this.reconnectTimer.unref();
      }
    });
  }

  private handleRawMessage(raw: string): void {
    let msg: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== "object" || parsed === null) return;
      msg = parsed as Record<string, unknown>;
    } catch {
      return;
    }

    if (this.finishStartup && msg.command !== "startup") {
      this.finishStartup();
      if (msg.command === "actions/reregister_all") return;
    }
    if (msg.command === "actions/reregister_all") {
      const actions = [...this.activeActions.values()];
      if (actions.length > 0) {
        this.sendRaw("actions/register", { actions });
      }
      return;
    }

    if (msg.command === "shutdown/graceful") {
      const data = msg.data as Record<string, unknown> | undefined;
      this.wantsShutdown = Boolean(data?.wants_shutdown);
      this.onShutdownGraceful?.(this.wantsShutdown);
      return;
    }

    if (msg.command === "action") {
      const data = msg.data as Record<string, unknown> | undefined;
      if (!data || typeof data.id !== "string" || typeof data.name !== "string") {
        return;
      }
      const answering = this.sentForce?.actionNames.includes(data.name) ? this.sentForce : null;
      const pending = { answering, name: data.name, args: data.data };
      this.pendingActions.set(data.id, pending);
      if (answering && answering !== this.activeForce) {
        // Failure tells Neuro to retry the obsolete prompt indefinitely.
        this.sendActionResult(data.id, true, "That prompt has expired. No change was made.");
        return;
      }
      let parsedArgs: unknown = typeof data.data === "string" ? {} : data.data ?? {};
      if (typeof data.data === "string" && data.data.trim() !== "") {
        try {
          parsedArgs = JSON.parse(data.data);
        } catch {
          this.sendActionResult(data.id, false, "Arguments must be valid JSON.");
          return;
        }
      }
      pending.args = parsedArgs;
      const call: NeuroActionCall = {
        id: data.id,
        name: data.name,
        rawArgs: parsedArgs,
      };
      for (const handler of this.actionHandlers) {
        void Promise.resolve(handler(call)).catch((err) => {
          this.log(`Action handler error: ${errorText(err)}`);
        });
      }
    }
  }

  private sendRaw(command: string, data?: Record<string, unknown>): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return;
    }
    const frame = data !== undefined ? { game: this.game, command, data } : { game: this.game, command };
    this.socket.send(JSON.stringify(frame));
    this.tokens.record(command, data);
  }

  private flushForce(): void {
    const force = this.activeForce;
    if (!force || this.sentForce || this.pendingActions.size || !this.isConnected()) return;
    this.sentForce = force;
    this.sendRaw("actions/force", {
      action_names: force.actionNames,
      state: force.state,
      query: force.query,
      ephemeral_context: force.ephemeralContext,
      priority: force.priority,
    });
  }

  setActions(nextActions: NeuroActionDef[]): void {
    const nextMap = new Map<string, NeuroActionDef>();
    for (const a of nextActions) {
      nextMap.set(a.name, a);
    }

    const toUnregister: string[] = [];
    for (const existingName of this.activeActions.keys()) {
      if (!nextMap.has(existingName)) {
        toUnregister.push(existingName);
      }
    }

    const toRegister: NeuroActionDef[] = [];
    for (const [name, def] of nextMap.entries()) {
      const prev = this.activeActions.get(name);
      if (!prev) {
        toRegister.push(def);
      } else if (JSON.stringify(prev) !== JSON.stringify(def)) {
        // Neuro SDK v1 ignores registering an already-registered name; unregister first to replace cleanly.
        toUnregister.push(name);
        toRegister.push(def);
      }
    }

    this.activeActions = nextMap;
    this.tokens.setCatalog([...nextMap.values()]);

    if (this.isConnected()) {
      if (toUnregister.length > 0) {
        this.sendRaw("actions/unregister", { action_names: toUnregister });
      }
      if (toRegister.length > 0) {
        this.sendRaw("actions/register", { actions: toRegister });
      }
    }
  }

  /** A deferred message can respect the current disclosure setting on reconnect. */
  sendContext(message: string | (() => string), silent = true): void {
    if (this.closed) return;
    if (!this.isConnected()) {
      this.queuedContexts.push({ message, silent });
      if (this.queuedContexts.length > this.maxQueuedContexts) {
        this.queuedContexts.shift();
      }
      return;
    }
    this.sendRaw("context", { message: typeof message === "string" ? message : message(), silent });
  }

  sendActionResult(id: string, success: boolean, message: string): void {
    const pending = this.pendingActions.get(id);
    if (!pending || !this.pendingActions.delete(id) || !this.isConnected()) return;
    const { answering, name, args } = pending;
    // Compare flat SDK arguments independently of field order and request ID.
    // Always answer, including forced choices. A rejection must never clear a force.
    if (success) this.lastFailure = undefined;
    else {
      const fields = args && typeof args === "object" && !Array.isArray(args)
        ? Object.keys(args).sort().map(k => [k, (args as Record<string, unknown>)[k]]) : args;
      const key = JSON.stringify([name, fields, message]);
      const count = this.lastFailure?.key === key ? this.lastFailure.count + 1 : 1;
      this.lastFailure = { key, count };
      if (count === 2) this.log(`Repeated SDK rejection for ${name}: ${message}`);
      if (count >= 2) message = `Unchanged request failed ${count} times. ${message} Change the arguments or choose another action.`;
    }
    this.sendRaw("action/result", { id, success, message });
    if (success && answering && answering === this.sentForce) {
      this.releaseSentForce();
      if (this.activeForce === answering) this.clearForce();
    }
    this.flushForce();
  }

  getWantsShutdown(): boolean {
    return this.wantsShutdown;
  }

  sendShutdownReady(): void {
    if (!this.isConnected()) return;
    this.sendRaw("shutdown/ready");
  }

  forceActions(opts: NeuroForceOptions): void {
    const current = this.activeForce;
    if (current && current.query === opts.query &&
        current.actionNames.length === opts.actionNames.length &&
        current.actionNames.every((name, i) => name === opts.actionNames[i])) {
      // Refresh presentation for deferred delivery or reconnect. Never restart
      // the deadline or issue a second force for an outstanding choice.
      current.state = opts.state;
      return;
    }
    this.clearForce();
    const force: ActiveForce = {
      actionNames: [...opts.actionNames],
      state: opts.state,
      query: opts.query,
      ephemeralContext: opts.ephemeralContext ?? true,
      priority: opts.priority ?? "low",
      onTimeout: opts.onTimeout,
    };

    if (opts.timeoutMs && opts.timeoutMs > 0) {
      force.timer = setTimeout(() => {
        if (this.activeForce !== force) return;
        this.clearForce();
        if (force.onTimeout) {
          void Promise.resolve(force.onTimeout()).catch((err) => {
            this.log(`Force timeout callback error: ${errorText(err)}`);
          });
        }
      }, opts.timeoutMs);
      force.timer.unref();
    }

    this.activeForce = force;
    this.flushForce();
  }

  clearForce(): void {
    if (this.activeForce?.timer) {
      clearTimeout(this.activeForce.timer);
    }
    this.activeForce = null;
    this.scheduleStaleForceRecovery();
  }

  private releaseSentForce(): void {
    clearTimeout(this.staleForceTimer);
    this.staleForceTimer = undefined;
    this.sentForce = null;
  }

  // A peer can exhaust its retries without telling us. Never send a second
  // force on that connection. Reconnect to replay only the current choice.
  private scheduleStaleForceRecovery(): void {
    if (!this.sentForce || this.staleForceTimer) return;
    this.staleForceTimer = setTimeout(() => {
      this.staleForceTimer = undefined;
      if (!this.sentForce || this.sentForce === this.activeForce || !this.isConnected()) return;
      if (this.pendingActions.size) return this.scheduleStaleForceRecovery();
      this.log("Retired SDK prompt unanswered. Reconnecting to restore decisions.");
      this.socket?.close(1000, "Retired prompt expired");
    }, this.staleForceGraceMs);
    this.staleForceTimer.unref();
  }

  hasActiveForce(): boolean {
    return this.activeForce !== null || this.sentForce !== null;
  }

  getActiveActionNames(): string[] {
    return [...this.activeActions.keys()];
  }

  close(): void {
    this.closed = true;
    this.finishStartup = undefined;
    clearTimeout(this.reconnectTimer);
    this.pendingActions.clear();
    this.releaseSentForce();
    this.queuedContexts = [];
    this.reconnectListeners.clear();
    this.clearForce();
    for (const resolve of this.connectWaiters.splice(0)) resolve();
    if (this.socket) {
      try {
        this.socket.close();
      } catch {
        // Ignore close errors.
      }
      this.socket = null;
    }
  }
}
