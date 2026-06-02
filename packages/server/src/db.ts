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
  {
    // Phase 2: auth scaffolding. Three new tables plus boards.owner_id.
    //
    //   - users: accounts. handle_lower is the UNIQUE lookup column;
    //     handle preserves case for display. password_hash is the
    //     self-describing scrypt$N$r$p$salt$key string so we can rotate
    //     KDF params without a migration. invite_code_used is forensic
    //     ("delete every account from this code"). is_admin is a single
    //     bool; admin work is raw SQL.
    //   - invite_codes: shared-secret words an admin curates by hand.
    //     Stored lowercased; lookup is `code = LOWER(?)`.
    //   - sessions: cookie-keyed sessions, sliding 30-day expiry.
    //
    //   - boards.owner_id: every board created from here on records
    //     its creator. SET NULL on user delete so a user leaving
    //     doesn't cascade-kill shared boards (Phase 3 will use
    //     boards_users for membership; in Phase 2 owner stands in
    //     for "the only member" since sharing doesn't exist yet).
    //     Existing anon-era boards stay NULL.
    version: 2,
    up: (db) => {
      db.exec(`
        CREATE TABLE users (
          id                INTEGER PRIMARY KEY AUTOINCREMENT,
          handle            TEXT NOT NULL,
          handle_lower      TEXT NOT NULL UNIQUE,
          password_hash     TEXT NOT NULL,
          email             TEXT,
          is_admin          INTEGER NOT NULL DEFAULT 0,
          invite_code_used  TEXT,
          prefs             TEXT,
          created_at        TEXT NOT NULL
        );

        CREATE TABLE invite_codes (
          code        TEXT PRIMARY KEY,
          label       TEXT,
          created_at  TEXT NOT NULL
        );

        CREATE TABLE sessions (
          id            TEXT PRIMARY KEY,
          user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          created_at    TEXT NOT NULL,
          last_seen_at  TEXT NOT NULL,
          expires_at    TEXT NOT NULL
        );
        CREATE INDEX sessions_user_id    ON sessions (user_id);
        CREATE INDEX sessions_expires_at ON sessions (expires_at);

        ALTER TABLE boards ADD COLUMN owner_id INTEGER
          REFERENCES users(id) ON DELETE SET NULL;
        CREATE INDEX boards_owner_id ON boards (owner_id);
      `);
    },
  },
  {
    // Phase 3: sharing as an M2M. A user sees a board in "My Games"
    // iff they have a row in this table. Sharing = inserting a row;
    // "leave board" = deleting your row, and if it was the last
    // row, the route layer hard-deletes the board (force-closes WS
    // sockets + evicts the cache) in the same transaction.
    //
    // The "at most one board per (user, puzzle)" invariant lives in
    // application code (soft dedup), not the schema. Multiple boards
    // per pair are allowed (a user can have a solo board AND one
    // shared with them).
    //
    // Backfill: every existing board with an owner gets an
    // (owner, board) join row so anyone already on a Phase 2 board
    // keeps seeing it on My Games. Anon-era boards (owner_id NULL)
    // stay membership-less — URL-accessible but undiscoverable.
    version: 3,
    up: (db) => {
      db.exec(`
        CREATE TABLE boards_users (
          board_id    TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
          user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          created_at  TEXT NOT NULL,
          PRIMARY KEY (board_id, user_id)
        );
        CREATE INDEX boards_users_user_id ON boards_users (user_id);
      `);
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO boards_users (board_id, user_id, created_at)
         SELECT id, owner_id, ?
           FROM boards
          WHERE owner_id IS NOT NULL`,
      ).run(now);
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
