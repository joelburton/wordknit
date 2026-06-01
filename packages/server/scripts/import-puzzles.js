#!/usr/bin/env tsx
"use strict";
/**
 * CLI: import puzzles from connections.json into the puzzles table.
 *
 *   npx tsx packages/server/scripts/import-puzzles.ts <file.json>
 *
 * Re-runs are safe — each puzzle is content-deduped, so importing the
 * same json twice inserts nothing the second time. Per-puzzle outcomes
 * are summarised at the end.
 */
Object.defineProperty(exports, "__esModule", { value: true });
var node_fs_1 = require("node:fs");
var node_path_1 = require("node:path");
var db_js_1 = require("../src/db.js");
var importer_js_1 = require("../src/importer.js");
var _a = process.argv, inputArg = _a[2];
if (!inputArg) {
    console.error("usage: import-puzzles.ts <connections.json>");
    process.exit(2);
}
var path = (0, node_path_1.resolve)(inputArg);
var buf = (0, node_fs_1.readFileSync)(path);
var loaded = (0, importer_js_1.loadPuzzlesFromJson)(buf);
console.log("loaded ".concat(loaded.puzzles.length, " puzzle(s) from ").concat(path));
if (loaded.skipped.length) {
    console.log("skipped ".concat(loaded.skipped.length, " unparseable entr").concat(loaded.skipped.length === 1 ? "y" : "ies", ":"));
    for (var _i = 0, _b = loaded.skipped; _i < _b.length; _i++) {
        var s = _b[_i];
        console.log("  - entry ".concat(s.index, ": ").concat(s.reason));
    }
}
var db = (0, db_js_1.openDb)();
var tally = {
    inserted: 0,
    "duplicate-content": 0,
    "duplicate-date": 0,
    "duplicate-nyt-id": 0,
};
db.exec("BEGIN");
try {
    for (var _c = 0, _d = loaded.puzzles; _c < _d.length; _c++) {
        var p = _d[_c];
        var result = (0, importer_js_1.insertPuzzleRow)(db, p);
        tally[result]++;
    }
    db.exec("COMMIT");
}
catch (e) {
    db.exec("ROLLBACK");
    throw e;
}
db.close();
console.log("done.");
console.log("  inserted:           ".concat(tally.inserted));
console.log("  duplicate-content:  ".concat(tally["duplicate-content"]));
console.log("  duplicate-date:     ".concat(tally["duplicate-date"]));
console.log("  duplicate-nyt-id:   ".concat(tally["duplicate-nyt-id"]));
