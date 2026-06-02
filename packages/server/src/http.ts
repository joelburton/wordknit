/**
 * /api/* routes.
 *
 *   GET    /api/health             — liveness.
 *   GET    /api/puzzles            — minimal list of imported puzzles. Public.
 *   GET    /api/boards             — auth. "My Games" rows; live flag from store.
 *   POST   /api/boards             — auth. {puzzleId} | {date}. Soft-dedup-or-create.
 *   GET    /api/boards/:id         — public BoardState (meta + snapshot, NO answer key).
 *   DELETE /api/boards/:id         — auth. "Leave board"; if last member, hard-delete.
 *   POST   /api/boards/:id/share   — auth + caller-must-be-member. Idempotent insert.
 *   GET    /api/library/calendar   — auth. Per-date status for the calendar.
 *
 * Anon URL play (`/b/<id>`) intentionally still works: `GET /api/boards/:id`
 * is public. Account-only surfaces are the home page, share, and leave.
 */

import type { FastifyInstance } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import {
  addBoardMembership,
  countMembers,
  createBoardFromPuzzle,
  deleteBoard,
  findMemberBoardForPuzzle,
  getMemberBoardStatusByDate,
  getPuzzle,
  getPuzzleByDate,
  isMember,
  listMyBoards,
  listPuzzles,
  loadBoard,
  publicBoardState,
  removeBoardMembership,
} from "./boards.js";
import { getUserByHandle, validateHandle } from "./auth.js";
import type { BoardStore } from "./store.js";

export type HttpDeps = {
  db: DatabaseSync;
  store: BoardStore;
};

export function registerHttpRoutes(app: FastifyInstance, { db, store }: HttpDeps): void {
  app.get("/api/health", async () => ({ ok: true }));

  app.get("/api/puzzles", async () => ({ puzzles: listPuzzles(db) }));

  app.get("/api/boards", async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: "unauthenticated" });
    const rows = listMyBoards(db, req.user.id);
    const live = store.liveIds();
    return {
      boards: rows.map((r) => ({ ...r, isLive: live.has(r.id) })),
    };
  });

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
    const existing = findMemberBoardForPuzzle(db, req.user.id, puzzle.id);
    if (existing) return { boardId: existing };
    const boardId = createBoardFromPuzzle(db, puzzle, req.user.id);
    return { boardId };
  });

  app.get<{ Params: { id: string } }>("/api/boards/:id", async (req, reply) => {
    const board = loadBoard(db, req.params.id);
    if (!board) return reply.code(404).send({ error: "no such board" });
    return publicBoardState(board);
  });

  app.get<{ Params: { id: string } }>("/api/boards/:id/hint", async (req, reply) => {
    // Returns the first member of each group, by difficulty level —
    // a deliberate spoiler the player has to click for. Public, like
    // GET /api/boards/:id: the URL is the access barrier under
    // Posture A, and the hint is no more secret than the snapshot.
    const board = loadBoard(db, req.params.id);
    if (!board) return reply.code(404).send({ error: "no such board" });
    const hints = board.groups
      .slice()
      .sort((a, b) => a.level - b.level)
      .map((g) => ({ level: g.level, firstWord: g.members[0] ?? "" }));
    return { hints };
  });

  app.delete<{ Params: { id: string } }>("/api/boards/:id", async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: "unauthenticated" });
    // Caller must be a member. Return 404 (same observable) for both
    // "no such board" and "I'm not a member" so leaving doesn't probe
    // the existence of unrelated board UUIDs.
    if (!isMember(db, req.params.id, req.user.id)) {
      return reply.code(404).send({ error: "no such board" });
    }
    let deleted = false;
    db.exec("BEGIN");
    try {
      removeBoardMembership(db, req.params.id, req.user.id);
      if (countMembers(db, req.params.id) === 0) {
        deleteBoard(db, req.params.id);
        deleted = true;
      }
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    if (deleted) {
      // Force-close open WS sockets + evict the cache entry so
      // pending mutations don't crash when they try to flush.
      store.evictBoard(req.params.id);
    }
    return { ok: true, deleted };
  });

  app.post<{ Params: { id: string } }>("/api/boards/:id/share", async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: "unauthenticated" });
    // Caller must already be a member. Without this, any anon URL-follower
    // could pull strangers in and dodge the invite-code gate.
    if (!isMember(db, req.params.id, req.user.id)) {
      return reply.code(403).send({ error: "not-a-member" });
    }
    const body = (req.body ?? {}) as { handle?: unknown };
    if (!validateHandle(body.handle)) {
      return reply.code(400).send({ error: "bad-handle" });
    }
    const target = getUserByHandle(db, body.handle);
    if (!target) return reply.code(404).send({ error: "no-such-user" });
    const inserted = addBoardMembership(db, req.params.id, target.id);
    return { handle: target.handle, alreadyMember: !inserted };
  });

  app.get("/api/library/calendar", async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: "unauthenticated" });
    const entries = getMemberBoardStatusByDate(db, req.user.id);
    return { entries };
  });
}
