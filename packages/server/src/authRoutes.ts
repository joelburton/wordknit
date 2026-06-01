/**
 * Auth middleware + /api/auth/* routes.
 *
 * The middleware runs on every request and resolves `req.user` from
 * the connections_session cookie. Routes that need a user just check
 * for null themselves.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import type { PublicUser } from "@connections/shared";
import {
  createSession,
  createUser,
  destroySession,
  getUserByHandle,
  toPublicUser,
  touchSession,
  verifyPassword,
  type UserRow,
} from "./auth.js";

export const SESSION_COOKIE = "connections_session";

declare module "fastify" {
  interface FastifyRequest {
    user?: UserRow | null;
  }
}

export function registerAuthMiddleware(app: FastifyInstance, db: DatabaseSync): void {
  app.addHook("onRequest", async (req) => {
    const sid = req.cookies?.[SESSION_COOKIE];
    if (!sid) {
      req.user = null;
      return;
    }
    req.user = touchSession(db, sid);
  });
}

function setSessionCookie(reply: FastifyReply, sid: string): void {
  reply.setCookie(SESSION_COOKIE, sid, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 30, // 30 days, matches the server-side TTL
  });
}

function clearSessionCookie(reply: FastifyReply): void {
  reply.clearCookie(SESSION_COOKIE, { path: "/" });
}

export function registerAuthRoutes(app: FastifyInstance, db: DatabaseSync): void {
  app.post("/api/auth/register", async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const handle = typeof body.handle === "string" ? body.handle : "";
    const password = typeof body.password === "string" ? body.password : "";
    const inviteCode = typeof body.inviteCode === "string" ? body.inviteCode : "";
    const result = createUser(db, { handle, password, inviteCode });
    if (!result.ok) {
      const status = result.reason === "handle-taken" ? 409 : 400;
      return reply.code(status).send({ error: result.reason });
    }
    const sid = createSession(db, result.user.id);
    setSessionCookie(reply, sid);
    return { user: toPublicUser(result.user) as PublicUser };
  });

  app.post("/api/auth/login", async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const handle = typeof body.handle === "string" ? body.handle : "";
    const password = typeof body.password === "string" ? body.password : "";
    const user = getUserByHandle(db, handle);
    // Run verify regardless of whether the row exists so an attacker
    // can't time-fingerprint registered handles.
    const ok = verifyPassword(password, user?.passwordHash ?? "scrypt$16384$8$1$00$00") && user !== null;
    if (!ok || !user) return reply.code(401).send({ error: "bad-credentials" });
    const sid = createSession(db, user.id);
    setSessionCookie(reply, sid);
    return { user: toPublicUser(user) };
  });

  app.post("/api/auth/logout", async (req: FastifyRequest, reply: FastifyReply) => {
    const sid = req.cookies?.[SESSION_COOKIE];
    if (sid) destroySession(db, sid);
    clearSessionCookie(reply);
    return { ok: true };
  });

  app.get("/api/auth/me", async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: "unauthenticated" });
    return { user: toPublicUser(req.user) };
  });
}
