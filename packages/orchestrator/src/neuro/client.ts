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
  private readonly wsUrl: string;
  private readonly game: string;
  private readonly reconnectDelayMs: number;
  private readonly handshakeTimeoutMs: number;
  private readonly maxQueuedContexts: number;
  private readonly onShutdownGraceful?: (wantsShutdown: boolean) => void;
  private readonly log: (msg: string) => void;

  private socket: WebSocket | null = null;
  private closed = false;
  private reconnectTimer: NodeJS.Timeout | undefined;
  private activeActions = new Map<string, NeuroActionDef>();
  private activeForce: ActiveForce | null = null;
  // SDK v1 has no cancellation message. A local dismissal does not retire
  // the prompt on the peer until a matching action succeeds or it reconnects.
  private sentForce: ActiveForce | null = null;
  private pendingActions = new Map<string, ActiveForce | null>();
  private wantsShutdown = false;
  private actionHandlers = new Set<ActionHandler>();
  private reconnectListeners = new Set<() => void>();
  private queuedContexts: Array<{ message: string | (() => string); silent: boolean }> = [];
  private hasConnectedOnce = false;
  private connectResolve: (() => void) | null = null;

  constructor(options: NeuroClientOptions) {
    this.wsUrl = options.wsUrl;
    this.game = options.game ?? "RollerCoaster Tycoon 2";
    this.reconnectDelayMs = options.reconnectDelayMs ?? 1200;
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? 8000;
    this.maxQueuedContexts = Math.max(1, options.maxQueuedContexts ?? 20);
    this.onShutdownGraceful = options.onShutdownGraceful;
    this.log = options.onLog ?? (() => {});
  }

  isConnected(): boolean {
    return this.socket !== null && this.socket.readyState === WebSocket.OPEN;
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
      this.connectResolve = resolve;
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

    sock.on("open", () => {
      if (this.closed) {
        sock.close();
        return;
      }
      this.sendRaw("startup");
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
      const res = this.connectResolve;
      this.connectResolve = null;
      if (res) res();
      if (isReconnect) {
        for (const listener of this.reconnectListeners) {
          try {
            listener();
          } catch (err) {
            this.log(`Reconnect listener error: ${errorText(err)}`);
          }
        }
      }
    });

    sock.on("message", (raw) => {
      this.handleRawMessage(raw.toString("utf8"));
    });

    sock.on("error", (err) => {
      this.log(`Neuro SDK error: ${err.message}`);
    });

    sock.on("close", () => {
      if (this.socket === sock) {
        this.socket = null;
      }
      this.pendingActions.clear();
      this.sentForce = null;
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
      this.pendingActions.set(data.id, answering);
      if (answering && answering !== this.activeForce) {
        // Failure tells Neuro to retry the obsolete prompt indefinitely.
        this.sendActionResult(data.id, true, "That prompt has expired. No change was made.");
        return;
      }
      let parsedArgs: unknown = {};
      if (typeof data.data === "string" && data.data.trim() !== "") {
        try {
          parsedArgs = JSON.parse(data.data);
        } catch {
          this.sendActionResult(data.id, false, "Arguments must be valid JSON.");
          return;
        }
      }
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
    const answering = this.pendingActions.get(id);
    if (!this.pendingActions.delete(id) || !this.isConnected()) return;
    this.sendRaw("action/result", { id, success, message });
    if (success && answering && answering === this.sentForce) {
      this.sentForce = null;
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
        this.activeForce = null;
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
  }

  hasActiveForce(): boolean {
    return this.activeForce !== null || this.sentForce !== null;
  }

  getActiveActionNames(): string[] {
    return [...this.activeActions.keys()];
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.reconnectTimer);
    this.pendingActions.clear();
    this.sentForce = null;
    this.queuedContexts = [];
    this.reconnectListeners.clear();
    this.clearForce();
    if (this.connectResolve) {
      const res = this.connectResolve;
      this.connectResolve = null;
      res();
    }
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
