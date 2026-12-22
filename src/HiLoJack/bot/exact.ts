// Exact play of one fully known deal ("double dummy"): every hand face up,
// both sides choose their best card at every turn, to the end of the hand.
//
// The solver (solver.ts) imagines many deals of the hidden cards and asks this
// file, for each one, what every legal card is really worth. Nothing here
// guesses: for a given deal the answer is the true value under best play.
//
// The value of a finished hand, for one side:
//     (its score change) - (the other side's score change)  [+ or - 6 if the
//     hand wins the game]
// which is what the Hard bot also plays for. It is a whole number, and that
// matters: with so few possible values the search can stop looking at a line
// as soon as it cannot change the answer (alpha-beta), which is what makes a
// full six-trick search fast enough.
//
// Speed-ups, all exact:
//  - cards that are interchangeable are tried once (two small cards of a suit
//    with nothing between them in any hand or on the table);
//  - likely-good cards are tried first, so poor lines are cut early;
//  - a position reached again at the start of a trick (same cards in the same
//    hands, same tally so far) is looked up, not searched again (transposition
//    table); 3 to 6 times faster from the first two tricks;
//  - High never needs working out: the highest trump in play always wins its
//    own trick, so it belongs to its holder's side from the start.

import { PIPS, R_JACK, type Sim } from "./sim";

export const WIN_BONUS = 6;

const H = new Int32Array(16); // the four hands, [seat * 4 + suit] -> 13-bit mask
const BUF = new Int32Array(25 * 8); // moves, one row of 8 per card still to be played
const KEY = new Int32Array(8); // ordering scores for the row being built

let T = 0; // trump suit
let P = 0; // pitching team
let BID = 2;
let ROOT = 0; // the team whose value we report
let SCORE_P = 0; // pitching team's game score before the hand
let TARGET = 21;
let HI_TEAM = -1;
let LO_CARD = -1; // the trump that will be Low, while it is still uncaptured
let JACK_CARD = -1; // the jack of trump, while it is still uncaptured

// What changes as tricks are taken.
let leader = 0;
let pipDiff = 0; // team 0's pips minus team 1's
let loTeam = -1;
let jackTeam = -1;
let tricksP = 0;
let done = 0;

export let nodes = 0; // cards tried in the last call (for timing and tests)
export function exactNodes(): number {
  return nodes;
}

function lowest(m: number): number {
  return 31 - Math.clz32(m & -m);
}

function setup(s: Sim, trump: number, team: number): void {
  ttGen++; // forget the table: values depend on everything set here
  for (let i = 0; i < 16; i++) H[i] = s.hands[i];
  T = trump;
  P = s.pitcher & 1;
  BID = s.bid;
  ROOT = team;
  SCORE_P = s.score[P];
  TARGET = s.target;
  leader = s.leader;
  pipDiff = s.pips[0] - s.pips[1];
  tricksP = s.tricks[P];
  done = s.done;

  // Trumps still to be captured: in the hands and on the table.
  let live = H[T] | H[4 + T] | H[8 + T] | H[12 + T];
  let onTable = 0;
  for (let i = 0; i < s.n; i++) {
    if (((s.tCard[i] / 13) | 0) === T) onTable |= 1 << s.tCard[i] % 13;
  }
  live |= onTable;

  // High: the top trump of the whole hand always wins the trick it is in.
  const topLive = live ? 31 - Math.clz32(live) : -1;
  if (topLive > s.hiRank) {
    HI_TEAM = -1;
    const bit = 1 << topLive;
    for (let j = 0; j < 4; j++) if (H[j * 4 + T] & bit) HI_TEAM = j & 1;
    if (HI_TEAM < 0) {
      for (let i = 0; i < s.n; i++) if (s.tCard[i] === T * 13 + topLive) HI_TEAM = s.tSeat[i] & 1;
    }
  } else {
    HI_TEAM = s.hiTeam;
  }

  // Low: the bottom trump of the whole hand, to whoever takes its trick.
  const botLive = live ? lowest(live) : 13;
  if (botLive < s.loRank) {
    LO_CARD = T * 13 + botLive;
    loTeam = -1;
  } else {
    LO_CARD = -1;
    loTeam = s.loTeam;
  }

  jackTeam = s.jackTeam;
  JACK_CARD = jackTeam < 0 && (live >> R_JACK) & 1 ? T * 13 + R_JACK : -1;
}

function terminal(): number {
  let p0 = 0;
  let p1 = 0;
  let avail = 0;
  if (HI_TEAM >= 0) {
    avail++;
    if (HI_TEAM === 0) p0++;
    else p1++;
  }
  if (loTeam >= 0) {
    avail++;
    if (loTeam === 0) p0++;
    else p1++;
  }
  if (jackTeam >= 0) {
    avail++;
    if (jackTeam === 0) p0++;
    else p1++;
  }
  if (pipDiff !== 0) {
    avail++;
    if (pipDiff > 0) p0++;
    else p1++;
  }
  const mine = P === 0 ? p0 : p1;
  const theirs = P === 0 ? p1 : p0;
  let made: boolean;
  let dp: number;
  let dOpp: number;
  if (BID === 5) {
    made = tricksP === 6 && mine === avail;
    dp = made ? 5 : -4;
    dOpp = made ? 0 : theirs;
  } else {
    made = mine >= BID;
    dp = made ? mine : -BID;
    dOpp = theirs;
  }
  let v = dp - dOpp;
  if (made && SCORE_P + dp >= TARGET) v += WIN_BONUS;
  return ROOT === P ? v : 0 - v; // (0 - v, not -v: no negative zero)
}

function power(card: number, lead: number): number {
  const suit = (card / 13) | 0;
  return suit === T ? 100 + (card % 13) : suit === lead ? card % 13 : -1;
}

// Legal cards for the seat about to play, best guesses first, written into
// BUF[off..]; returns how many. Interchangeable cards appear once.
function gen(seat: number, n: number, c0: number, c1: number, c2: number, best: number, off: number): number {
  const b = seat * 4;
  let m0 = H[b];
  let m1 = H[b + 1];
  let m2 = H[b + 2];
  let m3 = H[b + 3];
  let lead = -1;
  let top = 0; // strength of the card winning so far
  let partnerWinning = false;
  if (n > 0) {
    lead = (c0 / 13) | 0;
    const mine = H[b + lead];
    if (lead === T) {
      if (mine) {
        m0 = m1 = m2 = m3 = 0;
        if (T === 0) m0 = mine;
        else if (T === 1) m1 = mine;
        else if (T === 2) m2 = mine;
        else m3 = mine;
      }
    } else if (mine) {
      const t = H[b + T];
      m0 = lead === 0 ? mine : T === 0 ? t : 0;
      m1 = lead === 1 ? mine : T === 1 ? t : 0;
      m2 = lead === 2 ? mine : T === 2 ? t : 0;
      m3 = lead === 3 ? mine : T === 3 ? t : 0;
    }
    top = power(best === 0 ? c0 : best === 1 ? c1 : c2, lead);
    partnerWinning = ((leader + best) & 1) === (seat & 1);
  }

  let k = 0;
  for (let x = 0; x < 4; x++) {
    let m = x === 0 ? m0 : x === 1 ? m1 : x === 2 ? m2 : m3;
    if (!m) continue;
    // Cards of this suit anyone else holds or has put on the table: two of my
    // small cards with none of these between them play exactly alike.
    let others = (H[x] | H[4 + x] | H[8 + x] | H[12 + x]) & ~H[b + x];
    if (n > 0 && ((c0 / 13) | 0) === x) others |= 1 << c0 % 13;
    if (n > 1 && ((c1 / 13) | 0) === x) others |= 1 << c1 % 13;
    if (n > 2 && ((c2 / 13) | 0) === x) others |= 1 << c2 % 13;
    let prev = -1; // last small card kept
    while (m) {
      const r = lowest(m);
      m &= m - 1;
      const card = x * 13 + r;
      const small = PIPS[r] === 0 && card !== LO_CARD;
      if (small && prev >= 0 && (others & ((1 << r) - 1) & ~((2 << prev) - 1)) === 0) continue;
      if (small) prev = r;
      else prev = -1;

      let key: number;
      const prize = card === JACK_CARD || card === LO_CARD ? 12 : 0;
      if (n === 0) {
        key = (x === T ? 20 : 0) + r - prize;
      } else if (partnerWinning) {
        // Leave partner's winner alone and give it something worth having.
        key = PIPS[r] + prize - (power(card, lead) > top ? 6 : 0);
      } else if (power(card, lead) > top) {
        key = 40 - r + (n === 3 ? PIPS[r] + prize : 0); // cheapest winner; last to play banks a prize
      } else {
        key = -2 * PIPS[r] - prize - r * 0.1;
      }
      // insertion sort, highest key first
      let i = k++;
      while (i > 0 && KEY[i - 1] < key) {
        KEY[i] = KEY[i - 1];
        BUF[off + i] = BUF[off + i - 1];
        i--;
      }
      KEY[i] = key;
      BUF[off + i] = card;
    }
  }
  return k;
}

// Play `card` as the n-th card (0-based) of the current trick and return the
// value of what follows. Leaves everything as it found it.
function after(n: number, c0: number, c1: number, c2: number, best: number, card: number, alpha: number, beta: number): number {
  nodes++;
  const seat = (leader + n) & 3;
  const slot = seat * 4 + ((card / 13) | 0);
  const bit = 1 << card % 13;
  H[slot] &= ~bit;
  let v: number;
  if (n === 0) {
    v = search(1, card, 0, 0, 0, alpha, beta);
  } else {
    const lead = (c0 / 13) | 0;
    const nb = power(card, lead) > power(best === 0 ? c0 : best === 1 ? c1 : c2, lead) ? n : best;
    if (n === 1) v = search(2, c0, card, 0, nb, alpha, beta);
    else if (n === 2) v = search(3, c0, c1, card, nb, alpha, beta);
    else {
      const winner = (leader + nb) & 3;
      const team = winner & 1;
      const oLeader = leader;
      const oPip = pipDiff;
      const oLo = loTeam;
      const oJack = jackTeam;
      const oTricks = tricksP;
      const pips = PIPS[c0 % 13] + PIPS[c1 % 13] + PIPS[c2 % 13] + PIPS[card % 13];
      pipDiff += team === 0 ? pips : -pips;
      if (LO_CARD >= 0 && loTeam < 0 && (c0 === LO_CARD || c1 === LO_CARD || c2 === LO_CARD || card === LO_CARD)) loTeam = team;
      if (JACK_CARD >= 0 && jackTeam < 0 && (c0 === JACK_CARD || c1 === JACK_CARD || c2 === JACK_CARD || card === JACK_CARD)) jackTeam = team;
      if (team === P) tricksP++;
      leader = winner;
      done++;
      v = done === 6 ? terminal() : search(0, 0, 0, 0, 0, alpha, beta);
      done--;
      leader = oLeader;
      pipDiff = oPip;
      loTeam = oLo;
      jackTeam = oJack;
      tricksP = oTricks;
    }
  }
  H[slot] |= bit;
  return v;
}

// Transposition table, used at the start of each trick. The same cards left
// in the same hands, with the same leader and the same tally so far (pips,
// who has Low, the Jack, tricks), is the same position however the earlier
// tricks went, and a whole trick can be played in many orders. Entries hold a
// bound (alpha-beta may stop early) and are valid for one setup() only.
const TT_BITS = 16;
const TT_SIZE = 1 << TT_BITS;
const TT_K1 = new Int32Array(TT_SIZE);
const TT_K2 = new Int32Array(TT_SIZE);
const TT_GEN = new Int32Array(TT_SIZE);
const TT_VAL = new Int8Array(TT_SIZE);
const TT_FLAG = new Int8Array(TT_SIZE); // 0 exact, 1 lower bound, 2 upper bound
let ttGen = 0;
export let useTable = true; // for tests and timing: false searches without the table
export function setUseTable(on: boolean): void {
  useTable = on;
}
let k1 = 0;
let k2 = 0;
function hashPosition(): void {
  let a = 0x811c9dc5 | 0;
  let b = 0x01000193 | 0;
  for (let i = 0; i < 16; i++) {
    const h = H[i];
    a = Math.imul(a ^ h, 0x01000193);
    b = Math.imul(b ^ (h + i * 0x2545), 0x5bd1e995);
    b ^= b >>> 15;
  }
  const tally = leader | ((pipDiff + 128) << 2) | ((loTeam + 1) << 11) | ((jackTeam + 1) << 13) | (tricksP << 15);
  a = Math.imul(a ^ tally, 0x01000193);
  b = Math.imul(b ^ tally, 0x5bd1e995);
  k1 = a ^ (a >>> 16);
  k2 = b ^ (b >>> 13);
}

function search(n: number, c0: number, c1: number, c2: number, best: number, alpha: number, beta: number): number {
  let slot = -1;
  let key1 = 0;
  let key2 = 0;
  const a0 = alpha;
  const b0 = beta;
  if (n === 0 && useTable) {
    hashPosition();
    key1 = k1;
    key2 = k2;
    slot = key1 & (TT_SIZE - 1);
    if (TT_GEN[slot] === ttGen && TT_K1[slot] === key1 && TT_K2[slot] === key2) {
      const v = TT_VAL[slot];
      const f = TT_FLAG[slot];
      if (f === 0) return v;
      if (f === 1 && v >= beta) return v;
      if (f === 2 && v <= alpha) return v;
      if (f === 1 && v > alpha) alpha = v;
      if (f === 2 && v < beta) beta = v;
    }
  }
  const seat = (leader + n) & 3;
  const off = (done * 4 + n) * 8;
  const k = gen(seat, n, c0, c1, c2, best, off);
  let v: number;
  if ((seat & 1) === ROOT) {
    v = -99;
    for (let i = 0; i < k; i++) {
      const x = after(n, c0, c1, c2, best, BUF[off + i], alpha, beta);
      if (x > v) v = x;
      if (v > alpha) alpha = v;
      if (alpha >= beta) break;
    }
  } else {
    v = 99;
    for (let i = 0; i < k; i++) {
      const x = after(n, c0, c1, c2, best, BUF[off + i], alpha, beta);
      if (x < v) v = x;
      if (v < beta) beta = v;
      if (alpha >= beta) break;
    }
  }
  if (slot >= 0) {
    TT_GEN[slot] = ttGen;
    TT_K1[slot] = key1;
    TT_K2[slot] = key2;
    TT_VAL[slot] = v;
    TT_FLAG[slot] = v <= a0 ? 2 : v >= b0 ? 1 : 0;
  }
  return v;
}

// The true value, for `team`, of each card in `moves` for the seat whose turn
// it is in `s`. Every hand in `s` must be filled in. `s` is not changed.
// On the opening lead (no trump yet) each card is valued with its own suit as
// trump, since that is what leading it does.
export function exactValues(s: Sim, team: number, moves: ArrayLike<number>, out: number[] | Int32Array): void {
  nodes = 0;
  if (s.done === 6) {
    for (let i = 0; i < moves.length; i++) out[i] = 0;
    return;
  }
  const n = s.n;
  const c0 = n > 0 ? s.tCard[0] : 0;
  const c1 = n > 1 ? s.tCard[1] : 0;
  const c2 = n > 2 ? s.tCard[2] : 0;
  let lastTrump = -2;
  for (let i = 0; i < moves.length; i++) {
    const trump = s.trump >= 0 ? s.trump : (moves[i] / 13) | 0;
    if (trump !== lastTrump) {
      setup(s, trump, team);
      lastTrump = trump;
    }
    out[i] = after(n, c0, c1, c2, s.best, moves[i], -99, 99);
  }
}

// The true value of the position itself, for `team`, with best play all round.
// Trump must be set (after the opening lead).
export function exactValue(s: Sim, team: number): number {
  nodes = 0;
  if (s.trump < 0) throw new Error("exactValue: no trump yet");
  setup(s, s.trump, team);
  if (s.done === 6) return terminal();
  const n = s.n;
  return search(n, n > 0 ? s.tCard[0] : 0, n > 1 ? s.tCard[1] : 0, n > 2 ? s.tCard[2] : 0, s.best, -99, 99);
}

// Read a value back as an outcome. `v` must be from the PITCHING side's point
// of view. Making the bid always nets 0 or more; being set always nets -2 or
// less; winning the game adds the bonus on top.
export function decode(v: number): { made: boolean; wins: boolean; net: number } {
  if (v > 5) return { made: true, wins: true, net: v - WIN_BONUS };
  return { made: v >= 0, wins: false, net: v };
}
