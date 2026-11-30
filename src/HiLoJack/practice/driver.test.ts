import { describe, expect, it } from "vitest";
import type { Action, GameState, Seat } from "../engine/types";
import { legalPlays } from "../engine/rules";
import { reducer } from "../engine/reducer";
import {
  continueAction, practiceNamer, practiceStep, replayPractice, runPracticeGame, setupPractice,
} from "./driver";
import { GameLogger } from "../log/logger";

describe("practice driver", () => {
  it("deals the first hand automatically", () => {
    const s = setupPractice(42);
    expect(s.phase.kind).toBe("lobby");
    expect(practiceStep(s)?.action).toEqual({ type: "START_HAND" });
  });

  it("waits on the human when it is South's turn", () => {
    let s = setupPractice(42);
    for (let i = 0; i < 50; i++) {
      const step = practiceStep(s);
      if (!step) break;
      s = reducer(s, step.action);
    }
    const p = s.phase;
    const humanTurn =
      (p.kind === "bidding" && p.turn === "S") ||
      (p.kind === "playing" && p.trick.cards.length < 4);
    expect(humanTurn).toBe(true);
    expect(practiceStep(s)).toBeNull();
  });

  for (const seed of [1, 2, 12345, 987654321]) {
    it(`seed ${seed}: a game vs 3 bots runs to completion with no illegal actions`, () => {
      const r = runPracticeGame(seed);
      expect(r.rejections).toBe(0);
      expect(r.state.phase.kind).toBe("gameOver");
      expect(r.logger.getEntries().some((e) => e.kind === "reject")).toBe(false);
      expect(r.logger.getEntries().at(-1)!.text).toMatch(/^GAME OVER: (Alice & You|Bob & Charlie) win /);
      // Replaying the recorded events reproduces the final state exactly.
      expect(replayPractice(seed, r.events)).toEqual(r.state);
    });
  }

  it("a random-but-legal human also finishes cleanly, and bot moves carry reasons", () => {
    let k = 0;
    const randomHuman = (st: GameState, seat: Seat): Action | null => {
      const p = st.phase;
      k = (k * 1103515245 + 12345) & 0x7fffffff;
      if (p.kind === "bidding" && p.turn === seat) {
        const stuck = seat === st.dealerSeat && Object.keys(p.bids).length === 3 &&
          Object.values(p.bids).every((b) => b === "pass");
        return { type: "BID", seat, bid: stuck ? 2 : "pass" };
      }
      if (p.kind === "playing") {
        const hand = st.hands[seat];
        const legal = p.trump === null ? hand : legalPlays(hand, p.trick.cards, p.trump);
        return { type: "PLAY_CARD", seat, card: legal[k % legal.length] };
      }
      return null;
    };
    const r = runPracticeGame(777, { humanPolicy: randomHuman });
    expect(r.rejections).toBe(0);
    expect(r.state.phase.kind).toBe("gameOver");
    const botPlays = r.logger.getEntries().filter((e) => e.kind === "play" && /\(bot\)/.test(e.text));
    expect(botPlays.length).toBeGreaterThan(0);
    expect(botPlays.every((e) => e.text.includes(" — "))).toBe(true);
    const youPlays = r.logger.getEntries().filter((e) => e.kind === "play" && /^You (play|lead) /.test(e.text));
    expect(youPlays.length).toBeGreaterThan(0);
  });

  it("auto-finish off: a full trick and a scored hand wait for the human; on: they advance", () => {
    // Play until the first trick is full.
    let s = setupPractice(42);
    for (let i = 0; i < 200; i++) {
      const p = s.phase;
      if (p.kind === "playing" && p.trick.cards.length === 4) break;
      const step = practiceStep(s, "S", { autoFinish: true });
      const a = step?.action ?? (p.kind === "bidding" ? { type: "BID", seat: "S", bid: "pass" } as Action
        : p.kind === "playing" ? { type: "PLAY_CARD", seat: "S", card: (p.trump === null ? s.hands.S : legalPlays(s.hands.S, p.trick.cards, p.trump))[0] } as Action
        : null);
      if (!a) break;
      s = reducer(s, a);
    }
    expect(s.phase.kind === "playing" && s.phase.trick.cards.length === 4).toBe(true);
    expect(practiceStep(s, "S", { autoFinish: false })).toBeNull();
    const on = practiceStep(s, "S", { autoFinish: true });
    expect(on?.action).toEqual({ type: "RESOLVE_TRICK" });
    expect(on?.delay).toBeGreaterThanOrEqual(2000);
    expect(continueAction(s)).toEqual({ type: "RESOLVE_TRICK" });

    // A scored, applied hand: off waits, on deals.
    const done = runPracticeGame(5, { maxSteps: 60, settings: { autoFinish: true } });
    let st = done.state;
    while (!(st.phase.kind === "scoring" && st.phase.applied) && st.phase.kind !== "gameOver") {
      const step = practiceStep(st, "S", { autoFinish: true });
      const a = step?.action ?? continueAction(st) ?? nextHuman(st);
      st = reducer(st, a!);
    }
    if (st.phase.kind === "scoring") {
      expect(practiceStep(st, "S", { autoFinish: false })).toBeNull();
      expect(practiceStep(st, "S", { autoFinish: true })?.action).toEqual({ type: "START_HAND" });
      expect(continueAction(st)).toEqual({ type: "START_HAND" });
    }
  });

  it("logs with names, never compass seats", () => {
    const r = runPracticeGame(12345, { maxSteps: 120, logger: new GameLogger() });
    const text = r.logger.toText();
    expect(text).toContain("auto-finish tricks off");
    expect(text).toMatch(/scored: .*; (We|They) (made it|were set) \(pitcher (You|Alice|Bob|Charlie) bid \d\)/);
    expect(text).not.toMatch(/(Alice|Bob|Charlie|You) (made it|was set|were set)/);
    expect(text).toMatch(/You were dealt /);
    expect(text).toMatch(/(Alice|Bob|Charlie)\(bot\) was dealt /);
    expect(text).toMatch(/trick 1 to (You|Alice|Bob|Charlie) \((us|them)\)/);
    // No seat letters as player names: e.g. " N(", "to E ", "N:", "NS ", "EW ".
    expect(text).not.toMatch(/\b[NESW]\(|\bto [NESW] |\b[NESW]:|\b(NS|EW)\b/);
    const n = practiceNamer();
    expect([n.name("N"), n.name("W"), n.name("E"), n.name("S")]).toEqual(["Alice", "Bob", "Charlie", "You"]);
    expect([n.teamFull("NS"), n.teamFull("EW")]).toEqual(["Alice & You", "Bob & Charlie"]);
  });
});

function nextHuman(st: GameState): Action | null {
  const p = st.phase;
  if (p.kind === "bidding" && p.turn === "S") {
    const stuck = st.dealerSeat === "S" && Object.keys(p.bids).length === 3;
    return { type: "BID", seat: "S", bid: stuck ? 2 : "pass" };
  }
  if (p.kind === "playing") {
    const hand = st.hands.S;
    return { type: "PLAY_CARD", seat: "S", card: (p.trump === null ? hand : legalPlays(hand, p.trick.cards, p.trump))[0] };
  }
  return null;
}
