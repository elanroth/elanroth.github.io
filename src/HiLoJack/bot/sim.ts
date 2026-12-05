// A compact, allocation-light copy of the game rules, used by the Medium and
// Hard bots to look at a position and to play hands forward thousands of times.
// It must agree with engine/rules.ts, engine/scoring.ts and engine/reducer.ts;
// sim.test.ts checks that against the real reducer on random hands.
//
// Encoding
//   seat  0..3 = N, E, S, W (clockwise, so the next seat is +1)
//   team  seat & 1  → 0 = NS, 1 = EW
//   suit  0..3 = C, D, H, S
//   rank  0..12 = 2..A     (10 = 8, J = 9, Q = 10, K = 11, A = 12)
//   card  suit * 13 + rank
//   a hand is four 13-bit masks, one per suit

import type { Card, Rank, Seat, Suit } from "../engine/types";

export const ALL13 = 0x1fff;
export const R_TEN = 8;
export const R_JACK = 9;
export const R_ACE = 12;
// Game pips by rank index: 10 = 10, J = 1, Q = 2, K = 3, A = 4.
export const PIPS: readonly number[] = [0, 0, 0, 0, 0, 0, 0, 0, 10, 1, 2, 3, 4];

export const SEAT_IDS: readonly Seat[] = ["N", "E", "S", "W"];
export const SUIT_IDS: readonly Suit[] = ["C", "D", "H", "S"];
const RANK_IDS: readonly Rank[] = [2, 3, 4, 5, 6, 7, 8, 9, 10, "J", "Q", "K", "A"];

export function seatIndex(s: Seat): number {
  return SEAT_IDS.indexOf(s);
}
export function suitIndex(s: Suit): number {
  return SUIT_IDS.indexOf(s);
}
export function rankIndex(r: Rank): number {
  return RANK_IDS.indexOf(r);
}
export function cardId(c: Card): number {
  return suitIndex(c.suit) * 13 + rankIndex(c.rank);
}
export function idToCard(id: number): Card {
  return { suit: SUIT_IDS[(id / 13) | 0], rank: RANK_IDS[id % 13] };
}

export function popcount(m: number): number {
  let c = 0;
  while (m) {
    m &= m - 1;
    c++;
  }
  return c;
}
// Index of the highest / lowest set bit. Callers guarantee m !== 0.
export function hiBit(m: number): number {
  return 31 - Math.clz32(m);
}
export function loBit(m: number): number {
  return 31 - Math.clz32(m & -m);
}

export type Sim = {
  hands: Int32Array; // [seat * 4 + suit] → 13-bit mask. Unknown hands are 0.
  played: Int32Array; // [suit] → every card played so far this hand
  voids: Int32Array; // [seat] → bitmask of suits the table KNOWS that seat is out of
  left: Int32Array; // [seat] → cards still in hand (public: 6 minus cards played)
  trump: number; // -1 until the pitcher's first card
  pitcher: number;
  bid: number; // 2..5
  leader: number;
  n: number; // cards in the current trick (0..3; a 4th card resolves the trick)
  tSeat: Int32Array; // current trick, in play order
  tCard: Int32Array;
  best: number; // index into the current trick of the card winning so far
  pips: Int32Array; // [team]
  tricks: Int32Array; // [team]
  done: number; // tricks completed
  hiRank: number; // highest trump seen in a COMPLETED trick (-1 none) and who took it
  hiTeam: number;
  loRank: number; // lowest trump seen in a completed trick (13 none)
  loTeam: number;
  jackTeam: number; // -1 until the jack of trump is captured
  score: Int32Array; // [team] game score before this hand
  target: number;
};

export function newSim(pitcher: number, bid: number, score: [number, number], target: number): Sim {
  return {
    hands: new Int32Array(16),
    played: new Int32Array(4),
    voids: new Int32Array(4),
    left: new Int32Array([6, 6, 6, 6]),
    trump: -1,
    pitcher,
    bid,
    leader: pitcher,
    n: 0,
    tSeat: new Int32Array(4),
    tCard: new Int32Array(4),
    best: 0,
    pips: new Int32Array(2),
    tricks: new Int32Array(2),
    done: 0,
    hiRank: -1,
    hiTeam: -1,
    loRank: 13,
    loTeam: -1,
    jackTeam: -1,
    score: new Int32Array(score),
    target,
  };
}

export function cloneSim(s: Sim): Sim {
  return {
    hands: s.hands.slice(),
    played: s.played.slice(),
    voids: s.voids.slice(),
    left: s.left.slice(),
    trump: s.trump,
    pitcher: s.pitcher,
    bid: s.bid,
    leader: s.leader,
    n: s.n,
    tSeat: s.tSeat.slice(),
    tCard: s.tCard.slice(),
    best: s.best,
    pips: s.pips.slice(),
    tricks: s.tricks.slice(),
    done: s.done,
    hiRank: s.hiRank,
    hiTeam: s.hiTeam,
    loRank: s.loRank,
    loTeam: s.loTeam,
    jackTeam: s.jackTeam,
    score: s.score, // never mutated during a hand
    target: s.target,
  };
}

export function turnOf(s: Sim): number {
  return (s.leader + s.n) & 3;
}

export function handOver(s: Sim): boolean {
  return s.done === 6;
}

// How strong `card` is in a trick led in `lead` with `trump`: any trump beats
// any plain card; an off-suit plain card can never win.
function strength(card: number, lead: number, trump: number): number {
  const suit = (card / 13) | 0;
  const rank = card % 13;
  if (suit === trump) return 100 + rank;
  if (suit === lead) return rank;
  return -1;
}

// Would `card` beat the card currently winning the trick? (n must be > 0)
export function beatsBest(s: Sim, card: number): boolean {
  const lead = (s.tCard[0] / 13) | 0;
  return strength(card, lead, s.trump) > strength(s.tCard[s.best], lead, s.trump);
}

// Legal cards for `seat`, written into out[0..3] as per-suit masks.
// Mirrors engine/rules.ts legalPlays (Elan's house rule: with the led suit in
// hand you may follow OR trump; without it you may play anything).
export function legalMasks(s: Sim, seat: number, out: Int32Array): void {
  const b = seat * 4;
  const h = s.hands;
  if (s.n === 0 || s.trump < 0) {
    out[0] = h[b];
    out[1] = h[b + 1];
    out[2] = h[b + 2];
    out[3] = h[b + 3];
    return;
  }
  const lead = (s.tCard[0] / 13) | 0;
  const t = s.trump;
  out[0] = out[1] = out[2] = out[3] = 0;
  if (lead === t) {
    if (h[b + t]) {
      out[t] = h[b + t];
      return;
    }
  } else if (h[b + lead]) {
    out[lead] = h[b + lead];
    out[t] = h[b + t];
    return;
  }
  out[0] = h[b];
  out[1] = h[b + 1];
  out[2] = h[b + 2];
  out[3] = h[b + 3];
}

// Play a card. Works for hidden hands too: clearing a bit that is not set is
// harmless, so the same function replays the public history of a real game.
export function play(s: Sim, seat: number, card: number): void {
  const suit = (card / 13) | 0;
  const rank = card % 13;
  const bit = 1 << rank;
  s.hands[seat * 4 + suit] &= ~bit;
  s.played[suit] |= bit;
  s.left[seat]--;

  if (s.trump < 0) s.trump = suit; // the pitcher's first card names trump

  if (s.n === 0) {
    s.best = 0;
  } else {
    const lead = (s.tCard[0] / 13) | 0;
    const t = s.trump;
    // What everyone at the table can now deduce about this seat.
    if (lead === t) {
      if (suit !== t) s.voids[seat] |= 1 << t;
    } else if (suit !== lead && suit !== t) {
      s.voids[seat] |= 1 << lead;
    }
    if (strength(card, lead, t) > strength(s.tCard[s.best], lead, t)) s.best = s.n;
  }
  s.tSeat[s.n] = seat;
  s.tCard[s.n] = card;
  s.n++;

  if (s.n === 4) {
    const winner = s.tSeat[s.best];
    const team = winner & 1;
    const t = s.trump;
    for (let i = 0; i < 4; i++) {
      const c = s.tCard[i];
      const r = c % 13;
      s.pips[team] += PIPS[r];
      if (((c / 13) | 0) === t) {
        if (r > s.hiRank) {
          s.hiRank = r;
          s.hiTeam = team;
        }
        if (r < s.loRank) {
          s.loRank = r;
          s.loTeam = team;
        }
        if (r === R_JACK) s.jackTeam = team;
      }
    }
    s.tricks[team]++;
    s.done++;
    s.leader = winner;
    s.n = 0;
    s.best = 0;
  }
}

export type HandResult = {
  points: [number, number]; // High + Low + Jack + Game taken by each team
  deltas: [number, number]; // change to each team's game score
  made: boolean;
  winner: number; // team that wins the GAME on this hand, or -1
};

// Final accounting for a finished hand. Mirrors scoring.ts computeDeltas and
// the "bidder goes out" win check in the reducer's SCORE_HAND.
export function result(s: Sim): HandResult {
  const pts: [number, number] = [0, 0];
  if (s.hiTeam >= 0) pts[s.hiTeam]++;
  if (s.loTeam >= 0) pts[s.loTeam]++;
  if (s.jackTeam >= 0) pts[s.jackTeam]++;
  let avail = (s.hiTeam >= 0 ? 1 : 0) + (s.loTeam >= 0 ? 1 : 0) + (s.jackTeam >= 0 ? 1 : 0);
  if (s.pips[0] !== s.pips[1]) {
    pts[s.pips[0] > s.pips[1] ? 0 : 1]++;
    avail++;
  }
  const p = s.pitcher & 1;
  const o = p ^ 1;
  const deltas: [number, number] = [0, 0];
  let made: boolean;
  if (s.bid === 5) {
    made = s.tricks[p] === 6 && pts[p] === avail;
    deltas[p] = made ? 5 : -4;
    deltas[o] = made ? 0 : pts[o];
  } else {
    made = pts[p] >= s.bid;
    deltas[p] = made ? pts[p] : -s.bid;
    deltas[o] = pts[o];
  }
  const winner = made && s.score[p] + deltas[p] >= s.target ? p : -1;
  return { points: pts, deltas, made, winner };
}

// mulberry32, same generator the engine uses for shuffling.
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffleInPlace(a: number[] | Int32Array, rand: () => number): void {
  for (let i = a.length - 1; i > 0; i--) {
    const j = (rand() * (i + 1)) | 0;
    const t = a[i];
    a[i] = a[j];
    a[j] = t;
  }
}

const GLYPH = ["♣", "♦", "♥", "♠"];
const RANK_TXT = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];
export function cardText(id: number): string {
  return `${RANK_TXT[id % 13]}${GLYPH[(id / 13) | 0]}`;
}
export function suitGlyph(suit: number): string {
  return GLYPH[suit];
}
