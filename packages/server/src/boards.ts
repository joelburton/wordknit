/**
 * Pure DB ops for puzzles and boards. No in-memory side effects — that's
 * `store.ts`'s job. These functions are called by HTTP routes and the
 * importer; they're also called by tests directly.
 *
 * A *board* is one playthrough: a copy of a puzzle's answer key plus the
 * live snapshot (found groups, guesses, mistakes, scratchpad). The
 * answer key in `boards.groups` is the server-side secret — the wire
 * `BoardState` shipped to a client never includes it.
 */

import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { BoardState, BoardStatus, Snapshot } from "@connections/shared";
import { allTiles, shuffle, type Group } from "./connections.js";

export type PuzzleRow = {
  id: number;
  nytId: number;
  date: string;
  groups: Group[];
};

export type BoardRow = {
  id: string;
  puzzleId: number | null;
  puzzleDate: string | null;
  groups: Group[];
  tileOrder: string[];
  snapshot: Snapshot;
  status: BoardStatus;
};

export function listPuzzles(db: DatabaseSync): Array<{ id: number; date: string }> {
  return db
    .prepare("SELECT id, date FROM puzzles ORDER BY date DESC")
    .all() as Array<{ id: number; date: string }>;
}

export function getPuzzle(db: DatabaseSync, id: number): PuzzleRow | null {
  const row = db
    .prepare("SELECT id, nyt_id as nytId, date, groups FROM puzzles WHERE id = ?")
    .get(id) as { id: number; nytId: number; date: string; groups: string } | undefined;
  if (!row) return null;
  return { ...row, groups: JSON.parse(row.groups) as Group[] };
}

export function getPuzzleByDate(db: DatabaseSync, date: string): PuzzleRow | null {
  const row = db
    .prepare("SELECT id, nyt_id as nytId, date, groups FROM puzzles WHERE date = ?")
    .get(date) as { id: number; nytId: number; date: string; groups: string } | undefined;
  if (!row) return null;
  return { ...row, groups: JSON.parse(row.groups) as Group[] };
}

export function freshSnapshot(): Snapshot {
  return {
    version: 0,
    tileOrder: [],
    foundGroups: [],
    guesses: [],
    mistakes: 0,
    status: "in_progress",
    scratchpadText: "",
    scratchpadLockedBy: null,
  };
}

/** Stamp a new board from a puzzle. Tile order is shuffled once at
 *  creation time (collab needs a shared starting order — local shuffle
 *  only reorders the *display* for one player). `ownerId` is the
 *  authed user; null is only for tests / Phase 1-style anon creation. */
export function createBoardFromPuzzle(
  db: DatabaseSync,
  puzzle: PuzzleRow,
  ownerId: number | null = null,
  rng: () => number = Math.random,
): string {
  const id = randomUUID();
  const tileOrder = shuffle(allTiles(puzzle.groups), rng);
  const snapshot: Snapshot = { ...freshSnapshot(), tileOrder };
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO boards
      (id, puzzle_id, puzzle_date, groups, tile_order, snapshot, status, owner_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    puzzle.id,
    puzzle.date,
    JSON.stringify(puzzle.groups),
    JSON.stringify(tileOrder),
    JSON.stringify(snapshot),
    snapshot.status,
    ownerId,
    now,
    now,
  );
  return id;
}

/** Soft dedup: return the owner's most-recently-updated board for this
 *  puzzle, or null. Used by the library-click flow to avoid stamping
 *  a fresh board every time. Multiple boards per (user, puzzle) are
 *  still allowed — the FE just defaults to "keep going on the one I
 *  was last on." */
export function findOwnedBoardForPuzzle(
  db: DatabaseSync,
  ownerId: number,
  puzzleId: number,
): string | null {
  const row = db
    .prepare(
      `SELECT id FROM boards
        WHERE owner_id = ? AND puzzle_id = ?
        ORDER BY updated_at DESC
        LIMIT 1`,
    )
    .get(ownerId, puzzleId) as { id: string } | undefined;
  return row?.id ?? null;
}

/** Calendar query: for each puzzle, return the user's most-recent
 *  board status if they own one. Untouched puzzles aren't included
 *  here — the FE knows the full date set from `/api/puzzles` and
 *  paints untouched as the default color. */
export type CalendarEntry = { date: string; status: BoardStatus };

export function getOwnedBoardStatusByDate(
  db: DatabaseSync,
  ownerId: number,
): CalendarEntry[] {
  return db
    .prepare(
      `SELECT puzzle_date as date, status
         FROM boards b
        WHERE owner_id = ?
          AND puzzle_date IS NOT NULL
          AND updated_at = (
            SELECT MAX(updated_at) FROM boards
             WHERE owner_id = b.owner_id AND puzzle_date = b.puzzle_date
          )
        ORDER BY puzzle_date DESC`,
    )
    .all(ownerId) as CalendarEntry[];
}

/** Load a full board row (groups included — server-side use). */
export function loadBoard(db: DatabaseSync, id: string): BoardRow | null {
  const row = db
    .prepare(
      `SELECT id, puzzle_id as puzzleId, puzzle_date as puzzleDate,
              groups, tile_order as tileOrder, snapshot, status
         FROM boards WHERE id = ?`,
    )
    .get(id) as
    | {
        id: string;
        puzzleId: number | null;
        puzzleDate: string | null;
        groups: string;
        tileOrder: string;
        snapshot: string;
        status: BoardStatus;
      }
    | undefined;
  if (!row) return null;
  return {
    id: row.id,
    puzzleId: row.puzzleId,
    puzzleDate: row.puzzleDate,
    groups: JSON.parse(row.groups) as Group[],
    tileOrder: JSON.parse(row.tileOrder) as string[],
    snapshot: JSON.parse(row.snapshot) as Snapshot,
    status: row.status,
  };
}

/** Public shape returned by GET /api/boards/:id — no `groups` answer key. */
export function publicBoardState(board: BoardRow): BoardState {
  return {
    meta: { puzzleId: board.puzzleId, date: board.puzzleDate },
    snapshot: board.snapshot,
  };
}

/** Persist a board's live snapshot + status. Called by the in-memory
 *  store on flush. */
export function writeBoardSnapshot(db: DatabaseSync, board: BoardRow): void {
  db.prepare(
    `UPDATE boards
       SET snapshot = ?, status = ?, updated_at = ?
     WHERE id = ?`,
  ).run(JSON.stringify(board.snapshot), board.snapshot.status, new Date().toISOString(), board.id);
}
