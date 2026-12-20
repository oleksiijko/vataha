import {
  type BusEventFrame,
  clientFrameSchema,
  type ServerFrame,
  WS_UNAUTHORIZED,
} from "@shared/contracts";
import type { Server, ServerWebSocket, WebSocketHandler } from "bun";
import type { Bus } from "../bus";
import { matchesAppToken } from "./auth";

export const WS_AUTH_TIMEOUT_MS = 5_000;
const MAX_CLIENT_FRAME_BYTES = 64 * 1024;
const GLOBAL_TOPIC = "global";
const taskTopic = (taskId: string) => `task:${taskId}`;
const sessionTopic = (sessionId: string) => `session:${sessionId}`;

export interface SocketData {
  authed: boolean;
  authTimer: ReturnType<typeof setTimeout> | null;
}

export interface WsHub {
  websocket: WebSocketHandler<SocketData>;
  /** Upgrades a /ws request; false when it is not a WebSocket handshake. */
  upgrade(req: Request, server: Server<SocketData>): boolean;
  /** Gives the hub the server it publishes through; called once after Bun.serve. */
  attach(server: Server<SocketData>): void;
  /** Signed-in clients: windows of the app that are open now. */
  clients(): number;
  /** Stops forwarding bus events. */
  close(): void;
}

/** The session a frame belongs to; null for frames every client gets. */
function sessionOf(frame: BusEventFrame): string | null {
  switch (frame.t) {
    case "item.upsert":
      return frame.item.sessionId;
    case "item.delta":
      return frame.sessionId;
    case "turn.updated":
      return frame.turn.sessionId;
    default:
      return null;
  }
}

/**
 * The single WebSocket at /ws. A client authenticates with its first frame, then receives
 * every global bus event, plus the events of the sessions it watches.
 */
export function createWsHub(options: {
  bus: Bus;
  token: string;
  browserToken?: string;
  taskForSession?: (sessionId: string) => string | null;
}): WsHub {
  let server: Server<SocketData> | null = null;

  const unsubscribe = options.bus.onAny((frame) => {
    const sessionId = sessionOf(frame);
    server?.publish(sessionId ? sessionTopic(sessionId) : GLOBAL_TOPIC, JSON.stringify(frame));
    const taskId = sessionId ? options.taskForSession?.(sessionId) : null;
    if (taskId) {
      server?.publish(
        taskTopic(taskId),
        JSON.stringify({ t: "task.event", taskId, event: frame } satisfies ServerFrame),
      );
    }
  });

  const send = (ws: ServerWebSocket<SocketData>, frame: ServerFrame) =>
    ws.send(JSON.stringify(frame));
  const refuse = (ws: ServerWebSocket<SocketData>, error: string) => {
    send(ws, { t: "error", error });
    ws.close(WS_UNAUTHORIZED, "Unauthorized");
  };

  return {
    websocket: {
      maxPayloadLength: MAX_CLIENT_FRAME_BYTES,
      open(ws) {
        ws.data.authTimer = setTimeout(() => refuse(ws, "No auth frame"), WS_AUTH_TIMEOUT_MS);
      },
      message(ws, raw) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(typeof raw === "string" ? raw : raw.toString("utf8"));
        } catch {
          parsed = undefined;
        }
        const result = clientFrameSchema.safeParse(parsed);
        if (!ws.data.authed) {
          if (
            result.success &&
            result.data.t === "auth" &&
            matchesAppToken(result.data.token, options.token, options.browserToken)
          ) {
            ws.data.authed = true;
            if (ws.data.authTimer) clearTimeout(ws.data.authTimer);
            ws.data.authTimer = null;
            ws.subscribe(GLOBAL_TOPIC);
            send(ws, { t: "ready" });
          } else {
            refuse(ws, "Missing or wrong token");
          }
          return;
        }
        if (!result.success) {
          send(ws, { t: "error", error: "Unreadable frame" });
          return;
        }
        const frame = result.data;
        if (frame.t === "watch") ws.subscribe(sessionTopic(frame.sessionId));
        if (frame.t === "unwatch") ws.unsubscribe(sessionTopic(frame.sessionId));
        if (frame.t === "watch.task") {
          ws.subscribe(taskTopic(frame.taskId));
          send(ws, { t: "task.watched", taskId: frame.taskId, watchId: frame.watchId });
        }
        if (frame.t === "unwatch.task") ws.unsubscribe(taskTopic(frame.taskId));
      },
      close(ws) {
        if (ws.data.authTimer) clearTimeout(ws.data.authTimer);
      },
    },
    upgrade(req, srv) {
      return srv.upgrade(req, { data: { authed: false, authTimer: null } });
    },
    attach(srv) {
      server = srv;
    },
    clients: () => server?.subscriberCount(GLOBAL_TOPIC) ?? 0,
    close() {
      unsubscribe();
    },
  };
}
