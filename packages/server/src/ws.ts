/**
 * WebSocket route /ws/boards/:id. One socket per browser tab. Handlers
 * are server-authoritative for state changes; selection is pure presence
 * (broadcast to peers, never persisted, never replayed on reconnect).
 *
 * Heartbeat: 30s ping; 3 missed pongs terminate. Generous because macOS
 * App Nap throttles backgrounded tabs and we'd rather have a lingering
 * ghost for ~2 minutes than spurious "X joined" feedbacks on every
 * cell phone wifi blip.
 */

import type { FastifyInstance } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import type { WebSocket } from "ws";
import type {
  ChatMessage,
  ClientMessage,
  Identity,
  ServerMessage,
} from "@connections/shared";
import { evaluateGuess, toFoundGroup } from "./connections.js";
import type { BoardStore, StoredBoard } from "./store.js";

export type WsDeps = {
  db: DatabaseSync;
  store: BoardStore;
  heartbeatIntervalMs?: number;
  missedPongTolerance?: number;
};

/** Per-socket state. Lives in a WeakMap so we don't have to clean up
 *  on close — the entry vanishes when the socket is GC'd. */
type PerSocket = {
  boardId: string;
  identity: Identity | null;
  selection: string[];
  missedPongs: number;
};

const CHAT_MAX_LEN = 1000;

export function registerWsRoutes(app: FastifyInstance, deps: WsDeps): void {
  const heartbeatMs = deps.heartbeatIntervalMs ?? 30_000;
  const pongTolerance = deps.missedPongTolerance ?? 3;
  const perSocket = new WeakMap<WebSocket, PerSocket>();

  app.get<{ Params: { id: string } }>(
    "/ws/boards/:id",
    { websocket: true },
    (socket, req) => {
      const boardId = req.params.id;
      const entry = deps.store.attachSocket(boardId, socket);
      if (!entry) {
        // No such board — close cleanly with a 4404 (app-defined code).
        try {
          socket.close(4404, "no such board");
        } catch {
          // ignore
        }
        return;
      }
      const state: PerSocket = {
        boardId,
        identity: null,
        selection: [],
        missedPongs: 0,
      };
      perSocket.set(socket, state);

      send(socket, { type: "snapshot", snapshot: entry.row.snapshot });

      const heartbeat = setInterval(() => {
        if (state.missedPongs >= pongTolerance) {
          try {
            socket.terminate();
          } catch {
            // ignore
          }
          return;
        }
        state.missedPongs++;
        try {
          socket.ping();
        } catch {
          // ignore
        }
      }, heartbeatMs);
      socket.on("pong", () => {
        state.missedPongs = 0;
      });

      socket.on("message", (raw) => {
        let parsed: ClientMessage;
        try {
          parsed = JSON.parse(raw.toString()) as ClientMessage;
        } catch {
          return;
        }
        handleMessage(socket, state, entry, parsed, deps.store);
      });

      socket.on("close", () => {
        clearInterval(heartbeat);
        // Tell peers our presence frame is stale.
        if (state.identity) {
          broadcast(entry, { type: "peerLeft", color: state.identity.color }, socket);
        }
        deps.store.detachSocket(boardId, socket);
      });
    },
  );
}

function send(socket: WebSocket, msg: ServerMessage): void {
  try {
    socket.send(JSON.stringify(msg));
  } catch {
    // ignore — socket may be mid-close
  }
}

function broadcast(entry: StoredBoard, msg: ServerMessage, except?: WebSocket): void {
  const payload = JSON.stringify(msg);
  for (const ws of entry.sockets) {
    if (ws === except) continue;
    try {
      ws.send(payload);
    } catch {
      // ignore
    }
  }
}

function bumpVersion(entry: StoredBoard): number {
  entry.row.snapshot.version += 1;
  return entry.row.snapshot.version;
}

function handleMessage(
  socket: WebSocket,
  state: PerSocket,
  entry: StoredBoard,
  msg: ClientMessage,
  store: BoardStore,
): void {
  switch (msg.type) {
    case "hello": {
      if (typeof msg.name !== "string" || typeof msg.color !== "string") return;
      state.identity = { name: msg.name.slice(0, 40), color: msg.color.slice(0, 16) };
      return;
    }
    case "selectionChanged": {
      if (!Array.isArray(msg.tiles)) return;
      // Sanitize: at most 4 tiles, each a string from the board's tile set,
      // no duplicates, no already-found tile. Drop silently otherwise —
      // it's presence, not state, no reason to nack.
      const cleaned = cleanSelection(msg.tiles, entry);
      state.selection = cleaned;
      if (!state.identity) return;
      broadcast(
        entry,
        {
          type: "peerSelection",
          color: state.identity.color,
          name: state.identity.name,
          tiles: cleaned,
        },
        socket,
      );
      return;
    }
    case "deselectAll": {
      state.selection = [];
      if (!state.identity) return;
      broadcast(
        entry,
        { type: "peerSelection", color: state.identity.color, name: state.identity.name, tiles: [] },
        socket,
      );
      return;
    }
    case "submitGuess": {
      if (!Array.isArray(msg.tiles)) return;
      const tiles = cleanSelection(msg.tiles, entry);
      if (tiles.length !== 4) return;
      if (entry.row.snapshot.status !== "in_progress") return;
      const result = evaluateGuess(tiles, entry.row.groups);
      const ts = Date.now();
      if (result.kind === "correct") {
        const found = toFoundGroup(result);
        entry.row.snapshot.foundGroups.push(found);
        entry.row.snapshot.guesses.push({ tiles, result: "correct", level: result.level, ts });
        const version = bumpVersion(entry);
        broadcast(entry, {
          type: "groupFound",
          level: result.level,
          group: result.group,
          members: result.members,
          version,
          mistakes: entry.row.snapshot.mistakes,
        });
        if (entry.row.snapshot.foundGroups.length === 4) {
          entry.row.snapshot.status = "solved";
          broadcast(entry, { type: "puzzleSolved" });
        }
      } else {
        const wrongKind = result.kind === "oneAway" ? "oneAway" : "wrong";
        entry.row.snapshot.guesses.push({ tiles, result: wrongKind, ts });
        entry.row.snapshot.mistakes += 1;
        const version = bumpVersion(entry);
        broadcast(entry, {
          type: "wrongGuess",
          result: wrongKind,
          tiles,
          version,
          mistakes: entry.row.snapshot.mistakes,
        });
        if (entry.row.snapshot.mistakes >= 4) {
          entry.row.snapshot.status = "lost";
          const foundSet = new Set(entry.row.snapshot.foundGroups.map((g) => g.group));
          const remaining = entry.row.groups
            .filter((g) => !foundSet.has(g.group))
            .map(toFoundGroup);
          broadcast(entry, { type: "puzzleLost", revealedGroups: remaining });
        }
      }
      store.markDirty(entry.row.id);
      return;
    }
    case "chat": {
      if (typeof msg.text !== "string") return;
      const text = msg.text.slice(0, CHAT_MAX_LEN).trim();
      if (!text) return;
      if (!state.identity) return;
      const message: ChatMessage = {
        name: state.identity.name,
        color: state.identity.color,
        text,
        ts: Date.now(),
      };
      // Chat history is part of the snapshot's blast radius but lives
      // on its own column in the DB. For Phase 1 we keep an in-memory
      // log on the board row; persistence comes with auth in a later
      // phase. For now, broadcast and drop.
      broadcast(entry, { type: "chatMessage", message });
      return;
    }
  }
}

function cleanSelection(tiles: unknown[], entry: StoredBoard): string[] {
  const tileSet = new Set(entry.row.tileOrder);
  const foundMembers = new Set(entry.row.snapshot.foundGroups.flatMap((g) => g.members));
  const out: string[] = [];
  for (const t of tiles) {
    if (typeof t !== "string") continue;
    if (!tileSet.has(t)) continue;
    if (foundMembers.has(t)) continue;
    if (out.includes(t)) continue;
    out.push(t);
    if (out.length === 4) break;
  }
  return out;
}
