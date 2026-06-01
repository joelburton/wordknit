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

/** Test-side helper: wraps a WebSocket with a synchronous message
 *  queue so tests can wait on messages without racing the snapshot
 *  the server sends immediately on connect. */
type WsHandle = {
  ws: WebSocket;
  /** All messages received, oldest first. */
  messages: ServerMessage[];
  /** Wait for the next message after `fromIndex` (default: current length). */
  next: (fromIndex?: number) => Promise<ServerMessage>;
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
  return {
    ws,
    messages,
    next(fromIndex) {
      const idx = fromIndex ?? messages.length;
      if (messages.length > idx) return Promise.resolve(messages[idx]!);
      return new Promise((resolve) => waiters.push({ fromIndex: idx, resolve }));
    },
  };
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
    await Promise.all([a.next(0), b.next(0)]); // snapshots

    send(a.ws, { type: "hello", name: "alpha", color: "#aa0000" });
    send(b.ws, { type: "hello", name: "beta", color: "#0000bb" });
    send(a.ws, { type: "selectionChanged", tiles: ["HAIL", "RAIN"] });

    const peerMsg = await b.next(1);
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
    await a.next(0); // snapshot
    send(a.ws, { type: "hello", name: "alpha", color: "#aa0000" });
    send(a.ws, { type: "submitGuess", tiles: ["HAIL", "RAIN", "SLEET", "SNOW"] });
    const found = await a.next(1);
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
    for (let i = 0; i < 4; i++) {
      send(a.ws, { type: "submitGuess", tiles: ["HAIL", "BUCKS", "OPTION", "KAYAK"] });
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
    for (let i = 0; i < 4; i++) {
      send(a.ws, { type: "submitGuess", tiles: ["HAIL", "BUCKS", "OPTION", "KAYAK"] });
      await delay(15);
    }
    const baseline = a.messages.length;
    send(a.ws, { type: "submitGuess", tiles: ["HAIL", "RAIN", "SLEET", "SNOW"] });
    await delay(40);
    expect(a.messages.length).toBe(baseline);
    a.ws.close();
    await waitClose(a.ws);
  });

  it("broadcasts chat to peers", async () => {
    const a = open(h.port, h.boardId);
    const b = open(h.port, h.boardId);
    await Promise.all([a.next(0), b.next(0)]); // snapshots
    send(a.ws, { type: "hello", name: "alpha", color: "#a00" });
    send(a.ws, { type: "chat", text: "hi" });
    const m = await b.next(1);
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
