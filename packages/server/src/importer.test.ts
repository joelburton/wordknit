import { describe, expect, it } from "vitest";
import { openDb } from "./db.js";
import {
  contentHash,
  insertPuzzleRow,
  loadPuzzlesFromJson,
  parsePuzzleEntry,
  type RawPuzzle,
} from "./importer.js";

const sample: RawPuzzle = {
  nytId: 1,
  date: "2023-06-12",
  groups: [
    { level: 0, group: "WET WEATHER", members: ["HAIL", "RAIN", "SLEET", "SNOW"] },
    { level: 1, group: "NBA TEAMS", members: ["BUCKS", "HEAT", "JAZZ", "NETS"] },
    { level: 2, group: "KEYBOARD KEYS", members: ["OPTION", "RETURN", "SHIFT", "TAB"] },
    { level: 3, group: "PALINDROMES", members: ["KAYAK", "LEVEL", "MOM", "RACECAR"] },
  ],
};

describe("contentHash", () => {
  it("ignores group order and member order", () => {
    const reordered: RawPuzzle["groups"] = [
      { ...sample.groups[3]! },
      { ...sample.groups[0]!, members: ["SNOW", "RAIN", "HAIL", "SLEET"] },
      { ...sample.groups[2]! },
      { ...sample.groups[1]! },
    ];
    expect(contentHash(reordered)).toBe(contentHash(sample.groups));
  });

  it("differs when a member changes", () => {
    const mutated = sample.groups.map((g, i) =>
      i === 0 ? { ...g, members: ["HAIL", "RAIN", "SLEET", "FOG"] } : g,
    );
    expect(contentHash(mutated)).not.toBe(contentHash(sample.groups));
  });
});

describe("parsePuzzleEntry", () => {
  it("accepts a well-formed entry", () => {
    const raw = {
      id: 1,
      date: "2023-06-12",
      answers: sample.groups.map((g) => ({ level: g.level, group: g.group, members: g.members })),
    };
    const parsed = parsePuzzleEntry(raw);
    expect(parsed.nytId).toBe(1);
    expect(parsed.date).toBe("2023-06-12");
    expect(parsed.groups).toHaveLength(4);
  });

  it("rejects a missing field", () => {
    expect(() => parsePuzzleEntry({ id: 1, date: "x" })).toThrow();
  });

  it("rejects duplicate tiles within a puzzle", () => {
    const bad = {
      id: 2,
      date: "2023-06-13",
      answers: [
        { level: 0, group: "A", members: ["X", "Y", "Z", "W"] },
        { level: 1, group: "B", members: ["X", "B", "C", "D"] },
        { level: 2, group: "C", members: ["E", "F", "G", "H"] },
        { level: 3, group: "D", members: ["I", "J", "K", "L"] },
      ],
    };
    expect(() => parsePuzzleEntry(bad)).toThrow(/duplicate tile/);
  });
});

describe("loadPuzzlesFromJson", () => {
  it("parses an array of entries", () => {
    const json = JSON.stringify([
      {
        id: sample.nytId,
        date: sample.date,
        answers: sample.groups,
      },
    ]);
    const out = loadPuzzlesFromJson(json);
    expect(out.puzzles).toHaveLength(1);
    expect(out.skipped).toEqual([]);
    expect(out.puzzles[0]!.nytId).toBe(1);
  });

  it("collects per-entry parse failures and keeps going", () => {
    const json = JSON.stringify([
      { id: 1, date: "2023-06-12", answers: sample.groups },
      { id: 2 },
      { id: 3, date: "2023-06-14", answers: sample.groups },
    ]);
    const out = loadPuzzlesFromJson(json);
    expect(out.puzzles.map((p) => p.nytId)).toEqual([1, 3]);
    expect(out.skipped).toHaveLength(1);
    expect(out.skipped[0]!.index).toBe(1);
  });
});

describe("insertPuzzleRow", () => {
  it("inserts a fresh row", () => {
    const db = openDb(":memory:");
    expect(insertPuzzleRow(db, sample)).toBe("inserted");
    const row = db.prepare("SELECT date FROM puzzles WHERE nyt_id = 1").get() as { date: string };
    expect(row.date).toBe("2023-06-12");
    db.close();
  });

  it("detects a content-hash duplicate even under a different date+id", () => {
    const db = openDb(":memory:");
    insertPuzzleRow(db, sample);
    const clone: RawPuzzle = { ...sample, nytId: 999, date: "2099-01-01" };
    expect(insertPuzzleRow(db, clone)).toBe("duplicate-content");
    db.close();
  });

  it("detects a date duplicate", () => {
    const db = openDb(":memory:");
    insertPuzzleRow(db, sample);
    const sameDateDifferentContent: RawPuzzle = {
      nytId: 2,
      date: sample.date,
      groups: sample.groups.map((g, i) =>
        i === 0 ? { ...g, members: ["A", "B", "C", "D"] } : g,
      ),
    };
    expect(insertPuzzleRow(db, sameDateDifferentContent)).toBe("duplicate-date");
    db.close();
  });

  it("detects an nyt_id duplicate", () => {
    const db = openDb(":memory:");
    insertPuzzleRow(db, sample);
    const sameIdDifferentEverythingElse: RawPuzzle = {
      nytId: sample.nytId,
      date: "2099-01-01",
      groups: sample.groups.map((g, i) =>
        i === 0 ? { ...g, members: ["A", "B", "C", "D"] } : g,
      ),
    };
    expect(insertPuzzleRow(db, sameIdDifferentEverythingElse)).toBe("duplicate-nyt-id");
    db.close();
  });
});
