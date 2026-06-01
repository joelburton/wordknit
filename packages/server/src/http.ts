/**
 * /api/* routes. Phase 1: anon only — no auth, no membership table.
 *
 *   GET  /api/health           — liveness probe.
 *   GET  /api/puzzles          — minimal list of imported puzzles.
 *   POST /api/boards           — body {puzzleId} | {date}; stamps a new board, returns {boardId}.
 *   GET  /api/boards/:id       — public BoardState (meta + snapshot, NO groups answer key).
 */

import type { FastifyInstance } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import {
  createBoardFromPuzzle,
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
    const boardId = createBoardFromPuzzle(db, puzzle);
    return { boardId };
  });

  app.get<{ Params: { id: string } }>("/api/boards/:id", async (req, reply) => {
    const board = loadBoard(db, req.params.id);
    if (!board) return reply.code(404).send({ error: "no such board" });
    return publicBoardState(board);
  });
}
