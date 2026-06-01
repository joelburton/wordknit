/**
 * /api/* routes.
 *
 *   GET  /api/health             — liveness probe.
 *   GET  /api/puzzles            — minimal list of imported puzzles. Public.
 *   POST /api/boards             — body {puzzleId} | {date}; auth-required; soft-dedup-or-create.
 *   GET  /api/boards/:id         — public BoardState (meta + snapshot, NO groups answer key).
 *   GET  /api/library/calendar   — auth-required. Per-date status for the calendar.
 *
 * Anon URL play (`/b/<id>`) intentionally still works: `GET /api/boards/:id`
 * is public. The home page (and any "create a board" surface) is account-only.
 */

import type { FastifyInstance } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import {
  createBoardFromPuzzle,
  findOwnedBoardForPuzzle,
  getOwnedBoardStatusByDate,
  getPuzzle,
  getPuzzleByDate,
  listPuzzles,
  loadBoard,
  publicBoardState,
} from "./boards.js";

export type HttpDeps = {
  db: DatabaseSync;
};

export function registerHttpRoutes(app: FastifyInstance, { db }: HttpDeps): void {
  app.get("/api/health", async () => ({ ok: true }));

  app.get("/api/puzzles", async () => ({ puzzles: listPuzzles(db) }));

  app.post("/api/boards", async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: "unauthenticated" });
    const body = (req.body ?? {}) as { puzzleId?: unknown; date?: unknown };
    const puzzle =
      typeof body.puzzleId === "number"
        ? getPuzzle(db, body.puzzleId)
        : typeof body.date === "string"
          ? getPuzzleByDate(db, body.date)
          : null;
    if (!puzzle) {
      return reply.code(404).send({ error: "no such puzzle" });
    }
    // Soft dedup: return the caller's most-recently-updated board for
    // this puzzle if they already have one. They can still get a fresh
    // board on demand by deleting the existing one (Phase 3) or via
    // an explicit "start fresh" affordance later.
    const existing = findOwnedBoardForPuzzle(db, req.user.id, puzzle.id);
    if (existing) return { boardId: existing };
    const boardId = createBoardFromPuzzle(db, puzzle, req.user.id);
    return { boardId };
  });

  app.get<{ Params: { id: string } }>("/api/boards/:id", async (req, reply) => {
    const board = loadBoard(db, req.params.id);
    if (!board) return reply.code(404).send({ error: "no such board" });
    return publicBoardState(board);
  });

  app.get("/api/library/calendar", async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: "unauthenticated" });
    const entries = getOwnedBoardStatusByDate(db, req.user.id);
    return { entries };
  });
}
