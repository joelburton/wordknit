/**
 * Pure game logic for NYT Connections. No I/O, no SQL — easy to test.
 *
 * A puzzle's answer key is an array of exactly 4 groups, each with 4
 * unique members. The server holds this server-side; the client never
 * sees an unrevealed group.
 */

import type { FoundGroup, GroupLevel, GuessResult } from "@connections/shared";

export type Group = {
  level: GroupLevel;
  group: string;
  members: string[];
};

export type EvaluatedGuess =
  | { kind: "correct"; level: GroupLevel; group: string; members: string[] }
  | { kind: "oneAway" }
  | { kind: "wrong" };

/**
 * Look up the guess against the answer key.
 *   - all 4 in one group → correct
 *   - 3 of 4 in one group → oneAway (matches NYT's hint)
 *   - otherwise → wrong
 *
 * `tiles` is assumed to already be 4 distinct strings drawn from the
 * puzzle's tile set; the caller (the WS submit handler) validates that.
 */
export function evaluateGuess(tiles: string[], groups: Group[]): EvaluatedGuess {
  if (tiles.length !== 4) return { kind: "wrong" };
  let best = 0;
  let bestGroup: Group | null = null;
  for (const g of groups) {
    const overlap = tiles.filter((t) => g.members.includes(t)).length;
    if (overlap > best) {
      best = overlap;
      bestGroup = g;
    }
  }
  if (best === 4 && bestGroup) {
    return { kind: "correct", level: bestGroup.level, group: bestGroup.group, members: bestGroup.members };
  }
  if (best === 3) return { kind: "oneAway" };
  return { kind: "wrong" };
}

/** All 16 tiles, in canonical (group-level) order. Used as the source
 *  for the shuffled `tile_order` and as the validation set for guesses. */
export function allTiles(groups: Group[]): string[] {
  return groups.flatMap((g) => g.members);
}

/** Convert a Group to a FoundGroup (same shape, but typed for the wire). */
export function toFoundGroup(g: Group): FoundGroup {
  return { level: g.level, group: g.group, members: g.members.slice() };
}

/** Fisher–Yates shuffle. Caller supplies the RNG so tests can be deterministic. */
export function shuffle<T>(arr: readonly T[], rng: () => number = Math.random): T[] {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** Coerce a numeric level (0..3) into the GroupLevel literal type. */
export function asLevel(n: number): GroupLevel {
  if (n === 0 || n === 1 || n === 2 || n === 3) return n;
  throw new Error(`invalid group level: ${n}`);
}

export type { GuessResult };
