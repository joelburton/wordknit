// Wire types shared between client and server. No runtime code.

export type GroupLevel = 0 | 1 | 2 | 3;

export type PuzzleMeta = {
  puzzleId: number | null;
  date: string | null;
};

export type FoundGroup = {
  level: GroupLevel;
  group: string;
  members: string[];
};

export type GuessResult = "correct" | "oneAway" | "wrong";

export type GuessRecord = {
  tiles: string[];
  result: GuessResult;
  /** When `correct`, the level the guess matched. Lets the client tint
   *  the row in the guess history without re-deriving it. */
  level?: GroupLevel;
  ts: number;
};

export type BoardStatus = "in_progress" | "solved" | "lost";

export type Snapshot = {
  version: number;
  tileOrder: string[];
  foundGroups: FoundGroup[];
  guesses: GuessRecord[];
  mistakes: number;
  status: BoardStatus;
  scratchpadText: string;
  scratchpadLockedBy: { name: string; color: string } | null;
};

export type BoardState = {
  meta: PuzzleMeta;
  snapshot: Snapshot;
};

export type PublicUser = {
  id: number;
  handle: string;
  isAdmin: boolean;
};

export type ChatMessage = {
  name: string;
  color: string;
  text: string;
  ts: number;
};

/** ----- WebSocket wire ------------------------------------------------ */

export type Identity = { name: string; color: string };

export type ClientMessage =
  | { type: "hello"; name: string; color: string }
  | { type: "selectionChanged"; tiles: string[] }
  | { type: "submitGuess"; tiles: string[] }
  | { type: "deselectAll" }
  | { type: "chat"; text: string }
  | { type: "scratchpadEdit"; text: string }
  | { type: "scratchpadTakeover" }
  | { type: "scratchpadRelease" };

export type ServerMessage =
  | { type: "snapshot"; snapshot: Snapshot }
  | { type: "chatHistory"; messages: ChatMessage[] }
  | { type: "peerSelection"; color: string; name: string; tiles: string[] }
  | { type: "peerLeft"; color: string }
  | {
      type: "groupFound";
      level: GroupLevel;
      group: string;
      members: string[];
      version: number;
      mistakes: number;
    }
  | {
      type: "wrongGuess";
      result: "oneAway" | "wrong";
      tiles: string[];
      version: number;
      mistakes: number;
    }
  | { type: "duplicateGuess"; tiles: string[] }
  | { type: "puzzleSolved" }
  | { type: "puzzleLost"; revealedGroups: FoundGroup[] }
  | { type: "chatMessage"; message: ChatMessage }
  | {
      type: "scratchpadState";
      text: string;
      lockedBy: { name: string; color: string } | null;
    };
