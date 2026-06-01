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
import { loadBoard, writeBoardSnapshot, type BoardRow } from "./boards.js";

export const FLUSH_DEBOUNCE_MS = 15_000;

export type StoredBoard = {
  row: BoardRow;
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
      entry = { row, sockets: new Set(), dirty: false, flushTimer: null };
      this.boards.set(id, entry);
    }
    return entry;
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
        writeBoardSnapshot(this.db, entry.row);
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
