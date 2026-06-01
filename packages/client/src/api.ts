import type { BoardState } from "@connections/shared";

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
