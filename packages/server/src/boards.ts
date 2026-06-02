/**
 * Pure DB ops for puzzles and boards. No in-memory side effects — that's
 * `store.ts`'s job. These functions are called by HTTP routes and the
 * importer; tests call them directly.
 *
 * A *board* is one playthrough: a copy of a puzzle's answer key plus the
 * live snapshot. The answer key in `boards.groups` is server-side
 * secret — the wire `BoardState` shipped to a client never includes it.
 *
 * Membership lives in `boards_users` (Phase 3). The board's `owner_id`
 * still records its creator (for the SET NULL cascade), but discovery
 * goes through the join table.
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
  ownerId: number | null;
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
 *  creation time. The owner is recorded on the board row AND auto-
 *  inserted into boards_users so they see it in My Games. */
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
  if (ownerId !== null) {
    db.prepare(
      "INSERT INTO boards_users (board_id, user_id, created_at) VALUES (?, ?, ?)",
    ).run(id, ownerId, now);
  }
  return id;
}

/** Soft dedup against MEMBERSHIP, not ownership: returns the user's
 *  most-recently-updated board for this puzzle that they're a member
 *  of, including one that was shared with them. */
export function findMemberBoardForPuzzle(
  db: DatabaseSync,
  userId: number,
  puzzleId: number,
): string | null {
  const row = db
    .prepare(
      `SELECT b.id FROM boards b
         JOIN boards_users bu ON bu.board_id = b.id
        WHERE bu.user_id = ? AND b.puzzle_id = ?
        ORDER BY b.updated_at DESC
        LIMIT 1`,
    )
    .get(userId, puzzleId) as { id: string } | undefined;
  return row?.id ?? null;
}

/** Idempotent share: insert a (board, user) row if not present.
 *  Returns true if a row was actually inserted. */
export function addBoardMembership(
  db: DatabaseSync,
  boardId: string,
  userId: number,
): boolean {
  const result = db
    .prepare(
      `INSERT OR IGNORE INTO boards_users (board_id, user_id, created_at)
       VALUES (?, ?, ?)`,
    )
    .run(boardId, userId, new Date().toISOString());
  return result.changes > 0;
}

export function isMember(db: DatabaseSync, boardId: string, userId: number): boolean {
  const row = db
    .prepare("SELECT 1 as one FROM boards_users WHERE board_id = ? AND user_id = ?")
    .get(boardId, userId) as { one: number } | undefined;
  return row !== undefined;
}

export function removeBoardMembership(
  db: DatabaseSync,
  boardId: string,
  userId: number,
): void {
  db.prepare("DELETE FROM boards_users WHERE board_id = ? AND user_id = ?").run(boardId, userId);
}

export function countMembers(db: DatabaseSync, boardId: string): number {
  const row = db
    .prepare("SELECT COUNT(*) as n FROM boards_users WHERE board_id = ?")
    .get(boardId) as { n: number };
  return row.n;
}

export function deleteBoard(db: DatabaseSync, boardId: string): void {
  db.prepare("DELETE FROM boards WHERE id = ?").run(boardId);
}

/** Calendar query: per-puzzle, the caller's most-recent membered
 *  board's status. Untouched puzzles aren't returned; the FE knows
 *  the full date set from `/api/puzzles`. */
export type CalendarEntry = { date: string; status: BoardStatus };

export function getMemberBoardStatusByDate(
  db: DatabaseSync,
  userId: number,
): CalendarEntry[] {
  return db
    .prepare(
      `SELECT b.puzzle_date as date, b.status
         FROM boards b
         JOIN boards_users bu ON bu.board_id = b.id
        WHERE bu.user_id = ?
          AND b.puzzle_date IS NOT NULL
          AND b.updated_at = (
            SELECT MAX(b2.updated_at)
              FROM boards b2
              JOIN boards_users bu2 ON bu2.board_id = b2.id
             WHERE bu2.user_id = ? AND b2.puzzle_date = b.puzzle_date
          )
        ORDER BY b.puzzle_date DESC`,
    )
    .all(userId, userId) as CalendarEntry[];
}

/** "My Games" rows. `members` is the case-insensitively-sorted list
 *  of co-player handles (caller excluded). `progress` is `${found}/4`.
 *  `isLive` is filled in by the route from the in-memory store. */
export type MyGameRow = {
  id: string;
  puzzleId: number | null;
  date: string | null;
  status: BoardStatus;
  progress: string;
  mistakes: number;
  updatedAt: string;
  members: string[];
};

export function listMyBoards(db: DatabaseSync, userId: number): MyGameRow[] {
  const rows = db
    .prepare(
      `SELECT b.id, b.puzzle_id as puzzleId, b.puzzle_date as date,
              b.status, b.snapshot, b.updated_at as updatedAt
         FROM boards b
         JOIN boards_users bu ON bu.board_id = b.id
        WHERE bu.user_id = ?
        ORDER BY b.updated_at DESC`,
    )
    .all(userId) as Array<{
      id: string;
      puzzleId: number | null;
      date: string | null;
      status: BoardStatus;
      snapshot: string;
      updatedAt: string;
    }>;
  const memberStmt = db.prepare(
    `SELECT u.handle FROM boards_users bu
       JOIN users u ON u.id = bu.user_id
      WHERE bu.board_id = ? AND bu.user_id != ?
      ORDER BY LOWER(u.handle)`,
  );
  return rows.map((row) => {
    const snap = JSON.parse(row.snapshot) as Snapshot;
    const members = (memberStmt.all(row.id, userId) as Array<{ handle: string }>).map((r) => r.handle);
    return {
      id: row.id,
      puzzleId: row.puzzleId,
      date: row.date,
      status: row.status,
      progress: `${snap.foundGroups.length}/4`,
      mistakes: snap.mistakes,
      updatedAt: row.updatedAt,
      members,
    };
  });
}

/** Load a full board row (groups included — server-side use). */
export function loadBoard(db: DatabaseSync, id: string): BoardRow | null {
  const row = db
    .prepare(
      `SELECT id, puzzle_id as puzzleId, puzzle_date as puzzleDate,
              owner_id as ownerId, groups, tile_order as tileOrder,
              snapshot, status
         FROM boards WHERE id = ?`,
    )
    .get(id) as
    | {
        id: string;
        puzzleId: number | null;
        puzzleDate: string | null;
        ownerId: number | null;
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
    ownerId: row.ownerId,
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
 *  store on flush. Chat history is in the same row so it rides along. */
export function writeBoardSnapshot(db: DatabaseSync, board: BoardRow, chat: string): void {
  db.prepare(
    `UPDATE boards
       SET snapshot = ?, status = ?, chat = ?, updated_at = ?
     WHERE id = ?`,
  ).run(JSON.stringify(board.snapshot), board.snapshot.status, chat, new Date().toISOString(), board.id);
}

export function loadBoardChat(db: DatabaseSync, id: string): string | null {
  const row = db.prepare("SELECT chat FROM boards WHERE id = ?").get(id) as { chat: string } | undefined;
  return row?.chat ?? null;
}
