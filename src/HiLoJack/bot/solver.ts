// The solver: what each of your options is worth, and where the hidden cards
// probably are. It is a helper for the person playing, not a bot.
//
// How it works, in three steps:
//
// 1. IMAGINE. Deal the cards you cannot see at random, thousands of times,
//    never contradicting what is certain (a player who failed to follow a suit
//    has none of it).
//
// 2. WEIGH (Bayes' rule). Not every imagined deal is equally believable. For
//    each one, replay what the other three players actually did, their bids and
//    every card they played, and ask a model of them "holding THIS hand, would
//    you have done that?". A deal where the answer keeps being yes counts for a
//    lot; one where the player would have had to play oddly counts for little.
//    The model is the Medium bot's rules, trusted only part of the time
//    (`agree`): the rest is spread evenly over the other legal options, so no
//    deal is ever ruled out entirely by an unexpected play.
//    The weighted deals are each player's "range": the chance a seat holds a
//    given card is the share of the weight in which it does.
//
// 3. SOLVE. Keep a few hundred deals, picked in proportion to their weight.
//    For a CARD, work out in each one by exact search (exact.ts) what every
//    legal card is worth if all four players then play perfectly. A card's
//    value is the average.
//    For a BID, play each deal out instead, every seat by the Medium rules,
//    once for each bid you could make. Exact search is the wrong tool there:
//    with all cards face up the pitcher and partner never waste a trump, and
//    it rates a 4 bid on Q-J-6 of trump at 68% when such hands really make it
//    41% of the time (solverlab --mode bids measures this).
//
// What the card numbers are not: step 3 lets everyone see all the cards once
// the choice is made, so it cannot value a play whose point is to find
// something out or to mislead, and it expects stronger opposition than the
// bots give. This is the standard method for trick-taking games with hidden
// cards; there is no known way to compute truly optimal play for a game like
// this.

import type { Bid, BotLevel, Card, GameState, LegacyBotLevel, Seat, Suit } from "../engine/types";
import { DEFAULT_BOT_LEVEL, asBotLevel } from "../engine/types";
import { LEVELS } from "./skill";
import {
  R_TEN, SEAT_IDS, SUIT_IDS, type Sim, cardId, cloneSim, handOver, idToCard, legalMasks, loBit, newSim, play, popcount,
  result, seatIndex, shuffleInPlace, turnOf,
} from "./sim";
import { observe, observeBidding, unseenCards } from "./observe";
import { type BidCtx, dealerFor, makeChances, mediumBid, mediumCard } from "./medium";
import { WIN_BONUS, decode, exactValues } from "./exact";

export type SolverOpts = {
  candidates: number; // imagined deals, before weighing
  kept: number; // deals kept, picked in proportion to their weight
  // After a few tricks most random deals contradict what was played, and the
  // kept deals would be copies of the few that fit. When the weighted set is
  // worth fewer than `minEffective` equally-likely deals, the kept deals are
  // found by a random walk instead (Metropolis sampling): start from a deal
  // that fits, swap two hidden cards, keep the swap if the result is at least
  // as believable (or, if it is less, with a chance in proportion), and note
  // down where the walk stands every `moves` swaps. `chains` separate walks
  // are run, each after `burn` swaps of settling in.
  minEffective: number;
  chains: number;
  burn: number;
  moves: number;
  worlds: number; // deals solved exactly for a card
  bidWorlds: number; // deals played out for a bid
  // How often a player is taken to do what the model (Medium's rules) would do
  // with the same cards. 1 = always (only right for Medium bots, and brittle);
  // 0 switches the weighing off, so every allowed deal counts the same.
  agreePlay: number;
  agreeBid: number;
};

// How often a bot's actual choice is the Medium rule's choice, when there is
// a choice. Measured by scripts/hilojack-solverlab.ts --mode agree for the
// three pure ways of choosing: the simple rules play the Medium card 62% of
// the time and make the Medium bid 58%, the look-ahead 71% and 75%, and
// counting cards is the Medium rule itself (0.97 is used, so one surprise
// never rules a deal out). A level is a mix of those (skill.ts). The bid
// figures were measured again after each change to how the counting bot bids
// (the dealer taking the bid as it stands; bidding out of an opposing dealer's
// reach). They began at 68% and 84%.
export function agreeFor(level: BotLevel): { play: number; bid: number } {
  const k = LEVELS[level];
  const count = (1 - k.slip) * (1 - k.look);
  const look = (1 - k.slip) * k.look;
  return {
    play: Math.min(0.97, k.slip * 0.62 + count + look * 0.71),
    bid: Math.min(0.97, k.slip * 0.58 + count + look * 0.75),
  };
}

export function solverOpts(level: BotLevel | LegacyBotLevel): SolverOpts {
  const agree = agreeFor(asBotLevel(level) ?? DEFAULT_BOT_LEVEL);
  return {
    candidates: 3000,
    kept: 320,
    minEffective: 600,
    chains: 8,
    burn: 400,
    moves: 100,
    worlds: 160,
    bidWorlds: 800,
    agreePlay: agree.play,
    agreeBid: agree.bid,
  };
}

// Bids as the solver wants them: per seat (N, E, S, W) -1 unknown, 0 pass, 2..5.
export type KnownBids = number[];

export type CardLine = {
  card: Card;
  value: number; // average worth to my side (points won minus points lost, a game win counts 6 extra)
  make: number; // chance the pitching side makes its bid after this card
  best: number; // share of the deals in which no other card does better
};
export type RangeLine = {
  label: string; // "A♥", or "any ♥"
  card: Card | null;
  seats: Partial<Record<Seat, number>>; // chance each other seat holds it
  undealt: number; // chance it is among the 28 cards not dealt
};
export type PlayAdvice = {
  kind: "play";
  cards: CardLine[]; // empty when it is not my turn
  ranges: RangeLine[];
  deals: number; // imagined
  solved: number; // solved exactly
  effective: number; // how many equally-likely deals the weighted set was worth
  shuffled: boolean; // too few, so the kept deals came from random walks (SolverOpts.minEffective)
  done: boolean;
};
export type BidLine = {
  bid: Bid;
  value: number; // average worth to my side, as for a card
  suit: Suit | null; // trump to pitch if this bid buys it
  make: number | null; // chance of making it when it does
  buys: number; // chance this bid ends up as the pitch (nobody bids over it)
};
export type BidAdvice = { kind: "bid"; options: BidLine[]; deals: number; solved: number; effective: number; done: boolean };
export type Advice = PlayAdvice | BidAdvice;

const scratch = new Int32Array(4);

function countLegal(s: Sim, seat: number): number {
  legalMasks(s, seat, scratch);
  return popcount(scratch[0]) + popcount(scratch[1]) + popcount(scratch[2]) + popcount(scratch[3]);
}

function movesOf(s: Sim, seat: number): number[] {
  legalMasks(s, seat, scratch);
  const out: number[] = [];
  for (let x = 0; x < 4; x++) {
    let m = scratch[x];
    while (m) {
      const r = loBit(m);
      m &= m - 1;
      out.push(x * 13 + r);
    }
  }
  return out;
}

function choose(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  let c = 1;
  for (let i = 0; i < k; i++) c = (c * (n - i)) / (i + 1);
  return c;
}

// What one seat faced when it bid, and what it did.
type SeatBid = { high: number; forced: boolean; last: boolean; ctx: BidCtx; actual: number; options: number };

// The auction as far as it is known, seat by seat (null: me, or not known).
function auctionSeen(me: number, dealer: number, bids: KnownBids, score: ArrayLike<number>, target: number): (SeatBid | null)[] {
  const out: (SeatBid | null)[] = [null, null, null, null];
  let high = 1;
  let hSeat = -1;
  for (let k = 1; k <= 4; k++) {
    const j = (dealer + k) & 3;
    const actual = bids[j];
    if (actual < 0) break; // not known from here on
    if (j !== me) {
      const forced = j === dealer && high === 1;
      out[j] = {
        high,
        forced,
        last: j === dealer,
        ctx: {
          us: score[j & 1],
          them: score[(j & 1) ^ 1],
          target,
          holder: hSeat < 0 ? 0 : (hSeat & 1) === (j & 1) ? 1 : -1,
          dealer: dealerFor(j, dealer),
        },
        actual,
        // pass (unless stuck) and every number from the lowest it could bid:
        // the dealer may take the bid as it stands, the others must beat it
        options: (forced ? 0 : 1) + Math.max(0, 6 - (high < 2 ? 2 : j === dealer ? high : high + 1)),
      };
    }
    if (actual > high) {
      high = actual;
      hSeat = j;
    }
  }
  return out;
}

// How likely is it that this hand (its original six, at hands[base + suit])
// would have made the bid it made?
function bidFactor(info: SeatBid | null, hands: Int32Array, base: number, agree: number): number {
  if (!info || agree <= 0 || info.options < 2) return 1;
  const model = mediumBid(hands, base, info.high, info.forced, info.last, undefined, info.ctx);
  return model === info.actual ? agree : (1 - agree) / (info.options - 1);
}

// Pick `k` items by weight, evenly spread ("systematic resampling"): returns
// how many times each index was picked.
function resample(weights: Float64Array, k: number, rand: () => number): Map<number, number> {
  const out = new Map<number, number>();
  let total = 0;
  for (let i = 0; i < weights.length; i++) total += weights[i];
  if (!(total > 0)) return out;
  const step = total / k;
  let at = rand() * step;
  let acc = 0;
  for (let i = 0; i < weights.length; i++) {
    acc += weights[i];
    let c = 0;
    while (at < acc && c < k) {
      c++;
      at += step;
    }
    if (c) out.set(i, c);
  }
  return out;
}

function effectiveSize(w: Float64Array): number {
  let a = 0;
  let b = 0;
  for (let i = 0; i < w.length; i++) {
    a += w[i];
    b += w[i] * w[i];
  }
  return b > 0 ? (a * a) / b : 0;
}

// ---------------------------------------------------------------------------
// Card play
// ---------------------------------------------------------------------------

type PlayCtx = {
  obs: Sim;
  me: number;
  history: { seat: number; card: number }[];
  lastPlay: number[]; // [seat] index in history of that seat's latest card, -1 if none
  gone: Int32Array; // [seat * 4 + suit] cards each seat has already played
  auction: (SeatBid | null)[];
  scratch: Sim;
  orig: Int32Array;
};

function playCtx(state: GameState, seat: Seat, bids?: KnownBids): PlayCtx {
  if (state.phase.kind !== "playing") throw new Error("solver: not playing");
  const ph = state.phase;
  const obs = observe(state, seat);
  const me = seatIndex(seat);
  const dealer = seatIndex(state.dealerSeat);
  const history = ph.handLog
    .flatMap((t) => t.cards)
    .concat(ph.trick.cards)
    .map((p) => ({ seat: seatIndex(p.seat), card: cardId(p.card) }));
  const gone = new Int32Array(16);
  const lastPlay = [-1, -1, -1, -1];
  history.forEach((p, i) => {
    gone[p.seat * 4 + ((p.card / 13) | 0)] |= 1 << p.card % 13;
    lastPlay[p.seat] = i;
  });
  // Whatever the caller knows of the auction, plus what its result gives
  // away: the pitcher made the winning bid, everyone who spoke after the
  // pitcher passed, and if the bid was 2 so did everyone before.
  const known = bids ? bids.slice() : [-1, -1, -1, -1];
  known[obs.pitcher] = obs.bid;
  let after = false;
  for (let k = 1; k <= 4; k++) {
    const j = (dealer + k) & 3;
    if (j === obs.pitcher) after = true;
    // (a dealer pitching at 2 may have taken it from an earlier bid of 2)
    else if (known[j] < 0 && (after || (obs.bid === 2 && obs.pitcher !== dealer))) known[j] = 0;
  }
  return {
    obs,
    me,
    history,
    lastPlay,
    gone,
    auction: auctionSeen(me, dealer, known, obs.score, obs.target),
    scratch: newSim(obs.pitcher, obs.bid, [obs.score[0], obs.score[1]], obs.target),
    orig: new Int32Array(16),
  };
}

// Fill `out` (16 masks) with one imagined deal of the cards still hidden and
// return the correction that makes every allowed deal equally likely.
function dealHidden(c: PlayCtx, pool: number[], order: number[], used: Uint8Array, out: Int32Array, rand: () => number): number {
  const { obs, me } = c;
  out.fill(0);
  for (let x = 0; x < 4; x++) out[me * 4 + x] = obs.hands[me * 4 + x];
  shuffleInPlace(pool, rand);
  used.fill(0);
  let corr = 1;
  for (const j of order) {
    const need = obs.left[j];
    let allowed = 0;
    for (let i = 0; i < pool.length; i++) if (!used[i] && !((obs.voids[j] >> ((pool[i] / 13) | 0)) & 1)) allowed++;
    if (allowed < need) return 0;
    corr *= choose(allowed, need);
    let got = 0;
    for (let i = 0; i < pool.length && got < need; i++) {
      if (used[i]) continue;
      const suit = (pool[i] / 13) | 0;
      if ((obs.voids[j] >> suit) & 1) continue;
      used[i] = 1;
      out[j * 4 + suit] |= 1 << pool[i] % 13;
      got++;
    }
  }
  return corr;
}

function resetSim(s: Sim, pitcher: number, bid: number): void {
  s.hands.fill(0);
  s.played.fill(0);
  s.voids.fill(0);
  s.left.fill(6);
  s.trump = -1;
  s.pitcher = pitcher;
  s.bid = bid;
  s.leader = pitcher;
  s.n = 0;
  s.best = 0;
  s.pips.fill(0);
  s.tricks.fill(0);
  s.done = 0;
  s.hiRank = -1;
  s.hiTeam = -1;
  s.loRank = 13;
  s.loTeam = -1;
  s.jackTeam = -1;
}

// How believable is it that seat `j`, holding now[j * 4 + suit] at this moment
// (so those cards plus the ones it has played, at the deal), would have bid
// and played as it did? The model reads only a seat's own cards and what is
// public, so the other hands are not needed.
function seatFactor(c: PlayCtx, now: Int32Array, j: number, opts: SolverOpts): number {
  const b = j * 4;
  const { orig, scratch: r, obs } = c;
  for (let x = 0; x < 4; x++) orig[b + x] = now[b + x] | c.gone[b + x];
  let L = bidFactor(c.auction[j], orig, b, opts.agreeBid);
  const last = c.lastPlay[j];
  if (last < 0 || opts.agreePlay <= 0) return L;
  resetSim(r, obs.pitcher, obs.bid);
  for (let x = 0; x < 4; x++) r.hands[b + x] = orig[b + x];
  const agree = opts.agreePlay;
  for (let i = 0; i <= last; i++) {
    const p = c.history[i];
    if (p.seat === j) {
      const n = countLegal(r, j);
      if (n > 1) L *= mediumCard(r, j) === p.card ? agree : (1 - agree) / (n - 1);
    }
    play(r, p.seat, p.card);
  }
  return L;
}

// The table as it stands, with all four hands of an imagined deal in place.
function fullWorld(c: PlayCtx, now: Int32Array): Sim {
  const { obs } = c;
  const r = newSim(obs.pitcher, obs.bid, [obs.score[0], obs.score[1]], obs.target);
  for (let i = 0; i < 16; i++) r.hands[i] = now[i] | c.gone[i];
  for (const p of c.history) play(r, p.seat, p.card);
  return r;
}

// Walk one deal `steps` swaps onward, in place (see SolverOpts.minEffective).
function shuffleDeal(
  c: PlayCtx,
  now: Int32Array,
  pool: number[],
  others: number[],
  owner: Int8Array,
  held: Int32Array,
  steps: number,
  opts: SolverOpts,
  rand: () => number,
): void {
  const voids = c.obs.voids;
  let nHeld = 0;
  for (let i = 0; i < pool.length; i++) {
    const suit = (pool[i] / 13) | 0;
    const bit = 1 << pool[i] % 13;
    owner[i] = -1;
    for (const j of others) if (now[j * 4 + suit] & bit) owner[i] = j;
    if (owner[i] >= 0) held[nHeld++] = i;
  }
  if (nHeld === 0) return;
  const like = [1, 1, 1, 1];
  for (const j of others) like[j] = seatFactor(c, now, j, opts);
  for (let step = 0; step < steps; step++) {
    const hi = (rand() * nHeld) | 0;
    const a = held[hi];
    const b = (rand() * pool.length) | 0;
    const A = owner[a];
    const B = owner[b];
    if (A === B) continue;
    const suitA = (pool[a] / 13) | 0;
    const suitB = (pool[b] / 13) | 0;
    if ((voids[A] >> suitB) & 1) continue;
    if (B >= 0 && (voids[B] >> suitA) & 1) continue;
    const bitA = 1 << pool[a] % 13;
    const bitB = 1 << pool[b] % 13;
    now[A * 4 + suitA] &= ~bitA;
    now[A * 4 + suitB] |= bitB;
    if (B >= 0) {
      now[B * 4 + suitB] &= ~bitB;
      now[B * 4 + suitA] |= bitA;
    }
    const newA = seatFactor(c, now, A, opts);
    const newB = B >= 0 ? seatFactor(c, now, B, opts) : 1;
    const old = like[A] * (B >= 0 ? like[B] : 1);
    if (rand() * old < newA * newB) {
      like[A] = newA;
      if (B >= 0) like[B] = newB;
      owner[a] = B;
      owner[b] = A;
      if (B < 0) held[hi] = b;
    } else {
      now[A * 4 + suitB] &= ~bitB;
      now[A * 4 + suitA] |= bitA;
      if (B >= 0) {
        now[B * 4 + suitA] &= ~bitA;
        now[B * 4 + suitB] |= bitB;
      }
    }
  }
}

// For tests and the lab: how believable the model finds what the others really
// did, given the true hands in `state` (1 = it would have done all of it).
export function believability(state: GameState, seat: Seat, opts: SolverOpts, bids?: KnownBids): number {
  const c = playCtx(state, seat, bids);
  const now = new Int32Array(16);
  for (const st of SEAT_IDS) {
    const j = seatIndex(st);
    for (const card of state.hands[st]) {
      const id = cardId(card);
      now[j * 4 + ((id / 13) | 0)] |= 1 << id % 13;
    }
  }
  let L = 1;
  for (let j = 0; j < 4; j++) if (j !== c.me) L *= seatFactor(c, now, j, opts);
  return L;
}

const RANK_TXT = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];
const GLYPH = ["♣", "♦", "♥", "♠"];

// Steps 1 and 2: imagine the hidden cards many ways, weigh each deal by how
// well it explains what the others did, and keep a set in proportion.
type Weighed = {
  others: number[];
  N: number;
  cand: Int32Array; // [i * 16 ..] every imagined deal (cards still held)
  weights: Float64Array;
  total: number;
  spread: number; // how many equally likely deals the weighted set is worth
  kept: Int32Array; // [k * 16 ..] the deals kept
  nKept: number;
  shuffled: boolean; // kept deals came from random walks
};
function weighDeals(c: PlayCtx, opts: SolverOpts, rand: () => number): Weighed {
  const { obs, me } = c;
  const others = [0, 1, 2, 3].filter((j) => j !== me);
  const order = others.filter((j) => obs.left[j] > 0).sort((a, b) => popcount(obs.voids[b]) - popcount(obs.voids[a]));
  const pool = unseenCards(obs, me);
  const used = new Uint8Array(pool.length);

  // 1 + 2: imagine and weigh.
  const N = opts.candidates;
  const cand = new Int32Array(N * 16);
  const weights = new Float64Array(N);
  const now = new Int32Array(16);
  for (let i = 0; i < N; i++) {
    const corr = dealHidden(c, pool, order, used, now, rand);
    if (corr === 0) continue;
    cand.set(now, i * 16);
    let w = corr;
    for (const j of others) w *= seatFactor(c, now, j, opts);
    weights[i] = w;
  }
  let total = 0;
  for (let i = 0; i < N; i++) total += weights[i];
  const spread = effectiveSize(weights);

  // Keep some, in proportion to weight; or, if too few of those really
  // differ, walk from a few of them and keep where the walks pass.
  const M = opts.kept;
  const kept = new Int32Array(M * 16);
  let nKept = 0;
  const shuffled = total > 0 && spread < opts.minEffective && opts.moves > 0 && opts.agreePlay > 0;
  if (shuffled) {
    const owner = new Int8Array(pool.length);
    const held = new Int32Array(pool.length);
    const per = Math.ceil(M / opts.chains);
    for (const [i, mult] of resample(weights, opts.chains, rand)) {
      for (let k = 0; k < mult; k++) {
        now.set(cand.subarray(i * 16, i * 16 + 16));
        shuffleDeal(c, now, pool, others, owner, held, opts.burn, opts, rand);
        for (let q = 0; q < per && nKept < M; q++) {
          shuffleDeal(c, now, pool, others, owner, held, opts.moves, opts, rand);
          kept.set(now, nKept++ * 16);
        }
      }
    }
  } else {
    for (const [i, mult] of resample(weights, M, rand)) {
      for (let k = 0; k < mult && nKept < M; k++) kept.set(cand.subarray(i * 16, i * 16 + 16), nKept++ * 16);
    }
  }
  return { others, N, cand, weights, total, spread, kept, nKept, shuffled };
}

// The kept deals as full positions (every hand filled in), for a bot that
// wants to look ahead in likely deals rather than plain random ones. Sees
// only `seat`'s cards and the public record, like everything else here.
export function likelyDeals(
  state: GameState,
  seat: Seat,
  opts: SolverOpts,
  rand: () => number,
  bids?: KnownBids,
): Sim[] {
  const c = playCtx(state, seat, bids);
  const { obs, me } = c;
  const w = weighDeals(c, opts, rand);
  const out: Sim[] = [];
  for (let k = 0; k < w.nKept; k++) {
    const world = fullWorld(c, w.kept.subarray(k * 16, k * 16 + 16));
    // The record of the hand must replay to the position on the table. If it
    // does not (a position built by hand, a record cut short), there is
    // nothing sound to read from it: give no deals, and the caller falls back
    // on plain random ones.
    if (world.trump !== obs.trump || world.n !== obs.n || world.done !== obs.done || turnOf(world) !== turnOf(obs)) return [];
    for (let x = 0; x < 4; x++) if (world.hands[me * 4 + x] !== obs.hands[me * 4 + x]) return [];
    out.push(world);
  }
  return out;
}

export function solvePlay(
  state: GameState,
  seat: Seat,
  opts: SolverOpts,
  rand: () => number,
  bids?: KnownBids,
  onProgress?: (a: PlayAdvice) => void,
): PlayAdvice {
  const c = playCtx(state, seat, bids);
  const { obs, me } = c;
  const team = me & 1;
  const { others, N, cand, weights, total, spread, kept, nKept, shuffled } = weighDeals(c, opts, rand);

  // Ranges: where the cards that matter probably are. From every weighted
  // deal when those are varied enough, otherwise from the shuffled kept ones.
  const ranges: RangeLine[] = [];
  const T = obs.trump;
  if (T >= 0 && nKept > 0) {
    const share = (j: number, rank: number): number => {
      let w = 0;
      if (shuffled) {
        for (let k = 0; k < nKept; k++) {
          const m = kept[k * 16 + j * 4 + T];
          if (rank < 0 ? m !== 0 : (m >> rank) & 1) w++;
        }
        return w / nKept;
      }
      for (let i = 0; i < N; i++) {
        const m = cand[i * 16 + j * 4 + T];
        if (rank < 0 ? m !== 0 : (m >> rank) & 1) w += weights[i];
      }
      return w / total;
    };
    const holds = (rank: number): RangeLine => {
      const seats: Partial<Record<Seat, number>> = {};
      let dealt = 0;
      for (const j of others) {
        const p = share(j, rank);
        seats[SEAT_IDS[j]] = p;
        dealt += p;
      }
      return rank < 0
        ? { label: `any ${GLYPH[T]}`, card: null, seats, undealt: 0 }
        : { label: `${RANK_TXT[rank]}${GLYPH[T]}`, card: idToCard(T * 13 + rank), seats, undealt: Math.max(0, 1 - dealt) };
    };
    ranges.push(holds(-1));
    const unseen = 0x1fff & ~obs.played[T] & ~obs.hands[me * 4 + T];
    for (let r = 12; r >= R_TEN; r--) if ((unseen >> r) & 1) ranges.push(holds(r));
    // The lowest trumps still out: one of them may turn out to be Low.
    let low = unseen & ((1 << R_TEN) - 1);
    const mineLow = obs.hands[me * 4 + T] ? loBit(obs.hands[me * 4 + T]) : 13;
    for (let k = 0; k < 2 && low; k++) {
      const r = loBit(low);
      low &= low - 1;
      if (r < Math.min(obs.loRank, mineLow)) ranges.push(holds(r));
    }
  }

  const advice: PlayAdvice = {
    kind: "play",
    cards: [],
    ranges,
    deals: N,
    solved: 0,
    effective: Math.round(spread),
    shuffled,
    done: false,
  };

  // 3: solve, when it is my turn to choose.
  const myTurn = obs.done < 6 && turnOf(obs) === me && obs.left[me] > 0;
  const moves = myTurn ? movesOf(obs, me) : [];
  if (moves.length === 0 || nKept === 0) {
    advice.done = true;
    return advice;
  }
  const K = Math.min(opts.worlds, nKept);
  const sum = new Float64Array(moves.length);
  const made = new Float64Array(moves.length);
  const best = new Float64Array(moves.length);
  const vals = new Int32Array(moves.length);
  const pitching = (obs.pitcher & 1) === team;
  const habit = mediumCard(obs, me);
  let solved = 0;
  const report = (done: boolean) => {
    advice.solved = solved;
    advice.done = done;
    // Best first; among cards as good as each other, the rule-of-thumb one.
    advice.cards = moves
      .map((m, i) => ({ m, card: idToCard(m), value: sum[i] / solved, make: made[i] / solved, best: best[i] / solved }))
      .sort((a, b) => b.value + (b.m === habit ? 0.02 : 0) - (a.value + (a.m === habit ? 0.02 : 0)))
      .map(({ card, value, make, best }) => ({ card, value, make, best }));
    if (onProgress && !done) onProgress({ ...advice });
  };
  for (let q = 0; q < K; q++) {
    const k = Math.floor((q * nKept) / K); // evenly through the kept deals (and so through the walks)
    const w = fullWorld(c, kept.subarray(k * 16, k * 16 + 16));
    exactValues(w, team, moves, vals);
    let top = -99;
    for (let i = 0; i < moves.length; i++) if (vals[i] > top) top = vals[i];
    for (let i = 0; i < moves.length; i++) {
      sum[i] += vals[i];
      if (decode(pitching ? vals[i] : -vals[i]).made) made[i] += 1;
      if (vals[i] === top) best[i] += 1;
    }
    solved++;
    if (onProgress && solved % 40 === 0 && solved < K) report(false);
  }
  report(true);
  return advice;
}

// ---------------------------------------------------------------------------
// Bidding
// ---------------------------------------------------------------------------

export function solveBid(
  state: GameState,
  seat: Seat,
  opts: SolverOpts,
  rand: () => number,
  onProgress?: (a: BidAdvice) => void,
): BidAdvice {
  const v = observeBidding(state, seat);
  const { me, dealer } = v;
  const team = me & 1;
  const order = [(dealer + 1) & 3, (dealer + 2) & 3, (dealer + 3) & 3, dealer];
  const later = order.slice(order.indexOf(me) + 1);
  const others = [0, 1, 2, 3].filter((j) => j !== me);

  const options: number[] = [];
  if (!v.forced) options.push(0);
  // The dealer, bidding last, may take the bid at the number it stands at.
  for (let b = v.high < 2 ? 2 : v.last ? v.high : v.high + 1; b <= 5; b++) options.push(b);

  // My two most promising trump suits (by the Medium bot's fitted chances).
  const ch = new Float64Array(5);
  const rate = (x: number) => {
    makeChances(v.hand, 0, x, ch);
    return ch[0] + ch[1] + ch[2] + ch[3];
  };
  const suits = [0, 1, 2, 3].filter((x) => v.hand[x] !== 0).sort((a, b) => rate(b) - rate(a)).slice(0, 2);

  const pool: number[] = [];
  for (let x = 0; x < 4; x++) for (let r = 0; r < 13; r++) if (!((v.hand[x] >> r) & 1)) pool.push(x * 13 + r);

  // 1 + 2: imagine the other three hands; weigh by the bids already made.
  const auction = auctionSeen(me, dealer, v.bids, v.score, v.target);
  const N = opts.candidates;
  const deals = new Int32Array(N * 16);
  const weights = new Float64Array(N);
  const hands = new Int32Array(16);
  for (let i = 0; i < N; i++) {
    shuffleInPlace(pool, rand);
    hands.fill(0);
    for (let x = 0; x < 4; x++) hands[me * 4 + x] = v.hand[x];
    let at = 0;
    for (const j of others) for (let k = 0; k < 6; k++, at++) hands[j * 4 + ((pool[at] / 13) | 0)] |= 1 << pool[at] % 13;
    deals.set(hands, i * 16);
    let w = 1;
    for (const j of others) w *= bidFactor(auction[j], hands, j * 4, opts.agreeBid);
    weights[i] = w;
  }

  const K = opts.bidWorlds;
  const picked = resample(weights, K, rand);
  const base = new Float64Array(options.length); // value when someone else ends up pitching
  const mine = options.map(() => new Float64Array(4)); // value when I pitch, by trump suit
  const madeBy = options.map(() => new Float64Array(4));
  const buys = new Float64Array(options.length);
  let solved = 0;
  let sinceReport = 0;

  const advice: BidAdvice = {
    kind: "bid",
    options: [],
    deals: N,
    solved: 0,
    effective: Math.round(effectiveSize(weights)),
    done: false,
  };
  const report = (done: boolean) => {
    advice.solved = solved;
    advice.done = done;
    advice.options = options.map((b, oi) => {
      let bs = suits[0];
      for (const x of suits) if (mine[oi][x] > mine[oi][bs]) bs = x;
      return {
        bid: b === 0 ? "pass" : (b as Bid),
        value: solved ? (base[oi] + mine[oi][bs]) / solved : 0,
        suit: b === 0 || buys[oi] === 0 ? null : SUIT_IDS[bs],
        make: b === 0 || buys[oi] === 0 ? null : madeBy[oi][bs] / buys[oi],
        buys: solved ? buys[oi] / solved : 0,
      };
    });
    if (onProgress && !done) onProgress({ ...advice, options: advice.options.slice() });
  };

  // Play a deal out with `pitcher` leading (from `suit` if given), every seat
  // by the Medium rules.
  const playOut = (world: Sim, pitcher: number, suit: number): Sim => {
    const s = cloneSim(world);
    s.pitcher = pitcher;
    s.leader = pitcher;
    play(s, pitcher, mediumCard(s, pitcher, undefined, suit));
    while (!handOver(s)) play(s, turnOf(s), mediumCard(s, turnOf(s)));
    return s;
  };
  // What a played-out hand is worth to my side at a given bid.
  const worth = (s: Sim, bid: number): { value: number; made: boolean } => {
    s.bid = bid;
    const r = result(s);
    const o = team ^ 1;
    return {
      value: r.deltas[team] - r.deltas[o] + (r.winner === team ? WIN_BONUS : r.winner === o ? -WIN_BONUS : 0),
      made: r.made,
    };
  };

  for (const [i, mult] of picked) {
    const world = newSim(me, 2, v.score, v.target);
    world.hands.set(deals.subarray(i * 16, i * 16 + 16));
    // The cards fall the same way whatever the bid was, so one play-out per
    // pitcher (and, for me, per trump suit) serves every bid.
    const myHands: (Sim | null)[] = [null, null, null, null];
    const theirHands: (Sim | null)[] = [null, null, null, null];

    options.forEach((b, oi) => {
      // The rest of the auction after my call, by the model.
      let high = v.high;
      let hSeat = v.highSeat;
      if (b > 0) {
        high = b;
        hSeat = me;
      }
      for (const j of later) {
        const forced = j === dealer && high === 1;
        const ctx: BidCtx = {
          us: v.score[j & 1],
          them: v.score[(j & 1) ^ 1],
          target: v.target,
          holder: hSeat < 0 ? 0 : (hSeat & 1) === (j & 1) ? 1 : -1,
          dealer: dealerFor(j, dealer),
        };
        const bj = mediumBid(world.hands, j * 4, high, forced, j === dealer, undefined, ctx);
        if (bj > 0) {
          high = bj;
          hSeat = j;
        }
      }
      if (hSeat === me) {
        for (const x of suits) {
          const w = worth((myHands[x] ??= playOut(world, me, x)), high);
          mine[oi][x] += mult * w.value;
          if (w.made) madeBy[oi][x] += mult;
        }
        buys[oi] += mult;
      } else {
        base[oi] += mult * worth((theirHands[hSeat] ??= playOut(world, hSeat, -1)), high).value;
      }
    });
    solved += mult;
    sinceReport += mult;
    if (onProgress && sinceReport >= 200) {
      sinceReport = 0;
      report(false);
    }
  }
  report(true);
  return advice;
}

// One call for whatever the seat is facing. Null when there is nothing to say.
export function solve(
  state: GameState,
  seat: Seat,
  opts: SolverOpts,
  rand: () => number,
  bids?: KnownBids,
  onProgress?: (a: Advice) => void,
): Advice | null {
  if (state.phase.kind === "bidding") {
    return state.phase.turn === seat ? solveBid(state, seat, opts, rand, onProgress) : null;
  }
  if (state.phase.kind === "playing") return solvePlay(state, seat, opts, rand, bids, onProgress);
  return null;
}
