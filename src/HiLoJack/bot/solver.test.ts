import { describe, expect, it } from "vitest";
import type { Action, BidAmount, Card, GameState, PlayedCard, Rank, Seat, Suit, TrickRecord } from "../engine/types";
import { SEATS } from "../engine/types";
import { initialState, reducer } from "../engine/reducer";
import { pickActionAtLevel } from "./heuristics";
import { mediumCard } from "./medium";
import {
  type Sim, cloneSim, handOver, legalMasks, loBit, makeRng, newSim, play, result, seatIndex, shuffleInPlace, turnOf,
} from "./sim";
import { decode, exactValue, exactValues, setUseTable } from "./exact";
import { type KnownBids, believability, solve, solveBid, solvePlay, solverOpts } from "./solver";
import { positionKey } from "../practice/useSolver";

const c = (suit: Suit, rank: Rank): Card => ({ suit, rank });
const PC = (seat: Seat, suit: Suit, rank: Rank): PlayedCard => ({ seat, card: { suit, rank } });
const key = (x: Card) => `${x.rank}${x.suit}`;

// Small numbers keep the tests quick; the real settings are in solverOpts().
const QUICK = { ...solverOpts("medium"), candidates: 600, kept: 80, worlds: 40, bidWorlds: 200, chains: 4, burn: 100, moves: 30 };

function seated(seed = 1): GameState {
  let s = initialState("test", seed);
  s = reducer(s, { type: "SET_OPTIONS", targetScore: 21 });
  for (const seat of SEATS) s = reducer(s, { type: "JOIN_SEAT", seat, uid: `bot-${seat}-test`, nickname: seat });
  return s;
}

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

// Medium bots in every seat, stopping before the action numbered `stopAt`
// (bids and cards counted together). Returns the state and the bids made.
function tableAt(seed: number, stopAt: number): { state: GameState; bids: KnownBids } {
  let s = reducer(seated(seed), { type: "START_HAND" });
  const bids: KnownBids = [-1, -1, -1, -1];
  let n = 0;
  for (let guard = 0; guard < 200 && s.phase.kind !== "scoring"; guard++) {
    let a: Action | null = null;
    for (const seat of SEATS) {
      const r = pickActionAtLevel(s, seat, "medium");
      if (r) {
        a = r.action;
        break;
      }
    }
    if (!a) break;
    if (a.type === "BID" || a.type === "PLAY_CARD") {
      if (n++ === stopAt) break;
      if (a.type === "BID") bids[seatIndex(a.seat)] = a.bid === "pass" ? 0 : a.bid;
    }
    s = reducer(s, a);
  }
  return { state: s, bids };
}

function nextSeat(s: GameState): Seat {
  for (const seat of SEATS) {
    const r = pickActionAtLevel(s, seat, "medium");
    if (r && (r.action.type === "BID" || r.action.type === "PLAY_CARD")) return seat;
  }
  throw new Error("nobody to act");
}

// ---------------------------------------------------------------------------

function movesOf(s: Sim, seat: number): number[] {
  const m = new Int32Array(4);
  legalMasks(s, seat, m);
  const out: number[] = [];
  for (let x = 0; x < 4; x++) {
    let k = m[x];
    while (k) {
      const r = loBit(k);
      k &= k - 1;
      out.push(x * 13 + r);
    }
  }
  return out;
}

function worth(s: Sim, team: number): number {
  const r = result(s);
  const o = team ^ 1;
  return r.deltas[team] - r.deltas[o] + (r.winner === team ? 6 : r.winner === o ? -6 : 0);
}

// Every line of play, no shortcuts.
function brute(s: Sim, team: number): number {
  if (handOver(s)) return worth(s, team);
  const seat = turnOf(s);
  const mine = (seat & 1) === team;
  let best = mine ? -99 : 99;
  for (const m of movesOf(s, seat)) {
    const k = cloneSim(s);
    play(k, seat, m);
    const v = brute(k, team);
    if (mine ? v > best : v < best) best = v;
  }
  return best;
}

function randomDeal(rand: () => number, bid: number, score: [number, number]): Sim {
  const deck = Array.from({ length: 52 }, (_, i) => i);
  shuffleInPlace(deck, rand);
  const s = newSim((rand() * 4) | 0, bid, score, 21);
  for (let j = 0; j < 4; j++) {
    for (let i = 0; i < 6; i++) {
      const id = deck[j * 6 + i];
      s.hands[j * 4 + ((id / 13) | 0)] |= 1 << id % 13;
    }
  }
  return s;
}

describe("exact play of a known deal", () => {
  it("agrees with trying every line of play", () => {
    const rand = makeRng(11);
    for (let g = 0; g < 70; g++) {
      const bid = 2 + ((rand() * 4) | 0);
      // Scores near the target too, so hands that win the game are covered.
      const s = randomDeal(rand, bid, [(rand() * 21) | 0, (rand() * 21) | 0]);
      const played = 9 + ((rand() * 12) | 0);
      for (let i = 0; i < played; i++) play(s, turnOf(s), mediumCard(s, turnOf(s)));
      const team = (rand() * 2) | 0;
      const seat = turnOf(s);
      const moves = movesOf(s, seat);
      const vals: number[] = [];
      exactValues(s, team, moves, vals);
      moves.forEach((m, i) => {
        const k = cloneSim(s);
        play(k, seat, m);
        expect(vals[i], `deal ${g}, card ${m}`).toBe(brute(k, team));
      });
      expect(exactValue(s, team)).toBe(brute(s, team));
    }
  });

  it("the transposition table changes nothing but the speed, from the first card on", () => {
    const rand = makeRng(23);
    for (let g = 0; g < 40; g++) {
      const s = randomDeal(rand, 2 + ((rand() * 4) | 0), [(rand() * 21) | 0, (rand() * 21) | 0]);
      const played = (rand() * 9) | 0; // 0: the opening lead, trump not yet set
      for (let i = 0; i < played; i++) play(s, turnOf(s), mediumCard(s, turnOf(s)));
      const team = (rand() * 2) | 0;
      const moves = movesOf(s, turnOf(s));
      const withTable: number[] = [];
      const without: number[] = [];
      exactValues(s, team, moves, withTable);
      setUseTable(false);
      try {
        exactValues(s, team, moves, without);
      } finally {
        setUseTable(true);
      }
      expect(withTable, `deal ${g}`).toEqual(without);
    }
  });

  it("values an opening lead with its own suit as trump, and leaves the deal untouched", () => {
    const rand = makeRng(5);
    for (let g = 0; g < 4; g++) {
      const s = randomDeal(rand, 3, [0, 0]);
      const before = Array.from(s.hands);
      const me = s.pitcher;
      const moves = movesOf(s, me);
      const vals: number[] = [];
      exactValues(s, me & 1, moves, vals);
      expect(Array.from(s.hands)).toEqual(before);
      expect(s.trump).toBe(-1);
      // The same card valued on its own gives the same answer.
      const one: number[] = [];
      exactValues(s, me & 1, [moves[moves.length - 1]], one);
      expect(one[0]).toBe(vals[moves.length - 1]);
    }
  });

  it("reads a value back as made / set / wins the game", () => {
    expect(decode(3)).toEqual({ made: true, wins: false, net: 3 });
    expect(decode(0)).toEqual({ made: true, wins: false, net: 0 });
    expect(decode(-2)).toEqual({ made: false, wins: false, net: -2 });
    expect(decode(8)).toEqual({ made: true, wins: true, net: 2 });
  });
});

describe("solver: weighing the imagined deals", () => {
  it("finds nothing odd in what Medium bots really did", () => {
    const sure = { ...QUICK, agreePlay: 0.999999, agreeBid: 0.999999 };
    for (let seed = 1; seed <= 6; seed++) {
      for (const stop of [6, 11, 17, 24]) {
        const { state, bids } = tableAt(seed, stop);
        if (state.phase.kind !== "playing") continue;
        expect(believability(state, "S", sure, bids), `seed ${seed} stop ${stop}`).toBeGreaterThan(0.99);
      }
    }
  });

  it("marks down a deal in which someone would have had to play differently", () => {
    // Give East some other card from the undealt pile in place of one it
    // holds: for at least one such swap, the Medium rules would not have
    // played East's cards the way East did, and the deal counts for far less.
    const { state, bids } = tableAt(2, 14);
    if (state.phase.kind !== "playing") throw new Error("expected play");
    const truth = believability(state, "S", QUICK, bids);
    expect(truth).toBeGreaterThan(0.5);
    const dealt = new Set(SEATS.flatMap((st) => state.hands[st]).map(key));
    for (const t of state.phase.handLog) for (const p of t.cards) dealt.add(key(p.card));
    for (const p of state.phase.trick.cards) dealt.add(key(p.card));
    let lowest = truth;
    for (const suit of ["C", "D", "H", "S"] as Suit[]) {
      for (const rank of [2, 5, 9, 10, "J", "K", "A"] as Rank[]) {
        if (dealt.has(key(c(suit, rank)))) continue;
        for (let i = 0; i < state.hands.E.length; i++) {
          const east = state.hands.E.slice();
          east[i] = c(suit, rank);
          const b = believability({ ...state, hands: { ...state.hands, E: east } }, "S", QUICK, bids);
          if (b < lowest) lowest = b;
        }
      }
    }
    expect(lowest).toBeLessThan(truth / 20);
  });
});

describe("solver: card play", () => {
  it("values every legal card, best first, with odds that add up", () => {
    const { state, bids } = tableAt(3, 9); // somewhere in the second trick
    const seat = nextSeat(state);
    const adv = solvePlay(state, seat, QUICK, makeRng(1), bids);
    if (state.phase.kind !== "playing") throw new Error("expected play");
    const legal = pickActionAtLevel(state, seat, "easy");
    expect(legal).not.toBeNull();
    expect(adv.cards.length).toBeGreaterThan(0);
    expect(adv.solved).toBe(QUICK.worlds);
    for (let i = 1; i < adv.cards.length; i++) expect(adv.cards[i - 1].value).toBeGreaterThanOrEqual(adv.cards[i].value);
    const mine = new Set(state.hands[seat].map(key));
    for (const line of adv.cards) {
      expect(mine.has(key(line.card))).toBe(true);
      expect(line.make).toBeGreaterThanOrEqual(0);
      expect(line.make).toBeLessThanOrEqual(1);
    }
    expect(Math.max(...adv.cards.map((l) => l.best))).toBeGreaterThan(0.3);
    for (const r of adv.ranges) {
      const ps = Object.values(r.seats) as number[];
      expect(r.seats[seat]).toBeUndefined();
      for (const p of ps) {
        expect(p).toBeGreaterThanOrEqual(0);
        expect(p).toBeLessThanOrEqual(1);
      }
      if (r.card) expect(ps.reduce((a, b) => a + b, 0) + r.undealt).toBeCloseTo(1, 5);
    }
  });

  it("says nothing about cards when it is someone else's turn, but still gives the odds", () => {
    const { state, bids } = tableAt(3, 9);
    const other = SEATS.find((s) => s !== nextSeat(state))!;
    const adv = solvePlay(state, other, QUICK, makeRng(1), bids);
    expect(adv.cards).toEqual([]);
    expect(adv.ranges.length).toBeGreaterThan(0);
    expect(adv.done).toBe(true);
  });

  it("knows a player who showed out of trump has none, and never looks at hidden hands", () => {
    // Trump (hearts) was led and West threw a club: West has no hearts.
    const log: TrickRecord[] = [
      { cards: [PC("N", "H", "K"), PC("E", "H", 3), PC("S", "H", 4), PC("W", "C", 2)], winner: "N" },
    ];
    const mk = (east: Card[], west: Card[]) =>
      playing({
        trump: "H",
        pitcher: "N",
        leader: "N",
        handLog: log,
        trick: [PC("N", "D", "A"), PC("E", "D", 2)],
        hands: {
          S: [c("H", "Q"), c("D", 7), c("S", 9), c("S", 4), c("C", 5)],
          N: [c("H", "A"), c("H", 9), c("S", 2), c("C", 9)],
          E: east,
          W: west,
        },
      });
    const a = mk([c("H", "J"), c("S", 6), c("S", 7), c("C", 7)], [c("D", 3), c("D", 4), c("S", 8), c("C", 8), c("C", 10)]);
    const b = mk([c("H", 2), c("D", 9), c("C", 3), c("C", 4)], [c("S", "A"), c("S", "K"), c("S", "Q"), c("D", "K"), c("D", "Q")]);
    const advA = solvePlay(a, "S", QUICK, makeRng(7));
    const advB = solvePlay(b, "S", QUICK, makeRng(7));
    expect(advB).toEqual(advA);
    for (const r of advA.ranges) expect(r.seats.W).toBe(0);
    expect(advA.ranges.find((r) => r.label === "J♥")).toBeDefined();
  });

  it("takes a trick that is there to be taken", () => {
    // Last to play with the trump Ace: the King, the ten and the 2 (Low) are on the table.
    const s = playing({
      trump: "H",
      pitcher: "W",
      bid: 2,
      leader: "W",
      trick: [PC("W", "H", "K"), PC("N", "H", 2), PC("E", "H", 10)],
      hands: {
        S: [c("H", "A"), c("H", 5), c("S", 3), c("S", 4), c("D", 6), c("C", 7)],
        W: [c("H", "Q"), c("S", 9), c("D", 4), c("D", 9), c("C", 9)],
        N: [c("D", 5), c("D", 7), c("S", 6), c("C", 4), c("C", 5)],
        E: [c("S", "K"), c("D", 10), c("D", 2), c("C", 2), c("C", 3)],
      },
    });
    const adv = solvePlay(s, "S", QUICK, makeRng(2));
    expect(adv.cards.map((l) => key(l.card)).sort()).toEqual(["5H", "AH"]);
    expect(key(adv.cards[0].card)).toBe("AH");
    expect(adv.cards[0].value).toBeGreaterThan(adv.cards[1].value + 1);
  });
});

describe("solver: bidding", () => {
  function biddingHand(hand: Card[], seed = 4): GameState {
    // South bids first: East deals.
    const s = reducer(seated(seed), { type: "START_HAND" });
    return { ...s, dealerSeat: "E", hands: { ...s.hands, S: hand }, phase: { kind: "bidding", turn: "S", bids: {} } };
  }
  const val = (adv: ReturnType<typeof solveBid>, bid: string) => adv.options.find((o) => String(o.bid) === bid)!.value;

  it("wants to bid a strong hand and to pass a hopeless one", () => {
    const strong = solveBid(biddingHand([c("H", "A"), c("H", "K"), c("H", "J"), c("H", 2), c("S", "A"), c("D", 10)]), "S", QUICK, makeRng(3));
    expect(strong.options.map((o) => String(o.bid))).toEqual(["pass", "2", "3", "4", "5"]);
    expect(val(strong, "3")).toBeGreaterThan(val(strong, "pass"));
    expect(strong.options.find((o) => o.bid === 3)!.suit).toBe("H");
    expect(strong.options.find((o) => o.bid === 3)!.make).toBeGreaterThan(0.6);

    const weak = solveBid(biddingHand([c("H", 7), c("H", 5), c("S", 6), c("S", 4), c("D", 8), c("C", 6)]), "S", QUICK, makeRng(3));
    expect(val(weak, "pass")).toBeGreaterThan(val(weak, "3"));
    expect(val(weak, "pass")).toBeGreaterThan(val(weak, "4"));
  });

  it("offers only bids above the standing one (the dealer: from the standing one), and no pass to a stuck dealer", () => {
    const s = biddingHand([c("H", "A"), c("H", "K"), c("H", "J"), c("H", 2), c("S", "A"), c("D", 10)]);
    const over: GameState = { ...s, dealerSeat: "W", phase: { kind: "bidding", turn: "S", bids: { N: 3, E: "pass" } } };
    expect(solveBid(over, "S", QUICK, makeRng(1)).options.map((o) => String(o.bid))).toEqual(["pass", "4", "5"]);
    // The dealer may take the 3 at 3. An opponent holds it and this hand makes 3: taking beats passing.
    const take: GameState = { ...s, dealerSeat: "S", phase: { kind: "bidding", turn: "S", bids: { W: 3, N: "pass", E: "pass" } } };
    const taken = solveBid(take, "S", QUICK, makeRng(1));
    expect(taken.options.map((o) => String(o.bid))).toEqual(["pass", "3", "4", "5"]);
    expect(val(taken, "3")).toBeGreaterThan(val(taken, "pass"));
    expect(val(taken, "3")).toBeGreaterThanOrEqual(val(taken, "4"));
    expect(taken.options.find((o) => o.bid === 3)!.buys).toBe(1); // nobody bids after the dealer
    const stuck: GameState = { ...s, dealerSeat: "S", phase: { kind: "bidding", turn: "S", bids: { W: "pass", N: "pass", E: "pass" } } };
    expect(solveBid(stuck, "S", QUICK, makeRng(1)).options.map((o) => String(o.bid))).toEqual(["2", "3", "4", "5"]);
  });

  it("speaks only on the seat's own turn to bid, and reports progress on the way", () => {
    const s = biddingHand([c("H", "A"), c("H", "K"), c("H", "J"), c("H", 2), c("S", "A"), c("D", 10)]);
    expect(solve(s, "N", QUICK, makeRng(1))).toBeNull();
    let reports = 0;
    const adv = solve(s, "S", { ...QUICK, bidWorlds: 500 }, makeRng(1), undefined, (a) => {
      reports++;
      expect(a.done).toBe(false);
    });
    expect(adv?.kind).toBe("bid");
    expect(adv?.done).toBe(true);
    expect(reports).toBeGreaterThan(0);
  });
});

describe("solver: which position the advice is for", () => {
  it("changes with every bid and card, but not when a finished trick is cleared", () => {
    let { state } = tableAt(2, 7); // three cards into the first trick
    const seen = new Set<string>();
    seen.add(positionKey(state)!);
    const a = pickActionAtLevel(state, nextSeat(state), "medium")!.action;
    state = reducer(state, a); // fourth card
    const full = positionKey(state)!;
    expect(seen.has(full)).toBe(false);
    if (state.phase.kind !== "playing" || state.phase.trick.cards.length !== 4) throw new Error("expected a full trick");
    state = reducer(state, { type: "RESOLVE_TRICK" });
    expect(positionKey(state)).toBe(full);
    // The same deal replayed with a different card is a different position.
    const lead = tableAt(2, 4).state; // the auction is over, the pitcher is about to lead
    const seat = nextSeat(lead);
    if (lead.phase.kind !== "playing" || lead.phase.trick.cards.length !== 0) throw new Error("expected an opening lead");
    const a1 = reducer(lead, { type: "PLAY_CARD", seat, card: lead.hands[seat][0] });
    const a2 = reducer(lead, { type: "PLAY_CARD", seat, card: lead.hands[seat][1] });
    expect(positionKey(a1)).not.toBe(positionKey(a2));
  });
});
