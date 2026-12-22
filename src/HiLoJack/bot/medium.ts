// MEDIUM bot: a rule-of-thumb player that counts cards.
//
// It never looks ahead. For every legal card it estimates
//     (chance our side takes this trick) x (what the trick is worth)
//   - (what the card would have been worth later)
// and plays the best one. "Worth" is measured in game points: the jack of
// trump is 1, the likely Low is up to 1, and each Game pip is a small fraction
// (a ten is about a third of a point).
//
// It only uses what a player at the table can know: its own hand, every card
// played so far, and who has shown out of which suit. The same function is the
// playout policy inside the Hard bot's look-ahead, so it has to be fast.

import {
  ALL13, PIPS, R_JACK, R_TEN, type Sim, beatsBest, cardText, hiBit, legalMasks, loBit, popcount, suitGlyph,
} from "./sim";

// ---- tunable constants (see scripts/hilojack-botlab.ts for how they were set) ----
export const TUNE = {
  pip: 0.035, // one Game pip, in points
  lead: 0.04, // having the lead next trick
  bossTrump: 0.4, // keeping the highest outstanding trump (was 0.32: +0.008 a hand)
  bossTrumpNoOpp: 0.2, // ... once opponents are out of trump
  trump: 0.08, // keeping any other trump
  trumpPerRank: 0.012,
  drawBonus: 0.06, // leading the boss trump while opponents may hold trump
  stripPartner: 0.2, // leading trump when only partner can have any
  ruffBase: 0.3, // how readily an opponent spends a trump on a trick ...
  ruffPerPoint: 1.2, // ... rising with what the trick is worth
  // Bidding (mediumBid): pitching at a level must be worth more, in points
  // per hand, than what passing is expected to bring.
  passNone: 0.0, // nobody has bid yet
  passOpp: 0.0, // an opponent holds the bid
  passPartner: 1.2, // partner holds the bid
  // The dealer bids last and may take the pitch at the number it stands at,
  // without raising it. What the hand must be worth to do that:
  dealerTake: 1, // 0: play as if the dealer too had to bid one more
  takeOpp: -0.75, // from an opponent: better a thin pitch of ours than their sound one
  takePartner: 1.2, // from partner
  // A bid made with an opposing dealer still to speak may be taken away at its
  // own number. Measured at a table of counting bots (20,000 deals): such a
  // dealer takes a standing 2 in 82% of hands, a 3 in 43%, a 4 in 3%.
  guard: 1, // 0: bid as if nobody could take it; 1: weigh the measured chances
  steal2: 0.82,
  steal3: 0.43,
  steal4: 0.03,
  // What the hand is worth to us once the dealer has taken it. Measured, about
  // -0.7 a hand; matches prefer a lower figure (51.3% of 20,000 games for -1.8
  // against -0.7), since a taken bid also hands them the only way to go out.
  stolen: -1.5,
  guardMake: 0.4, // never bid up to a number less likely than this to be made
  jumpMake: 0.7, // bid above the minimum only if this likely to make it ...
  jumpEdge: 1.0, // ... and still this much better than passing
  jumpMake4: 0.9, // a jump to 4 only if nearly sure: a 3 is rarely overcalled
  goOut: 3, // extra for a bid that can win the game (only the pitching side can)
  block: 1.5, // extra for keeping the pitch from opponents who could go out
  jackPatience: 1, // 1: don't cash a Jack that a higher trump may still catch
  topFirst: 1, // 1: never offer a lead that another card of the suit beats (see dominatedLead)
  // ---- added 2026-12-21 after a reported blunder (EXECPLAN §8); each was
  // measured at level 7 against the setting before it, 16,000 games to 21 ----
  // A trump that may be Low is still a trump: keeping it can win a trick later
  // as well as Low. 1 adds the ordinary worth of a trump to its Low worth; 0 is
  // the old pricing, which let a lone small trump go for less than a king.
  // (No measurable effect on its own; kept because 0 is plainly wrong.)
  lowRuff: 1,
  // A trump that neither wins the trick nor gives up Low is thrown away; this
  // is charged on top of hold(), which prices a trump as if it will always be
  // well used later. 0.3: +0.02 points a hand against 0.
  wasteTrump: 0.3,
  tenHold: 0, // keeping a ten that a higher card can still beat (was -0.08: +0.01 a hand)
  // How likely I am to bring home my own Low, and an unguarded Jack, if I keep
  // it for later: a base plus a step per other trump in hand. lowSave was 0.35,
  // which made leading the likely Low into a trick the other side could take
  // look cheap: 0.6 won 52.3% of games against it, +0.05 points a hand.
  lowSave: 0.6,
  lowSavePer: 0.1,
  jackSave: 0.45, // was 0.35: +0.007 a hand
};

const scratchLegal = new Int32Array(4);
const unseen = new Int32Array(4);
const holdP = new Float64Array(4); // chance a seat holds one particular unseen card

function above(rank: number): number {
  return (ALL13 >> (rank + 1)) << (rank + 1);
}
function below(rank: number): number {
  return (1 << rank) - 1;
}

export type Why = { reason: string };

// Leads that are never offered, because another card of the same suit does the
// same job at least as well:
//  1. From under my own winner: I hold the top card left in the suit, yet this
//     card can still be beaten by one I can't see. Ace-then-Jack never leaves
//     the Jack worse off than Jack-then-Ace (the Ace may drop a lone King or
//     Queen and shows who is out of the suit).
//  2. The wrong one of touching cards. Cards with nothing unseen between them
//     win or lose the same tricks, so lead the one that risks least: not the
//     Jack of trump (a whole point), then not a ten, then the highest (Q from
//     Q-J, K from K-Q-J, A from A-K).
// `trump` is the trump suit; on the opening lead pass the card's own suit.
export function dominatedLead(s: Sim, me: number, card: number, trump: number): boolean {
  const suit = (card / 13) | 0;
  const r = card % 13;
  const mine = s.hands[me * 4 + suit];
  const out = ALL13 & ~s.played[suit] & ~mine;
  if ((out & above(hiBit(mine))) === 0 && (out & above(r)) !== 0) return true;
  const risk = (rank: number) => (rank === R_JACK && suit === trump ? 2 : rank === R_TEN ? 1 : 0);
  let m = mine & ~(1 << r);
  while (m) {
    const d = loBit(m);
    m &= m - 1;
    const between = d > r ? above(r) & below(d) : above(d) & below(r);
    if (out & between) continue; // not touching
    if (risk(d) < risk(r) || (risk(d) === risk(r) && d > r)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Bidding
// ---------------------------------------------------------------------------

// A quick rule-of-thumb count of expected points for the pitching side if
// `suit` is trump. It runs about half a point low (measured), so bids no
// longer use it; the Hard bot still uses it to shortlist trump suits.
// Of the 46 cards I can't see, 12 are with the opponents, 6 with partner and
// 28 are not in play at all — which is why a King is High most of the time
// and the Jack is often not even dealt.
export function estimateSuit(hands: ArrayLike<number>, base: number, suit: number): number {
  const m = hands[base + suit];
  if (!m) return 0;
  const n = popcount(m);
  const top = hiBit(m);
  const lo = loBit(m);
  const hasA = (m >> 12) & 1;
  const hasK = (m >> 11) & 1;

  // High: no opponent holds a higher trump.
  const pHigh = Math.pow(34 / 46, 12 - top);

  // Jack.
  let pJack: number;
  if ((m >> R_JACK) & 1) {
    const over = popcount(m >> (R_JACK + 1));
    pJack = n === 1 ? 0.3 : Math.min(0.95, 0.42 + 0.13 * (n - 1) + 0.12 * over);
  } else {
    const capture = hasA ? 0.55 : hasK ? 0.3 : n >= 3 ? 0.15 : 0.08;
    pJack = 0.13 * 0.55 + 0.26 * capture;
  }

  // Low is captured, not kept: I have to win the trick my low trump falls on.
  const pMineIsLow = Math.pow(28 / 46, lo);
  const saveOwn = n === 1 ? 0.06 : Math.min(0.92, 0.3 + 0.13 * (n - 1) + (hasA ? 0.15 : 0) + (hasK ? 0.07 : 0));
  const captureTheirs = hasA ? 0.5 : hasK ? 0.3 : 0.12;
  const pLow = pMineIsLow * saveOwn + (1 - pMineIsLow) * (0.33 * 0.5 + 0.67 * captureTheirs);

  // Game: trump length and top cards win tricks; side aces add pips.
  let sideAces = 0;
  let sideKings = 0;
  for (let s = 0; s < 4; s++) {
    if (s === suit) continue;
    sideAces += (hands[base + s] >> 12) & 1;
    sideKings += (hands[base + s] >> 11) & 1;
  }
  const pGame = Math.max(
    0.12,
    Math.min(0.9, 0.38 + 0.09 * (n - 2) + (hasA ? 0.1 : 0) + (hasK ? 0.05 : 0) + 0.05 * sideAces + 0.02 * sideKings),
  );

  return pHigh + pJack + pLow + pGame;
}

// ---- how often a hand makes its bid ----
//
// For the bid itself we want real chances, so these come from measurement: random
// hands were pitched in a chosen suit and played out by four Medium bots
// (scripts/hilojack-bidfit.ts), and a logistic curve was fitted to "the
// pitching side took at least k points" for k = 1..4 from the facts below.
export const BID_NF = 20;

export function bidFeatures(hands: ArrayLike<number>, base: number, suit: number, f: Float64Array): boolean {
  const m = hands[base + suit];
  if (!m) return false;
  const n = popcount(m);
  const hasA = (m >> 12) & 1;
  const hasK = (m >> 11) & 1;
  const hasJ = (m >> R_JACK) & 1;
  const hasT = (m >> R_TEN) & 1;
  let sideAces = 0;
  let sideKings = 0;
  let sideTens = 0;
  let voids = 0;
  for (let s = 0; s < 4; s++) {
    if (s === suit) continue;
    const x = hands[base + s];
    if (!x) voids++;
    sideAces += (x >> 12) & 1;
    sideKings += (x >> 11) & 1;
    sideTens += (x >> R_TEN) & 1;
  }
  const mineIsLow = Math.pow(28 / 46, loBit(m)); // nothing lower was dealt
  f[0] = 1;
  f[1] = hasA;
  f[2] = hasK;
  f[3] = (m >> 10) & 1;
  f[4] = hasJ;
  f[5] = hasT;
  f[6] = n - 1;
  f[7] = n === 1 ? 1 : 0;
  f[8] = Math.pow(34 / 46, 12 - hiBit(m)); // no opponent holds a higher trump
  f[9] = mineIsLow;
  f[10] = hasJ * (n - 1);
  f[11] = hasJ * popcount(m >> (R_JACK + 1));
  f[12] = mineIsLow * (n - 1);
  f[13] = hasT * (n - 1);
  f[14] = sideAces;
  f[15] = sideKings;
  f[16] = sideTens;
  f[17] = voids;
  f[18] = hasA * hasK;
  f[19] = mineIsLow * hasA;
  return true;
}

// Fitted weights, one row per "at least k points" (k = 1..4). Regenerate with
//   npx vite-node scripts/hilojack-bidfit.ts
export const BID_W: number[][] = [
  [0.213, 14.535, 1.300, 0.720, 0.348, 0.005, 0.337, 0.189, -0.463, -0.638, 0.323, 1.604, 0.897, 0.343, 0.199, 0.110, 0.116, 0.019, -1.165, -0.076],
  [-0.751, 2.395, 1.040, 0.561, 0.459, 0.084, 0.288, 0.139, 0.087, -0.404, 0.126, 0.409, 0.359, 0.129, 0.168, 0.086, 0.040, 0.018, 0.492, -0.483],
  [-1.741, 1.453, 0.841, 0.443, 0.936, 0.292, 0.481, 0.197, -0.041, -0.010, -0.112, 0.249, -0.031, -0.071, 0.225, 0.105, -0.005, 0.036, 0.036, -0.099],
  [-3.117, 1.263, 0.797, 0.429, 1.595, 0.267, 0.340, 0.040, -0.508, 0.247, 0.069, 0.151, -0.138, -0.068, 0.203, 0.091, -0.042, 0.030, -0.192, -0.109],
];

const bf = new Float64Array(BID_NF);

// out[k - 1] = chance the pitching side takes at least k points with `suit`
// as trump (k = 1..4); out[4] = points the other side takes on average.
export function makeChances(hands: ArrayLike<number>, base: number, suit: number, out: Float64Array): boolean {
  if (!bidFeatures(hands, base, suit, bf)) return false;
  let prev = 1;
  let mine = 0;
  for (let k = 0; k < 4; k++) {
    const w = BID_W[k];
    let z = 0;
    for (let i = 0; i < BID_NF; i++) z += w[i] * bf[i];
    let p = 1 / (1 + Math.exp(-z));
    if (p > prev) p = prev; // "at least 3" can't be likelier than "at least 2"
    out[k] = p;
    prev = p;
    mine += p;
  }
  // Points in play: High, Low and Game (bar the odd tie), plus the Jack when
  // it was dealt: certain if I hold it, 18 in 46 otherwise.
  const total = 2.98 + (bf[4] ? 1 : 18 / 46);
  out[4] = Math.max(0, total - mine);
  return true;
}

// What the bidder knows about the game beyond its own cards.
export type BidCtx = {
  us: number; // my side's score
  them: number;
  target: number;
  holder: number; // who holds the best bid so far: 1 partner, -1 an opponent, 0 nobody
  dealer: number; // who deals (and so bids last): 1 partner, -1 an opponent, 0 me or not known
};
const NO_CTX: BidCtx = { us: 0, them: 0, target: 21, holder: 0, dealer: 0 };

// Who deals, as `seat` sees it (seats 0..3, partners two apart).
export function dealerFor(seat: number, dealer: number): number {
  return seat === dealer ? 0 : (seat & 1) === (dealer & 1) ? 1 : -1;
}

const ch = new Float64Array(5);

// What pitching at `b` is worth in points per hand (mine minus theirs), from
// the chances in `ch`: make it and score what we took, miss and lose the bid;
// the other side keeps what it took either way.
function bidValue(b: number, ctx: BidCtx): number {
  const pm = ch[b - 1];
  let v = b * pm - b * (1 - pm) - ch[4];
  for (let k = b + 1; k <= 4; k++) v += ch[k - 1];
  if (ctx.holder <= 0) {
    // Only the pitching side can win the game, so the pitch is worth more
    // when it could take us out, or when it stops them going out.
    const need = ctx.target - ctx.us;
    if (need <= 4) v += TUNE.goOut * ch[Math.max(b, need, 1) - 1];
    if (ctx.target - ctx.them <= 4) v += TUNE.block;
  }
  return v;
}

// The suit to make trump after winning the pitch at `bid`: the one most likely
// to make it (and, between equals, to take the most points).
export function trumpFor(hands: ArrayLike<number>, base: number, bid: number): number {
  const k = bid >= 4 ? 3 : bid < 2 ? 1 : bid - 1;
  let suit = 0;
  let best = -1;
  for (let x = 0; x < 4; x++) {
    if (!makeChances(hands, base, x, ch)) continue;
    const v = ch[k] + 0.01 * (ch[0] + ch[1] + ch[2] + ch[3]);
    if (v > best + 1e-9) {
      best = v;
      suit = x;
    }
  }
  return suit;
}

// `high` is the best bid so far (1 if none). Returns 0 for pass.
//
// For each suit it could make trump, the bot works out how likely the hand is
// to take 2, 3 and 4 points (makeChances) and from that what pitching at each
// level is worth. It bids when the cheapest bid open to it beats passing. With
// bidders still to come it bids higher than it must when the hand can stand
// it, so an opponent can't take the pitch for one more; the last bidder bids
// the minimum. It never volunteers 5, which needs every trick.
export function mediumBid(
  hands: ArrayLike<number>,
  base: number,
  high: number,
  forced: boolean,
  last: boolean,
  why?: Why,
  ctx: BidCtx = NO_CTX,
): number {
  // The dealer (last to speak) may take the bid at the number it stands at.
  const take = last && high >= 2 && TUNE.dealerTake > 0;
  const b0 = take ? high : Math.max(2, high + 1);
  const open = b0 <= 4 ? b0 : 4; // level to judge the hand at when no bid is open
  let suit = -1;
  let v0 = -Infinity;
  for (let x = 0; x < 4; x++) {
    if (!makeChances(hands, base, x, ch)) continue;
    const v = bidValue(open, ctx);
    if (v > v0 + 1e-9) {
      v0 = v;
      suit = x;
    }
  }
  makeChances(hands, base, suit, ch);
  const pass = take
    ? ctx.holder > 0
      ? TUNE.takePartner
      : TUNE.takeOpp
    : ctx.holder > 0
      ? TUNE.passPartner
      : ctx.holder < 0
        ? TUNE.passOpp
        : TUNE.passNone;
  let bid = 0;
  if (b0 <= 4 && v0 > pass) {
    bid = b0;
    if (!last) {
      for (let b = 4; b > b0; b--) {
        if (ch[b - 1] >= (b === 4 ? TUNE.jumpMake4 : TUNE.jumpMake) && bidValue(b, ctx) > pass + TUNE.jumpEdge) {
          bid = b;
          break;
        }
      }
    }
  } else if (forced) {
    bid = 2;
  }
  // An opposing dealer can take my bid at its number, and takes a low one far
  // more often. So weigh each number by the chance it is left to me: a 3 that
  // usually stands can be worth more than a 2 that is usually taken.
  let guarded = false;
  if (bid && bid < 4 && !last && ctx.dealer < 0 && ctx.holder <= 0 && TUNE.guard > 0) {
    const kept = (b: number) => {
      const p = TUNE.guard * (b <= 2 ? TUNE.steal2 : b === 3 ? TUNE.steal3 : TUNE.steal4);
      return (1 - p) * bidValue(b, ctx) + p * TUNE.stolen;
    };
    let top = kept(bid);
    for (let b = bid + 1; b <= 4; b++) {
      if (ch[b - 1] < TUNE.guardMake) break;
      const v = kept(b);
      if (v > top + 1e-9) {
        top = v;
        bid = b;
        guarded = true;
      }
    }
  }
  if (why) {
    const at = bid || open;
    const d = `${suitGlyph(suit)} as trump: ${Math.round(100 * ch[at - 1])}% to make ${at}${
      guarded ? ", and the dealer could take a lower bid" : ""
    }`;
    why.reason = bid
      ? forced && !(v0 > pass)
        ? `dealer is stuck, forced 2 (${d})`
        : d
      : b0 > 4
        ? `${d}, and it would take 5`
        : `${d}, not worth the risk`;
  }
  return bid;
}

// ---------------------------------------------------------------------------
// Card play
// ---------------------------------------------------------------------------

// Chance `seat` holds at least one of the unseen cards in `mask` of `suit`.
function pAny(s: Sim, seat: number, mask: number, suit: number): number {
  if (!mask || (s.voids[seat] >> suit) & 1) return 0;
  const p = holdP[seat];
  if (p <= 0) return 0;
  return 1 - Math.pow(1 - p, popcount(mask));
}

function willRuff(value: number): number {
  const w = TUNE.ruffBase + TUNE.ruffPerPoint * value;
  return w < 0.3 ? 0.3 : w > 0.9 ? 0.9 : w;
}

// Chance `seat` can and will beat `card`, which currently wins a trick led in `lead`.
function pBeatBy(s: Sim, seat: number, card: number, lead: number, trump: number, value: number): number {
  const suit = (card / 13) | 0;
  const rank = card % 13;
  if (suit === trump) return pAny(s, seat, unseen[trump] & above(rank), trump);
  const higher = pAny(s, seat, unseen[lead] & above(rank), lead);
  const ruff = pAny(s, seat, unseen[trump], trump) * willRuff(value);
  return 1 - (1 - higher) * (1 - ruff);
}

// `forceSuit` >= 0 makes an opening lead come from that suit (the Hard bot
// uses it to try each candidate trump).
export function mediumCard(s: Sim, me: number, why?: Why, forceSuit = -1): number {
  const b = me * 4;
  const h = s.hands;
  const opening = s.trump < 0;
  const T = opening ? (forceSuit >= 0 ? forceSuit : trumpFor(h, b, s.bid)) : s.trump;

  legalMasks(s, me, scratchLegal);
  if (opening) {
    for (let x = 0; x < 4; x++) if (x !== T) scratchLegal[x] = 0;
    if (!scratchLegal[T]) legalMasks(s, me, scratchLegal); // no card in that suit: anything
  }
  let nAllowed = 0; // by the rules, before any lead is ruled out as pointless
  for (let x = 0; x < 4; x++) nAllowed += popcount(scratchLegal[x]);
  if (s.n === 0 && TUNE.topFirst) {
    for (let x = 0; x < 4; x++) {
      let m = scratchLegal[x];
      while (m) {
        const r = loBit(m);
        m &= m - 1;
        if (dominatedLead(s, me, x * 13 + r, T)) scratchLegal[x] &= ~(1 << r);
      }
    }
  }
  let nLegal = 0;
  let onlyCard = -1;
  for (let x = 0; x < 4; x++) {
    const m = scratchLegal[x];
    if (m) {
      nLegal += popcount(m);
      onlyCard = x * 13 + loBit(m);
    }
  }
  if (nLegal === 1) {
    if (why) why.reason = `${cardText(onlyCard)}, the only ${nAllowed > 1 ? "sensible" : "legal"} card`;
    return onlyCard;
  }

  // What I can't see, and how likely each other seat is to hold any one of it.
  let U = 0;
  for (let x = 0; x < 4; x++) {
    unseen[x] = ALL13 & ~s.played[x] & ~h[b + x];
    U += popcount(unseen[x]);
  }
  let inPlayOthers = 0;
  for (let j = 0; j < 4; j++) {
    if (j === me) {
      holdP[j] = 0;
      continue;
    }
    let uj = 0;
    for (let x = 0; x < 4; x++) if (!((s.voids[j] >> x) & 1)) uj += popcount(unseen[x]);
    holdP[j] = uj > 0 ? Math.min(1, s.left[j] / uj) : 0;
    if (!((s.voids[j] >> T) & 1)) inPlayOthers += s.left[j];
  }
  // Chance one particular unseen trump is in somebody's hand (not in the stock).
  const q = U > 0 ? Math.min(1, inPlayOthers / U) : 0;

  const o1 = (me + 1) & 3;
  const o2 = (me + 3) & 3;
  const partner = (me + 2) & 3;
  const myT = h[b + T];
  const nT = popcount(myT);
  const myLowT = myT ? loBit(myT) : 13;
  const oppsMayTrump =
    unseen[T] !== 0 && !(((s.voids[o1] >> T) & 1) === 1 && ((s.voids[o2] >> T) & 1) === 1);
  const cardsInHand = s.left[me];
  const jackUnseen = (unseen[T] >> R_JACK) & 1;

  // Chance a trump of `rank` ends up being Low, given the lowest trump already
  // on the table / taken is `floor`.
  const pIsLow = (rank: number, floor: number): number => {
    if (rank >= floor) return 0;
    if (myT & below(rank)) return 0; // I hold a lower one myself
    return Math.pow(1 - q, popcount(unseen[T] & below(rank)));
  };

  // What keeping a plain (non-trump) card is worth for the rest of the hand.
  const holdSide = (card: number): number => {
    const suit = (card / 13) | 0;
    const r = card % 13;
    const boss = (unseen[suit] & above(r)) === 0;
    let v: number;
    if (r === R_TEN) v = boss ? 0.1 : TUNE.tenHold;
    else if (boss && r >= R_JACK) v = (0.1 + PIPS[r] * TUNE.pip * 0.5) * (oppsMayTrump ? 0.6 : 1);
    else v = 0.004 * r + PIPS[r] * TUNE.pip * 0.3;
    // Throwing a singleton opens a suit I can then trump or discard on.
    if (nT > 0 && popcount(h[b + suit]) === 1 && !boss) v -= 0.03;
    return v;
  };
  // What keeping this card is worth for the rest of the hand.
  const hold = (card: number): number => {
    if (cardsInHand <= 1) return 0;
    const suit = (card / 13) | 0;
    const r = card % 13;
    if (suit !== T) return holdSide(card);
    const boss = (unseen[T] & above(r)) === 0;
    if (r === R_JACK) {
      let save = boss
        ? 0.92
        : Math.min(0.9, TUNE.jackSave + 0.12 * (nT - 1) + (myT >> (R_JACK + 1) ? 0.15 : 0));
      if (!boss && TUNE.jackPatience) {
        // If neither opponent holds a higher trump the Jack is safe whenever
        // it is played, so waiting can only do better than playing it now.
        const up = unseen[T] & above(r);
        const safe = (1 - pAny(s, o1, up, T)) * (1 - pAny(s, o2, up, T));
        save = Math.max(save, safe + (1 - safe) * 0.3);
      }
      return 2 * save - 1;
    }
    const plain = boss
      ? oppsMayTrump
        ? TUNE.bossTrump
        : TUNE.bossTrumpNoOpp
      : TUNE.trump + TUNE.trumpPerRank * r + (r === R_TEN ? 0.05 : 0);
    if (r === myLowT) {
      const pl = pIsLow(r, s.loRank);
      if (pl > 0) {
        const save = boss ? 0.92 : Math.min(0.9, TUNE.lowSave + TUNE.lowSavePer * (nT - 1));
        return (2 * save - 1) * pl + (TUNE.lowRuff ? plain : 0.05);
      }
    }
    return plain;
  };

  let bestCard = -1;
  let bestScore = -Infinity;
  let bestP = 0;

  if (s.n === 0) {
    // ---------------- leading ----------------
    const lowerOut = unseen[T] & below(Math.min(s.loRank, myLowT));
    const fallLow = lowerOut ? 0.5 * (1 - Math.pow(1 - q, popcount(lowerOut))) : 0;
    const fallJackOpp = jackUnseen ? (pAny(s, o1, 1 << R_JACK, T) + pAny(s, o2, 1 << R_JACK, T)) * 0.6 : 0;
    const fallJackPartner = jackUnseen ? pAny(s, partner, 1 << R_JACK, T) * 0.6 : 0;
    const onlyPartnerHasTrump =
      !oppsMayTrump && unseen[T] !== 0 && !((s.voids[partner] >> T) & 1) && nT < cardsInHand;

    for (let x = 0; x < 4; x++) {
      let m = scratchLegal[x];
      while (m) {
        const r = loBit(m);
        m &= m - 1;
        const card = x * 13 + r;
        let score: number;
        let pWe: number;
        if (x === T) {
          const up = unseen[T] & above(r);
          const pWin = (1 - pAny(s, o1, up, T)) * (1 - pAny(s, o2, up, T));
          pWe = pWin + (1 - pWin) * pAny(s, partner, up, T) * 0.5;
          const own = PIPS[r] * TUNE.pip + (r === R_JACK ? 1 : 0) + pIsLow(r, s.loRank);
          score =
            (2 * pWe - 1) * own +
            pWe * (fallJackOpp + fallJackPartner + fallLow + 2 * TUNE.pip) -
            (1 - pWe) * (fallJackPartner + 0.5 * fallLow + 2 * TUNE.pip);
          if (up === 0 && oppsMayTrump) score += TUNE.drawBonus;
          if (onlyPartnerHasTrump) score -= TUNE.stripPartner;
        } else {
          const own = PIPS[r] * TUNE.pip + 2 * TUNE.pip;
          const up = unseen[x] & above(r);
          const w = willRuff(own + 0.07);
          const b1 = 1 - (1 - pAny(s, o1, up, x)) * (1 - pAny(s, o1, unseen[T], T) * w);
          const b2 = 1 - (1 - pAny(s, o2, up, x)) * (1 - pAny(s, o2, unseen[T], T) * w);
          const pWin = (1 - b1) * (1 - b2);
          const rescue = Math.min(1, pAny(s, partner, up, x) + pAny(s, partner, unseen[T], T) * 0.5);
          pWe = pWin + (1 - pWin) * rescue * 0.4;
          score = (2 * pWe - 1) * own;
        }
        score += TUNE.lead * pWe - hold(card);
        if (score > bestScore + 1e-9) {
          bestScore = score;
          bestCard = card;
          bestP = pWe;
        }
      }
    }
    if (why) {
      const suit = (bestCard / 13) | 0;
      const boss = (unseen[suit] & above(bestCard % 13)) === 0;
      const what = opening
        ? `opening lead makes ${suitGlyph(T)} trump`
        : suit === T
          ? boss
            ? "lead the top trump to pull trumps"
            : "lead trump"
          : boss
            ? "cash a winner"
            : "nothing safe to cash, lead low";
      why.reason = `${what}: ${cardText(bestCard)} (${Math.round(bestP * 100)}% to hold the trick)`;
    }
    return bestCard;
  }

  // ---------------- following ----------------
  const lead = (s.tCard[0] / 13) | 0;
  const winCard = s.tCard[s.best];
  const winSeat = s.tSeat[s.best];
  const partnerWinning = winSeat === partner;
  let basePips = 0;
  let baseJack = 0;
  let baseLow = 13;
  for (let i = 0; i < s.n; i++) {
    const c = s.tCard[i];
    basePips += PIPS[c % 13];
    if (((c / 13) | 0) === T) {
      if (c % 13 === R_JACK) baseJack = 1;
      if (c % 13 < baseLow) baseLow = c % 13;
    }
  }
  // Seats still to play after me.
  const after: number[] = [];
  for (let i = s.n + 1; i < 4; i++) after.push((s.leader + i) & 3);
  const partnerAfter = after.indexOf(partner) >= 0;

  let bestWins = false;
  for (let x = 0; x < 4; x++) {
    let m = scratchLegal[x];
    while (m) {
      const r = loBit(m);
      m &= m - 1;
      const card = x * 13 + r;
      const isT = x === T;
      const lowRank = isT && r < baseLow ? r : baseLow;
      // The lowest trump in the trick may be Low; if it is somebody else's
      // card, my own lower trumps don't rule it out — only unseen ones do.
      let lowVal = 0;
      if (lowRank < s.loRank) {
        lowVal =
          isT && r === lowRank
            ? pIsLow(r, s.loRank)
            : myT & below(lowRank)
              ? 0
              : Math.pow(1 - q, popcount(unseen[T] & below(lowRank)));
      }
      const V = (basePips + PIPS[r]) * TUNE.pip + (baseJack || (isT && r === R_JACK) ? 1 : 0) + lowVal;

      const wins = beatsBest(s, card);
      let pWe: number;
      if (wins || partnerWinning) {
        const top = wins ? card : winCard;
        pWe = 1;
        for (const j of after) if (j !== partner) pWe *= 1 - pBeatBy(s, j, top, lead, T, V);
      } else {
        pWe = partnerAfter ? 0.7 * pBeatBy(s, partner, winCard, lead, T, 1) : 0;
      }
      let score = (2 * pWe - 1) * V + TUNE.lead * pWe - hold(card);
      // A trump that neither wins this trick nor gives up Low is thrown away:
      // keeping it can win a later trick. Charge for that beyond hold(), which
      // prices a trump as if it would always be played well later.
      if (isT && !wins && r !== R_JACK && lowVal === 0) score -= TUNE.wasteTrump;
      if (score > bestScore + 1e-9) {
        bestScore = score;
        bestCard = card;
        bestP = pWe;
        bestWins = wins;
      }
    }
  }
  if (why) {
    const r = bestCard % 13;
    const isT = ((bestCard / 13) | 0) === T;
    const points = PIPS[r] >= 10 || (isT && r === R_JACK);
    const pct = `${Math.round(bestP * 100)}%`;
    why.reason = bestWins
      ? after.length === 0
        ? `take the trick with ${cardText(bestCard)}`
        : `${cardText(bestCard)} to win the trick (${pct} it holds)`
      : partnerWinning
        ? points
          ? `feed ${cardText(bestCard)} to partner's trick (${pct} it holds)`
          : `${cardText(bestCard)} under partner's winner`
        : `can't win it cheaply, throw ${cardText(bestCard)}`;
  }
  return bestCard;
}
