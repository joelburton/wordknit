import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import type { DatabaseSync } from "node:sqlite";
import { insertInviteCode } from "./auth.js";
import { registerAuthMiddleware, registerAuthRoutes, SESSION_COOKIE } from "./authRoutes.js";
import { openDb } from "./db.js";
import { registerHttpRoutes } from "./http.js";
import { insertPuzzleRow, type RawPuzzle } from "./importer.js";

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
  registerHttpRoutes(app, { db });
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
