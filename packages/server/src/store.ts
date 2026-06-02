/**
 * In-memory cache of active boards. A board is loaded into memory on
 * first WS connect, mutated by message handlers, and written back to
 * SQLite on a 15-second idle-debounced timer. The last socket leaving
 * a board triggers a final flush and evicts the entry.
 *
 * This indirection lets the WS hot path mutate plain JS objects with
 * no SQL per keystroke. Crash-within-the-debounce-window loses up to
 * 15s of play, which is acceptable for this app's blast radius.
 */

import type { DatabaseSync } from "node:sqlite";
import type { WebSocket } from "ws";
import type { ChatMessage } from "@connections/shared";
import { loadBoard, loadBoardChat, writeBoardSnapshot, type BoardRow } from "./boards.js";

export const FLUSH_DEBOUNCE_MS = 15_000;
const CHAT_HISTORY_LIMIT = 500;

export type StoredBoard = {
  row: BoardRow;
  chat: ChatMessage[];
  sockets: Set<WebSocket>;
  dirty: boolean;
  flushTimer: NodeJS.Timeout | null;
};

export class BoardStore {
  private readonly boards = new Map<string, StoredBoard>();
  private readonly flushDelayMs: number;

  constructor(
    private readonly db: DatabaseSync,
    opts: { flushDelayMs?: number } = {},
  ) {
    this.flushDelayMs = opts.flushDelayMs ?? FLUSH_DEBOUNCE_MS;
  }

  /** Load (or return cached) board. Returns null if no such board. */
  get(id: string): StoredBoard | null {
    let entry = this.boards.get(id);
    if (!entry) {
      const row = loadBoard(this.db, id);
      if (!row) return null;
      const chatJson = loadBoardChat(this.db, id) ?? "[]";
      let chat: ChatMessage[];
      try {
        chat = JSON.parse(chatJson) as ChatMessage[];
        if (!Array.isArray(chat)) chat = [];
      } catch {
        chat = [];
      }
      entry = { row, chat, sockets: new Set(), dirty: false, flushTimer: null };
      this.boards.set(id, entry);
    }
    return entry;
  }

  /** Append a chat message and mark the board dirty for flush. */
  appendChat(id: string, message: ChatMessage): void {
    const entry = this.boards.get(id);
    if (!entry) return;
    entry.chat.push(message);
    if (entry.chat.length > CHAT_HISTORY_LIMIT) {
      entry.chat.splice(0, entry.chat.length - CHAT_HISTORY_LIMIT);
    }
    this.markDirty(id);
  }

  /** Set of board ids with at least one connected socket. */
  liveIds(): Set<string> {
    const out = new Set<string>();
    for (const [id, entry] of this.boards) {
      if (entry.sockets.size > 0) out.add(id);
    }
    return out;
  }

  /** Force-close every socket on a board and evict the entry. Used by
   *  the "leave board, was last member, board is deleted" route so
   *  open WS clients don't keep typing into a tombstoned board. */
  evictBoard(id: string): void {
    const entry = this.boards.get(id);
    if (!entry) return;
    for (const ws of entry.sockets) {
      try {
        ws.close(4410, "board deleted");
      } catch {
        // ignore
      }
    }
    entry.sockets.clear();
    if (entry.flushTimer) clearTimeout(entry.flushTimer);
    this.boards.delete(id);
  }

  /** Register a new socket on the board. Idempotent. */
  attachSocket(id: string, ws: WebSocket): StoredBoard | null {
    const entry = this.get(id);
    if (!entry) return null;
    entry.sockets.add(ws);
    return entry;
  }

  /** Drop a socket from the board. If it was the last one, flush + evict. */
  detachSocket(id: string, ws: WebSocket): void {
    const entry = this.boards.get(id);
    if (!entry) return;
    entry.sockets.delete(ws);
    if (entry.sockets.size === 0) {
      this.flushAndEvict(id);
    }
  }

  /** Mark a board dirty and (re)start the idle flush timer. */
  markDirty(id: string): void {
    const entry = this.boards.get(id);
    if (!entry) return;
    entry.dirty = true;
    if (entry.flushTimer) clearTimeout(entry.flushTimer);
    entry.flushTimer = setTimeout(() => this.flush(id), this.flushDelayMs);
  }

  /** Persist `id` immediately, clearing the dirty flag and timer. */
  flush(id: string): void {
    const entry = this.boards.get(id);
    if (!entry) return;
    if (entry.flushTimer) {
      clearTimeout(entry.flushTimer);
      entry.flushTimer = null;
    }
    if (entry.dirty) {
      try {
        writeBoardSnapshot(this.db, entry.row, JSON.stringify(entry.chat));
        entry.dirty = false;
      } catch (err) {
        // Best-effort: a flush during shutdown can race the db.close()
        // and surface as "database is not open". The board would be
        // gone after this anyway — swallow rather than crash the
        // process from a detached close handler.
        if (!isDbClosedError(err)) throw err;
      }
    }
  }

  flushAndEvict(id: string): void {
    this.flush(id);
    this.boards.delete(id);
  }

  /** Flush every dirty board. Called on graceful shutdown. */
  flushAll(): void {
    for (const id of this.boards.keys()) this.flush(id);
  }

  /** For tests / introspection. */
  has(id: string): boolean {
    return this.boards.has(id);
  }
}

function isDbClosedError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "ERR_INVALID_STATE"
  );
}
