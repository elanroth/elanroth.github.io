import { describe, expect, it } from "vitest";
import { getValidWords, validateBoard } from "../../board";
import { reducer } from "../../reducer";
import type { GameState, TileState, TilesById } from "../../types";
import { DEFAULT_OPTIONS, startingHandProblem } from "../../utils";
import { bananasTx, claimRequestTx, dumpTx, takeTx } from "../../firebase/txLogic";
import { activePlayerIds } from "../../presence";

const baseState = (over: Partial<GameState> = {}): GameState => ({
  selfId: "me",
  gameId: "g1",
  tiles: {},
  rack: [],
  selection: {},
  drag: { kind: "none" },
  bag: [],
  players: {},
  status: { phase: "active" },
  options: { ...DEFAULT_OPTIONS },
  dictionary: { status: "unloaded", words: null },
  requests: {},
  remoteBoards: {},
  ...over,
});

const boardTile = (id: string, letter: string, x: number, y: number): TileState => ({
  id, letter, pos: { x, y }, location: "board", owner: "me",
});

/** Build board tiles from rows of letters ('.' = empty). */
const grid = (rows: string[]): TilesById => {
  const tiles: TilesById = {};
  rows.forEach((row, y) => [...row].forEach((c, x) => {
    if (c !== ".") tiles[`${c}${x}${y}`] = boardTile(`${c}${x}${y}`, c, x, y);
  }));
  return tiles;
};

const DICT = new Set(["CAT", "ATE", "AT", "TA"]);

describe("board validity", () => {
  it("rejects a grid whose rows are words but whose columns are not (CAT over ATE)", () => {
    const v = getValidWords(grid(["CAT", "ATE"]), DICT)!;
    expect(v.invalid.size).toBeGreaterThan(0);
    expect(v.validBoard).toBe(false);
    expect(validateBoard(grid(["CAT", "ATE"]), DICT)).toBe(false);
  });

  it("treats an empty board as invalid", () => {
    expect(getValidWords({}, DICT)!.validBoard).toBe(false);
    expect(validateBoard({}, DICT)).toBe(false);
  });

  it("accepts a single valid word and a valid crossing", () => {
    expect(getValidWords(grid(["CAT"]), DICT)!.validBoard).toBe(true);
    // CAT across, ATE down from the A
    expect(getValidWords(grid(["CAT", ".T.", ".E."]), DICT)!.validBoard).toBe(true);
  });

  it("rejects a disconnected board even if every word is valid", () => {
    const tiles = { ...grid(["CAT"]), a2: boardTile("a2", "A", 10, 10), t2: boardTile("t2", "T", 11, 10) };
    expect(getValidWords(tiles, DICT)!.validBoard).toBe(false);
  });
});

describe("APPLY_DUMP", () => {
  it("applies a successful dump even when the local bag copy is low", () => {
    const state = baseState({
      tiles: { a: { id: "a", letter: "Q", pos: { x: 0, y: 0 }, location: "rack", owner: "me" } },
      rack: ["a"],
      bag: ["X", "Y"],
    });
    const next = reducer(state, { type: "APPLY_DUMP", tileIds: ["a"], newLetters: ["E", "R", "S"] });
    expect(next.tiles.a).toBeUndefined();
    expect(next.rack.map((id) => next.tiles[id].letter).sort()).toEqual(["E", "R", "S"]);
  });
});

describe("SELF_RESTORE", () => {
  it("replaces own tiles and rack with the saved board", () => {
    const saved = { ...grid(["CAT"]), r: { id: "r", letter: "Z", pos: { x: 0, y: 0 }, location: "rack", owner: "me" } as TileState };
    const next = reducer(baseState(), { type: "SELF_RESTORE", tiles: saved, rack: ["r", "missing"] });
    expect(Object.keys(next.tiles).length).toBe(4);
    expect(next.rack).toEqual(["r"]);
  });
});

describe("dumpTx", () => {
  it("refuses and leaves the bag unchanged when fewer than 3 tiles remain", () => {
    const r = dumpTx(["X", "Y"], ["Q"]);
    expect(r.ok).toBe(false);
    expect(r.nextBag).toEqual(["X", "Y"]);
    expect(r.drawn).toEqual([]);
  });

  it("refuses on a missing (null) bag without writing one", () => {
    const r = dumpTx(null, ["Q"]);
    expect(r.ok).toBe(false);
    expect(r.nextBag).toBeNull();
  });

  it("returns the letter, draws 3 and conserves tiles when the bag has 3+", () => {
    const r = dumpTx(["X", "Y", "Z"], ["Q"]);
    expect(r.ok).toBe(true);
    expect(r.drawn.length).toBe(3);
    expect([...r.drawn, ...(r.nextBag ?? [])].sort()).toEqual(["Q", "X", "Y", "Z"]);
  });

  it("uses the shuffled bag (shuffle result is not discarded)", () => {
    const reverse = (a: string[]) => a.slice().reverse();
    const r = dumpTx(["A", "B", "C", "D"], ["Q"], reverse);
    expect(r.drawn).toEqual(["Q", "D", "C"]);
    expect(r.nextBag).toEqual(["B", "A"]);
  });
});

describe("takeTx", () => {
  it("takes partially by default but nothing in exact mode when short", () => {
    expect(takeTx(["A", "B"], 3).drawn).toEqual(["A", "B"]);
    const exact = takeTx(["A", "B"], 3, true);
    expect(exact.drawn).toEqual([]);
    expect(exact.nextBag).toEqual(["A", "B"]);
    expect(takeTx(["A", "B", "C"], 3, true).drawn).toEqual(["A", "B", "C"]);
  });
});

describe("bananasTx", () => {
  it("first caller wins; a later caller keeps the existing winner", () => {
    const first = bananasTx({ phase: "active" }, "p1", 1);
    expect(first.won).toBe(true);
    expect(first.next).toMatchObject({ phase: "banana-split", winnerId: "p1" });
    const second = bananasTx(first.next, "p2", 2);
    expect(second.won).toBe(false);
    expect(second.winnerId).toBe("p1");
    expect(second.next).toEqual(first.next);
  });
});

describe("claimRequestTx", () => {
  const open = { id: "r1", from: "asker", want: "E", createdAt: 0, expiresAt: 1000, status: "open" };

  it("lets exactly one player claim an open request", () => {
    const a = claimRequestTx(open, "p1", 10);
    expect(a.claimed).toBe(true);
    expect(a.next).toMatchObject({ status: "accepted", acceptedBy: "p1" });
    const b = claimRequestTx(a.next, "p2", 11);
    expect(b.claimed).toBe(false);
    expect(b.next).toMatchObject({ acceptedBy: "p1" });
  });

  it("refuses own, expired and missing requests", () => {
    expect(claimRequestTx(open, "asker", 10).claimed).toBe(false);
    expect(claimRequestTx(open, "p1", 5000).claimed).toBe(false);
    expect(claimRequestTx(null, "p1", 10).claimed).toBe(false);
  });
});

describe("activePlayerIds", () => {
  it("includes self and recently seen players, excludes ghosts", () => {
    const now = 1_000_000;
    const players = {
      me: { nickname: "me", joinedAt: 0, lastSeen: 0 },
      fresh: { nickname: "f", joinedAt: 0, lastSeen: now - 10_000 },
      ghost: { nickname: "g", joinedAt: 0, lastSeen: now - 10 * 60_000 },
    };
    expect(activePlayerIds(players, "me", now)).toEqual(["fresh", "me"]);
  });
});

describe("startingHandProblem", () => {
  it("blocks hands that the bag cannot cover for every player", () => {
    expect(startingHandProblem(20, 3, 60)).toBeNull();
    expect(startingHandProblem(20, 4, 60)).toMatch(/15 or fewer/);
    expect(startingHandProblem(16, 4, 40)).toMatch(/10 or fewer/);
  });
});
