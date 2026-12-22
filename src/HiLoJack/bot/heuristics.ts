import type { Action, Bid, BotLevel, Card, GameState, LegacyBotLevel, PlayedCard, Seat, Suit } from "../engine/types";
import { DEFAULT_BOT_LEVEL, asBotLevel, botLevelOf, partnerOf, teamOf } from "../engine/types";
import { legalPlays, rankValue } from "../engine/rules";
import { idToCard, makeRng, seatIndex } from "./sim";
import { observe, observeBidding } from "./observe";
import { type Why, dealerFor, mediumBid, mediumCard } from "./medium";
import { HARD_DEFAULTS, hardBid, hardCard } from "./hard";
import { likelyDeals } from "./solver";
import { LEVELS, type Skill } from "./skill";

// Ten strengths (state.botLevel, 1..10; the dials behind them are in skill.ts).
// A bot chooses in one of three ways:
//   simple rules  — the original "v0" rules in this file: no memory, no point sense;
//   counting      — medium.ts: counts cards and weighs every legal card by what the
//                   trick is worth and how likely our side is to take it;
//   looking ahead — hard.ts: imagines the hidden hands many times and plays each
//                   option forward before choosing.
// pickBid / pickCard / pickAction below are the simple rules and are kept as
// they were; nextBotAction is what the drivers call and it honours the level.

function suitStrength(hand: Card[], suit: Suit): number {
  const inSuit = hand.filter((c) => c.suit === suit);
  let s = inSuit.length;
  for (const c of inSuit) {
    if (c.rank === "A") s += 2;
    else if (c.rank === "K") s += 1.5;
    else if (c.rank === "Q") s += 1;
    else if (c.rank === "J") s += 0.8;
    else if (c.rank === 10) s += 0.5;
  }
  return s;
}

const GLYPH: Record<Suit, string> = { C: "\u2663", D: "\u2666", H: "\u2665", S: "\u2660" };
function cardStr(c: Card): string {
  return `${c.rank}${GLYPH[c.suit]}`;
}

export type Reasoned<T> = { pick: T; reason: string };

export function pickBid(state: GameState, seat: Seat): Bid {
  return pickBidWithReason(state, seat).pick;
}

export function pickBidWithReason(state: GameState, seat: Seat): Reasoned<Bid> {
  if (state.phase.kind !== "bidding") return { pick: "pass", reason: "not bidding" };
  if (state.phase.turn !== seat) return { pick: "pass", reason: "not my turn" };

  // Dealer-stuck rule: dealer cannot pass after 3 passes
  const priorBids = state.phase.bids;
  const numPrior = Object.keys(priorBids).length;
  const allPriorPassed = Object.values(priorBids).every((b) => b === "pass");
  const isDealerStuck = seat === state.dealerSeat && numPrior === 3 && allPriorPassed;

  const hand = state.hands[seat];
  const suits: Suit[] = ["C", "D", "H", "S"];
  const strengths = suits.map((s) => suitStrength(hand, s));
  const best = Math.max(...strengths);
  const bestSuit = suits[strengths.indexOf(best)];
  const desc = `best suit ${GLYPH[bestSuit]} strength ${best.toFixed(1)}`;

  const priorNumeric = Object.values(priorBids).filter((b) => b !== "pass") as number[];
  const high = priorNumeric.length ? Math.max(...priorNumeric) : 1;

  // Thresholds (conservative — v0 bots will rarely bid 4 or 5). The dealer
  // may take the bid at the number it stands at; everyone else must beat it.
  const isDealer = seat === state.dealerSeat;
  const can = (level: number) => (isDealer ? high <= level : high < level);
  const call = (level: number) => (isDealer && high >= 2 ? high : level);
  if (best >= 9 && can(4)) return { pick: call(4) as Bid, reason: `${desc} >= 9` };
  if (best >= 7 && can(3)) return { pick: call(3) as Bid, reason: `${desc} >= 7` };
  if (best >= 5 && can(2)) return { pick: call(2) as Bid, reason: `${desc} >= 5` };
  if (isDealerStuck) return { pick: 2, reason: `dealer stuck, forced 2 (${desc})` };
  if (best >= 5) return { pick: "pass", reason: `${desc} but high bid already ${high}` };
  return { pick: "pass", reason: `${desc} < 5` };
}

// Pick the bot's preferred trump suit (used by the opening-lead heuristic since
// the first card determines trump under our house rule).
export function pickTrump(state: GameState, seat: Seat): Suit {
  const hand = state.hands[seat];
  const suits: Suit[] = ["C", "D", "H", "S"];
  let best: Suit = "S";
  let bestScore = -1;
  for (const s of suits) {
    const score = suitStrength(hand, s);
    if (score > bestScore) {
      best = s;
      bestScore = score;
    }
  }
  return best;
}

// "Strength" of a card given a lead suit and trump — higher = stronger play.
// Trumps always beat the lead suit; non-trumps off-suit can't win (sluff).
function strengthInTrick(card: Card, leadSuit: Suit, trump: Suit): number {
  if (card.suit === trump) return 100 + rankValue(card.rank);
  if (card.suit === leadSuit) return rankValue(card.rank);
  return -1;
}

function currentWinnerOfPartial(trick: PlayedCard[], trump: Suit): { seat: Seat; strength: number } | null {
  if (trick.length === 0) return null;
  const leadSuit = trick[0].card.suit;
  let best: { seat: Seat; strength: number } | null = null;
  for (const p of trick) {
    const s = strengthInTrick(p.card, leadSuit, trump);
    if (s < 0) continue;
    if (!best || s > best.strength) best = { seat: p.seat, strength: s };
  }
  return best;
}

export function pickCard(state: GameState, seat: Seat): Card {
  return pickCardWithReason(state, seat).pick;
}

// The card to part with when a card is only being given away: a plain card
// before a trump (a trump can still win a trick later), and among those the
// lowest, with a ten counted above the ace (a ten is worth the most toward
// Game) and the Jack of trump above every other trump (it is a point itself).
// No player who knows the rules throws a small trump or a ten under a trick
// that is already lost while a small plain card is there to throw instead.
function throwOrder(c: Card, trump: Suit | null): number {
  const v = c.rank === 10 ? 12.5 : rankValue(c.rank);
  if (c.suit !== trump) return v;
  return 100 + (c.rank === "J" ? 12.5 : v);
}

function cheapest(cards: Card[], trump: Suit | null): Card {
  return [...cards].sort((a, b) => throwOrder(a, trump) - throwOrder(b, trump))[0];
}

// How a follow card relates to the trick: following, trumping in, or sluffing.
function followKind(card: Card, leadSuit: Suit, trump: Suit): string {
  if (card.suit === leadSuit) return leadSuit === trump ? "follow trump" : "follow suit";
  if (card.suit === trump) return "trump in";
  return "sluff";
}

export function pickCardWithReason(state: GameState, seat: Seat): Reasoned<Card> {
  if (state.phase.kind !== "playing") {
    throw new Error(`pickCard called in phase ${state.phase.kind}`);
  }
  const hand = state.hands[seat];
  const trumpMaybe = state.phase.trump;
  const trick = state.phase.trick.cards;

  // SPECIAL: opening lead of the hand. Trump is not yet set — whatever we play
  // here BECOMES trump. Pick the highest card of our strongest suit so that:
  //   (a) trump lands in our best suit,
  //   (b) we likely win the first trick (capturing High and Game-pip lead),
  //   (c) we start "pulling trumps" out of opponents' hands.
  if (trick.length === 0 && trumpMaybe === null) {
    const preferred = pickTrump(state, seat);
    const inSuit = hand.filter((c) => c.suit === preferred);
    const pool = inSuit.length > 0 ? inSuit : hand;
    const pick = [...pool].sort((a, b) => rankValue(b.rank) - rankValue(a.rank))[0];
    return {
      pick,
      reason: `opening lead sets trump ${GLYPH[pick.suit]}: highest of strongest suit`,
    };
  }

  const trump = trumpMaybe as Suit; // safe past the first-card check
  const legal = legalPlays(hand, trick, trump);
  if (legal.length === 0) throw new Error("no legal plays");
  const only = legal.length === 1 ? " (only legal card)" : "";

  // 1) Leading a non-opening trick: if we hold trumps, lead the HIGHEST trump
  //    (per Elan's note "play trumps from highest to lowest"). This pulls
  //    trumps out of opponents' hands. If we have no trump, lead the lowest
  //    non-trump (save what little we have).
  if (trick.length === 0) {
    const myTrumps = legal.filter((c) => c.suit === trump);
    if (myTrumps.length > 0) {
      const pick = [...myTrumps].sort((a, b) => rankValue(b.rank) - rankValue(a.rank))[0];
      return { pick, reason: `lead highest trump to pull trumps${only}` };
    }
    return { pick: cheapest(legal, trump), reason: `no trump left, lead lowest${only}` };
  }

  // 2) Following: check who's currently winning the trick
  const leadSuit = trick[0].card.suit;
  const current = currentWinnerOfPartial(trick, trump);
  const winningCard = current ? trick.find((p) => p.seat === current.seat)?.card : undefined;

  // If partner is currently winning, dump the cheapest legal card (don't overtake them)
  if (current && teamOf(current.seat) === teamOf(seat)) {
    const pick = cheapest(legal, trump);
    return {
      pick,
      reason: `${followKind(pick, leadSuit, trump)}, lowest — partner winning${only}`,
    };
  }

  // Otherwise — opponent is winning (or no winner yet). Try to overtake with the
  // LOWEST winning card we have; else dump our lowest card.
  const candidates = legal.map((c) => ({
    card: c,
    strength: strengthInTrick(c, leadSuit, trump),
  }));
  const winning = candidates.filter((m) => current === null || m.strength > current.strength);
  if (winning.length > 0) {
    winning.sort((a, b) => a.strength - b.strength);
    const pick = winning[0].card;
    const beat = winningCard ? ` to beat ${cardStr(winningCard)}` : "";
    return {
      pick,
      reason: `${followKind(pick, leadSuit, trump)}, lowest winner${beat}${only}`,
    };
  }
  const pick = cheapest(legal, trump);
  const vs = winningCard ? `can't beat ${cardStr(winningCard)}` : "can't win";
  return { pick, reason: `${followKind(pick, leadSuit, trump)}, lowest — ${vs}${only}` };
}

// Top-level dispatcher: given a current state, what action (if any) should a bot
// occupying `seat` take right now?
//
// Returns `null` if it's not this bot's turn. The caller is responsible for
// debouncing so this doesn't fire repeatedly on identical state.
export function pickAction(state: GameState, seat: Seat): Action | null {
  return pickActionWithReason(state, seat)?.action ?? null;
}

export function pickActionWithReason(
  state: GameState,
  seat: Seat,
): { action: Action; reason: string } | null {
  switch (state.phase.kind) {
    case "bidding": {
      if (state.phase.turn !== seat) return null;
      const r = pickBidWithReason(state, seat);
      return { action: { type: "BID", seat, bid: r.pick }, reason: r.reason };
    }
    case "playing": {
      const trick = state.phase.trick;
      // After 4 cards have been played, RESOLVE_TRICK advances; any bot can fire it.
      if (trick.cards.length === 4) return { action: { type: "RESOLVE_TRICK" }, reason: "trick complete" };
      const turnSeat: Seat =
        trick.cards.length === 0
          ? trick.leader
          : ({ N: "E", E: "S", S: "W", W: "N" } as Record<Seat, Seat>)[
              trick.cards[trick.cards.length - 1].seat
            ];
      if (turnSeat !== seat) return null;
      const r = pickCardWithReason(state, seat);
      return { action: { type: "PLAY_CARD", seat, card: r.pick }, reason: r.reason };
    }
    case "scoring":
      // Any bot can fire the SCORE_HAND commit once.
      if (!state.phase.applied) return { action: { type: "SCORE_HAND" }, reason: "hand over" };
      return null;
    default:
      return null;
  }
}

// The Hard bot's imagined deals come from a random generator seeded by the
// position, so the same position always gets the same answer (replays, tests
// and "Replay hand" stay reproducible) while different positions differ.
function decisionSeed(state: GameState, seat: Seat): number {
  let h = (state.randomSeed ^ 0x9e3779b9) >>> 0;
  const mix = (n: number) => {
    h = Math.imul(h ^ n, 0x85ebca6b) >>> 0;
    h ^= h >>> 13;
  };
  mix(state.handsPlayed + 1);
  mix(seatIndex(seat) + 11);
  if (state.phase.kind === "bidding") mix(Object.keys(state.phase.bids).length + 101);
  if (state.phase.kind === "playing") mix(state.phase.handLog.length * 4 + state.phase.trick.cards.length + 1001);
  return h >>> 0;
}

// What a bot of the given skill does at `seat` right now (null: not its turn).
// Everything past the simple rules sees only the seat's own cards and the
// public record of the hand (observe.ts), never state.hands of another seat.
export function pickActionWithSkill(
  state: GameState,
  seat: Seat,
  k: Skill,
): { action: Action; reason: string } | null {
  const base = pickActionWithReason(state, seat);
  if (!base) return base;
  if (base.action.type !== "BID" && base.action.type !== "PLAY_CARD") return base;
  if (k.slip >= 1) return base;
  // Which way of choosing decides this one.
  const seed = decisionSeed(state, seat);
  const dice = makeRng((seed ^ 0x51ed270b) >>> 0);
  if (dice() < k.slip) return base;
  const looks = k.look >= 1 || dice() < k.look;
  const why: Why = { reason: "" };
  if (state.phase.kind === "bidding") {
    const view = observeBidding(state, seat);
    const b = looks
      ? hardBid(view, makeRng(seed), why, { ...HARD_DEFAULTS, worlds: k.worlds, bidWorlds: k.bidWorlds })
      : mediumBid(view.hand, 0, view.high, view.forced, view.last, why, {
          us: view.score[view.me & 1],
          them: view.score[(view.me & 1) ^ 1],
          target: view.target,
          holder: view.highSeat < 0 ? 0 : (view.highSeat & 1) === (view.me & 1) ? 1 : -1,
          dealer: dealerFor(view.me, view.dealer),
        });
    return { action: { type: "BID", seat, bid: b === 0 ? "pass" : (b as Bid) }, reason: why.reason };
  }
  if (state.phase.kind === "playing") {
    const obs = observe(state, seat);
    const me = seatIndex(seat);
    let id: number;
    if (!looks) {
      id = mediumCard(obs, me, why);
    } else {
      const opts = { ...HARD_DEFAULTS, worlds: k.worlds, bidWorlds: k.bidWorlds };
      const reads =
        k.read > 0 &&
        obs.trump >= 0 &&
        legalPlays(state.hands[seat], state.phase.trick.cards, state.phase.trump).length > 1;
      const deals = reads
        ? likelyDeals(
            state,
            seat,
            {
              candidates: k.candidates, kept: k.worlds, minEffective: k.candidates / 5, chains: 4, burn: 200, moves: 50,
              worlds: 0, bidWorlds: 0, agreePlay: k.read, agreeBid: k.read,
            },
            makeRng((seed ^ 0x2545f491) >>> 0),
          )
        : undefined;
      id = hardCard(obs, me, makeRng(seed), why, opts, deals);
    }
    return { action: { type: "PLAY_CARD", seat, card: idToCard(id) }, reason: why.reason };
  }
  return base;
}

// What a bot at `level` does at `seat` right now (null: not its turn). The old
// level names are still taken ("hard" = the top of the scale).
export function pickActionAtLevel(
  state: GameState,
  seat: Seat,
  level: BotLevel | LegacyBotLevel,
): { action: Action; reason: string } | null {
  return pickActionWithSkill(state, seat, LEVELS[asBotLevel(level) ?? DEFAULT_BOT_LEVEL]);
}

// Helper used by the drivers: of the set of bot seats, find the first one
// that has a useful action right now. We collapse RESOLVE_TRICK / SCORE_HAND
// (which any seat can do) to the first bot in the set. `level` defaults to the
// table's setting.
export function nextBotAction(
  state: GameState,
  botSeats: ReadonlySet<Seat>,
  level: BotLevel = botLevelOf(state),
): { seat: Seat; action: Action; reason: string } | null {
  if (botSeats.size === 0) return null;
  // Try each bot — for whose-turn actions, only the right seat returns non-null;
  // for global actions (RESOLVE_TRICK / SCORE_HAND), any bot will return them.
  for (const seat of botSeats) {
    const r = pickActionAtLevel(state, seat, level);
    if (r) return { seat, action: r.action, reason: r.reason };
  }
  return null;
}

// Stable, deterministic uid for a bot at a given seat in a given game.
// Re-mounting the host's tab regenerates the same uid → /players claim is a no-op.
export function botUid(gameId: string, seat: Seat): string {
  return `bot-${seat}-${gameId}`;
}

// Bots have names, not compass seats: across = Alice, left = Bob, right =
// Charlie (as seen from South, the practice-mode human). S gets Dana online.
export const BOT_NAMES: Record<Seat, string> = { N: "Alice", W: "Bob", E: "Charlie", S: "Dana" };

export function botNickname(seat: Seat): string {
  return BOT_NAMES[seat];
}

// Re-export some engine bits so tests can use them without a separate import
export { legalPlays, partnerOf };
