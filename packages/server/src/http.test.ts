import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import type { DatabaseSync } from "node:sqlite";
import { insertInviteCode } from "./auth.js";
import { registerAuthMiddleware, registerAuthRoutes, SESSION_COOKIE } from "./authRoutes.js";
import { openDb } from "./db.js";
import { registerHttpRoutes } from "./http.js";
import { insertPuzzleRow, type RawPuzzle } from "./importer.js";
import { BoardStore } from "./store.js";

const samplePuzzle: RawPuzzle = {
  nytId: 1,
  date: "2023-06-12",
  groups: [
    { level: 0, group: "WET WEATHER", members: ["HAIL", "RAIN", "SLEET", "SNOW"] },
    { level: 1, group: "NBA TEAMS", members: ["BUCKS", "HEAT", "JAZZ", "NETS"] },
    { level: 2, group: "KEYBOARD KEYS", members: ["OPTION", "RETURN", "SHIFT", "TAB"] },
    { level: 3, group: "PALINDROMES", members: ["KAYAK", "LEVEL", "MOM", "RACECAR"] },
  ],
};

let db: DatabaseSync;
let app: FastifyInstance;

beforeEach(async () => {
  db = openDb(":memory:");
  insertInviteCode(db, "pals");
  insertPuzzleRow(db, samplePuzzle);
  app = Fastify({ logger: false });
  await app.register(cookie);
  registerAuthMiddleware(app, db);
  registerAuthRoutes(app, db);
  const store = new BoardStore(db, { flushDelayMs: 50 });
  registerHttpRoutes(app, { db, store });
  await app.ready();
});

afterEach(async () => {
  await app.close();
  db.close();
});

function cookieHeader(setCookie: string | string[] | undefined): string {
  if (!setCookie) return "";
  const arr = Array.isArray(setCookie) ? setCookie : [setCookie];
  return arr.map((c) => c.split(";")[0]).join("; ");
}

async function registerJoel(): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/register",
    payload: { handle: "joel", password: "hunter22", inviteCode: "pals" },
  });
  return cookieHeader(res.headers["set-cookie"]);
}

describe("GET /api/health", () => {
  it("returns ok", async () => {
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
  });
});

describe("GET /api/puzzles", () => {
  it("is public and lists imported puzzles", async () => {
    const res = await app.inject({ method: "GET", url: "/api/puzzles" });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { puzzles: Array<{ id: number; date: string }> };
    expect(body.puzzles).toHaveLength(1);
  });
});

describe("POST /api/boards", () => {
  it("401s without a session", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/boards",
      payload: { date: samplePuzzle.date },
    });
    expect(res.statusCode).toBe(401);
  });

  it("stamps a board from a date when authed", async () => {
    const c = await registerJoel();
    const res = await app.inject({
      method: "POST",
      url: "/api/boards",
      payload: { date: samplePuzzle.date },
      headers: { cookie: c },
    });
    expect(res.statusCode).toBe(200);
    const { boardId } = res.json() as { boardId: string };
    expect(boardId).toMatch(/^[0-9a-f-]{36}$/);
    // Owner_id stamped.
    const owner = db.prepare("SELECT owner_id FROM boards WHERE id = ?").get(boardId) as { owner_id: number };
    expect(owner.owner_id).toBeGreaterThan(0);
  });

  it("soft-dedups subsequent calls", async () => {
    const c = await registerJoel();
    const first = await app.inject({
      method: "POST",
      url: "/api/boards",
      payload: { date: samplePuzzle.date },
      headers: { cookie: c },
    });
    const second = await app.inject({
      method: "POST",
      url: "/api/boards",
      payload: { date: samplePuzzle.date },
      headers: { cookie: c },
    });
    expect(second.json().boardId).toBe(first.json().boardId);
  });

  it("404s on unknown puzzle", async () => {
    const c = await registerJoel();
    const res = await app.inject({
      method: "POST",
      url: "/api/boards",
      payload: { puzzleId: 9999 },
      headers: { cookie: c },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe("GET /api/boards/:id", () => {
  it("is public and returns meta + snapshot without leaking groups", async () => {
    const c = await registerJoel();
    const created = await app.inject({
      method: "POST",
      url: "/api/boards",
      payload: { date: samplePuzzle.date },
      headers: { cookie: c },
    });
    const { boardId } = created.json() as { boardId: string };
    const res = await app.inject({ method: "GET", url: `/api/boards/${boardId}` });
    expect(res.statusCode).toBe(200);
    expect(JSON.stringify(res.json())).not.toContain("WET WEATHER");
  });
});

describe("GET /api/boards/:id/hint", () => {
  it("returns the first member of each group, sorted by level", async () => {
    const c1 = await registerJoel();
    const created = await app.inject({
      method: "POST",
      url: "/api/boards",
      payload: { date: samplePuzzle.date },
      headers: { cookie: c1 },
    });
    const { boardId } = created.json() as { boardId: string };
    const res = await app.inject({ method: "GET", url: `/api/boards/${boardId}/hint` });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { hints: Array<{ level: number; firstWord: string }> };
    expect(body.hints).toEqual([
      { level: 0, firstWord: "HAIL" },
      { level: 1, firstWord: "BUCKS" },
      { level: 2, firstWord: "OPTION" },
      { level: 3, firstWord: "KAYAK" },
    ]);
  });

  it("404s on unknown board", async () => {
    const res = await app.inject({ method: "GET", url: "/api/boards/missing/hint" });
    expect(res.statusCode).toBe(404);
  });
});

describe("GET /api/library/calendar", () => {
  it("401s without a session", async () => {
    const res = await app.inject({ method: "GET", url: "/api/library/calendar" });
    expect(res.statusCode).toBe(401);
  });

  it("returns the user's per-date status", async () => {
    const c = await registerJoel();
    // No boards yet → empty.
    let res = await app.inject({
      method: "GET",
      url: "/api/library/calendar",
      headers: { cookie: c },
    });
    expect(res.json().entries).toEqual([]);

    await app.inject({
      method: "POST",
      url: "/api/boards",
      payload: { date: samplePuzzle.date },
      headers: { cookie: c },
    });
    res = await app.inject({
      method: "GET",
      url: "/api/library/calendar",
      headers: { cookie: c },
    });
    const entries = res.json().entries as Array<{ date: string; status: string }>;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toEqual({ date: samplePuzzle.date, status: "in_progress" });
  });

  it("scopes by user", async () => {
    const c1 = await registerJoel();
    // Register a second user.
    const reg2 = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { handle: "moth", password: "hunter22", inviteCode: "pals" },
    });
    const c2 = cookieHeader(reg2.headers["set-cookie"]);
    await app.inject({
      method: "POST",
      url: "/api/boards",
      payload: { date: samplePuzzle.date },
      headers: { cookie: c1 },
    });
    const moth = await app.inject({
      method: "GET",
      url: "/api/library/calendar",
      headers: { cookie: c2 },
    });
    expect(moth.json().entries).toEqual([]);
  });

  // Sanity: the cookie header parsing in this file follows the
  // SESSION_COOKIE name; if we ever rename it, the helpers fall out.
  it("uses the session cookie set by registration", () => {
    expect(SESSION_COOKIE).toBe("connections_session");
  });
});

async function registerOther(handle: string): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/register",
    payload: { handle, password: "hunter22", inviteCode: "pals" },
  });
  return cookieHeader(res.headers["set-cookie"]);
}

describe("POST /api/boards/:id/share", () => {
  it("idempotently inserts a membership row", async () => {
    const c1 = await registerJoel();
    const c2 = await registerOther("moth");
    const created = await app.inject({
      method: "POST",
      url: "/api/boards",
      payload: { date: samplePuzzle.date },
      headers: { cookie: c1 },
    });
    const { boardId } = created.json() as { boardId: string };

    const first = await app.inject({
      method: "POST",
      url: `/api/boards/${boardId}/share`,
      payload: { handle: "moth" },
      headers: { cookie: c1 },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ handle: "moth", alreadyMember: false });

    // Re-share is a no-op.
    const again = await app.inject({
      method: "POST",
      url: `/api/boards/${boardId}/share`,
      payload: { handle: "moth" },
      headers: { cookie: c1 },
    });
    expect(again.json()).toEqual({ handle: "moth", alreadyMember: true });

    // moth now sees the board in her list.
    const list = await app.inject({
      method: "GET",
      url: "/api/boards",
      headers: { cookie: c2 },
    });
    expect((list.json() as { boards: unknown[] }).boards).toHaveLength(1);
  });

  it("403s if caller is not a member of the board", async () => {
    const c1 = await registerJoel();
    const c2 = await registerOther("moth");
    const created = await app.inject({
      method: "POST",
      url: "/api/boards",
      payload: { date: samplePuzzle.date },
      headers: { cookie: c1 },
    });
    const { boardId } = created.json() as { boardId: string };
    const res = await app.inject({
      method: "POST",
      url: `/api/boards/${boardId}/share`,
      payload: { handle: "joel" },
      headers: { cookie: c2 },
    });
    expect(res.statusCode).toBe(403);
  });

  it("404s on unknown handle", async () => {
    const c1 = await registerJoel();
    const created = await app.inject({
      method: "POST",
      url: "/api/boards",
      payload: { date: samplePuzzle.date },
      headers: { cookie: c1 },
    });
    const { boardId } = created.json() as { boardId: string };
    const res = await app.inject({
      method: "POST",
      url: `/api/boards/${boardId}/share`,
      payload: { handle: "ghost" },
      headers: { cookie: c1 },
    });
    expect(res.statusCode).toBe(404);
  });

  it("400s on malformed handle", async () => {
    const c1 = await registerJoel();
    const created = await app.inject({
      method: "POST",
      url: "/api/boards",
      payload: { date: samplePuzzle.date },
      headers: { cookie: c1 },
    });
    const { boardId } = created.json() as { boardId: string };
    const res = await app.inject({
      method: "POST",
      url: `/api/boards/${boardId}/share`,
      payload: { handle: "has space" },
      headers: { cookie: c1 },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe("DELETE /api/boards/:id", () => {
  it("leaves the board; if last member, hard-deletes", async () => {
    const c1 = await registerJoel();
    const created = await app.inject({
      method: "POST",
      url: "/api/boards",
      payload: { date: samplePuzzle.date },
      headers: { cookie: c1 },
    });
    const { boardId } = created.json() as { boardId: string };
    const res = await app.inject({
      method: "DELETE",
      url: `/api/boards/${boardId}`,
      headers: { cookie: c1 },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, deleted: true });
    expect(db.prepare("SELECT id FROM boards WHERE id = ?").get(boardId)).toBeUndefined();
  });

  it("only removes my membership row when others remain", async () => {
    const c1 = await registerJoel();
    const c2 = await registerOther("moth");
    const created = await app.inject({
      method: "POST",
      url: "/api/boards",
      payload: { date: samplePuzzle.date },
      headers: { cookie: c1 },
    });
    const { boardId } = created.json() as { boardId: string };
    await app.inject({
      method: "POST",
      url: `/api/boards/${boardId}/share`,
      payload: { handle: "moth" },
      headers: { cookie: c1 },
    });
    const res = await app.inject({
      method: "DELETE",
      url: `/api/boards/${boardId}`,
      headers: { cookie: c2 },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, deleted: false });
    // joel still sees it.
    const list = await app.inject({
      method: "GET",
      url: "/api/boards",
      headers: { cookie: c1 },
    });
    expect((list.json() as { boards: unknown[] }).boards).toHaveLength(1);
  });

  it("404s when caller is not a member (same observable as no-such-board)", async () => {
    const c1 = await registerJoel();
    const c2 = await registerOther("moth");
    const created = await app.inject({
      method: "POST",
      url: "/api/boards",
      payload: { date: samplePuzzle.date },
      headers: { cookie: c1 },
    });
    const { boardId } = created.json() as { boardId: string };
    const res = await app.inject({
      method: "DELETE",
      url: `/api/boards/${boardId}`,
      headers: { cookie: c2 },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe("GET /api/boards", () => {
  it("returns the user's My Games rows", async () => {
    const c1 = await registerJoel();
    await app.inject({
      method: "POST",
      url: "/api/boards",
      payload: { date: samplePuzzle.date },
      headers: { cookie: c1 },
    });
    const res = await app.inject({
      method: "GET",
      url: "/api/boards",
      headers: { cookie: c1 },
    });
    const body = res.json() as { boards: Array<{ date: string; progress: string; members: string[]; isLive: boolean }> };
    expect(body.boards).toHaveLength(1);
    expect(body.boards[0]!.date).toBe(samplePuzzle.date);
    expect(body.boards[0]!.progress).toBe("0/4");
    expect(body.boards[0]!.members).toEqual([]);
    expect(body.boards[0]!.isLive).toBe(false);
  });

  it("401s without a session", async () => {
    const res = await app.inject({ method: "GET", url: "/api/boards" });
    expect(res.statusCode).toBe(401);
  });
});
