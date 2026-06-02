import { beforeEach, describe, expect, it } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import { insertInviteCode, createUser } from "./auth.js";
import { openDb } from "./db.js";
import { insertPuzzleRow, type RawPuzzle } from "./importer.js";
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
  writeBoardSnapshot,
} from "./boards.js";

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
beforeEach(() => {
  db = openDb(":memory:");
  insertPuzzleRow(db, samplePuzzle);
});

describe("listPuzzles + getPuzzle", () => {
  it("returns the imported puzzle by id and by date", () => {
    const list = listPuzzles(db);
    expect(list).toHaveLength(1);
    const p = getPuzzle(db, list[0]!.id);
    expect(p?.date).toBe(samplePuzzle.date);
    const byDate = getPuzzleByDate(db, samplePuzzle.date);
    expect(byDate?.id).toBe(p?.id);
  });

  it("returns null for an unknown id/date", () => {
    expect(getPuzzle(db, 9999)).toBeNull();
    expect(getPuzzleByDate(db, "1999-01-01")).toBeNull();
  });
});

describe("createBoardFromPuzzle", () => {
  it("stamps a board with a shuffled 16-tile order", () => {
    const puzzle = getPuzzle(db, 1)!;
    const boardId = createBoardFromPuzzle(db, puzzle, null, () => 0.5);
    const board = loadBoard(db, boardId)!;
    expect(board.tileOrder).toHaveLength(16);
    expect(new Set(board.tileOrder).size).toBe(16);
    expect(board.snapshot.tileOrder).toEqual(board.tileOrder);
    expect(board.snapshot.status).toBe("in_progress");
    expect(board.snapshot.foundGroups).toEqual([]);
    expect(board.snapshot.mistakes).toBe(0);
    expect(board.groups).toEqual(puzzle.groups);
  });

  it("denormalises puzzle date and status onto the board row", () => {
    const puzzle = getPuzzle(db, 1)!;
    const boardId = createBoardFromPuzzle(db, puzzle);
    const board = loadBoard(db, boardId)!;
    expect(board.puzzleDate).toBe(puzzle.date);
    expect(board.status).toBe("in_progress");
  });
});

describe("publicBoardState", () => {
  it("strips the groups answer key", () => {
    const puzzle = getPuzzle(db, 1)!;
    const boardId = createBoardFromPuzzle(db, puzzle);
    const board = loadBoard(db, boardId)!;
    const pub = publicBoardState(board);
    expect(pub.meta.date).toBe(puzzle.date);
    expect(pub.snapshot.tileOrder).toEqual(board.tileOrder);
    // The public shape has no `groups` key on snapshot or meta.
    expect(JSON.stringify(pub)).not.toContain("WET WEATHER");
  });
});

describe("membership", () => {
  function mkUser(handle: string): number {
    const r = createUser(db, { handle, password: "hunter22", inviteCode: "pals" });
    if (!r.ok) throw new Error("setup failure: " + r.reason);
    return r.user.id;
  }

  beforeEach(() => {
    insertInviteCode(db, "pals");
  });

  it("createBoardFromPuzzle inserts the owner into boards_users", () => {
    const userId = mkUser("joel");
    const boardId = createBoardFromPuzzle(db, getPuzzle(db, 1)!, userId);
    expect(isMember(db, boardId, userId)).toBe(true);
    expect(countMembers(db, boardId)).toBe(1);
  });

  it("findMemberBoardForPuzzle returns most-recent for the user", () => {
    const userId = mkUser("joel");
    const b1 = createBoardFromPuzzle(db, getPuzzle(db, 1)!, userId);
    db.prepare("UPDATE boards SET updated_at = ? WHERE id = ?").run("2020-01-01T00:00:00.000Z", b1);
    const b2 = createBoardFromPuzzle(db, getPuzzle(db, 1)!, userId);
    expect(findMemberBoardForPuzzle(db, userId, 1)).toBe(b2);
  });

  it("findMemberBoardForPuzzle includes boards shared with the user", () => {
    const owner = mkUser("joel");
    const sharee = mkUser("moth");
    const boardId = createBoardFromPuzzle(db, getPuzzle(db, 1)!, owner);
    expect(findMemberBoardForPuzzle(db, sharee, 1)).toBeNull();
    addBoardMembership(db, boardId, sharee);
    expect(findMemberBoardForPuzzle(db, sharee, 1)).toBe(boardId);
  });

  it("addBoardMembership is idempotent", () => {
    const userId = mkUser("joel");
    const sharee = mkUser("moth");
    const boardId = createBoardFromPuzzle(db, getPuzzle(db, 1)!, userId);
    expect(addBoardMembership(db, boardId, sharee)).toBe(true);
    expect(addBoardMembership(db, boardId, sharee)).toBe(false);
    expect(countMembers(db, boardId)).toBe(2);
  });

  it("removeBoardMembership drops the row", () => {
    const owner = mkUser("joel");
    const sharee = mkUser("moth");
    const boardId = createBoardFromPuzzle(db, getPuzzle(db, 1)!, owner);
    addBoardMembership(db, boardId, sharee);
    removeBoardMembership(db, boardId, sharee);
    expect(isMember(db, boardId, sharee)).toBe(false);
    expect(countMembers(db, boardId)).toBe(1);
  });

  it("deleteBoard cascades boards_users rows", () => {
    const owner = mkUser("joel");
    const sharee = mkUser("moth");
    const boardId = createBoardFromPuzzle(db, getPuzzle(db, 1)!, owner);
    addBoardMembership(db, boardId, sharee);
    deleteBoard(db, boardId);
    expect(countMembers(db, boardId)).toBe(0);
  });

  it("listMyBoards returns rows with co-player handles excluded", () => {
    const owner = mkUser("joel");
    const sharee = mkUser("moth");
    const boardId = createBoardFromPuzzle(db, getPuzzle(db, 1)!, owner);
    addBoardMembership(db, boardId, sharee);

    const ownerView = listMyBoards(db, owner);
    expect(ownerView).toHaveLength(1);
    expect(ownerView[0]!.members).toEqual(["moth"]);
    expect(ownerView[0]!.progress).toBe("0/4");

    const shareeView = listMyBoards(db, sharee);
    expect(shareeView[0]!.members).toEqual(["joel"]);
  });

  it("getMemberBoardStatusByDate matches the membership query", () => {
    const owner = mkUser("joel");
    const sharee = mkUser("moth");
    const boardId = createBoardFromPuzzle(db, getPuzzle(db, 1)!, owner);
    addBoardMembership(db, boardId, sharee);
    const entries = getMemberBoardStatusByDate(db, sharee);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.date).toBe(samplePuzzle.date);
    expect(entries[0]!.status).toBe("in_progress");
  });
});

describe("writeBoardSnapshot", () => {
  it("persists snapshot and status mutations", () => {
    const puzzle = getPuzzle(db, 1)!;
    const boardId = createBoardFromPuzzle(db, puzzle);
    const board = loadBoard(db, boardId)!;
    board.snapshot.mistakes = 2;
    board.snapshot.status = "solved";
    board.snapshot.version = 5;
    writeBoardSnapshot(db, board, "[]");
    const reloaded = loadBoard(db, boardId)!;
    expect(reloaded.snapshot.mistakes).toBe(2);
    expect(reloaded.snapshot.version).toBe(5);
    expect(reloaded.status).toBe("solved");
  });
});
