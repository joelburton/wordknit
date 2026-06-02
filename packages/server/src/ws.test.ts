import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import websocket from "@fastify/websocket";
import { WebSocket } from "ws";
import type { DatabaseSync } from "node:sqlite";
import type { ServerMessage, ClientMessage } from "@connections/shared";
import { openDb } from "./db.js";
import { insertPuzzleRow, type RawPuzzle } from "./importer.js";
import { createBoardFromPuzzle, getPuzzle } from "./boards.js";
import { BoardStore } from "./store.js";
import { registerWsRoutes } from "./ws.js";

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

type Harness = {
  app: FastifyInstance;
  db: DatabaseSync;
  store: BoardStore;
  port: number;
  boardId: string;
};

let h: Harness;

async function boot(): Promise<Harness> {
  const db = openDb(":memory:");
  insertPuzzleRow(db, samplePuzzle);
  const boardId = createBoardFromPuzzle(db, getPuzzle(db, 1)!);
  const store = new BoardStore(db, { flushDelayMs: 100 });
  const app = Fastify({ logger: false });
  await app.register(websocket);
  registerWsRoutes(app, { db, store, heartbeatIntervalMs: 1_000_000 });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const addr = app.server.address();
  if (typeof addr === "string" || addr === null) throw new Error("no listening port");
  return { app, db, store, port: addr.port, boardId };
}

/** Connect-time messages the server sends before the first user-driven
 *  message arrives. Tests skip past these with `awaitReady`. */
const STARTUP_TYPES = new Set(["snapshot", "chatHistory", "scratchpadState"]);

/** Test-side helper: wraps a WebSocket with a synchronous message
 *  queue so tests can wait on messages without racing the snapshot
 *  the server sends immediately on connect. */
type WsHandle = {
  ws: WebSocket;
  /** All messages received, oldest first. */
  messages: ServerMessage[];
  /** Wait for the next message after `fromIndex` (default: current length). */
  next: (fromIndex?: number) => Promise<ServerMessage>;
  /** Wait until all startup messages have arrived and return the
   *  current `messages.length` so tests can wait for messages
   *  *after* that index. */
  awaitReady: () => Promise<number>;
};

function open(port: number, boardId: string): WsHandle {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/boards/${boardId}`);
  const messages: ServerMessage[] = [];
  const waiters: Array<{ fromIndex: number; resolve: (m: ServerMessage) => void }> = [];
  ws.on("message", (raw) => {
    let msg: ServerMessage;
    try {
      msg = JSON.parse(raw.toString()) as ServerMessage;
    } catch {
      return;
    }
    messages.push(msg);
    for (let i = waiters.length - 1; i >= 0; i--) {
      const w = waiters[i]!;
      if (messages.length > w.fromIndex) {
        waiters.splice(i, 1);
        w.resolve(messages[w.fromIndex]!);
      }
    }
  });
  const handle: WsHandle = {
    ws,
    messages,
    next(fromIndex) {
      const idx = fromIndex ?? messages.length;
      if (messages.length > idx) return Promise.resolve(messages[idx]!);
      return new Promise((resolve) => waiters.push({ fromIndex: idx, resolve }));
    },
    async awaitReady() {
      // Wait for at least one message (the snapshot) and then settle
      // briefly so chatHistory + scratchpadState can also arrive.
      await handle.next(0);
      await delay(15);
      // If the last message is a startup type, we're at steady state.
      while (messages.length > 0 && STARTUP_TYPES.has(messages[messages.length - 1]!.type)) {
        const before = messages.length;
        await delay(10);
        if (messages.length === before) break;
      }
      return messages.length;
    },
  };
  return handle;
}

function waitClose(ws: WebSocket): Promise<{ code: number }> {
  return new Promise((resolve) => {
    ws.once("close", (code) => resolve({ code }));
  });
}

function send(ws: WebSocket, msg: ClientMessage): void {
  ws.send(JSON.stringify(msg));
}

async function delay(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

beforeEach(async () => {
  h = await boot();
});

afterEach(async () => {
  await h.app.close();
  // Let queued ws close handlers (which call store.detachSocket → flush)
  // run before we close the db underneath them.
  await new Promise((r) => setImmediate(r));
  h.db.close();
});

describe("ws /ws/boards/:id", () => {
  it("sends a snapshot on connect", async () => {
    const a = open(h.port, h.boardId);
    const msg = await a.next(0);
    expect(msg.type).toBe("snapshot");
    if (msg.type === "snapshot") {
      expect(msg.snapshot.tileOrder).toHaveLength(16);
    }
    a.ws.close();
    await waitClose(a.ws);
  });

  it("closes a connection for an unknown board", async () => {
    const a = open(h.port, "no-such-board");
    const { code } = await waitClose(a.ws);
    expect(code).toBe(4404);
  });

  it("rebroadcasts selectionChanged to peers but not the sender", async () => {
    const a = open(h.port, h.boardId);
    const b = open(h.port, h.boardId);
    const [, bReady] = await Promise.all([a.awaitReady(), b.awaitReady()]);

    send(a.ws, { type: "hello", name: "alpha", color: "#aa0000" });
    send(b.ws, { type: "hello", name: "beta", color: "#0000bb" });
    send(a.ws, { type: "selectionChanged", tiles: ["HAIL", "RAIN"] });

    const peerMsg = await b.next(bReady);
    expect(peerMsg.type).toBe("peerSelection");
    if (peerMsg.type === "peerSelection") {
      expect(peerMsg.color).toBe("#aa0000");
      expect(peerMsg.tiles).toEqual(["HAIL", "RAIN"]);
    }
    // Sender shouldn't have received its own selection broadcast.
    await delay(30);
    expect(a.messages.filter((m) => m.type === "peerSelection")).toHaveLength(0);

    a.ws.close();
    b.ws.close();
    await Promise.all([waitClose(a.ws), waitClose(b.ws)]);
  });

  it("broadcasts groupFound on a correct submit", async () => {
    const a = open(h.port, h.boardId);
    const ready = await a.awaitReady();
    send(a.ws, { type: "hello", name: "alpha", color: "#aa0000" });
    send(a.ws, { type: "submitGuess", tiles: ["HAIL", "RAIN", "SLEET", "SNOW"] });
    const found = await a.next(ready);
    expect(found.type).toBe("groupFound");
    if (found.type === "groupFound") {
      expect(found.group).toBe("WET WEATHER");
      expect(found.mistakes).toBe(0);
    }
    a.ws.close();
    await waitClose(a.ws);
  });

  it("broadcasts wrongGuess + bumps mistakes; emits puzzleLost on 4th miss", async () => {
    const a = open(h.port, h.boardId);
    await a.next(0);
    send(a.ws, { type: "hello", name: "x", color: "#aa0000" });
    // Vary each guess — duplicate tile-sets are now caught and don't
    // count as mistakes (see the duplicateGuess test below).
    const guesses = [
      ["HAIL", "BUCKS", "OPTION", "KAYAK"],
      ["RAIN", "HEAT", "RETURN", "LEVEL"],
      ["SLEET", "JAZZ", "SHIFT", "MOM"],
      ["SNOW", "NETS", "TAB", "RACECAR"],
    ];
    for (const g of guesses) {
      send(a.ws, { type: "submitGuess", tiles: g });
      await delay(15);
    }
    const wrong = a.messages.filter((m) => m.type === "wrongGuess");
    expect(wrong).toHaveLength(4);
    const lost = a.messages.find((m) => m.type === "puzzleLost");
    expect(lost).toBeDefined();
    if (lost && lost.type === "puzzleLost") {
      expect(lost.revealedGroups).toHaveLength(4);
    }
    a.ws.close();
    await waitClose(a.ws);
  });

  it("treats a repeated guess as a no-op duplicate (mistakes not bumped)", async () => {
    const a = open(h.port, h.boardId);
    await a.next(0);
    send(a.ws, { type: "hello", name: "x", color: "#aa0000" });
    send(a.ws, { type: "submitGuess", tiles: ["HAIL", "BUCKS", "OPTION", "KAYAK"] });
    await delay(20);
    const firstMistakes = (a.messages.find((m) => m.type === "wrongGuess") as
      | { type: "wrongGuess"; mistakes: number }
      | undefined)?.mistakes;
    expect(firstMistakes).toBe(1);
    // Submit the same tiles again (different order).
    send(a.ws, { type: "submitGuess", tiles: ["KAYAK", "OPTION", "HAIL", "BUCKS"] });
    await delay(20);
    expect(a.messages.filter((m) => m.type === "wrongGuess")).toHaveLength(1);
    const dup = a.messages.find((m) => m.type === "duplicateGuess");
    expect(dup).toBeDefined();
    a.ws.close();
    await waitClose(a.ws);
  });

  it("emits puzzleSolved after the fourth group is found", async () => {
    const a = open(h.port, h.boardId);
    await a.next(0);
    send(a.ws, { type: "hello", name: "x", color: "#aa0000" });
    for (const g of samplePuzzle.groups) {
      send(a.ws, { type: "submitGuess", tiles: g.members });
      await delay(15);
    }
    const solved = a.messages.find((m) => m.type === "puzzleSolved");
    expect(solved).toBeDefined();
    const founds = a.messages.filter((m) => m.type === "groupFound");
    expect(founds).toHaveLength(4);
    a.ws.close();
    await waitClose(a.ws);
  });

  it("rejects submits after the board is finished", async () => {
    const a = open(h.port, h.boardId);
    await a.next(0);
    send(a.ws, { type: "hello", name: "x", color: "#aa0000" });
    // Each guess must be a distinct tile-set or it'll be caught by
    // the duplicate check and not count as a mistake.
    const losingGuesses = [
      ["HAIL", "BUCKS", "OPTION", "KAYAK"],
      ["RAIN", "HEAT", "RETURN", "LEVEL"],
      ["SLEET", "JAZZ", "SHIFT", "MOM"],
      ["SNOW", "NETS", "TAB", "RACECAR"],
    ];
    for (const g of losingGuesses) {
      send(a.ws, { type: "submitGuess", tiles: g });
      await delay(15);
    }
    const baseline = a.messages.length;
    send(a.ws, { type: "submitGuess", tiles: ["HAIL", "RAIN", "SLEET", "SNOW"] });
    await delay(40);
    expect(a.messages.length).toBe(baseline);
    a.ws.close();
    await waitClose(a.ws);
  });

  it("scratchpad lock + edit + release lifecycle", async () => {
    const a = open(h.port, h.boardId);
    const b = open(h.port, h.boardId);
    const [aReady, bReady] = await Promise.all([a.awaitReady(), b.awaitReady()]);

    // Initial scratchpad state arrives during awaitReady().
    const initialA = [...a.messages].reverse().find((m: ServerMessage) => m.type === "scratchpadState");
    expect(initialA?.type).toBe("scratchpadState");
    if (initialA?.type === "scratchpadState") {
      expect(initialA.text).toBe("");
      expect(initialA.lockedBy).toBeNull();
    }

    send(a.ws, { type: "hello", name: "alpha", color: "#aa0000" });
    send(a.ws, { type: "scratchpadTakeover" });
    const lockA = await a.next(aReady);
    expect(lockA.type).toBe("scratchpadState");
    if (lockA.type === "scratchpadState") expect(lockA.lockedBy?.name).toBe("alpha");

    // Non-holder edit is silently ignored.
    send(b.ws, { type: "scratchpadEdit", text: "stolen" });
    await delay(30);
    expect(a.messages.filter((m) => m.type === "scratchpadState" && m.text === "stolen")).toHaveLength(0);

    // Holder edit is broadcast to peers.
    send(a.ws, { type: "scratchpadEdit", text: "RACECAR is a palindrome" });
    const editB = await b.next(bReady + 1); // +1 to skip alpha's lock state
    expect(editB.type).toBe("scratchpadState");
    if (editB.type === "scratchpadState") expect(editB.text).toBe("RACECAR is a palindrome");

    // Release returns the lock to null.
    send(a.ws, { type: "scratchpadRelease" });
    await delay(30);
    const releasedA = [...a.messages].reverse().find((m: ServerMessage) => m.type === "scratchpadState");
    if (releasedA?.type === "scratchpadState") expect(releasedA.lockedBy).toBeNull();

    a.ws.close();
    b.ws.close();
    await Promise.all([waitClose(a.ws), waitClose(b.ws)]);
  });

  it("broadcasts chat to peers", async () => {
    const a = open(h.port, h.boardId);
    const b = open(h.port, h.boardId);
    const [, bReady] = await Promise.all([a.awaitReady(), b.awaitReady()]);
    send(a.ws, { type: "hello", name: "alpha", color: "#a00" });
    send(a.ws, { type: "chat", text: "hi" });
    const m = await b.next(bReady);
    expect(m.type).toBe("chatMessage");
    if (m.type === "chatMessage") {
      expect(m.message.name).toBe("alpha");
      expect(m.message.text).toBe("hi");
    }
    a.ws.close();
    b.ws.close();
    await Promise.all([waitClose(a.ws), waitClose(b.ws)]);
  });
});
