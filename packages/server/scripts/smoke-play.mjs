// E2E smoke test: connect, hello, play through a known puzzle.
import { WebSocket } from "ws";

const boardId = process.argv[2];
if (!boardId) {
  console.error("usage: play-board.mjs <boardId>");
  process.exit(2);
}

const ws = new WebSocket(`ws://127.0.0.1:3001/ws/boards/${boardId}`);
const seen = [];
ws.on("message", (raw) => {
  const m = JSON.parse(raw.toString());
  seen.push(m);
  console.log(">>", m.type, m.type === "snapshot" ? `(tiles=${m.snapshot.tileOrder.length})` : JSON.stringify({
    ...m, snapshot: undefined, revealedGroups: m.revealedGroups ? `[${m.revealedGroups.length}]` : undefined,
  }).slice(0, 200));
});

function send(msg) {
  ws.send(JSON.stringify(msg));
}

await new Promise((resolve) => ws.once("open", resolve));
await new Promise((r) => setTimeout(r, 50));

send({ type: "hello", name: "smoketester", color: "#0ea5e9" });

// The known puzzle is the 2023-06-12 one.
const guesses = [
  // Start with one wrong guess to exercise the path.
  ["HAIL", "BUCKS", "OPTION", "KAYAK"],
  // Then the four correct groups.
  ["HAIL", "RAIN", "SLEET", "SNOW"],
  ["BUCKS", "HEAT", "JAZZ", "NETS"],
  ["OPTION", "RETURN", "SHIFT", "TAB"],
  ["KAYAK", "LEVEL", "MOM", "RACECAR"],
];

for (const g of guesses) {
  send({ type: "selectionChanged", tiles: g });
  await new Promise((r) => setTimeout(r, 20));
  send({ type: "submitGuess", tiles: g });
  await new Promise((r) => setTimeout(r, 80));
}

await new Promise((r) => setTimeout(r, 200));
ws.close();
await new Promise((r) => ws.once("close", r));

const types = seen.map((m) => m.type);
console.log("types:", types.join(", "));
const solved = types.includes("puzzleSolved");
const founds = types.filter((t) => t === "groupFound").length;
const wrong = types.filter((t) => t === "wrongGuess").length;
if (solved && founds === 4 && wrong === 1) {
  console.log("E2E ✓  solved, 4 found, 1 miss");
  process.exit(0);
}
console.error("E2E ✗  unexpected outcome");
process.exit(1);
