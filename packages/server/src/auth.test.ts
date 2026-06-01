import { beforeEach, describe, expect, it } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import { openDb } from "./db.js";
import {
  createSession,
  createUser,
  destroySession,
  getUserById,
  hashPassword,
  insertInviteCode,
  touchSession,
  validateHandle,
  validatePassword,
  verifyPassword,
} from "./auth.js";

let db: DatabaseSync;
beforeEach(() => {
  db = openDb(":memory:");
  insertInviteCode(db, "Pals", "test code");
});

describe("hashPassword + verifyPassword", () => {
  it("round-trips", () => {
    const hash = hashPassword("hunter2");
    expect(verifyPassword("hunter2", hash)).toBe(true);
    expect(verifyPassword("wrong", hash)).toBe(false);
  });

  it("rejects garbage stored values", () => {
    expect(verifyPassword("hunter2", "not-a-hash")).toBe(false);
    expect(verifyPassword("hunter2", "scrypt$bad")).toBe(false);
  });
});

describe("validateHandle", () => {
  it("accepts reasonable handles", () => {
    expect(validateHandle("joel")).toBe(true);
    expect(validateHandle("Dr_Anagram")).toBe(true);
    expect(validateHandle("a1")).toBe(true);
  });
  it("rejects too-short / odd chars / too-long", () => {
    expect(validateHandle("a")).toBe(false);
    expect(validateHandle("with space")).toBe(false);
    expect(validateHandle("x".repeat(25))).toBe(false);
    expect(validateHandle("@joel")).toBe(false);
    expect(validateHandle("")).toBe(false);
  });
});

describe("validatePassword", () => {
  it("requires 6+ chars", () => {
    expect(validatePassword("abc12")).toBe(false);
    expect(validatePassword("abc123")).toBe(true);
  });
});

describe("createUser", () => {
  it("creates a user with a valid invite code", () => {
    const res = createUser(db, { handle: "moth", password: "hunter22", inviteCode: "pals" });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.user.handle).toBe("moth");
  });

  it("accepts the invite code case-insensitively", () => {
    const res = createUser(db, { handle: "moth", password: "hunter22", inviteCode: "PALS" });
    expect(res.ok).toBe(true);
  });

  it("rejects unknown invite code", () => {
    const res = createUser(db, { handle: "moth", password: "hunter22", inviteCode: "nope" });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("bad-invite-code");
  });

  it("rejects duplicate handle (case-insensitive)", () => {
    createUser(db, { handle: "Joel", password: "hunter22", inviteCode: "pals" });
    const res = createUser(db, { handle: "joel", password: "hunter22", inviteCode: "pals" });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("handle-taken");
  });

  it("rejects bad password", () => {
    const res = createUser(db, { handle: "joel", password: "abc", inviteCode: "pals" });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("bad-password");
  });

  it("rejects bad handle", () => {
    const res = createUser(db, { handle: "joel space", password: "hunter22", inviteCode: "pals" });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("bad-handle");
  });
});

describe("sessions", () => {
  it("creates, touches, and destroys", () => {
    const r = createUser(db, { handle: "joel", password: "hunter22", inviteCode: "pals" });
    if (!r.ok) throw new Error("setup failure");
    const sid = createSession(db, r.user.id);
    expect(sid).toMatch(/^[0-9a-f]{64}$/);
    const touched = touchSession(db, sid);
    expect(touched?.handle).toBe("joel");
    destroySession(db, sid);
    expect(touchSession(db, sid)).toBeNull();
  });

  it("touchSession returns null on expired", () => {
    const r = createUser(db, { handle: "joel", password: "hunter22", inviteCode: "pals" });
    if (!r.ok) throw new Error("setup failure");
    const sid = createSession(db, r.user.id);
    db.prepare("UPDATE sessions SET expires_at = ? WHERE id = ?").run("1999-01-01T00:00:00.000Z", sid);
    expect(touchSession(db, sid)).toBeNull();
    expect(db.prepare("SELECT id FROM sessions WHERE id = ?").get(sid)).toBeUndefined();
  });

  it("getUserById round-trips", () => {
    const r = createUser(db, { handle: "joel", password: "hunter22", inviteCode: "pals" });
    if (!r.ok) throw new Error("setup failure");
    expect(getUserById(db, r.user.id)?.handle).toBe("joel");
    expect(getUserById(db, 9999)).toBeNull();
  });
});
