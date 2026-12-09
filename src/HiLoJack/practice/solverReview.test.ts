import { describe, expect, it } from "vitest";
import type { Bid, Card } from "../engine/types";
import type { BidAdvice, PlayAdvice } from "../bot/solver";
import { BID_TOLERANCE, CARD_TOLERANCE, cardName, reviewMove } from "./solverReview";
import { parseSolverMode } from "./useSolver";

const C = (s: string): Card => {
  const suit = s.slice(-1) as Card["suit"];
  const r = s.slice(0, -1);
  const rank = (/^\d+$/.test(r) ? Number(r) : r) as Card["rank"];
  return { suit, rank };
};

// Cards listed best first, as the solver sends them.
function play(lines: [string, number][], extra: Partial<PlayAdvice> = {}): PlayAdvice {
  return {
    kind: "play",
    cards: lines.map(([c, value]) => ({ card: C(c), value, make: 0.5, best: 0 })),
    ranges: [],
    deals: 100,
    solved: 20,
    effective: 50,
    shuffled: false,
    done: true,
    ...extra,
  };
}

function bid(lines: [Bid, number][], extra: Partial<BidAdvice> = {}): BidAdvice {
  return {
    kind: "bid",
    options: lines.map(([b, value]) => ({ bid: b, value, suit: b === "pass" ? null : "H", make: b === "pass" ? null : 0.6, buys: 0.5 })),
    deals: 100,
    solved: 40,
    effective: 50,
    done: true,
    ...extra,
  };
}

const playMove = (c: string) => ({ kind: "play" as const, card: C(c) });
const bidMove = (b: Bid) => ({ kind: "bid" as const, bid: b });

describe("reviewMove: cards", () => {
  const a = play([["KH", 1.2], ["10H", 1.18], ["2C", 0.6]]);

  it("the best card is right", () => {
    const r = reviewMove(a, playMove("KH"));
    expect(r).toMatchObject({ kind: "play", right: true, behind: 0, text: "Best play" });
    expect(r?.best).toEqual(C("KH"));
  });

  it("a card within the card tolerance is right", () => {
    const r = reviewMove(a, playMove("10H"));
    expect(r?.right).toBe(true);
    expect(r?.behind).toBeCloseTo(0.02);
    expect(r?.text).toBe("Best play");
  });

  it("a worse card is wrong and names the better card", () => {
    const r = reviewMove(a, playMove("2C"));
    expect(r).toMatchObject({ kind: "play", right: false, text: "K♥ was better, by 0.6" });
    expect(r?.pick).toEqual(C("2C"));
    expect(r?.best).toEqual(C("KH"));
  });

  it("the card tolerance is 0.05: on it is right, past it wrong", () => {
    expect(CARD_TOLERANCE).toBe(0.05);
    expect(reviewMove(play([["AS", 1], ["3S", 0.95]]), playMove("3S"))?.right).toBe(true);
    expect(reviewMove(play([["AS", 1], ["3S", 0.94]]), playMove("3S"))?.right).toBe(false);
    // 0.09 behind: fine for a bid, wrong for a card.
    expect(reviewMove(play([["AS", 1], ["3S", 0.91]]), playMove("3S"))).toMatchObject({ right: false, text: "A♠ was better, by 0.1" });
  });

  it("finds the best card even if the list is not in order", () => {
    const r = reviewMove(play([["2C", 0.1], ["JD", 0.9]]), playMove("2C"));
    expect(r).toMatchObject({ right: false, text: "J♦ was better, by 0.8" });
  });

  it("a forced card (only one listed) gets no verdict", () => {
    expect(reviewMove(play([["KH", 1]]), playMove("KH"))).toBeNull();
  });

  it("no verdict without usable advice", () => {
    expect(reviewMove(null, playMove("KH"))).toBeNull();
    expect(reviewMove(undefined, playMove("KH"))).toBeNull();
    expect(reviewMove(play([]), playMove("KH"))).toBeNull();
    expect(reviewMove(a, playMove("QS"))).toBeNull(); // not among the options
    expect(reviewMove(bid([["pass", 0], [2, 1]]), playMove("KH"))).toBeNull(); // advice about a bid
  });

  it("judges on a progress report that lists two or more cards", () => {
    expect(reviewMove(play([["KH", 1], ["2C", 0.2]], { done: false }), playMove("2C"))?.right).toBe(false);
  });
});

describe("reviewMove: bids", () => {
  const a = bid([["pass", -0.2], [2, 0.5], [3, 0.42], [4, -1.1]]);

  it("the best bid is right", () => {
    expect(reviewMove(a, bidMove(2))).toMatchObject({ kind: "bid", right: true, pick: 2, best: 2, text: "Bidding 2 was right" });
  });

  it("a bid within the bid tolerance is right", () => {
    expect(BID_TOLERANCE).toBe(0.1);
    const r = reviewMove(a, bidMove(3));
    expect(r?.right).toBe(true);
    expect(r?.text).toBe("Bidding 3 was right");
    expect(reviewMove(bid([["pass", 0], [2, -0.1]]), bidMove(2))?.right).toBe(true);
    expect(reviewMove(bid([["pass", 0], [2, -0.11]]), bidMove(2))?.right).toBe(false);
  });

  it("a worse bid is wrong and names the better bid", () => {
    expect(reviewMove(a, bidMove(4))).toMatchObject({ right: false, pick: 4, best: 2, text: "Bidding 2 was better, by 1.6" });
    expect(reviewMove(a, bidMove("pass"))).toMatchObject({ right: false, text: "Bidding 2 was better, by 0.7" });
  });

  it("words a pass", () => {
    const p = bid([["pass", 0.3], [2, -0.1]]);
    expect(reviewMove(p, bidMove("pass"))).toMatchObject({ right: true, text: "Pass was right" });
    expect(reviewMove(p, bidMove(2))).toMatchObject({ right: false, best: "pass", text: "Passing was better, by 0.4" });
  });

  it("no verdict before any deal is solved, with one option, or for an unlisted bid", () => {
    expect(reviewMove(bid([["pass", 0], [2, 1]], { solved: 0, done: false }), bidMove(2))).toBeNull();
    expect(reviewMove(bid([[2, 1]]), bidMove(2))).toBeNull();
    expect(reviewMove(a, bidMove(5))).toBeNull();
    expect(reviewMove(play([["KH", 1], ["2C", 0]]), bidMove(2))).toBeNull(); // advice about a card
  });

  it("judges on a progress report once a deal is solved", () => {
    expect(reviewMove(bid([["pass", 0], [2, 1]], { solved: 3, done: false }), bidMove("pass"))?.right).toBe(false);
  });
});

describe("cardName / parseSolverMode", () => {
  it("names cards with suit glyphs", () => {
    expect(cardName(C("10D"))).toBe("10♦");
    expect(cardName(C("JC"))).toBe("J♣");
  });

  it("reads the stored setting, old on/off values included", () => {
    expect(parseSolverMode("before")).toBe("before");
    expect(parseSolverMode("after")).toBe("after");
    expect(parseSolverMode("off")).toBe("off");
    expect(parseSolverMode("1")).toBe("before");
    expect(parseSolverMode("0")).toBe("off");
    expect(parseSolverMode(null)).toBe("off");
    expect(parseSolverMode("junk")).toBe("off");
  });
});
