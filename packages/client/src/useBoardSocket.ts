import { useEffect, useRef, useState } from "react";
import type { ClientMessage, ServerMessage } from "@connections/shared";
import type { Identity } from "./chatIdentity";

export type SocketStatus = "connecting" | "open" | "closed";

type Handlers = {
  onMessage: (msg: ServerMessage) => void;
};

/** Wraps a WebSocket connection to /ws/boards/:id with auto-reconnect
 *  (capped exponential backoff) and an outgoing `send` helper. The
 *  `hello` message is re-sent automatically on each open so peers
 *  always know who we are. */
export function useBoardSocket(
  boardId: string,
  identity: Identity,
  handlers: Handlers,
): {
  status: SocketStatus;
  send: (msg: ClientMessage) => void;
} {
  const [status, setStatus] = useState<SocketStatus>("connecting");
  const wsRef = useRef<WebSocket | null>(null);
  const identityRef = useRef(identity);
  identityRef.current = identity;
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  useEffect(() => {
    let stopped = false;
    let attempt = 0;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | undefined;

    const connect = () => {
      if (stopped) return;
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const url = `${proto}//${window.location.host}/ws/boards/${boardId}`;
      setStatus("connecting");
      ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        attempt = 0;
        setStatus("open");
        ws?.send(
          JSON.stringify({
            type: "hello",
            name: identityRef.current.name,
            color: identityRef.current.color,
          } satisfies ClientMessage),
        );
      };
      ws.onmessage = (e) => {
        try {
          const msg = JSON.parse(e.data as string) as ServerMessage;
          handlersRef.current.onMessage(msg);
        } catch {
          // ignore malformed
        }
      };
      ws.onclose = () => {
        // Only clear the shared ref if we're still the current socket.
        // In React 18 StrictMode the first effect's cleanup closes its
        // ws *after* the second effect has already opened a fresh one
        // and assigned it to wsRef.current — unconditionally clearing
        // here would nuke the working socket and silently break sends.
        if (wsRef.current === ws) wsRef.current = null;
        if (stopped) return;
        setStatus("closed");
        attempt += 1;
        const delay = Math.min(1000 * 2 ** attempt, 15_000);
        reconnectTimer = window.setTimeout(connect, delay);
      };
      ws.onerror = () => {
        try {
          ws?.close();
        } catch {
          // ignore
        }
      };
    };

    connect();

    return () => {
      stopped = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      try {
        ws?.close();
      } catch {
        // ignore
      }
    };
  }, [boardId]);

  const send = (msg: ClientMessage) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  };

  return { status, send };
}
