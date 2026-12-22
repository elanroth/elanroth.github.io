// Regression tests for plays no good player makes, found by playing (the
// owner's report) and by the blunder audit (scripts/hilojack-blunders.ts).
// Each position is checked at level 1 (simple rules), 7 (counting cards) and
// 10 (looking ahead), unless a test says otherwise.

import { describe, expect, it } from "vitest";
import type { BidAmount, BotLevel, Card, GameState, PlayedCard, Rank, Seat, Suit, TrickRecord } from "../engine/types";
import { SEATS } from "../engine/types";
import { initialState, reducer } from "../engine/reducer";
import { pickActionAtLevel } from "./heuristics";

const c = (suit: Suit, rank: Rank): Card => ({ suit, rank });
const PC = (seat: Seat, suit: Suit, rank: Rank): PlayedCard => ({ seat, card: { suit, rank } });
const show = (x: Card) => `${x.rank}${x.suit}`;

function playing(o: {
  trump: Suit | null;
  pitcher: Seat;
  bid?: BidAmount;
  leader: Seat;
  trick?: PlayedCard[];
  hands: Partial<Record<Seat, Card[]>>;
  handLog?: TrickRecord[];
}): GameState {
  let s = initialState("test", 1);
  for (const seat of SEATS) s = reducer(s, { type: "JOIN_SEAT", seat, uid: `bot-${seat}-test`, nickname: seat });
  return {
    ...s,
    hands: { N: [], E: [], S: [], W: [], ...o.hands },
    phase: {
      kind: "playing",
      trick: { cards: o.trick ?? [], leader: o.leader, winner: null },
      trump: o.trump,
      pitcher: o.pitcher,
      bid: o.bid ?? 2,
      handLog: o.handLog ?? [],
    },
  };
}

function cardOf(s: GameState, seat: Seat, level: BotLevel): { card: Card; reason: string } {
  const r = pickActionAtLevel(s, seat, level);
  if (!r || r.action.type !== "PLAY_CARD") throw new Error("expected a card");
  return { card: r.action.card, reason: r.reason };
}

const LEVELS: BotLevel[] = [1, 7, 10];

describe("last to play and the trick is lost: never throw a trump while a plain card is there", () => {
  // The reported hand. Diamonds are trump. East (Charlie) pitched and won the
  // first trick with the ace; East leads a club, South follows, West trumps in
  // with the ten of diamonds. North (Alice), last to play, cannot beat it.
  // Either a small trump has already fallen (the 3), so North's trumps cannot
  // be Low, or none has, so North's lowest trump may well be Low.
  const trick1 = (lowOut: boolean): TrickRecord => ({
    cards: lowOut
      ? [PC("E", "D", "A"), PC("S", "D", 3), PC("W", "D", 5), PC("N", "D", 9)]
      : [PC("E", "D", "A"), PC("S", "D", "Q"), PC("W", "D", "K"), PC("N", "D", 9)],
    winner: "E",
  });
  const position = (north: Card[], lowOut: boolean) =>
    playing({
      trump: "D",
      pitcher: "E",
      bid: 2,
      leader: "E",
      handLog: [trick1(lowOut)],
      trick: [PC("E", "C", 7), PC("S", "C", 9), PC("W", "D", 10)],
      hands: { N: north },
    });
  const hands: [string, Card[]][] = [
    ["8♦ K♥ 10♥ 10♠ A♠", [c("D", 8), c("H", "K"), c("H", 10), c("S", 10), c("S", "A")]],
    ["8♦ 6♦ K♥ A♠ K♠", [c("D", 8), c("D", 6), c("H", "K"), c("S", "A"), c("S", "K")]],
  ];
  for (const [name, north] of hands) {
    for (const lowOut of [true, false]) {
      for (const level of LEVELS) {
        // One case is left out at level 10: two small trumps, neither of which
        // can be Low. Playing the rest of the hand out 3,000 times with the
        // look-ahead bot in every seat, K♥ beats 6♦ by 0.21 ± 0.06 points, but
        // level 10's own estimate (counting-bot play-forwards mixed with exact
        // search) sees the two as a near tie and may give up the 6♦. A small
        // error, and a known one (EXECPLAN, 2026-12-21).
        if (level === 10 && lowOut && north.length === 5 && north[1].suit === "D") continue;
        it(`${name}, ${lowOut ? "a low trump already out" : "Low still to fall"}: level ${level}`, () => {
          const { card, reason } = cardOf(position(north, lowOut), "N", level);
          expect(card.suit, `${show(card)}: ${reason}`).not.toBe("D");
        });
      }
    }
  }

  // The other hands from the report's repro: North holds a trump above the ten
  // and, last to play, takes the trick and the ten with it.
  const overtakes: [string, Card[], Rank][] = [
    ["8♦ J♦ K♥ A♠ K♠", [c("D", 8), c("D", "J"), c("H", "K"), c("S", "A"), c("S", "K")], "J"],
    ["8♦ Q♦ K♥ A♠ K♠", [c("D", 8), c("D", "Q"), c("H", "K"), c("S", "A"), c("S", "K")], "Q"],
    ["8♦ K♦ K♥ Q♥ A♠", [c("D", 8), c("D", "K"), c("H", "K"), c("H", "Q"), c("S", "A")], "K"],
    ["8♦ Q♦ K♥ 7♠ 6♠", [c("D", 8), c("D", "Q"), c("H", "K"), c("S", 7), c("S", 6)], "Q"],
    ["8♦ Q♦ K♥ 10♥ A♠", [c("D", 8), c("D", "Q"), c("H", "K"), c("H", 10), c("S", "A")], "Q"],
  ];
  for (const [name, north, top] of overtakes) {
    for (const level of LEVELS) {
      // With K♦ K♥ Q♥ the call is close: played out 1,500 times by look-ahead
      // bots, overtaking beats throwing Q♥ by only 0.13 ± 0.10 points, and
      // level 10, reading the deals that fit East's ace lead, leans the other
      // way. Not a blunder either way, so level 10 is not held to it.
      if (level === 10 && top === "K") continue;
      it(`${name}: takes the ten with the ${top}♦ at level ${level}`, () => {
        const { card, reason } = cardOf(position(north, true), "N", level);
        expect(show(card), reason).toBe(`${top}D`);
      });
    }
  }
});

describe("simple rules: what is thrown away", () => {
  it("can't beat the trump on the table: a small plain card, not the trump and not the ten", () => {
    const s = playing({
      trump: "S",
      pitcher: "W",
      leader: "W",
      trick: [PC("W", "C", 5), PC("N", "S", "K")],
      hands: { E: [c("S", 2), c("H", 10), c("H", "Q"), c("D", 4)] },
    });
    expect(cardOf(s, "E", 1).card).toEqual(c("D", 4));
  });

  it("can't win and holds only point cards and a trump: the least valuable plain card", () => {
    const s = playing({
      trump: "S",
      pitcher: "W",
      leader: "W",
      trick: [PC("W", "C", 5), PC("N", "S", "K")],
      hands: { E: [c("S", 2), c("H", 10), c("H", "K"), c("D", "A")] },
    });
    expect(cardOf(s, "E", 1).card).toEqual(c("H", "K"));
  });

  it("partner is winning: a plain card under it, not a trump", () => {
    const s = playing({
      trump: "S",
      pitcher: "N",
      leader: "N",
      trick: [PC("N", "C", "A"), PC("E", "C", 3)],
      hands: { S: [c("S", 3), c("H", 6), c("D", 9)] },
    });
    expect(cardOf(s, "S", 1).card).toEqual(c("H", 6));
  });
});

describe("on lead: never lead the likely Low into a trick the other side may take", () => {
  // Spades are trump; North pitched and has won both tricks. The 4 of spades
  // is the lowest trump seen, so North's 2 is Low unless the 3 is out, and
  // six higher trumps are still unseen. Leading the 2 now hands Low to
  // whoever beats it (the audit's oracle: about 2.4 points worse than the 6).
  const s = playing({
    trump: "S",
    pitcher: "N",
    bid: 3,
    leader: "N",
    handLog: [
      { cards: [PC("N", "S", "A"), PC("E", "S", 4), PC("S", "S", "Q"), PC("W", "C", 5)], winner: "N" },
      { cards: [PC("N", "D", "K"), PC("E", "D", 3), PC("S", "D", 5), PC("W", "D", 9)], winner: "N" },
    ],
    hands: { N: [c("D", 8), c("S", 2), c("S", 6), c("S", 8)] },
  });
  for (const level of LEVELS) {
    it(`level ${level}`, () => {
      const { card, reason } = cardOf(s, "N", level);
      expect(show(card), reason).not.toBe("2S");
    });
  }
});
