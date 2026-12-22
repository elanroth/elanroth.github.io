import { describe, expect, it } from "vitest";
import type {
  Action, Bid, BidAmount, BotLevel as Level, Card, GameState, LegacyBotLevel, PlayedCard, Rank, Seat, Suit, TrickRecord,
} from "../engine/types";
import { BOT_LEVELS, SEATS, asBotLevel, cardEq, nextSeatCW, teamOf } from "../engine/types";
import { initialState, reducer } from "../engine/reducer";
import { legalPlays } from "../engine/rules";
import { newDeck, rng } from "../engine/deck";
import { nextBotAction, pickActionAtLevel } from "./heuristics";
import { LEVELS, describeLevel } from "./skill";
import { agreeFor } from "./solver";
import { observe } from "./observe";
import { cardId, legalMasks, loBit, newSim, play, result, seatIndex, turnOf } from "./sim";
import { TUNE, dominatedLead, makeChances, trumpFor } from "./medium";

// Most of these tests are about the three ways of choosing, under their old
// names: "easy" is level 1 (simple rules), "medium" level 7 (counting cards),
// "hard" level 10 (looking ahead in likely deals).
type BotLevel = Level | LegacyBotLevel;

const c = (suit: Suit, rank: Rank): Card => ({ suit, rank });
const PC = (seat: Seat, suit: Suit, rank: Rank): PlayedCard => ({ seat, card: { suit, rank } });

function seated(seed = 1, target: 7 | 11 | 21 = 21): GameState {
  let s = initialState("test", seed);
  s = reducer(s, { type: "SET_OPTIONS", targetScore: target });
  for (const seat of SEATS) s = reducer(s, { type: "JOIN_SEAT", seat, uid: `bot-${seat}-test`, nickname: seat });
  return s;
}

function whoseTurn(s: GameState): Seat | null {
  if (s.phase.kind === "bidding") return s.phase.turn;
  if (s.phase.kind === "playing" && s.phase.trick.cards.length < 4) {
    const t = s.phase.trick;
    return t.cards.length === 0 ? t.leader : nextSeatCW(t.cards[t.cards.length - 1].seat);
  }
  return null;
}

// A position in the middle of a hand, built directly.
function playing(o: {
  trump: Suit | null;
  pitcher: Seat;
  bid?: BidAmount;
  leader: Seat;
  trick?: PlayedCard[];
  hands: Partial<Record<Seat, Card[]>>;
  handLog?: TrickRecord[];
}): GameState {
  const s = seated();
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

function cardOf(s: GameState, seat: Seat, level: BotLevel): Card {
  const r = pickActionAtLevel(s, seat, level);
  if (!r || r.action.type !== "PLAY_CARD") throw new Error("expected a card");
  return r.action.card;
}

// Drive a whole game with `levelOf(seat)` choosing every bid and card.
function playGame(seed: number, target: 7 | 11 | 21, levelOf: (seat: Seat) => BotLevel, maxHands = 200) {
  let s = reducer(seated(seed, target), { type: "START_HAND" });
  let hands = 0;
  for (let guard = 0; guard < 50000 && s.phase.kind !== "gameOver"; guard++) {
    let a: Action;
    if (s.phase.kind === "scoring") {
      if (s.phase.applied) {
        if (++hands >= maxHands) break;
        a = { type: "START_HAND" };
      } else a = { type: "SCORE_HAND" };
    } else if (s.phase.kind === "playing" && s.phase.trick.cards.length === 4) {
      a = { type: "RESOLVE_TRICK" };
    } else {
      const seat = whoseTurn(s)!;
      a = pickActionAtLevel(s, seat, levelOf(seat))!.action;
    }
    const next = reducer(s, a);
    if (next === s) throw new Error(`engine refused ${JSON.stringify(a)} from a ${levelOf(whoseTurn(s) ?? "N")} bot`);
    s = next;
  }
  return s;
}

describe("sim.ts agrees with the real engine", () => {
  it("same legal cards at every turn and the same score at the end, over 150 random hands", () => {
    for (let seed = 1; seed <= 150; seed++) {
      const rand = rng(seed * 7 + 1);
      let s = reducer(seated(seed), { type: "START_HAND" });
      // Random legal auction.
      while (s.phase.kind === "bidding") {
        const seat = s.phase.turn;
        const options: Bid[] = ["pass", 2, 3, 4, 5];
        const legal = options.filter((b) => reducer(s, { type: "BID", seat, bid: b }) !== s);
        s = reducer(s, { type: "BID", seat, bid: legal[Math.floor(rand() * legal.length)] });
      }
      if (s.phase.kind !== "playing") throw new Error("expected play");
      const sim = newSim(seatIndex(s.phase.pitcher), s.phase.bid, [s.score.NS, s.score.EW], s.targetScore);
      for (const seat of SEATS) {
        for (const card of s.hands[seat]) {
          const id = cardId(card);
          sim.hands[seatIndex(seat) * 4 + ((id / 13) | 0)] |= 1 << id % 13;
        }
      }
      const masks = new Int32Array(4);
      while (s.phase.kind === "playing") {
        if (s.phase.trick.cards.length === 4) {
          s = reducer(s, { type: "RESOLVE_TRICK" });
          continue;
        }
        const seat = whoseTurn(s)!;
        expect(turnOf(sim)).toBe(seatIndex(seat));
        const engineLegal =
          s.phase.trump === null ? s.hands[seat] : legalPlays(s.hands[seat], s.phase.trick.cards, s.phase.trump);
        legalMasks(sim, seatIndex(seat), masks);
        const simLegal: number[] = [];
        for (let x = 0; x < 4; x++) {
          let m = masks[x];
          while (m) {
            simLegal.push(x * 13 + loBit(m));
            m &= m - 1;
          }
        }
        expect(simLegal.slice().sort((a, b) => a - b)).toEqual(engineLegal.map(cardId).sort((a, b) => a - b));
        const card = engineLegal[Math.floor(rand() * engineLegal.length)];
        s = reducer(s, { type: "PLAY_CARD", seat, card });
        play(sim, seatIndex(seat), cardId(card));
      }
      if (s.phase.kind !== "scoring") throw new Error("expected scoring");
      const r = result(sim);
      expect(r.deltas).toEqual([s.phase.deltas.NS, s.phase.deltas.EW]);
      expect(r.made).toBe(s.phase.pitcherMadeBid);
    }
  });
});

describe("bots only use what their seat can see", () => {
  // Swap every card the seat can't see for a different unseen card. A bot
  // that peeked at another hand would change its mind.
  function reshuffleHidden(s: GameState, seat: Seat, seed: number): GameState {
    const seen: Card[] = [...s.hands[seat]];
    if (s.phase.kind === "playing") {
      for (const t of s.phase.handLog) for (const p of t.cards) seen.push(p.card);
      for (const p of s.phase.trick.cards) seen.push(p.card);
    }
    const pool = newDeck().filter((d) => !seen.some((x) => cardEq(x, d)));
    const rand = rng(seed);
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const hands = { ...s.hands };
    let at = 0;
    for (const other of SEATS) {
      if (other === seat) continue;
      hands[other] = pool.slice(at, at + s.hands[other].length);
      at += s.hands[other].length;
    }
    return { ...s, hands };
  }

  it("observe() copies only the acting seat's hand, and its void deductions are true", () => {
    let s = reducer(seated(77), { type: "START_HAND" });
    for (let guard = 0; guard < 400 && s.phase.kind !== "gameOver" && s.handsPlayed < 4; guard++) {
      if (s.phase.kind === "playing" && s.phase.trick.cards.length < 4) {
        const seat = whoseTurn(s)!;
        const obs = observe(s, seat);
        for (const other of SEATS) {
          const j = seatIndex(other);
          const mine = other === seat;
          const held = s.hands[other].map(cardId);
          expect(obs.left[j]).toBe(held.length);
          for (let x = 0; x < 4; x++) {
            const real = held.filter((id) => ((id / 13) | 0) === x).reduce((m, id) => m | (1 << id % 13), 0);
            expect(obs.hands[j * 4 + x]).toBe(mine ? real : 0);
            if ((obs.voids[j] >> x) & 1) expect(real).toBe(0);
          }
        }
      }
      const a: Action =
        s.phase.kind === "scoring"
          ? s.phase.applied
            ? { type: "START_HAND" }
            : { type: "SCORE_HAND" }
          : s.phase.kind === "playing" && s.phase.trick.cards.length === 4
            ? { type: "RESOLVE_TRICK" }
            : pickActionAtLevel(s, whoseTurn(s)!, "medium")!.action;
      s = reducer(s, a);
    }
  });

  for (const level of ["medium", "hard"] as BotLevel[]) {
    it(`${level}: the same bid or card whatever the hidden cards are`, () => {
      let s = reducer(seated(level === "hard" ? 5 : 9), { type: "START_HAND" });
      let checked = 0;
      const want = level === "hard" ? 28 : 150;
      for (let guard = 0; guard < 2000 && checked < want && s.phase.kind !== "gameOver"; guard++) {
        const seat = whoseTurn(s);
        if (seat) {
          const real = pickActionAtLevel(s, seat, level)!.action;
          const alt = pickActionAtLevel(reshuffleHidden(s, seat, guard + 1), seat, level)!.action;
          expect(alt).toEqual(real);
          checked++;
          s = reducer(s, real);
        } else if (s.phase.kind === "scoring") {
          s = reducer(s, s.phase.applied ? { type: "START_HAND" } : { type: "SCORE_HAND" });
        } else {
          s = reducer(s, { type: "RESOLVE_TRICK" });
        }
      }
      expect(checked).toBe(want);
    });
  }
});

describe("every level plays legal, complete games", () => {
  it("easy, medium and hard tables all reach game over", () => {
    expect(playGame(3, 11, () => "easy").phase.kind).toBe("gameOver");
    expect(playGame(3, 11, () => "medium").phase.kind).toBe("gameOver");
    expect(playGame(3, 7, () => "hard").phase.kind).toBe("gameOver");
  });

  it("hard gives the same answer for the same position", () => {
    let s = reducer(seated(42), { type: "START_HAND" });
    for (let i = 0; i < 12; i++) {
      const seat = whoseTurn(s);
      if (!seat) {
        s = reducer(s, { type: "RESOLVE_TRICK" });
        continue;
      }
      const a = pickActionAtLevel(s, seat, "hard")!;
      expect(pickActionAtLevel(s, seat, "hard")).toEqual(a);
      s = reducer(s, a.action);
    }
  });
});

describe("medium: point sense the easy bot lacks", () => {
  // Spades are trump in all of these.
  it("feeds a ten to partner's winning trick, keeps it off the opponents', and banks it when it can win", () => {
    const hand = [c("H", 10), c("H", 4), c("D", 6)];
    // South is last; partner North's ace is winning.
    const partnerWins = playing({
      trump: "S", pitcher: "N", leader: "W",
      trick: [PC("W", "H", 7), PC("N", "H", "A"), PC("E", "H", 9)],
      hands: { S: hand },
    });
    expect(cardOf(partnerWins, "S", "medium")).toEqual(c("H", 10));
    expect(cardOf(partnerWins, "S", "easy")).toEqual(c("H", 4)); // the easy bot just plays low

    // West is last; the opponents' ace is winning.
    const theyWin = playing({
      trump: "S", pitcher: "N", leader: "N",
      trick: [PC("N", "H", "A"), PC("E", "H", 7), PC("S", "H", 5)],
      hands: { W: hand },
    });
    expect(cardOf(theyWin, "W", "medium")).toEqual(c("H", 4));

    // North is last; the opponents' nine is winning, so the ten takes the trick itself.
    const tenWins = playing({
      trump: "S", pitcher: "N", leader: "E",
      trick: [PC("E", "H", 7), PC("S", "H", 5), PC("W", "H", 9)],
      hands: { N: hand },
    });
    expect(cardOf(tenWins, "N", "medium")).toEqual(c("H", 10));
  });

  it("last to play, opponents winning a plain trick: trumps in with the Jack to bank it", () => {
    const s = playing({
      trump: "S", pitcher: "E", leader: "W",
      trick: [PC("W", "H", "K"), PC("N", "H", 6), PC("E", "H", 9)],
      hands: { S: [c("S", "J"), c("H", 3), c("D", 7)] },
    });
    expect(cardOf(s, "S", "medium")).toEqual(c("S", "J"));
  });

  it("trump led by an opponent's ace: keeps the Jack back and gives up a small trump", () => {
    const s = playing({
      trump: "S", pitcher: "W", leader: "W",
      trick: [PC("W", "S", "A")],
      hands: { N: [c("S", "J"), c("S", 6), c("D", 9), c("H", 4), c("C", 8)] },
    });
    expect(cardOf(s, "N", "medium")).toEqual(c("S", 6));
  });

  it("on lead with the top trump: draws trump", () => {
    const s = playing({
      trump: "S", pitcher: "N", leader: "N",
      handLog: [{ cards: [PC("N", "S", "K"), PC("E", "S", 4), PC("S", "S", 7), PC("W", "S", 9)], winner: "N" }],
      hands: { N: [c("S", "A"), c("S", 5), c("D", 10), c("H", 4), c("C", 8)] },
    });
    expect(cardOf(s, "N", "medium")).toEqual(c("S", "A"));
  });

  it("bids: passes junk, opens a real hand, and the stuck dealer bids 2", () => {
    const bidding = (hand: Card[], bids: Partial<Record<Seat, Bid>>, turn: Seat, dealer: Seat): GameState => ({
      ...seated(),
      dealerSeat: dealer,
      hands: { N: [], E: [], S: [], W: [], [turn]: hand },
      phase: { kind: "bidding", turn, bids },
    });
    const junk = [c("C", 5), c("D", 7), c("H", 8), c("S", 6), c("C", 9), c("D", 4)];
    const good = [c("S", "A"), c("S", "K"), c("S", "J"), c("S", 3), c("H", 5), c("D", 4)];
    const bidOf = (s: GameState, seat: Seat, level: BotLevel) => {
      const a = pickActionAtLevel(s, seat, level)!.action;
      if (a.type !== "BID") throw new Error("expected a bid");
      return a.bid;
    };
    for (const level of ["medium", "hard"] as BotLevel[]) {
      expect(bidOf(bidding(junk, {}, "E", "N"), "E", level)).toBe("pass");
      expect(bidOf(bidding(good, {}, "E", "N"), "E", level)).not.toBe("pass");
      expect(bidOf(bidding(junk, { E: "pass", S: "pass", W: "pass" }, "N", "N"), "N", level)).toBe(2);
    }
  });
});

describe("leads: never a card that another card of the same suit beats outright", () => {
  const thinking: BotLevel[] = ["medium", "hard"];
  const T = (seats: [Seat, Suit, Rank][], winner: Seat): TrickRecord => ({
    cards: seats.map(([seat, suit, rank]) => PC(seat, suit, rank)),
    winner,
  });

  it("opening lead with the ace and jack of the suit: the ace, not the jack", () => {
    const s = playing({
      trump: null, pitcher: "N", bid: 3, leader: "N",
      hands: { N: [c("H", "A"), c("H", "J"), c("H", 6), c("C", "K"), c("D", 7), c("S", 4)] },
    });
    for (const level of thinking) expect(cardOf(s, "N", level)).toEqual(c("H", "A"));
  });

  it("ace and jack of a side suit, later in the hand: not the jack", () => {
    // Hearts are trump and all gone from North's hand; the king and queen of
    // clubs have not been seen. Both levels used to lead the jack here.
    const s = playing({
      trump: "H", pitcher: "W", bid: 3, leader: "N",
      handLog: [
        T([["W", "H", "A"], ["N", "H", 7], ["E", "S", "K"], ["S", "H", "K"]], "W"),
        T([["W", "C", 3], ["N", "H", 3], ["E", "S", 5], ["S", "C", 4]], "N"),
        T([["N", "H", 10], ["E", "D", 6], ["S", "D", 4], ["W", "H", 2]], "N"),
      ],
      hands: { N: [c("C", "J"), c("C", "A"), c("S", "Q")] },
    });
    for (const level of thinking) expect(cardOf(s, "N", level)).not.toEqual(c("C", "J"));
  });

  it("queen and jack of trump together: the queen goes first, the jack is kept", () => {
    const s = playing({
      trump: null, pitcher: "N", bid: 2, leader: "N",
      hands: { N: [c("C", "Q"), c("C", "J"), c("S", "K"), c("S", 3), c("D", 2), c("D", 5)] },
    });
    expect(cardOf(s, "N", "medium")).toEqual(c("C", "Q"));
    expect(cardOf(s, "N", "hard")).not.toEqual(c("C", "J"));
  });

  it("dominatedLead: under my own winner, and the wrong one of touching cards", () => {
    const SPADES = 3;
    const HEARTS = 2;
    const holding = (ranks: Rank[], suit: Suit = "S") => {
      const sim = newSim(0, 2, [0, 0], 21);
      for (const r of ranks) {
        const id = cardId(c(suit, r));
        sim.hands[(id / 13) | 0] |= 1 << id % 13;
      }
      return (r: Rank) => dominatedLead(sim, 0, cardId(c(suit, r)), SPADES);
    };
    // Ace and jack with the king and queen unseen: only the ace.
    let d = holding(["A", "J", 6]);
    expect([d("A"), d("J"), d(6)]).toEqual([false, true, true]);
    // A-K-Q-J all rank together: lead from the top, keep the jack.
    d = holding(["A", "K", "Q", "J"]);
    expect([d("A"), d("K"), d("Q"), d("J")]).toEqual([false, true, true, true]);
    // No ace: king and nine don't touch, so both stay on offer.
    d = holding(["K", 9]);
    expect([d("K"), d(9)]).toEqual([false, false]);
    // Jack-ten of trump: risk the ten, not the jack. In a side suit the jack
    // is just one pip, so the ten is the one to keep.
    d = holding(["J", 10]);
    expect([d("J"), d(10)]).toEqual([true, false]);
    d = holding(["J", 10], "H");
    expect(HEARTS).not.toBe(SPADES);
    expect([d("J"), d(10)]).toEqual([false, true]);
  });
});

describe("bidding by the chance of making it", () => {
  const masks = (hand: Card[]) => {
    const m = new Int32Array(4);
    for (const card of hand) {
      const id = cardId(card);
      m[(id / 13) | 0] |= 1 << id % 13;
    }
    return m;
  };
  const bidding = (
    hand: Card[], bids: Partial<Record<Seat, Bid>>, turn: Seat, dealer: Seat, score = { NS: 0, EW: 0 },
  ): GameState => ({
    ...seated(),
    score,
    dealerSeat: dealer,
    hands: { N: [], E: [], S: [], W: [], [turn]: hand },
    phase: { kind: "bidding", turn, bids },
  });
  const bidOf = (s: GameState, seat: Seat, level: BotLevel) => {
    const r = pickActionAtLevel(s, seat, level)!;
    if (r.action.type !== "BID") throw new Error("expected a bid");
    return { bid: r.action.bid, reason: r.reason };
  };
  const aceSix = [c("H", "A"), c("H", 6), c("D", "J"), c("C", 8), c("C", 6), c("S", 6)];
  const strong = [c("S", "A"), c("S", "K"), c("S", "J"), c("S", 3), c("H", 5), c("D", 4)];
  const junk = [c("C", 5), c("D", 7), c("H", 8), c("S", 6), c("C", 9), c("D", 4)];

  it("the chances are sane: ordered, and they follow the hand", () => {
    const out = new Float64Array(5);
    for (const hand of [aceSix, strong, junk]) {
      for (let suit = 0; suit < 4; suit++) {
        if (!makeChances(masks(hand), 0, suit, out)) continue;
        for (let k = 0; k < 4; k++) {
          expect(out[k]).toBeGreaterThanOrEqual(0);
          expect(out[k]).toBeLessThanOrEqual(1);
          if (k) expect(out[k]).toBeLessThanOrEqual(out[k - 1]);
        }
      }
    }
    const SPADES = 3;
    makeChances(masks(strong), 0, SPADES, out);
    expect(out[2]).toBeGreaterThan(0.85); // A-K-J-3: three points nearly always
    makeChances(masks(aceSix), 0, 2, out);
    expect(out[1]).toBeGreaterThan(0.8); // ace and one small trump: a sound 2 ...
    expect(out[2]).toBeLessThan(0.65); // ... but 3 is a coin flip
    makeChances(masks(junk), 0, 0, out);
    expect(out[1]).toBeLessThan(0.5);
    expect(trumpFor(masks(strong), 0, 3)).toBe(SPADES);
  });

  it("ace and one small trump is a bid of 2, not 3, when nobody can take a 2 away; a real hand bids 3 or more", () => {
    for (const level of ["medium", "hard"] as BotLevel[]) {
      expect(bidOf(bidding(strong, {}, "E", "N"), "E", level).bid).toBeGreaterThanOrEqual(3);
    }
    // The hand from the bug report: first to speak, it used to open 3. With
    // its own partner dealing nobody can take a 2 away, and it opens 2.
    const partnerDeals = bidding(aceSix, { S: "pass" }, "W", "E");
    expect(bidOf(partnerDeals, "W", "medium").bid).toBe(2);
    expect(bidOf(partnerDeals, "W", "medium").reason).toMatch(/% to make 2/);
    expect(bidOf(partnerDeals, "W", "hard").bid).toBe(2);
    // The look-ahead bot, with an opponent dealing: close between 2 and 3. Never more.
    expect([2, 3]).toContain(bidOf(bidding(aceSix, {}, "E", "N"), "E", "hard").bid);
    // Over an opponent's 2 it would have to bid 3, and lets it go.
    expect(bidOf(bidding(aceSix, { W: 2 }, "N", "S"), "N", "medium").bid).toBe("pass");
  });

  it("with an opposing dealer still to speak, a bid is raised out of the dealer's reach when the hand can stand it", () => {
    const aceQueenTwo = [c("H", "A"), c("H", "Q"), c("H", 2), c("D", 9), c("C", 8), c("S", 6)];
    const aceTwo = [c("H", "A"), c("H", 2), c("D", 9), c("C", 8), c("C", 6), c("S", 7)];
    const oppDeals = (hand: Card[]) => bidOf(bidding(hand, {}, "E", "N"), "E", 7);
    const partnerDeals = (hand: Card[]) => bidOf(bidding(hand, { N: "pass" }, "E", "W"), "E", 7);
    const iDeal = (hand: Card[]) => bidOf(bidding(hand, { S: "pass", W: "pass", N: "pass" }, "E", "E"), "E", 7);
    // A dealer on the other side takes a standing 2 four times in five, a 3
    // less than half the time: A-Q-2 (71% to make 3) opens 3 instead of 2.
    expect(oppDeals(aceQueenTwo).bid).toBe(3);
    expect(oppDeals(aceQueenTwo).reason).toMatch(/dealer could take a lower bid/);
    expect(partnerDeals(aceQueenTwo).bid).toBe(2);
    expect(iDeal(aceQueenTwo).bid).toBe(2);
    // The same for a hand that opens 3 anyway: 4 against an opposing dealer.
    expect(oppDeals(strong).bid).toBe(4);
    expect(partnerDeals(strong).bid).toBe(3);
    // Ace and one small trump (53% to make 3) goes to 3 as well: a 2 that is
    // nearly always taken is worth less than a 3 that usually stands.
    expect(oppDeals(aceSix).bid).toBe(3);
    // A hand that cannot stand a 3 is left at 2, and junk still passes.
    expect(oppDeals(aceTwo).bid).toBe(2);
    expect(oppDeals(junk).bid).toBe("pass");
    // Switched off, it bids as before.
    const was = TUNE.guard;
    TUNE.guard = 0;
    try {
      expect(oppDeals(aceQueenTwo).bid).toBe(2);
      expect(oppDeals(aceSix).bid).toBe(2);
    } finally {
      TUNE.guard = was;
    }
  });

  it("near the end the pitch is worth more: only the pitching side can win", () => {
    const thin = [c("D", "Q"), c("D", 9), c("D", 4), c("C", 7), c("S", 5), c("H", 8)];
    const east = (score: { NS: number; EW: number }) => bidOf(bidding(thin, {}, "E", "N", score), "E", "medium").bid;
    expect(east({ NS: 0, EW: 0 })).toBe("pass");
    expect(east({ NS: 19, EW: 3 })).not.toBe("pass"); // keep it from opponents who could go out
    expect(east({ NS: 3, EW: 19 })).not.toBe("pass"); // two more points wins it
  });
  it("the dealer takes the bid at the number it stands at when the hand can make it", () => {
    // South deals; West (an opponent) holds a bid of 3. A-K-J-3 of spades makes 3.
    for (const level of [1, 7, 10] as BotLevel[]) {
      expect(bidOf(bidding(strong, { W: 3, N: "pass", E: "pass" }, "S", "S"), "S", level).bid).toBe(3);
    }
    // Not the dealer, the same hand would have to bid 4: the counting bot lets it go.
    expect(bidOf(bidding(strong, { W: 3 }, "N", "S"), "N", 7).bid).not.toBe(3);
    // Ace and one small trump takes an opponent's 2 at 2, and even their 3 (a
    // coin flip to make, but better than letting them pitch it); not a 4.
    expect(bidOf(bidding(aceSix, { W: 2, N: "pass", E: "pass" }, "S", "S"), "S", 7).bid).toBe(2);
    expect(bidOf(bidding(aceSix, { W: 3, N: "pass", E: "pass" }, "S", "S"), "S", 7).bid).toBe(3);
    expect(bidOf(bidding(aceSix, { W: 4, N: "pass", E: "pass" }, "S", "S"), "S", 7).bid).toBe("pass");
    // From its own partner it takes the bid only with a hand worth having it.
    expect(bidOf(bidding(strong, { N: 3, W: "pass", E: "pass" }, "S", "S"), "S", 7).bid).toBe(3);
    expect(bidOf(bidding(junk, { N: 2, W: "pass", E: "pass" }, "S", "S"), "S", 7).bid).toBe("pass");
    // A hand with nothing leaves the bid where it is.
    expect(bidOf(bidding(junk, { W: 2, N: "pass", E: "pass" }, "S", "S"), "S", 7).bid).toBe("pass");
    // The fixed-rule bot: a hand worth 3 takes a 3 but does not raise for nothing.
    expect(bidOf(bidding(strong, { W: 2, N: "pass", E: "pass" }, "S", "S"), "S", 1).bid).toBe(2);
  });
});

describe("the table's bot level", () => {
  it("SET_OPTIONS changes it at any time and ignores nonsense", () => {
    let s = seated();
    expect(s.botLevel).toBeUndefined();
    s = reducer(s, { type: "SET_OPTIONS", botLevel: 9 });
    expect(s.botLevel).toBe(9);
    expect(s.targetScore).toBe(21);
    s = reducer(reducer(s, { type: "START_HAND" }), { type: "SET_OPTIONS", botLevel: 3 });
    expect(s.botLevel).toBe(3);
    for (const bad of ["godlike", 0, 11, 2.5]) {
      s = reducer(s, { type: "SET_OPTIONS", botLevel: bad as Level });
      expect(s.botLevel).toBe(3);
    }
    // A table from before the scale: the names still set the level that plays the same way.
    expect(reducer(s, { type: "SET_OPTIONS", botLevel: "easy" }).botLevel).toBe(1);
    expect(reducer(s, { type: "SET_OPTIONS", botLevel: "medium" }).botLevel).toBe(7);
    expect(reducer(s, { type: "SET_OPTIONS", botLevel: "hard" }).botLevel).toBe(10);
  });

  it("nextBotAction follows the table's level", () => {
    const smear = playing({
      trump: "S", pitcher: "N", leader: "W",
      trick: [PC("W", "H", 7), PC("N", "H", "A"), PC("E", "H", 9)],
      hands: { S: [c("H", 10), c("H", 4), c("D", 6)] },
    });
    const seats = new Set<Seat>(["S"]);
    const at = (level?: BotLevel) => {
      const a = nextBotAction({ ...smear, botLevel: level === undefined ? undefined : asBotLevel(level)! }, seats)!.action;
      return a.type === "PLAY_CARD" ? a.card : null;
    };
    expect(at("easy")).toEqual(c("H", 4));
    expect(at("medium")).toEqual(c("H", 10));
    expect(at(undefined)).toEqual(c("H", 10)); // unset means the default, level 10
    expect(at("hard")).toEqual(c("H", 10));
  });
});

describe("the levels are in order of strength", () => {
  // Each deal is played twice with the seats swapped, so cards even out.
  function match(a: BotLevel, b: BotLevel, games: number, target: 7 | 11 | 21) {
    let winsA = 0;
    let total = 0;
    for (let g = 0; g < games; g++) {
      const w1 = playGame(1000 + g, target, (seat) => (teamOf(seat) === "NS" ? a : b));
      const w2 = playGame(1000 + g, target, (seat) => (teamOf(seat) === "NS" ? b : a));
      if (w1.phase.kind === "gameOver") {
        total++;
        if (w1.phase.winner === "NS") winsA++;
      }
      if (w2.phase.kind === "gameOver") {
        total++;
        if (w2.phase.winner === "EW") winsA++;
      }
    }
    return winsA / total;
  }

  it("medium beats easy in most games", () => {
    expect(match("medium", "easy", 60, 11)).toBeGreaterThan(0.62);
  });

  // A smoke test: 16 games to 7 are too few to measure the margin (the lab
  // does: level 10 won 71% of 300 games to 21 against level 7 on 2026-12-21,
  // when the counting bot had just been made stronger). Here it must only come
  // out ahead.
  it("hard beats medium over a short match", () => {
    expect(match("hard", "medium", 8, 7)).toBeGreaterThan(0.5);
  }, 120000);
});

describe("the 1 to 10 scale", () => {
  const sameAction = (a: Action, b: Action) => JSON.stringify(a) === JSON.stringify(b);

  it("the dials move one way: fewer lapses, then more looking ahead", () => {
    for (let i = 1; i < BOT_LEVELS.length; i++) {
      const lo = LEVELS[BOT_LEVELS[i - 1]];
      const hi = LEVELS[BOT_LEVELS[i]];
      expect(hi.slip).toBeLessThanOrEqual(lo.slip);
      expect(hi.look).toBeGreaterThanOrEqual(lo.look);
      expect(hi.slip < lo.slip || hi.look > lo.look).toBe(true); // every step changes something
    }
    expect(LEVELS[1].slip).toBe(1);
    expect(LEVELS[7]).toMatchObject({ slip: 0, look: 0 });
    expect(LEVELS[10]).toMatchObject({ slip: 0, look: 1 });
    expect(LEVELS[10].read).toBeGreaterThan(0);
    expect(new Set(BOT_LEVELS.map(describeLevel)).size).toBeGreaterThanOrEqual(7);
  });

  it("reads a level from a number, an old name or a stored string, and nothing else", () => {
    expect(BOT_LEVELS.map((l) => asBotLevel(l))).toEqual([...BOT_LEVELS]);
    expect([asBotLevel("easy"), asBotLevel("medium"), asBotLevel("hard")]).toEqual([1, 7, 10]);
    expect(asBotLevel("4")).toBe(4);
    for (const bad of [0, 11, 3.5, -1, "", "expert", "1e1", null, undefined, {}, NaN]) expect(asBotLevel(bad)).toBeNull();
  });

  it("a level between 1 and 7 makes each choice by the simple rules or by counting cards, and uses both", () => {
    let simple = 0;
    let counted = 0;
    let s = reducer(seated(31, 11), { type: "START_HAND" });
    for (let guard = 0; guard < 4000 && s.phase.kind !== "gameOver"; guard++) {
      let a: Action;
      if (s.phase.kind === "scoring") a = s.phase.applied ? { type: "START_HAND" } : { type: "SCORE_HAND" };
      else if (s.phase.kind === "playing" && s.phase.trick.cards.length === 4) a = { type: "RESOLVE_TRICK" };
      else {
        const seat = whoseTurn(s)!;
        a = pickActionAtLevel(s, seat, 4)!.action;
        const low = pickActionAtLevel(s, seat, 1)!.action;
        const mid = pickActionAtLevel(s, seat, 7)!.action;
        expect(sameAction(a, low) || sameAction(a, mid)).toBe(true);
        if (!sameAction(low, mid)) {
          if (sameAction(a, low)) simple++;
          else counted++;
        }
      }
      s = reducer(s, a);
    }
    expect(s.phase.kind).toBe("gameOver");
    // Level 4 lapses on half its choices; where the two ways differ, both show up.
    expect(simple).toBeGreaterThan(5);
    expect(counted).toBeGreaterThan(5);
    expect(simple / (simple + counted)).toBeGreaterThan(0.3);
    expect(simple / (simple + counted)).toBeLessThan(0.7);
  });

  it("the same position gets the same answer at every level", () => {
    let s = reducer(seated(12), { type: "START_HAND" });
    for (let k = 0; k < 9; k++) s = reducer(s, pickActionAtLevel(s, whoseTurn(s)!, 7)!.action);
    if (s.phase.kind === "playing" && s.phase.trick.cards.length === 4) s = reducer(s, { type: "RESOLVE_TRICK" });
    const seat = whoseTurn(s)!;
    for (const level of BOT_LEVELS) {
      const first = pickActionAtLevel(s, seat, level)!;
      expect(pickActionAtLevel(s, seat, level)).toEqual(first);
      expect(reducer(s, first.action)).not.toBe(s); // and it is legal
    }
  });

  it("level 10 looks ahead in deals that fit what was bid and played, once trump is set", () => {
    let s = reducer(seated(8), { type: "START_HAND" });
    const reasons: string[] = [];
    for (let guard = 0; guard < 200 && s.phase.kind !== "scoring"; guard++) {
      if (s.phase.kind === "playing" && s.phase.trick.cards.length === 4) {
        s = reducer(s, { type: "RESOLVE_TRICK" });
        continue;
      }
      const r = pickActionAtLevel(s, whoseTurn(s)!, 10)!;
      if (s.phase.kind === "playing") reasons.push(r.reason);
      s = reducer(s, r.action);
    }
    expect(reasons.length).toBe(24);
    expect(reasons.filter((r) => /likely deals/.test(r)).length).toBeGreaterThan(6);
    expect(reasons[0]).not.toMatch(/likely deals/); // the opening lead: nothing to read yet
  }, 60000);

  it("the solver is told how far to trust each level to play by the book", () => {
    expect(agreeFor(7)).toEqual({ play: 0.97, bid: 0.97 });
    expect(agreeFor(1).play).toBeCloseTo(0.62);
    expect(agreeFor(10).play).toBeCloseTo(0.71);
    for (const level of BOT_LEVELS) {
      const a = agreeFor(level);
      expect(a.play).toBeGreaterThan(0.6);
      expect(a.play).toBeLessThanOrEqual(0.97);
      expect(a.bid).toBeGreaterThan(0.55);
      expect(a.bid).toBeLessThanOrEqual(0.97);
    }
  });

  it("further up the scale wins more: 4 beats 1, 7 beats 4", () => {
    const wins = (a: Level, b: Level, games: number) => {
      let w = 0;
      let n = 0;
      for (let g = 0; g < games; g++) {
        for (const aIsNS of [true, false]) {
          const end = playGame(2000 + g, 11, (seat) => ((teamOf(seat) === "NS") === aIsNS ? a : b));
          if (end.phase.kind !== "gameOver") continue;
          n++;
          if ((end.phase.winner === "NS") === aIsNS) w++;
        }
      }
      return w / n;
    };
    expect(wins(4, 1, 150)).toBeGreaterThan(0.6);
    expect(wins(7, 4, 150)).toBeGreaterThan(0.6);
  });
});

