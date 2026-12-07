// What one seat can legitimately know, turned into a Sim — and "possible
// worlds": random ways the cards that seat cannot see might be dealt.
//
// Nothing here reads another player's hand. observe() copies only the acting
// seat's cards plus the public record of bids and plays; noPeek.test.ts checks
// that a bot's choice doesn't change when the hidden cards are swapped.

import type { GameState, Seat } from "../engine/types";
import { SEATS, teamOf } from "../engine/types";
import {
  ALL13, type Sim, cardId, cloneSim, loBit, newSim, play, popcount, seatIndex, shuffleInPlace, suitIndex,
} from "./sim";

function scoreOf(state: GameState): [number, number] {
  return [state.score.NS, state.score.EW];
}

// Playing phase: the table as `seat` sees it. Other hands are left empty.
export function observe(state: GameState, seat: Seat): Sim {
  if (state.phase.kind !== "playing") throw new Error(`observe() in phase ${state.phase.kind}`);
  const ph = state.phase;
  const me = seatIndex(seat);
  const s = newSim(seatIndex(ph.pitcher), ph.bid, scoreOf(state), state.targetScore);
  if (ph.trump !== null) s.trump = suitIndex(ph.trump);
  // Start from my original six (what I hold now plus what I have played) and
  // replay the public history; play() takes each card back out.
  for (const c of state.hands[seat]) {
    const id = cardId(c);
    s.hands[me * 4 + ((id / 13) | 0)] |= 1 << id % 13;
  }
  const history = ph.handLog.flatMap((t) => t.cards).concat(ph.trick.cards);
  for (const p of history) {
    if (p.seat === seat) {
      const id = cardId(p.card);
      s.hands[me * 4 + ((id / 13) | 0)] |= 1 << id % 13;
    }
  }
  for (const p of history) play(s, seatIndex(p.seat), cardId(p.card));
  return s;
}

export type BidView = {
  me: number;
  dealer: number;
  hand: Int32Array; // my four suit masks
  bids: number[]; // per seat: -1 not yet, 0 pass, 2..5
  high: number; // best bid so far, 1 if none
  highSeat: number; // who holds it, -1 if none
  forced: boolean; // dealer after three passes
  last: boolean; // nobody bids after me
  score: [number, number];
  target: number;
};

export function observeBidding(state: GameState, seat: Seat): BidView {
  if (state.phase.kind !== "bidding") throw new Error(`observeBidding() in phase ${state.phase.kind}`);
  const me = seatIndex(seat);
  const dealer = seatIndex(state.dealerSeat);
  const hand = new Int32Array(4);
  for (const c of state.hands[seat]) {
    const id = cardId(c);
    hand[(id / 13) | 0] |= 1 << id % 13;
  }
  const bids = [-1, -1, -1, -1];
  let high = 1;
  let highSeat = -1;
  let count = 0;
  for (const st of SEATS) {
    const b = state.phase.bids[st];
    if (b === undefined) continue;
    count++;
    const v = b === "pass" ? 0 : b;
    bids[seatIndex(st)] = v;
    if (v > high) {
      high = v;
      highSeat = seatIndex(st);
    }
  }
  return {
    me,
    dealer,
    hand,
    bids,
    high,
    highSeat,
    forced: me === dealer && count === 3 && high === 1,
    last: me === dealer,
    score: scoreOf(state),
    target: state.targetScore,
  };
}

export function teamIndex(seat: Seat): number {
  return teamOf(seat) === "NS" ? 0 : 1;
}

// Every card `me` cannot see: not in my hand and not yet played. These are in
// the other three hands or among the 28 cards that were never dealt.
export function unseenCards(s: Sim, me: number): number[] {
  const out: number[] = [];
  for (let suit = 0; suit < 4; suit++) {
    let m = ALL13 & ~s.played[suit] & ~s.hands[me * 4 + suit];
    while (m) {
      const r = loBit(m);
      m &= m - 1;
      out.push(suit * 13 + r);
    }
  }
  return out;
}

// One possible world: a copy of `base` with the other three hands filled in
// from the unseen cards, honouring every suit a seat has shown out of.
// The pitcher chose trump, so their hidden cards lean towards it.
export function sampleWorld(base: Sim, me: number, rand: () => number, pool?: number[]): Sim {
  const w = cloneSim(base);
  const cards = pool ? pool.slice() : unseenCards(base, me);
  shuffleInPlace(cards, rand);
  const used = new Uint8Array(cards.length);
  // Most-constrained seats pick first.
  const order = [0, 1, 2, 3].filter((j) => j !== me && w.left[j] > 0);
  order.sort((a, b) => popcount(w.voids[b]) - popcount(w.voids[a]));
  for (const j of order) {
    let need = w.left[j];
    const leanTrump = j === w.pitcher && w.trump >= 0;
    for (let pass = 0; pass < 3 && need > 0; pass++) {
      for (let i = 0; i < cards.length && need > 0; i++) {
        if (used[i]) continue;
        const suit = (cards[i] / 13) | 0;
        if (pass < 2 && (w.voids[j] >> suit) & 1) continue; // pass 2: give up on the constraint
        if (pass === 0 && leanTrump && suit !== w.trump && rand() < 0.4) continue;
        used[i] = 1;
        w.hands[j * 4 + suit] |= 1 << cards[i] % 13;
        need--;
      }
    }
  }
  return w;
}
