import type { BoardState, BoardStatus, PublicUser } from "@connections/shared";

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function fetchJson<T>(input: RequestInfo, init?: RequestInit): Promise<T> {
  const res = await fetch(input, {
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
  });
  if (!res.ok) throw new HttpError(res.status, await res.text());
  return (await res.json()) as T;
}

export type PuzzleListEntry = { id: number; date: string };

export async function listPuzzles(): Promise<PuzzleListEntry[]> {
  const { puzzles } = await fetchJson<{ puzzles: PuzzleListEntry[] }>("/api/puzzles");
  return puzzles;
}

export async function createBoardFromDate(date: string): Promise<{ boardId: string }> {
  return fetchJson<{ boardId: string }>("/api/boards", {
    method: "POST",
    body: JSON.stringify({ date }),
  });
}

export async function getBoardState(id: string): Promise<BoardState> {
  return fetchJson<BoardState>(`/api/boards/${id}`);
}

export type Hint = { level: 0 | 1 | 2 | 3; firstWord: string };

export async function getHint(id: string): Promise<Hint[]> {
  const { hints } = await fetchJson<{ hints: Hint[] }>(`/api/boards/${id}/hint`);
  return hints;
}

export type CalendarEntry = { date: string; status: BoardStatus };

export async function getCalendar(): Promise<CalendarEntry[]> {
  const { entries } = await fetchJson<{ entries: CalendarEntry[] }>("/api/library/calendar");
  return entries;
}

export async function getMe(): Promise<PublicUser | null> {
  try {
    const { user } = await fetchJson<{ user: PublicUser }>("/api/auth/me");
    return user;
  } catch (e) {
    if (e instanceof HttpError && e.status === 401) return null;
    throw e;
  }
}

export async function login(handle: string, password: string): Promise<PublicUser> {
  const { user } = await fetchJson<{ user: PublicUser }>("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ handle, password }),
  });
  return user;
}

export async function register(
  handle: string,
  password: string,
  inviteCode: string,
): Promise<PublicUser> {
  const { user } = await fetchJson<{ user: PublicUser }>("/api/auth/register", {
    method: "POST",
    body: JSON.stringify({ handle, password, inviteCode }),
  });
  return user;
}

export async function logout(): Promise<void> {
  await fetchJson<{ ok: true }>("/api/auth/logout", { method: "POST" });
}

export type MyBoardRow = {
  id: string;
  puzzleId: number | null;
  date: string | null;
  status: BoardStatus;
  progress: string;
  mistakes: number;
  updatedAt: string;
  members: string[];
  isLive: boolean;
};

export async function listMyBoards(): Promise<MyBoardRow[]> {
  const { boards } = await fetchJson<{ boards: MyBoardRow[] }>("/api/boards");
  return boards;
}

export async function leaveBoard(id: string): Promise<{ ok: boolean; deleted: boolean }> {
  return fetchJson<{ ok: boolean; deleted: boolean }>(`/api/boards/${id}`, {
    method: "DELETE",
  });
}

export type ShareResult = { handle: string; alreadyMember: boolean };

export async function shareBoard(id: string, handle: string): Promise<ShareResult> {
  return fetchJson<ShareResult>(`/api/boards/${id}/share`, {
    method: "POST",
    body: JSON.stringify({ handle }),
  });
}
