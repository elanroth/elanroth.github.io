// HARD bot: looks ahead.
//
// It can't see the other hands, so it imagines them: it deals the unseen cards
// at random many times (respecting what each player has shown), plays every
// one of its options forward in each imagined deal, and picks the option that
// does best on average. The play-forward uses the Medium bot for all four
// seats, each seeing only its own cards. From the second trick on (20 cards
// left) each imagined deal is also searched exactly (exact.ts, every hand face
// up), and a card's worth is half of each: the play-forward plays the rest of
// the hand only as well as the Medium rules do, exact search lets everyone see
// every card, and the mix measured better than the play-forward alone. For
// the last three tricks it only searches exactly. Bids are chosen by playing
// out the auction and the hand for each possible bid.
//
// (This is "determinized Monte Carlo" search, the standard approach for
// trick-taking games with hidden cards.)

import {
  type Sim, cardText, cloneSim, handOver, legalMasks, loBit, newSim, play, result, shuffleInPlace, suitGlyph, turnOf,
} from "./sim";
import { type BidView, sampleWorld, unseenCards } from "./observe";
import { type BidCtx, type Why, TUNE, dealerFor, dominatedLead, estimateSuit, mediumBid, mediumCard } from "./medium";
import { WIN_BONUS, exactNodes, exactValue, exactValues } from "./exact";

function gcd(a: number, b: number): number {
  while (b) [a, b] = [b, a % b];
  return a;
}

export type HardOpts = {
  worlds: number; // imagined deals per card decision
  bidWorlds: number; // imagined deals per bid
  exactAt: number; // search exactly once this few cards remain in all hands
  // A higher call must look this much better than a lower one. Picking the
  // best of several noisy averages flatters the winner, so some caution pays.
  bidMargin: number;
  // Each play-forward hands over to exact search once this few cards remain
  // (0: play every play-forward out with the counting rules to the end).
  rolloutExact: number;
  // A small nudge towards the counting bot's own card settles near-ties.
  prior: number;
  // Between exactAt and blendAt cards left, a card's worth mixes the
  // play-forward with exact search of the same imagined deals: `blend` of it
  // is the exact value. The two err in opposite ways (the play-forward plays
  // the rest of the hand only as well as the counting rules do; exact search
  // lets everyone see every card), and the mix measured better than either.
  blendAt: number;
  blend: number;
  // Exact search stops for this decision after this many positions (about
  // 7,000 a millisecond on a laptop); the remaining deals are only played
  // forward. A count, not a clock, so the same position always gets the same
  // answer.
  blendNodes: number;
};
export const HARD_DEFAULTS: HardOpts = {
  worlds: 80,
  bidWorlds: 96,
  exactAt: 13,
  bidMargin: 0.03,
  rolloutExact: 0,
  prior: 0.03,
  blendAt: 20,
  blend: 0.5,
  blendNodes: 300_000,
};

// Winning the game outright is worth more than the points that got you there.
const WIN = WIN_BONUS;

function utility(s: Sim, team: number): number {
  const r = result(s);
  const o = team ^ 1;
  return (
    r.deltas[team] - r.deltas[o] +
    (r.winner === team ? WIN : r.winner === o ? -WIN : 0) +
    0.002 * (s.pips[team] - s.pips[o])
  );
}

function cardsLeft(s: Sim): number {
  return s.left[0] + s.left[1] + s.left[2] + s.left[3];
}

// Play the hand out with the counting rules in every seat (each seat sees only
// its own cards, so the play-forward does not cheat), handing over to exact
// search for the last `exactFrom` cards if that is set. Returns the value for
// `team`.
function rollout(s: Sim, team: number, exactFrom: number): number {
  while (!handOver(s)) {
    if (exactFrom > 0 && s.trump >= 0 && cardsLeft(s) <= exactFrom) return exactValue(s, team);
    const seat = turnOf(s);
    play(s, seat, mediumCard(s, seat));
  }
  return utility(s, team);
}

const legalScratch = new Int32Array(4);
function movesOf(s: Sim, seat: number): number[] {
  legalMasks(s, seat, legalScratch);
  const out: number[] = [];
  for (let x = 0; x < 4; x++) {
    let mask = legalScratch[x];
    while (mask) {
      const r = loBit(mask);
      mask &= mask - 1;
      out.push(x * 13 + r);
    }
  }
  return out;
}

// `deals`: look ahead in these positions (every hand filled in, e.g. the
// solver's likelyDeals) instead of dealing the unseen cards at random.
export function hardCard(
  obs: Sim,
  me: number,
  rand: () => number,
  why?: Why,
  opts: HardOpts = HARD_DEFAULTS,
  deals?: Sim[],
): number {
  const legal = movesOf(obs, me);
  // On lead, drop cards that another card of the same suit beats outright
  // (medium.ts dominatedLead): Jack from under my own Ace, Jack from Q-J.
  const moves =
    obs.n === 0 && TUNE.topFirst
      ? legal.filter((c) => !dominatedLead(obs, me, c, obs.trump < 0 ? (c / 13) | 0 : obs.trump))
      : legal;
  if (moves.length === 1) {
    if (why) why.reason = `${cardText(moves[0])}, the only ${legal.length > 1 ? "sensible" : "legal"} card`;
    return moves[0];
  }
  const team = me & 1;
  const prior = mediumCard(obs, me);
  // Exact search of each imagined deal (exact.ts, every hand face up) once few
  // enough cards remain; before that, play forward with the counting rules.
  const exact = obs.trump >= 0 && cardsLeft(obs) <= opts.exactAt;
  const blend = !exact && obs.trump >= 0 && cardsLeft(obs) <= opts.blendAt ? opts.blend : 0;
  const pool = unseenCards(obs, me);
  const sums = new Float64Array(moves.length); // play-forward (or, when exact, exact) values
  const dd = new Float64Array(moves.length); // exact values, for the blend
  const vals = new Int32Array(moves.length);
  const given = deals && deals.length > 0 ? deals : null;
  const W = given ? Math.min(opts.worlds, given.length) : opts.worlds;
  // Visit the deals in a spread-out order, so that if exact search runs out of
  // budget the deals it did search are not all from one end of the list
  // (likely deals come in runs from the same random walk).
  let stride = 37;
  while (gcd(stride, W) !== 1) stride++;
  let searched = 0;
  let spent = 0;

  for (let k = 0; k < W; k++) {
    const w = (k * stride) % W;
    const world = given ? given[Math.floor((w * given.length) / W)] : sampleWorld(obs, me, rand, pool);
    if (exact) {
      exactValues(world, team, moves, vals);
      for (let i = 0; i < moves.length; i++) sums[i] += vals[i];
      continue;
    }
    if (blend > 0 && spent < opts.blendNodes) {
      exactValues(world, team, moves, vals);
      spent += exactNodes();
      searched++;
      for (let i = 0; i < moves.length; i++) dd[i] += vals[i];
    }
    for (let i = 0; i < moves.length; i++) {
      const s = cloneSim(world);
      play(s, me, moves[i]);
      sums[i] += rollout(s, team, opts.rolloutExact);
    }
  }

  let bi = 0;
  let bv = -Infinity;
  let second = -Infinity;
  for (let i = 0; i < moves.length; i++) {
    const mean = searched > 0 ? (1 - blend) * (sums[i] / W) + blend * (dd[i] / searched) : sums[i] / W;
    const v = mean + (moves[i] === prior ? opts.prior : 0);
    if (v > bv) {
      second = bv;
      bv = v;
      bi = i;
    } else if (v > second) {
      second = v;
    }
  }
  if (why) {
    const how = exact
      ? "searched every line"
      : searched > 0
        ? `played ahead${searched < W ? ` (and searched ${searched})` : " and searched"}`
        : "played ahead";
    const margin = second > -Infinity ? `, ${(bv - second).toFixed(2)} better than the next card` : "";
    const trump = obs.trump < 0 ? ` (makes ${suitGlyph((moves[bi] / 13) | 0)} trump)` : "";
    why.reason = `${how} in ${W} ${given ? "likely" : "possible"} deals: ${cardText(moves[bi])}${trump}${margin}`;
  }
  return moves[bi];
}

// ---------------------------------------------------------------------------
// Bidding by simulation
// ---------------------------------------------------------------------------

// The most a hand would bid by the Medium rules with the auction still open.
function wouldBid(hands: Int32Array, base: number, ctx: BidCtx): number {
  return mediumBid(hands, base, 1, false, false, undefined, ctx);
}

// Play a whole hand with `pitcher` leading; everyone uses the Medium rules.
function playHand(world: Sim, pitcher: number, forceSuit: number): Sim {
  const s = cloneSim(world);
  s.pitcher = pitcher;
  s.leader = pitcher;
  play(s, pitcher, mediumCard(s, pitcher, undefined, forceSuit));
  while (!handOver(s)) {
    const seat = turnOf(s);
    play(s, seat, mediumCard(s, seat));
  }
  return s;
}

export function hardBid(v: BidView, rand: () => number, why?: Why, opts: HardOpts = HARD_DEFAULTS): number {
  const { me, dealer } = v;
  const team = me & 1;
  const order = [(dealer + 1) & 3, (dealer + 2) & 3, (dealer + 3) & 3, dealer];
  const pos = order.indexOf(me);
  const prior = order.slice(0, pos);
  const later = order.slice(pos + 1);

  const options: number[] = [];
  if (!v.forced) options.push(0);
  // The dealer, bidding last, may take the bid at the number it stands at.
  for (let b = v.high < 2 ? 2 : v.last ? v.high : v.high + 1; b <= 5; b++) options.push(b);
  if (options.length === 1) {
    if (why) why.reason = options[0] === 0 ? "no legal bid left" : "dealer is stuck, forced bid";
    return options[0];
  }

  // My two most promising trump suits.
  const suits = [0, 1, 2, 3]
    .filter((x) => v.hand[x] !== 0)
    .sort((a, b) => estimateSuit(v.hand, 0, b) - estimateSuit(v.hand, 0, a));
  const topEst = estimateSuit(v.hand, 0, suits[0]);
  const trumps = suits.filter((x, i) => i < 2 && estimateSuit(v.hand, 0, x) > topEst - 1.0);

  // A hopeless hand passes without thinking, unless the other side is close
  // enough to go out that blocking them might matter.
  const oppCanGoOut = v.score[team ^ 1] + 4 >= v.target;
  if (!v.forced && topEst < 1.25 && !oppCanGoOut) {
    if (why) why.reason = `nothing worth bidding (best suit worth ${topEst.toFixed(1)})`;
    return 0;
  }

  const pool: number[] = [];
  for (let x = 0; x < 4; x++) for (let r = 0; r < 13; r++) if (!((v.hand[x] >> r) & 1)) pool.push(x * 13 + r);

  // What the bid stood at before each earlier bidder spoke.
  const highBefore: number[] = [];
  {
    let h = 1;
    for (const j of prior) {
      highBefore.push(h);
      if (v.bids[j] > h) h = v.bids[j];
    }
  }

  // What seat `j` knows when it bids, with `holder` holding the best bid (-1 nobody).
  const ctxOf = (j: number, holder: number): BidCtx => ({
    us: v.score[j & 1],
    them: v.score[(j & 1) ^ 1],
    target: v.target,
    holder: holder < 0 ? 0 : (holder & 1) === (j & 1) ? 1 : -1,
    dealer: dealerFor(j, dealer),
  });

  const sums = options.map(() => new Float64Array(trumps.length));
  const N = opts.bidWorlds;
  const tmp = new Int32Array(16);

  for (let w = 0; w < N; w++) {
    const world = newSim(me, 2, v.score, v.target);
    for (let x = 0; x < 4; x++) world.hands[me * 4 + x] = v.hand[x];
    const avail = pool.slice();
    // Earlier bidders: keep drawing until the hand fits what they actually bid.
    prior.forEach((j, k) => {
      const actual = v.bids[j];
      for (let attempt = 0; attempt < 30; attempt++) {
        shuffleInPlace(avail, rand);
        tmp[j * 4] = tmp[j * 4 + 1] = tmp[j * 4 + 2] = tmp[j * 4 + 3] = 0;
        for (let i = 0; i < 6; i++) tmp[j * 4 + ((avail[i] / 13) | 0)] |= 1 << avail[i] % 13;
        const lvl = wouldBid(tmp, j * 4, ctxOf(j, -1));
        if (actual === 0 ? lvl <= highBefore[k] : lvl >= actual) break;
      }
      for (let x = 0; x < 4; x++) world.hands[j * 4 + x] = tmp[j * 4 + x];
      avail.splice(0, 6);
    });
    shuffleInPlace(avail, rand);
    let at = 0;
    for (const j of later) {
      for (let i = 0; i < 6; i++, at++) world.hands[j * 4 + ((avail[at] / 13) | 0)] |= 1 << avail[at] % 13;
    }

    // Hands played out lazily: me pitching in each candidate trump, or one of
    // the others pitching.
    const mine: (Sim | null)[] = trumps.map(() => null);
    const theirs: (Sim | null)[] = [null, null, null, null];

    options.forEach((b, oi) => {
      // Run the rest of the auction after my call.
      let high = v.high;
      let hSeat = v.highSeat;
      if (b > 0) {
        high = b;
        hSeat = me;
      }
      for (const j of later) {
        const forced = j === dealer && high === 1;
        const bj = mediumBid(world.hands, j * 4, high, forced, j === dealer, undefined, ctxOf(j, hSeat));
        if (bj > 0) {
          high = bj;
          hSeat = j;
        }
      }
      if (hSeat === me) {
        for (let ti = 0; ti < trumps.length; ti++) {
          const s = mine[ti] ?? (mine[ti] = playHand(world, me, trumps[ti]));
          s.bid = high;
          sums[oi][ti] += utility(s, team);
        }
      } else {
        const s = theirs[hSeat] ?? (theirs[hSeat] = playHand(world, hSeat, -1));
        s.bid = high;
        const u = utility(s, team);
        for (let ti = 0; ti < trumps.length; ti++) sums[oi][ti] += u;
      }
    });
  }

  // Best value per option (over my trump choices); prefer the lower call when close.
  let best = 0;
  let bestV = -Infinity;
  let bestSuit = trumps[0];
  const vals: number[] = [];
  options.forEach((b, oi) => {
    let val = -Infinity;
    let suit = trumps[0];
    for (let ti = 0; ti < trumps.length; ti++) {
      const x = sums[oi][ti] / N;
      if (x > val) {
        val = x;
        suit = trumps[ti];
      }
    }
    vals.push(val);
    if (val > bestV + opts.bidMargin) {
      bestV = val;
      best = oi;
      bestSuit = suit;
    }
  });
  if (why) {
    const fmt = (x: number) => (x >= 0 ? "+" : "") + x.toFixed(2);
    const list = options.map((b, i) => `${b === 0 ? "pass" : b} ${fmt(vals[i])}`).join(", ");
    why.reason =
      options[best] === 0
        ? `played ${N} possible deals: ${list}`
        : `played ${N} possible deals with ${suitGlyph(bestSuit)} trump: ${list}`;
  }
  return options[best];
}
