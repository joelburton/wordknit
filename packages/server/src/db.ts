/**
 * SQLite handle + migration runner. Uses Node's built-in node:sqlite
 * (synchronous, ships with Node 22.5+, stable in 24+).
 *
 * Migrations are tracked via PRAGMA user_version — append-only array,
 * each migration runs in its own transaction.
 */

import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_DB_PATH = resolve(here, "..", "data", "connections.db");

export interface Migration {
  version: number;
  up: (db: DatabaseSync) => void;
}

export const migrations: Migration[] = [
  {
    // Puzzles are CLI-imported from connections.json (NYT archive). One
    // row per date; `nyt_id` is the original incrementing id in that
    // file, kept for forensic interest only. `groups` is the JSON answer
    // key — never shipped to a client; boards copy it at stamp time and
    // the server uses it to validate guesses. `content_hash` dedups
    // re-imports across renamed slugs.
    //
    // Boards are self-contained playthroughs. `puzzle_id` is informational
    // (matches the crossplay convention) — not an FK, nullable, may
    // dangle if a puzzle row is later deleted. `tile_order` is the
    // shuffled-once 16-element display order. `groups` is a copy of the
    // puzzle's answer key, so deleting the puzzle leaves the board
    // playable. `snapshot` is the live JSON state (found groups,
    // guesses, mistakes, scratchpad). `status` is denormalized for the
    // home-page list query so it doesn't have to peek into the snapshot
    // blob.
    version: 1,
    up: (db) => {
      db.exec(`
        CREATE TABLE puzzles (
          id            INTEGER PRIMARY KEY AUTOINCREMENT,
          nyt_id        INTEGER NOT NULL UNIQUE,
          date          TEXT    NOT NULL UNIQUE,
          groups        TEXT    NOT NULL,
          content_hash  TEXT    NOT NULL UNIQUE,
          created_at    TEXT    NOT NULL
        );

        CREATE TABLE boards (
          id            TEXT    PRIMARY KEY,
          puzzle_id     INTEGER,
          puzzle_date   TEXT,
          groups        TEXT    NOT NULL,
          tile_order    TEXT    NOT NULL,
          snapshot      TEXT    NOT NULL,
          chat          TEXT    NOT NULL DEFAULT '[]',
          status        TEXT    NOT NULL DEFAULT 'in_progress',
          created_at    TEXT    NOT NULL,
          updated_at    TEXT    NOT NULL
        );

        CREATE INDEX boards_puzzle_id  ON boards (puzzle_id);
        CREATE INDEX boards_updated_at ON boards (updated_at DESC);
      `);
    },
  },
];

export function openDb(path: string = process.env.DB_PATH ?? DEFAULT_DB_PATH): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA synchronous = NORMAL");
  db.exec("PRAGMA foreign_keys = ON");
  runMigrations(db);
  return db;
}

function runMigrations(db: DatabaseSync): void {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  const current = row.user_version;
  const pending = migrations
    .filter((m) => m.version > current)
    .sort((a, b) => a.version - b.version);
  for (const m of pending) {
    db.exec("BEGIN");
    try {
      m.up(db);
      db.exec(`PRAGMA user_version = ${m.version}`);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }
}

let _db: DatabaseSync | undefined;

export function getDb(): DatabaseSync {
  if (!_db) _db = openDb();
  return _db;
}

export function closeDb(): void {
  if (_db) {
    _db.close();
    _db = undefined;
  }
}
