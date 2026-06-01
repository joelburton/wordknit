import { describe, expect, it } from "vitest";
import { allTiles, asLevel, evaluateGuess, shuffle, type Group } from "./connections.js";

const groups: Group[] = [
  { level: 0, group: "WET WEATHER", members: ["HAIL", "RAIN", "SLEET", "SNOW"] },
  { level: 1, group: "NBA TEAMS", members: ["BUCKS", "HEAT", "JAZZ", "NETS"] },
  { level: 2, group: "KEYBOARD KEYS", members: ["OPTION", "RETURN", "SHIFT", "TAB"] },
  { level: 3, group: "PALINDROMES", members: ["KAYAK", "LEVEL", "MOM", "RACECAR"] },
];

describe("evaluateGuess", () => {
  it("returns correct for an exact group match", () => {
    const result = evaluateGuess(["HAIL", "RAIN", "SLEET", "SNOW"], groups);
    expect(result.kind).toBe("correct");
    if (result.kind === "correct") {
      expect(result.level).toBe(0);
      expect(result.group).toBe("WET WEATHER");
      expect(result.members).toEqual(["HAIL", "RAIN", "SLEET", "SNOW"]);
    }
  });

  it("recognises a group regardless of order", () => {
    const result = evaluateGuess(["SNOW", "HAIL", "SLEET", "RAIN"], groups);
    expect(result.kind).toBe("correct");
  });

  it("returns oneAway when 3 of 4 belong to one group", () => {
    const result = evaluateGuess(["HAIL", "RAIN", "SLEET", "BUCKS"], groups);
    expect(result.kind).toBe("oneAway");
  });

  it("oneAway also fires when the 3-of-1 happens to be the smaller subset", () => {
    // 1 from WET, 3 from NBA — still oneAway.
    const result = evaluateGuess(["HAIL", "BUCKS", "HEAT", "JAZZ"], groups);
    expect(result.kind).toBe("oneAway");
  });

  it("returns wrong for a 2/2 split", () => {
    const result = evaluateGuess(["HAIL", "RAIN", "BUCKS", "HEAT"], groups);
    expect(result.kind).toBe("wrong");
  });

  it("returns wrong for a 2/1/1 split", () => {
    const result = evaluateGuess(["HAIL", "RAIN", "BUCKS", "OPTION"], groups);
    expect(result.kind).toBe("wrong");
  });

  it("returns wrong when fewer than 4 tiles are supplied", () => {
    expect(evaluateGuess(["HAIL", "RAIN", "SLEET"], groups).kind).toBe("wrong");
  });
});

describe("allTiles", () => {
  it("flattens the groups into a 16-tile list", () => {
    const tiles = allTiles(groups);
    expect(tiles).toHaveLength(16);
    expect(new Set(tiles).size).toBe(16);
  });
});

describe("shuffle", () => {
  it("returns a permutation, not a mutation of the input", () => {
    const input = ["A", "B", "C", "D"];
    const out = shuffle(input, () => 0.5);
    expect(out).not.toBe(input);
    expect([...out].sort()).toEqual([...input].sort());
    expect(input).toEqual(["A", "B", "C", "D"]);
  });

  it("is deterministic given a deterministic RNG", () => {
    let i = 0;
    const seq = [0.1, 0.4, 0.2, 0.9, 0.3];
    const rng = () => seq[i++ % seq.length]!;
    const out1 = shuffle(["A", "B", "C", "D", "E"], rng);
    i = 0;
    const out2 = shuffle(["A", "B", "C", "D", "E"], rng);
    expect(out1).toEqual(out2);
  });
});

describe("asLevel", () => {
  it("accepts 0..3", () => {
    expect(asLevel(0)).toBe(0);
    expect(asLevel(3)).toBe(3);
  });
  it("rejects out-of-range", () => {
    expect(() => asLevel(4)).toThrow();
    expect(() => asLevel(-1)).toThrow();
  });
});
