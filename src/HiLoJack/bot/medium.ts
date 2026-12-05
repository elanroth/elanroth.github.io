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
  bossTrump: 0.32, // keeping the highest outstanding trump
  bossTrumpNoOpp: 0.2, // ... once opponents are out of trump
  trump: 0.08, // keeping any other trump
  trumpPerRank: 0.012,
  drawBonus: 0.06, // leading the boss trump while opponents may hold trump
  stripPartner: 0.2, // leading trump when only partner can have any
  ruffBase: 0.3, // how readily an opponent spends a trump on a trick ...
  ruffPerPoint: 1.2, // ... rising with what the trick is worth
  // Bidding: expected points needed to bid 2 / 3 / 4 / 5.
  bid2: 1.5,
  bid3: 2.2,
  bid4: 3.3,
  bid5: 3.95,
  // 1: with bidders still to come, bid what the hand is worth; 0: always bid the minimum.
  jump: 1,
  jackPatience: 1, // 1: don't cash a Jack that a higher trump may still catch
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

// ---------------------------------------------------------------------------
// Bidding
// ---------------------------------------------------------------------------

// Expected points for the pitching side if `suit` is trump, judged from one
// hand alone. Of the 46 cards I can't see, 12 are with the opponents, 6 with
// partner and 28 are not in play at all — which is why a King is High most of
// the time and the Jack is often not even dealt.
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

export function bestTrump(hands: ArrayLike<number>, base: number): { suit: number; est: number } {
  let suit = 0;
  let est = -1;
  for (let s = 0; s < 4; s++) {
    const e = estimateSuit(hands, base, s);
    if (e > est + 1e-9) {
      est = e;
      suit = s;
    }
  }
  return { suit, est };
}

// The highest bid this hand is worth on its own (0 = not worth a bid).
export function bidLevel(est: number): number {
  return est >= TUNE.bid5 ? 5 : est >= TUNE.bid4 ? 4 : est >= TUNE.bid3 ? 3 : est >= TUNE.bid2 ? 2 : 0;
}

// `high` is the best bid so far (1 if none). Returns 0 for pass.
// A player with someone still to bid after them bids what the hand is worth,
// so an opponent can't take the pitch for one more; the last bidder just
// bids the minimum.
export function mediumBid(
  hands: ArrayLike<number>,
  base: number,
  high: number,
  forced: boolean,
  last: boolean,
  why?: Why,
): number {
  const { suit, est } = bestTrump(hands, base);
  // Never volunteer a moon bid by rule of thumb: it needs every trick.
  const level = Math.min(4, bidLevel(est));
  let bid = 0;
  if (level > high) bid = last || !TUNE.jump ? Math.max(2, high + 1) : level;
  else if (forced) bid = 2;
  if (why) {
    const d = `${suitGlyph(suit)} as trump looks worth ${est.toFixed(1)} points`;
    why.reason = bid
      ? forced && level <= high
        ? `dealer is stuck, forced 2 (${d})`
        : `${d}`
      : `${d}${high > 1 ? `, not enough to beat ${high}` : ""}`;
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
  const T = opening ? (forceSuit >= 0 ? forceSuit : bestTrump(h, b).suit) : s.trump;

  legalMasks(s, me, scratchLegal);
  if (opening) {
    for (let x = 0; x < 4; x++) if (x !== T) scratchLegal[x] = 0;
    if (!scratchLegal[T]) legalMasks(s, me, scratchLegal); // no card in that suit: anything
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
    if (why) why.reason = `${cardText(onlyCard)}, the only legal card`;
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

  // What keeping this card is worth for the rest of the hand.
  const hold = (card: number): number => {
    if (cardsInHand <= 1) return 0;
    const suit = (card / 13) | 0;
    const r = card % 13;
    if (suit === T) {
      const boss = (unseen[T] & above(r)) === 0;
      if (r === R_JACK) {
        let save = boss ? 0.92 : Math.min(0.9, 0.35 + 0.12 * (nT - 1) + (myT >> (R_JACK + 1) ? 0.15 : 0));
        if (!boss && TUNE.jackPatience) {
          // If neither opponent holds a higher trump the Jack is safe whenever
          // it is played, so waiting can only do better than playing it now.
          const up = unseen[T] & above(r);
          const safe = (1 - pAny(s, o1, up, T)) * (1 - pAny(s, o2, up, T));
          save = Math.max(save, safe + (1 - safe) * 0.3);
        }
        return 2 * save - 1;
      }
      if (r === myLowT) {
        const pl = pIsLow(r, s.loRank);
        if (pl > 0) {
          const save = boss ? 0.92 : Math.min(0.9, 0.35 + 0.1 * (nT - 1));
          return (2 * save - 1) * pl + 0.05;
        }
      }
      if (boss) return oppsMayTrump ? TUNE.bossTrump : TUNE.bossTrumpNoOpp;
      return TUNE.trump + TUNE.trumpPerRank * r + (r === R_TEN ? 0.05 : 0);
    }
    const boss = (unseen[suit] & above(r)) === 0;
    let v: number;
    if (r === R_TEN) v = boss ? 0.1 : -0.08;
    else if (boss && r >= R_JACK) v = (0.1 + PIPS[r] * TUNE.pip * 0.5) * (oppsMayTrump ? 0.6 : 1);
    else v = 0.004 * r + PIPS[r] * TUNE.pip * 0.3;
    // Throwing a singleton opens a suit I can then trump or discard on.
    if (nT > 0 && popcount(h[b + suit]) === 1 && !boss) v -= 0.03;
    return v;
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
      const score = (2 * pWe - 1) * V + TUNE.lead * pWe - hold(card);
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
