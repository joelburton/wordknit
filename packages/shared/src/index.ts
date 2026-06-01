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
