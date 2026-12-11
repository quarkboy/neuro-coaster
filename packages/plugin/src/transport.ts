import {
  PROTOCOL_VERSION,
  encodeIpcLine,
  parseIpcLine,
  type IpcEvent,
  type IpcEventMap,
  type IpcEventName,
  type IpcRequest,
  type IpcResponse,
} from "@neuro-coaster/protocol";

export type RequestHandler = (
  req: IpcRequest,
  reply: (res: IpcResponse) => void,
  clientId: number,
) => void;

/**
 * Localhost-only NDJSON TCP listener bridging OpenRCT2 to the external orchestrator.
 */
export class PluginTransport {
  private server: Listener | null = null;
  private clients: Socket[] = [];
  private nextClientId = 1;

  start(port: number, onRequest: RequestHandler, onDisconnect?: (clientId: number) => void): void {
    const server = network.createListener();
    this.server = server;

    server.on("connection", (conn: Socket) => {
      const clientId = this.nextClientId++;
      this.clients.push(conn);
      let buf = "";
      let removed = false;

      conn.on("data", (chunk: string) => {
        buf += chunk;
        let nl = buf.indexOf("\n");
        while (nl !== -1) {
          const rawLine = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          nl = buf.indexOf("\n");

          if (!rawLine.trim()) {
            continue;
          }

          let req: IpcRequest;
          try {
            const msg = parseIpcLine(rawLine);
            if (msg.type !== "req") {
              continue;
            }
            req = msg;
          } catch (err) {
            const errRes: IpcResponse = {
              v: PROTOCOL_VERSION,
              type: "res",
              id: -1,
              ok: false,
              error: {
                code: "BAD_REQUEST",
                message: err instanceof Error ? err.message : String(err),
              },
            };
            conn.write(encodeIpcLine(errRes));
            continue;
          }

          onRequest(
            req,
            (res) => {
              try {
                conn.write(encodeIpcLine(res));
              } catch {
                // Ignore writes to a disconnected client socket.
              }
            },
            clientId,
          );
        }
      });

      const removeClient = (): void => {
        if (removed) return;
        removed = true;
        this.clients = this.clients.filter((c) => c !== conn);
        onDisconnect?.(clientId);
      };
      conn.on("close", removeClient);
      conn.on("error", removeClient);
    });

    server.listen(port, "127.0.0.1");
  }

  hasClients(): boolean {
    return this.clients.length > 0;
  }

  broadcastEvent<E extends IpcEventName>(event: E, payload: IpcEventMap[E]): void {
    if (this.clients.length === 0) {
      return;
    }
    const line = encodeIpcLine({
      v: PROTOCOL_VERSION,
      type: "evt",
      event,
      payload,
    } as IpcEvent);
    for (const client of this.clients) {
      try {
        client.write(line);
      } catch {
        // Disconnected clients are cleaned up by close/error handlers.
      }
    }
  }

  stop(): void {
    if (this.server) {
      try {
        this.server.close();
      } catch {
        // Ignore close errors during teardown.
      }
      this.server = null;
    }
    this.clients = [];
  }
}
