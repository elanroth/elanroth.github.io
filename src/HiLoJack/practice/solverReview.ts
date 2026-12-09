// Judging a move against the solver's advice, for the "Reveal after" setting:
// once you have bid or played, was it the best move, and if not, which one was?
// Plain functions, no React, so they can be tested on their own.

import type { Bid, Card, Suit } from "../engine/types";
import type { Advice } from "../bot/solver";

// A card is right when it is worth within this much of the best card. Bids are
// valued by simulated play, which is noisier, so they get more room.
export const CARD_TOLERANCE = 0.05;
export const BID_TOLERANCE = 0.1;

export type Move = { kind: "play"; card: Card } | { kind: "bid"; bid: Bid };

export type Review =
  | { kind: "play"; right: boolean; behind: number; pick: Card; best: Card; text: string }
  | { kind: "bid"; right: boolean; behind: number; pick: Bid; best: Bid; text: string };

const GLYPH: Record<Suit, string> = { C: "♣", D: "♦", H: "♥", S: "♠" };

export function cardName(c: Card): string {
  return `${c.rank}${GLYPH[c.suit]}`;
}

const sameCard = (a: Card, b: Card) => a.suit === b.suit && a.rank === b.rank;
const by = (behind: number) => behind.toFixed(1);
// A hair of slack so a value that is exactly on the tolerance counts as right.
const EPS = 1e-9;

// null when there is nothing to judge: no advice, advice about the other kind of
// decision, a forced card (fewer than two to choose from), a bid advice with no
// deals solved yet, or a move the advice does not list.
export function reviewMove(advice: Advice | null | undefined, move: Move): Review | null {
  if (!advice) return null;
  if (move.kind === "play") {
    if (advice.kind !== "play" || advice.cards.length < 2) return null;
    const mine = advice.cards.find((c) => sameCard(c.card, move.card));
    if (!mine) return null;
    const best = advice.cards.reduce((b, c) => (c.value > b.value ? c : b));
    const behind = Math.max(0, best.value - mine.value);
    const right = behind <= CARD_TOLERANCE + EPS;
    return {
      kind: "play",
      right,
      behind,
      pick: mine.card,
      best: best.card,
      text: right ? "Best play" : `${cardName(best.card)} was better, by ${by(behind)}`,
    };
  }
  if (advice.kind !== "bid" || advice.solved <= 0 || advice.options.length < 2) return null;
  const mine = advice.options.find((o) => o.bid === move.bid);
  if (!mine) return null;
  const best = advice.options.reduce((b, o) => (o.value > b.value ? o : b));
  const behind = Math.max(0, best.value - mine.value);
  const right = behind <= BID_TOLERANCE + EPS;
  let text: string;
  if (right) text = mine.bid === "pass" ? "Pass was right" : `Bidding ${mine.bid} was right`;
  else text = best.bid === "pass" ? `Passing was better, by ${by(behind)}` : `Bidding ${best.bid} was better, by ${by(behind)}`;
  return { kind: "bid", right, behind, pick: mine.bid, best: best.bid, text };
}
