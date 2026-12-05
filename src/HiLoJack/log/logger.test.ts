import { describe, expect, it } from "vitest";
import type { Card, GameState, PlayedCard, Rank, Seat, Suit, TrickRecord } from "../engine/types";
import { initialState, reducer } from "../engine/reducer";
import { GameLogger, formatLine } from "./logger";
import { describeTransition, rejectionReason, scoreDetail } from "./describe";
import { setupPractice } from "../practice/driver";

const c = (suit: Suit, rank: Rank): Card => ({ suit, rank });
const P = (seat: Seat, suit: Suit, rank: Rank): PlayedCard => ({ seat, card: c(suit, rank) });

function clock() {
  let t = 1000;
  return () => (t += 10);
}

describe("GameLogger", () => {
  it("assigns monotonically increasing ids and timestamps", () => {
    const log = new GameLogger({ now: clock() });
    const a = log.info("one");
    const b = log.info("two");
    const d = log.info("three");
    expect([a.id, b.id, d.id]).toEqual([1, 2, 3]);
    expect(b.ts).toBeGreaterThan(a.ts);
    expect(d.line).toBe("#3 H0 three");
  });

  it("formats hand and trick numbers, omitting T when not in a trick", () => {
    expect(formatLine({ id: 41, hand: 2, trick: 3, text: "W(bot) plays 9♥" })).toBe(
      "#41 H2 T3 W(bot) plays 9♥",
    );
    expect(formatLine({ id: 7, hand: 1, trick: 0, text: "deal" })).toBe("#7 H1 deal");
  });

  it("caps the stored entries but keeps ids increasing", () => {
    const log = new GameLogger({ cap: 3 });
    for (let i = 0; i < 5; i++) log.info(`e${i}`);
    expect(log.getEntries().map((e) => e.id)).toEqual([3, 4, 5]);
    log.clear();
    expect(log.info("x").id).toBe(1);
  });

  it("numbers hands and tricks across a played hand", () => {
    const log = new GameLogger();
    let s = setupPractice(7);
    const step = (a: Parameters<typeof reducer>[1]) => {
      const n = reducer(s, a);
      log.record(s, a, n);
      s = n;
    };
    step({ type: "START_HAND" });
    // 1 header + 4 per-seat deal lines, all hand 1
    expect(log.getEntries().length).toBe(5);
    expect(log.getEntries().every((e) => e.hand === 1 && e.trick === 0)).toBe(true);
    expect(log.getEntries()[0].text).toContain("game seed 7");
    // Force a bid sequence: E,S,W pass, dealer N stuck -> 2
    for (const seat of ["E", "S", "W"] as Seat[]) step({ type: "BID", seat, bid: "pass" });
    step({ type: "BID", seat: "N", bid: 2 });
    expect(s.phase.kind).toBe("playing");
    // Play the first card of trick 1
    const lead = s.hands.N[0];
    step({ type: "PLAY_CARD", seat: "N", card: lead });
    const last = log.getEntries().at(-1)!;
    expect(last.hand).toBe(1);
    expect(last.trick).toBe(1);
    expect(last.text).toMatch(/^N leads .* \(sets trump .\)$/);
  });

  it("online, a player's log holds only their own cards: no other hands, no seed, no bot reasons", () => {
    const s = setupPractice(7);
    const dealt = reducer(s, { type: "START_HAND" });
    const others = (["N", "E", "W"] as Seat[]).flatMap((seat) => dealt.hands[seat]);
    const text = (viewer: Seat | null) =>
      JSON.stringify(describeTransition(s, { type: "START_HAND" }, dealt, { viewer }));

    const mine = describeTransition(s, { type: "START_HAND" }, dealt, { viewer: "S" });
    expect(mine).toHaveLength(2); // the deal line and South's own hand
    expect(mine[1].seat).toBe("S");
    expect(mine[1].data).toEqual({ cards: dealt.hands.S });
    // Checked over text and data, since Save exports both.
    expect(text("S")).not.toContain("seed");
    for (const card of others) {
      expect(text("S")).not.toContain(JSON.stringify(card));
      expect(mine[1].text).not.toContain(`${card.rank}${{ C: "♣", D: "♦", H: "♥", S: "♠" }[card.suit]}`);
    }

    // Someone watching without a seat sees no hands at all.
    expect(describeTransition(s, { type: "START_HAND" }, dealt, { viewer: null })).toHaveLength(1);

    const turn = (dealt.phase as { turn: Seat }).turn;
    const bid = { type: "BID", seat: turn, bid: 2 } as const;
    const line = describeTransition(dealt, bid, reducer(dealt, bid), { viewer: "S", reason: "A♠ K♠ in hand" });
    expect(line[0].text).not.toContain("A♠");
    // Practice (no viewer) still explains the bot's choice.
    expect(describeTransition(dealt, bid, reducer(dealt, bid), { reason: "A♠ K♠ in hand" })[0].text).toContain("A♠ K♠ in hand");
  });

  it("logs rejected actions with the reason", () => {
    const s = setupPractice(3);
    const dealt = reducer(s, { type: "START_HAND" });
    const turn = (dealt.phase as { turn: Seat }).turn;
    const wrong: Seat = turn === "N" ? "E" : "N";
    const a = { type: "BID", seat: wrong, bid: 2 } as const;
    const lines = describeTransition(dealt, a, reducer(dealt, a));
    expect(lines).toHaveLength(1);
    expect(lines[0].kind).toBe("reject");
    expect(lines[0].text).toContain(`not ${wrong}'s turn to bid (waiting on ${turn})`);
  });

  it("explains an illegal follow", () => {
    let s: GameState = { ...setupPractice(1) };
    s = {
      ...s,
      hands: { N: [c("H", 2)], E: [c("C", 9), c("D", 4)], S: [c("H", 3)], W: [c("H", 4)] },
      phase: {
        kind: "playing",
        trick: { cards: [P("N", "C", 2)], leader: "N", winner: null },
        trump: "S",
        pitcher: "N",
        bid: 2,
        handLog: [],
      },
    };
    expect(rejectionReason(s, { type: "PLAY_CARD", seat: "E", card: c("D", 4) })).toBe(
      "must follow ♣ or trump ♠",
    );
    expect(rejectionReason(s, { type: "PLAY_CARD", seat: "S", card: c("H", 3) })).toContain(
      "not S's turn",
    );
  });

  it("writes a scoring line naming the cards behind High/Low/Jack/Game", () => {
    // NS wins trick 1 with A♠ (High) and J♠ (Jack); EW wins trick 2 holding 2♠ (Low) and the 10s.
    const t1: TrickRecord = {
      cards: [P("N", "S", "A"), P("E", "S", 5), P("S", "S", "J"), P("W", "H", 3)],
      winner: "N",
    };
    const t2: TrickRecord = {
      cards: [P("E", "D", 10), P("S", "S", 2), P("W", "C", 10), P("N", "D", 4)],
      winner: "S",
    };
    const d = scoreDetail([t1, t2], "S");
    expect(d.high).toEqual({ card: c("S", "A"), team: "NS" });
    expect(d.low).toEqual({ card: c("S", 2), team: "NS" });
    expect(d.jack).toEqual({ card: c("S", "J"), team: "NS" });

    // Drive a real transition into scoring and check the text.
    const base = initialState("t", 1);
    const prev: GameState = {
      ...base,
      players: {
        N: { uid: "n", nickname: "n" }, E: { uid: "e", nickname: "e" },
        S: { uid: "s", nickname: "s" }, W: { uid: "w", nickname: "w" },
      },
      hands: { N: [], E: [], S: [], W: [] },
      phase: {
        kind: "playing",
        trick: { cards: t2.cards, leader: "E", winner: "S" },
        trump: "S",
        pitcher: "S",
        bid: 3,
        handLog: [t1],
      },
    };
    const next = reducer(prev, { type: "RESOLVE_TRICK" });
    expect(next.phase.kind).toBe("scoring");
    const lines = describeTransition(prev, { type: "RESOLVE_TRICK" }, next);
    expect(lines.map((l) => l.kind)).toEqual(["trick", "score"]);
    const score = lines[1];
    expect(score.hand).toBe(1);
    expect(score.text).toMatch(/^scored: NS \+4 \(High A♠, Low 2♠, Jack J♠, Game \d+–\d+\), EW \+0; NS made it \(pitcher S bid 3\)/);
  });
});
