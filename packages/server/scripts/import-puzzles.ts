#!/usr/bin/env tsx
/**
 * CLI: import puzzles from connections.json into the puzzles table.
 *
 *   npx tsx packages/server/scripts/import-puzzles.ts <file.json>
 *
 * Re-runs are safe — each puzzle is content-deduped, so importing the
 * same json twice inserts nothing the second time. Per-puzzle outcomes
 * are summarised at the end.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { openDb } from "../src/db.js";
import { insertPuzzleRow, loadPuzzlesFromJson, type ImportResult } from "../src/importer.js";

const [, , inputArg] = process.argv;
if (!inputArg) {
  console.error("usage: import-puzzles.ts <connections.json>");
  process.exit(2);
}

const path = resolve(inputArg);
const buf = readFileSync(path);
const loaded = loadPuzzlesFromJson(buf);
console.log(`loaded ${loaded.puzzles.length} puzzle(s) from ${path}`);
if (loaded.skipped.length) {
  console.log(`skipped ${loaded.skipped.length} unparseable entr${loaded.skipped.length === 1 ? "y" : "ies"}:`);
  for (const s of loaded.skipped) console.log(`  - entry ${s.index}: ${s.reason}`);
}

const db = openDb();
const tally: Record<ImportResult, number> = {
  inserted: 0,
  "duplicate-content": 0,
  "duplicate-date": 0,
  "duplicate-nyt-id": 0,
};
db.exec("BEGIN");
try {
  for (const p of loaded.puzzles) {
    const result = insertPuzzleRow(db, p);
    tally[result]++;
  }
  db.exec("COMMIT");
} catch (e) {
  db.exec("ROLLBACK");
  throw e;
}
db.close();

console.log("done.");
console.log(`  inserted:           ${tally.inserted}`);
console.log(`  duplicate-content:  ${tally["duplicate-content"]}`);
console.log(`  duplicate-date:     ${tally["duplicate-date"]}`);
console.log(`  duplicate-nyt-id:   ${tally["duplicate-nyt-id"]}`);
