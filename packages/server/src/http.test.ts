import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import type { DatabaseSync } from "node:sqlite";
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
  insertPuzzleRow(db, samplePuzzle);
  app = Fastify({ logger: false });
  registerHttpRoutes(app, { db });
  await app.ready();
});

afterEach(async () => {
  await app.close();
  db.close();
});

describe("GET /api/health", () => {
  it("returns ok", async () => {
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
  });
});

describe("GET /api/puzzles", () => {
  it("lists imported puzzles", async () => {
    const res = await app.inject({ method: "GET", url: "/api/puzzles" });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { puzzles: Array<{ id: number; date: string }> };
    expect(body.puzzles).toHaveLength(1);
    expect(body.puzzles[0]!.date).toBe(samplePuzzle.date);
  });
});

describe("POST /api/boards", () => {
  it("stamps a board from a puzzleId and returns the boardId", async () => {
    const puzzleId = (db.prepare("SELECT id FROM puzzles").get() as { id: number }).id;
    const res = await app.inject({
      method: "POST",
      url: "/api/boards",
      payload: { puzzleId },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { boardId: string };
    expect(body.boardId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("stamps a board from a date", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/boards",
      payload: { date: samplePuzzle.date },
    });
    expect(res.statusCode).toBe(200);
  });

  it("404s on unknown puzzle", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/boards",
      payload: { puzzleId: 9999 },
    });
    expect(res.statusCode).toBe(404);
  });

  it("404s on unknown date", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/boards",
      payload: { date: "1999-01-01" },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe("GET /api/boards/:id", () => {
  it("returns meta + snapshot without leaking groups", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/boards",
      payload: { date: samplePuzzle.date },
    });
    const { boardId } = created.json() as { boardId: string };

    const res = await app.inject({ method: "GET", url: `/api/boards/${boardId}` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.meta.date).toBe(samplePuzzle.date);
    expect(body.snapshot.tileOrder).toHaveLength(16);
    expect(JSON.stringify(body)).not.toContain("WET WEATHER");
    expect(JSON.stringify(body)).not.toContain("PALINDROMES");
  });

  it("404s on unknown board", async () => {
    const res = await app.inject({ method: "GET", url: "/api/boards/does-not-exist" });
    expect(res.statusCode).toBe(404);
  });
});
