/**
 * Puzzle importer. Two surfaces:
 *   - `insertPuzzleRow(db, puzzle)`: pure DB op; idempotent on
 *     `content_hash`. Used by the CLI script and tests.
 *   - `loadPuzzlesFromJson(buffer)`: parses connections.json into the
 *     internal shape, validating each entry. Pure, no I/O.
 *
 * The on-disk JSON shape is the format of the public NYT-archive
 * dataset (`[{id, date, answers: [{level, group, members[4]}, ...]}]`).
 * We rename `id` to `nyt_id` in storage to make it unambiguous that
 * the column doesn't match our own `puzzles.id` autoincrement key.
 */

import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { asLevel, type Group } from "./connections.js";

export type RawPuzzle = {
  nytId: number;
  date: string;
  groups: Group[];
};

export type ImportResult = "inserted" | "duplicate-content" | "duplicate-date" | "duplicate-nyt-id";

/** Stable hash over the puzzle's solving content. Two puzzles that ask
 *  the same question (same groups, same members) collide regardless of
 *  date or NYT id — useful for catching re-imports. */
export function contentHash(groups: Group[]): string {
  // Canonicalize before hashing: sort groups by level, sort members
  // alphabetically. Then JSON-stringify. Two identical group-sets
  // collide even if the file ordering differs.
  const canonical = groups
    .slice()
    .sort((a, b) => a.level - b.level)
    .map((g) => ({ level: g.level, group: g.group, members: g.members.slice().sort() }));
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

/** Validate one entry from connections.json and shape it. Throws on
 *  malformed input — the caller (CLI or test) decides whether to skip
 *  or abort. */
export function parsePuzzleEntry(entry: unknown): RawPuzzle {
  if (!entry || typeof entry !== "object") throw new Error("entry is not an object");
  const e = entry as Record<string, unknown>;
  if (typeof e.id !== "number") throw new Error("entry.id must be a number");
  if (typeof e.date !== "string") throw new Error("entry.date must be a string");
  if (!Array.isArray(e.answers) || e.answers.length !== 4) {
    throw new Error("entry.answers must be an array of 4 groups");
  }
  const groups: Group[] = e.answers.map((a: unknown, idx: number): Group => {
    if (!a || typeof a !== "object") throw new Error(`answers[${idx}] is not an object`);
    const ag = a as Record<string, unknown>;
    if (typeof ag.level !== "number") throw new Error(`answers[${idx}].level must be a number`);
    if (typeof ag.group !== "string") throw new Error(`answers[${idx}].group must be a string`);
    if (!Array.isArray(ag.members) || ag.members.length !== 4) {
      throw new Error(`answers[${idx}].members must be a 4-element array`);
    }
    const members = ag.members.map((m, i) => {
      if (typeof m !== "string") throw new Error(`answers[${idx}].members[${i}] must be a string`);
      return m;
    });
    // From 2025-09-20 the public dataset records `level: -1` for every
    // group (the source stopped collecting difficulty). Fall back to
    // array position — preserves a stable 0..3 mapping so our color
    // coding still works, even if it no longer matches NYT's intended
    // difficulty for those days.
    const level = ag.level === -1 ? asLevel(idx) : asLevel(ag.level);
    return { level, group: ag.group, members };
  });
  // Verify all 16 members are unique within the puzzle. The dataset is
  // clean but a malformed entry here would lead to ambiguous guess
  // evaluation; cheaper to catch at import.
  const seen = new Set<string>();
  for (const g of groups) {
    for (const m of g.members) {
      if (seen.has(m)) throw new Error(`duplicate tile within puzzle: ${m}`);
      seen.add(m);
    }
  }
  if (seen.size !== 16) throw new Error(`expected 16 distinct tiles, got ${seen.size}`);
  return { nytId: e.id, date: e.date, groups };
}

export type LoadResult = {
  puzzles: RawPuzzle[];
  /** Per-entry parse failures, e.g. the 2025-04-01 April Fools' puzzle
   *  in the public dataset, which has 16 empty-string members. The CLI
   *  reports these and continues. */
  skipped: Array<{ index: number; reason: string }>;
};

export function loadPuzzlesFromJson(buf: Buffer | string): LoadResult {
  const text = typeof buf === "string" ? buf : buf.toString("utf8");
  const parsed = JSON.parse(text) as unknown;
  if (!Array.isArray(parsed)) throw new Error("connections.json root must be an array");
  const puzzles: RawPuzzle[] = [];
  const skipped: LoadResult["skipped"] = [];
  parsed.forEach((entry, i) => {
    try {
      puzzles.push(parsePuzzleEntry(entry));
    } catch (e) {
      skipped.push({ index: i, reason: (e as Error).message });
    }
  });
  return { puzzles, skipped };
}

/** Insert a single puzzle row. Returns:
 *    - "inserted"           on success
 *    - "duplicate-content"  if a row with the same content_hash exists
 *    - "duplicate-date"     if a row with the same date exists
 *    - "duplicate-nyt-id"   if a row with the same nyt_id exists
 *
 *  None of those are errors here — the CLI decides how to surface them. */
export function insertPuzzleRow(db: DatabaseSync, puzzle: RawPuzzle): ImportResult {
  const hash = contentHash(puzzle.groups);
  // Probe each unique constraint up front so we can return a specific
  // outcome instead of a generic constraint error.
  const byHash = db.prepare("SELECT id FROM puzzles WHERE content_hash = ?").get(hash);
  if (byHash) return "duplicate-content";
  const byDate = db.prepare("SELECT id FROM puzzles WHERE date = ?").get(puzzle.date);
  if (byDate) return "duplicate-date";
  const byNytId = db.prepare("SELECT id FROM puzzles WHERE nyt_id = ?").get(puzzle.nytId);
  if (byNytId) return "duplicate-nyt-id";

  db.prepare(
    `INSERT INTO puzzles (nyt_id, date, groups, content_hash, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(
    puzzle.nytId,
    puzzle.date,
    JSON.stringify(puzzle.groups),
    hash,
    new Date().toISOString(),
  );
  return "inserted";
}
