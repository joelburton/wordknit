/**
 * Auth primitives. Pure functions over node:crypto + node:sqlite.
 *
 *   - Password hashes are scrypt with OWASP defaults, stored as a
 *     self-describing `scrypt$N$r$p$salt$key` string so future
 *     parameter bumps or a KDF change can coexist with old hashes.
 *   - Sessions are random 32-byte hex tokens, server-side rows with
 *     sliding expiry; the token is the cookie value.
 *   - Handles are case-preserved for display, case-insensitive for
 *     lookup (`users.handle_lower` is the UNIQUE column).
 */

import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { PublicUser } from "@connections/shared";

const N = 16384;
const R = 8;
const P = 1;
const KEY_LEN = 64;
const SALT_LEN = 16;

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days, sliding

export type UserRow = {
  id: number;
  handle: string;
  handleLower: string;
  passwordHash: string;
  isAdmin: number;
  inviteCodeUsed: string | null;
  createdAt: string;
};

export function toPublicUser(row: UserRow): PublicUser {
  return { id: row.id, handle: row.handle, isAdmin: row.isAdmin === 1 };
}

export function hashPassword(password: string): string {
  const salt = randomBytes(SALT_LEN);
  const key = scryptSync(password, salt, KEY_LEN, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString("hex")}$${key.toString("hex")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (!Number.isFinite(n) || !Number.isFinite(r) || !Number.isFinite(p)) return false;
  const salt = Buffer.from(parts[4]!, "hex");
  const expected = Buffer.from(parts[5]!, "hex");
  let derived: Buffer;
  try {
    derived = scryptSync(password, salt, expected.length, { N: n, r, p });
  } catch {
    return false;
  }
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}

const HANDLE_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{1,23}$/;

export function validateHandle(handle: unknown): handle is string {
  return typeof handle === "string" && HANDLE_RE.test(handle);
}

export function validatePassword(password: unknown): password is string {
  return typeof password === "string" && password.length >= 6;
}

export type CreateUserInput = {
  handle: string;
  password: string;
  inviteCode: string;
};

export type CreateUserResult =
  | { ok: true; user: UserRow }
  | { ok: false; reason: "bad-handle" | "bad-password" | "bad-invite-code" | "handle-taken" };

/** Look up an invite code case-insensitively. Returns the row or null. */
export function findInviteCode(db: DatabaseSync, code: string): { code: string } | null {
  const row = db
    .prepare("SELECT code FROM invite_codes WHERE code = LOWER(?)")
    .get(code) as { code: string } | undefined;
  return row ?? null;
}

export function createUser(db: DatabaseSync, input: CreateUserInput): CreateUserResult {
  if (!validateHandle(input.handle)) return { ok: false, reason: "bad-handle" };
  if (!validatePassword(input.password)) return { ok: false, reason: "bad-password" };
  const code = typeof input.inviteCode === "string" ? input.inviteCode.toLowerCase() : "";
  if (!code || !findInviteCode(db, code)) return { ok: false, reason: "bad-invite-code" };
  const handleLower = input.handle.toLowerCase();
  const existing = db
    .prepare("SELECT id FROM users WHERE handle_lower = ?")
    .get(handleLower);
  if (existing) return { ok: false, reason: "handle-taken" };
  const passwordHash = hashPassword(input.password);
  const now = new Date().toISOString();
  const result = db
    .prepare(
      `INSERT INTO users (handle, handle_lower, password_hash, is_admin, invite_code_used, created_at)
       VALUES (?, ?, ?, 0, ?, ?)`,
    )
    .run(input.handle, handleLower, passwordHash, code, now);
  return {
    ok: true,
    user: {
      id: Number(result.lastInsertRowid),
      handle: input.handle,
      handleLower,
      passwordHash,
      isAdmin: 0,
      inviteCodeUsed: code,
      createdAt: now,
    },
  };
}

export function getUserById(db: DatabaseSync, id: number): UserRow | null {
  const row = db
    .prepare(
      `SELECT id, handle, handle_lower as handleLower, password_hash as passwordHash,
              is_admin as isAdmin, invite_code_used as inviteCodeUsed, created_at as createdAt
         FROM users WHERE id = ?`,
    )
    .get(id) as UserRow | undefined;
  return row ?? null;
}

export function getUserByHandle(db: DatabaseSync, handle: string): UserRow | null {
  const row = db
    .prepare(
      `SELECT id, handle, handle_lower as handleLower, password_hash as passwordHash,
              is_admin as isAdmin, invite_code_used as inviteCodeUsed, created_at as createdAt
         FROM users WHERE handle_lower = ?`,
    )
    .get(handle.toLowerCase()) as UserRow | undefined;
  return row ?? null;
}

export function createSession(db: DatabaseSync, userId: number): string {
  const id = randomBytes(32).toString("hex");
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const expIso = new Date(now + SESSION_TTL_MS).toISOString();
  db.prepare(
    `INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(id, userId, nowIso, nowIso, expIso);
  return id;
}

export function destroySession(db: DatabaseSync, sessionId: string): void {
  db.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);
}

/** Look up a session, validate freshness, and bump last_seen / expires.
 *  Returns the owning user or null if expired/missing. */
export function touchSession(db: DatabaseSync, sessionId: string): UserRow | null {
  const row = db
    .prepare(
      `SELECT user_id as userId, expires_at as expiresAt
         FROM sessions WHERE id = ?`,
    )
    .get(sessionId) as { userId: number; expiresAt: string } | undefined;
  if (!row) return null;
  const now = Date.now();
  if (Date.parse(row.expiresAt) <= now) {
    db.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);
    return null;
  }
  const nowIso = new Date(now).toISOString();
  const expIso = new Date(now + SESSION_TTL_MS).toISOString();
  db.prepare(
    "UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?",
  ).run(nowIso, expIso, sessionId);
  return getUserById(db, row.userId);
}

/** Admin-only helper used by the seeding CLI: insert an invite code. */
export function insertInviteCode(db: DatabaseSync, code: string, label?: string): void {
  db.prepare(
    "INSERT INTO invite_codes (code, label, created_at) VALUES (LOWER(?), ?, ?)",
  ).run(code, label ?? null, new Date().toISOString());
}
