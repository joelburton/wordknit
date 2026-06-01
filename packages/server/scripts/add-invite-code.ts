#!/usr/bin/env tsx
/**
 * CLI: insert an invite code into the invite_codes table.
 *
 *   npx tsx packages/server/scripts/add-invite-code.ts <code> [label]
 *
 * Codes are stored lowercased; lookup at registration time is
 * case-insensitive. To revoke, just `DELETE FROM invite_codes WHERE
 * code = 'foo'` via sqlite3.
 */

import { insertInviteCode } from "../src/auth.js";
import { openDb } from "../src/db.js";

const [, , code, label] = process.argv;
if (!code) {
  console.error("usage: add-invite-code.ts <code> [label]");
  process.exit(2);
}

const db = openDb();
try {
  insertInviteCode(db, code, label);
  console.log(`inserted invite code: ${code.toLowerCase()}${label ? ` (${label})` : ""}`);
} catch (e) {
  if ((e as Error).message.includes("UNIQUE")) {
    console.error(`code "${code.toLowerCase()}" already exists`);
    process.exit(1);
  }
  throw e;
}
db.close();
