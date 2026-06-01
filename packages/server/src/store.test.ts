import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import type { WebSocket } from "ws";
import { createBoardFromPuzzle, getPuzzle, loadBoard } from "./boards.js";
import { openDb } from "./db.js";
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
let boardId: string;
let store: BoardStore;
const fakeSocket = () => ({}) as unknown as WebSocket;

beforeEach(() => {
  db = openDb(":memory:");
  insertPuzzleRow(db, samplePuzzle);
  boardId = createBoardFromPuzzle(db, getPuzzle(db, 1)!);
  store = new BoardStore(db, { flushDelayMs: 20 });
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  db.close();
});

describe("BoardStore", () => {
  it("lazy-loads on first get and caches", () => {
    const ws = fakeSocket();
    const entry = store.attachSocket(boardId, ws);
    expect(entry).not.toBeNull();
    expect(entry!.row.id).toBe(boardId);
    expect(store.has(boardId)).toBe(true);
  });

  it("returns null for an unknown board", () => {
    expect(store.attachSocket("nope", fakeSocket())).toBeNull();
  });

  it("flushes after the debounce window", () => {
    const ws = fakeSocket();
    const entry = store.attachSocket(boardId, ws)!;
    entry.row.snapshot.mistakes = 1;
    store.markDirty(boardId);
    expect((loadBoard(db, boardId) as { snapshot: { mistakes: number } }).snapshot.mistakes).toBe(0);
    vi.advanceTimersByTime(25);
    expect((loadBoard(db, boardId) as { snapshot: { mistakes: number } }).snapshot.mistakes).toBe(1);
  });

  it("debounces: a second mutation defers the flush", () => {
    const ws = fakeSocket();
    const entry = store.attachSocket(boardId, ws)!;
    entry.row.snapshot.mistakes = 1;
    store.markDirty(boardId);
    vi.advanceTimersByTime(15);
    entry.row.snapshot.mistakes = 2;
    store.markDirty(boardId);
    vi.advanceTimersByTime(15);
    // Still not flushed — the second markDirty pushed it back.
    expect((loadBoard(db, boardId) as { snapshot: { mistakes: number } }).snapshot.mistakes).toBe(0);
    vi.advanceTimersByTime(20);
    expect((loadBoard(db, boardId) as { snapshot: { mistakes: number } }).snapshot.mistakes).toBe(2);
  });

  it("flush+evicts on the last socket leaving", () => {
    const a = fakeSocket();
    const b = fakeSocket();
    const entry = store.attachSocket(boardId, a)!;
    store.attachSocket(boardId, b);
    entry.row.snapshot.mistakes = 3;
    store.markDirty(boardId);
    store.detachSocket(boardId, a);
    expect(store.has(boardId)).toBe(true);
    store.detachSocket(boardId, b);
    expect(store.has(boardId)).toBe(false);
    // The leaving flush ran synchronously.
    expect((loadBoard(db, boardId) as { snapshot: { mistakes: number } }).snapshot.mistakes).toBe(3);
  });

  it("flushAll persists every dirty cached board", () => {
    const otherBoardId = createBoardFromPuzzle(db, getPuzzle(db, 1)!);
    const a = store.attachSocket(boardId, fakeSocket())!;
    const b = store.attachSocket(otherBoardId, fakeSocket())!;
    a.row.snapshot.mistakes = 1;
    b.row.snapshot.mistakes = 2;
    store.markDirty(boardId);
    store.markDirty(otherBoardId);
    store.flushAll();
    expect((loadBoard(db, boardId) as { snapshot: { mistakes: number } }).snapshot.mistakes).toBe(1);
    expect((loadBoard(db, otherBoardId) as { snapshot: { mistakes: number } }).snapshot.mistakes).toBe(2);
  });
});
