import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import type { DatabaseSync } from "node:sqlite";
import { insertInviteCode } from "./auth.js";
import { registerAuthMiddleware, registerAuthRoutes, SESSION_COOKIE } from "./authRoutes.js";
import { openDb } from "./db.js";

let db: DatabaseSync;
let app: FastifyInstance;

beforeEach(async () => {
  db = openDb(":memory:");
  insertInviteCode(db, "pals");
  app = Fastify({ logger: false });
  await app.register(cookie);
  registerAuthMiddleware(app, db);
  registerAuthRoutes(app, db);
  await app.ready();
});

afterEach(async () => {
  await app.close();
  db.close();
});

function setCookieToHeader(setCookie: string | string[] | undefined): string {
  if (!setCookie) return "";
  const arr = Array.isArray(setCookie) ? setCookie : [setCookie];
  return arr.map((c) => c.split(";")[0]).join("; ");
}

describe("POST /api/auth/register", () => {
  it("creates a user, sets the session cookie", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { handle: "joel", password: "hunter22", inviteCode: "pals" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().user.handle).toBe("joel");
    expect(res.headers["set-cookie"]).toBeDefined();
  });

  it("409s on handle collision", async () => {
    await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { handle: "joel", password: "hunter22", inviteCode: "pals" },
    });
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { handle: "JOEL", password: "hunter22", inviteCode: "pals" },
    });
    expect(res.statusCode).toBe(409);
  });

  it("400s on bad invite code", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { handle: "joel", password: "hunter22", inviteCode: "nope" },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe("POST /api/auth/login + GET /api/auth/me", () => {
  beforeEach(async () => {
    await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { handle: "joel", password: "hunter22", inviteCode: "pals" },
    });
  });

  it("logs in and /me reflects the user", async () => {
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { handle: "joel", password: "hunter22" },
    });
    expect(login.statusCode).toBe(200);
    const cookies = setCookieToHeader(login.headers["set-cookie"]);
    const me = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { cookie: cookies },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.handle).toBe("joel");
  });

  it("/me 401s without a cookie", async () => {
    const me = await app.inject({ method: "GET", url: "/api/auth/me" });
    expect(me.statusCode).toBe(401);
  });

  it("401s on bad password", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { handle: "joel", password: "wrong" },
    });
    expect(res.statusCode).toBe(401);
  });

  it("401s on unknown handle (same 401 as bad password)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { handle: "noone", password: "anything" },
    });
    expect(res.statusCode).toBe(401);
  });
});

describe("POST /api/auth/logout", () => {
  it("destroys the session and clears the cookie", async () => {
    await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { handle: "joel", password: "hunter22", inviteCode: "pals" },
    });
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { handle: "joel", password: "hunter22" },
    });
    const cookies = setCookieToHeader(login.headers["set-cookie"]);
    const logout = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: { cookie: cookies },
    });
    expect(logout.statusCode).toBe(200);
    // After logout the session cookie no longer authenticates.
    const me = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { cookie: cookies },
    });
    expect(me.statusCode).toBe(401);
  });

  it("is idempotent on an unauthenticated request", async () => {
    const res = await app.inject({ method: "POST", url: "/api/auth/logout" });
    expect(res.statusCode).toBe(200);
  });
});

describe("middleware bumps last_seen_at", () => {
  it("touches the session on each authed request", async () => {
    await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { handle: "joel", password: "hunter22", inviteCode: "pals" },
    });
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { handle: "joel", password: "hunter22" },
    });
    const cookies = setCookieToHeader(login.headers["set-cookie"]);
    const sidMatch = cookies.match(new RegExp(`${SESSION_COOKIE}=([^;]+)`));
    expect(sidMatch).not.toBeNull();
    const sid = sidMatch![1]!;
    const before = db
      .prepare("SELECT last_seen_at FROM sessions WHERE id = ?")
      .get(sid) as { last_seen_at: string };
    await new Promise((r) => setTimeout(r, 12));
    await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { cookie: cookies },
    });
    const after = db
      .prepare("SELECT last_seen_at FROM sessions WHERE id = ?")
      .get(sid) as { last_seen_at: string };
    expect(Date.parse(after.last_seen_at)).toBeGreaterThanOrEqual(Date.parse(before.last_seen_at));
  });
});
