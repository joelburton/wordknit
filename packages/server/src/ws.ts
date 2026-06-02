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
const SCRATCHPAD_MAX_LEN = 10_000;
/** Don't allow a takeover to steal from someone whose last edit was
 *  within this window — short enough that the grace doesn't surprise
 *  active typists, long enough that a momentary pause yields the lock. */
const TAKEOVER_GRACE_MS = 1_000;

/** Per-board scratchpad lock state. Lives only in memory; on the
 *  last-socket-leaves flush it dies with the cache entry. The text
 *  is persisted on the board's snapshot. */
type ScratchpadLock = {
  holder: WebSocket;
  identity: Identity;
  /** Wall-clock of last edit; used for the takeover grace. */
  lastEditAt: number;
};
const scratchpadLocks = new Map<string, ScratchpadLock>();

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
      if (entry.chat.length > 0) {
        send(socket, { type: "chatHistory", messages: entry.chat.slice() });
      }
      send(socket, scratchpadStateFor(entry.row.id, entry.row.snapshot.scratchpadText));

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
        // If we held the scratchpad lock, release it and rebroadcast.
        const lock = scratchpadLocks.get(boardId);
        if (lock && lock.holder === socket) {
          scratchpadLocks.delete(boardId);
          broadcast(entry, scratchpadStateFor(boardId, entry.row.snapshot.scratchpadText));
        }
        deps.store.detachSocket(boardId, socket);
        // After detachSocket: if that was the last socket, the cache
        // entry has been evicted and any lingering lock for it is moot.
        // Drop it eagerly so a future board with the same id (an admin
        // resurrects a deleted one, say) starts unlocked.
        if (!deps.store.has(boardId)) scratchpadLocks.delete(boardId);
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
      // If the same tile set has been guessed before (and wasn't right —
      // a correct guess removes the tiles so re-selection is impossible
      // anyway), tell the players and don't count it against them.
      if (entry.row.snapshot.guesses.some((g) => sameTileSet(g.tiles, tiles))) {
        broadcast(entry, { type: "duplicateGuess", tiles });
        return;
      }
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
    case "scratchpadTakeover": {
      if (!state.identity) return;
      const cur = scratchpadLocks.get(entry.row.id);
      if (cur && cur.holder !== socket) {
        // Reject the steal if the current holder edited very recently.
        // The active-typing grace prevents a peer race from yanking
        // the lock mid-keystroke. No-op outside the window; the steal
        // just goes through.
        if (Date.now() - cur.lastEditAt < TAKEOVER_GRACE_MS) return;
      }
      scratchpadLocks.set(entry.row.id, {
        holder: socket,
        identity: state.identity,
        lastEditAt: Date.now(),
      });
      broadcast(entry, scratchpadStateFor(entry.row.id, entry.row.snapshot.scratchpadText));
      return;
    }
    case "scratchpadRelease": {
      const cur = scratchpadLocks.get(entry.row.id);
      if (cur && cur.holder === socket) {
        scratchpadLocks.delete(entry.row.id);
        broadcast(entry, scratchpadStateFor(entry.row.id, entry.row.snapshot.scratchpadText));
      }
      return;
    }
    case "scratchpadEdit": {
      if (typeof msg.text !== "string") return;
      const cur = scratchpadLocks.get(entry.row.id);
      if (!cur || cur.holder !== socket) return; // non-holder edits are silently dropped
      const text = msg.text.slice(0, SCRATCHPAD_MAX_LEN);
      entry.row.snapshot.scratchpadText = text;
      cur.lastEditAt = Date.now();
      store.markDirty(entry.row.id);
      broadcast(entry, scratchpadStateFor(entry.row.id, text));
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
      store.appendChat(entry.row.id, message);
      broadcast(entry, { type: "chatMessage", message });
      return;
    }
  }
}

function scratchpadStateFor(boardId: string, text: string): ServerMessage {
  const lock = scratchpadLocks.get(boardId);
  return {
    type: "scratchpadState",
    text,
    lockedBy: lock ? { name: lock.identity.name, color: lock.identity.color } : null,
  };
}

function sameTileSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const s = new Set(a);
  return b.every((t) => s.has(t));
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
