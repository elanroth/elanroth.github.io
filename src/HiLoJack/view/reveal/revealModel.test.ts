import { describe, expect, it } from "vitest";
import type { GameState, PlayedCard, Rank, Seat, Suit, TrickRecord } from "../../engine/types";
import { initialState, reducer } from "../../engine/reducer";
import { winnerOfTrick } from "../../engine/rules";
import { FINAL_STEP, STEP_TIMES_MS, buildRevealModel, stepAt } from "./revealModel";
import { setupPractice } from "../../practice/driver";

const P = (seat: Seat, suit: Suit, rank: Rank): PlayedCard => ({ seat, card: { suit, rank } });

// Drive the last trick of a hand through the real reducer into "scoring".
function scored(opts: { log: TrickRecord[]; last: PlayedCard[]; pitcher: Seat; bid: 2 | 3 | 4 | 5; score?: { NS: number; EW: number } }): GameState {
  const base = setupPractice(1);
  const leader = opts.last[0].seat;
  const playing = (() => {
    const s: GameState = {
      ...base,
      hands: { N: [], E: [], S: [], W: [] },
      score: opts.score ?? { NS: 0, EW: 0 },
      phase: { kind: "playing", trick: { cards: opts.last, leader, winner: null }, trump: "H", pitcher: opts.pitcher, bid: opts.bid, handLog: opts.log },
    };
    return s;
  })();
  const w = winnerOfTrick(opts.last, "H");
  if (playing.phase.kind !== "playing") throw new Error("unreachable");
  const s: GameState = { ...playing, phase: { ...playing.phase, trick: { cards: opts.last, leader, winner: w } } };
  const n = reducer(s, { type: "RESOLVE_TRICK" });
  expect(n.phase.kind).toBe("scoring");
  return n;
}

// Trump hearts. S (us) takes A♥ and J♥; E (them) takes 2♥; pips decide Game.
const T1: TrickRecord = { cards: [P("S", "H", "A"), P("W", "H", 5), P("N", "H", "J"), P("E", "C", 3)], winner: "S" };
const LAST_THEM: PlayedCard[] = [P("E", "H", 2), P("S", "C", 4), P("W", "D", 10), P("N", "S", 5)];

describe("buildRevealModel", () => {
  it("orders boxes High, Low, Jack, Game and names the cards and sides", () => {
    const st = scored({ log: [T1], last: LAST_THEM, pitcher: "S", bid: 2 });
    const m = buildRevealModel(st, "S")!;
    expect(m.boxes.map((b) => b.label)).toEqual(["High", "Low", "Jack", "Game"]);
    expect(m.boxes[0]).toMatchObject({ side: "us", detail: "A♥", status: "won" });
    expect(m.boxes[1]).toMatchObject({ side: "them", detail: "2♥" });
    expect(m.boxes[2]).toMatchObject({ side: "us", detail: "J♥" });
    // pips: us A(4)+J(1)=5 ; them 10 → them takes Game, shown us–them
    expect(m.boxes[3]).toMatchObject({ side: "them", detail: "5–10", status: "won" });
    expect(m.took).toEqual({ us: 2, them: 2 });
    expect(m.delta).toEqual({ us: 2, them: 2 });
    expect(m.score).toEqual({ us: 2, them: 2 });
    expect(m.verdict).toBe("We made it");
    expect(m.gameOver).toBeNull();
    expect(m.teamNames).toEqual({ us: "Alice & You", them: "Bob & Charlie" });
  });

  it("greys out the Jack when it was not dealt", () => {
    const t1: TrickRecord = { cards: [P("S", "H", "A"), P("W", "H", 5), P("N", "H", 9), P("E", "C", 3)], winner: "S" };
    const st = scored({ log: [t1], last: LAST_THEM, pitcher: "E", bid: 3 });
    const m = buildRevealModel(st, "S")!;
    expect(m.boxes[2]).toMatchObject({ key: "jack", status: "notDealt", side: null, detail: "not dealt" });
    // them pitched 3, took Low + Game = 2 → set
    expect(m.verdict).toBe("They were set");
    expect(m.delta.them).toBe(-3);
    expect(m.note).toBe("set: −3");
  });

  it("handles the failed 5 bid (−4) and the game-ending verdict", () => {
    const st = scored({ log: [T1], last: LAST_THEM, pitcher: "N", bid: 5 });
    const m = buildRevealModel(st, "S")!;
    expect(m.delta.us).toBe(-4);
    expect(m.verdict).toBe("We were set");
    // E took the last trick, so the 5 failed on tricks as well as points
    expect(m.note).toBe("5 bid missed (lost a trick): −4");

    const win = scored({ log: [T1], last: LAST_THEM, pitcher: "S", bid: 2, score: { NS: 19, EW: 3 } });
    const w = buildRevealModel(win, "S")!;
    expect(w.score.us).toBe(21);
    expect(w.gameOver).toBe("We win");
  });

  it("gives the same running score before and after SCORE_HAND is applied", () => {
    const st = scored({ log: [T1], last: LAST_THEM, pitcher: "S", bid: 2, score: { NS: 5, EW: 7 } });
    const applied = reducer(st, { type: "SCORE_HAND" });
    expect(buildRevealModel(st, "S")!.score).toEqual(buildRevealModel(applied, "S")!.score);
    expect(buildRevealModel(st, "S")!.hand).toBe(buildRevealModel(applied, "S")!.hand);
  });

  it("returns null outside the scoring phase", () => {
    expect(buildRevealModel(initialState("x", 1), "S")).toBeNull();
  });

});

describe("reveal timing", () => {
  it("reveals boxes left to right, then totals, then verdict", () => {
    expect(stepAt(0)).toBe(0);
    expect(STEP_TIMES_MS.map((t) => stepAt(t))).toEqual([1, 2, 3, 4, 5, 6]);
    expect(stepAt(STEP_TIMES_MS[0] - 1)).toBe(0);
    // ~0.6s per box
    expect(STEP_TIMES_MS[1] - STEP_TIMES_MS[0]).toBe(600);
    expect(stepAt(99999)).toBe(FINAL_STEP);
  });
  it("reduced motion shows everything at once", () => {
    expect(stepAt(0, true)).toBe(FINAL_STEP);
  });
});
