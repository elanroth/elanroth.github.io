import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { Action, GameState, Seat } from "../engine/types";
import { legalPlays } from "../engine/rules";
import type { Advice } from "../bot/solver";
import type { SolverReview } from "../view/shared/SkinProps";
import { isMyDecision, positionKey, type SolverMode, type SolverReply, type SolverView } from "./useSolver";
import { reviewMove, type Move, type Review } from "./solverReview";

// The "Reveal after" setting: notes each bid and card you make, waits for the
// solver to finish that position (useSolver keeps its worker going after you
// move), then says whether it was the best move.
//
// A verdict stays until your next decision begins, the hand ends, or the mode
// changes. If your next decision begins before the solver has finished, the
// move is judged on the solver's latest progress report (or not at all, if that
// is not usable); such a late verdict shows only its line of text, marked
// "Last move", and stays until you move again.

type Pending = { key: string; move: Move; hand: string };
export type Verdict = {
  review: Review;
  advice: Advice;
  late: string | null; // the decision that had already begun when it was settled
  hand: string;
};

const handOf = (s: GameState) => `${s.randomSeed}:${s.handsPlayed}`;

// The move `a` makes for `seat`, unless it is not theirs, not their turn, or
// forced (a single legal card).
function moveOf(state: GameState, seat: Seat, a: Action): Move | null {
  const ph = state.phase;
  if (!isMyDecision(state, seat)) return null;
  if (a.type === "BID" && a.seat === seat && ph.kind === "bidding") return { kind: "bid", bid: a.bid };
  if (a.type === "PLAY_CARD" && a.seat === seat && ph.kind === "playing") {
    const hand = state.hands[seat] ?? [];
    if (legalPlays(hand, ph.trick.cards, ph.trump).length < 2) return null;
    return { kind: "play", card: a.card };
  }
  return null;
}

function settle(p: Pending, reply: SolverReply | null, late: string | null): Verdict | null {
  if (!reply || reply.key !== p.key || !reply.advice) return null;
  const review = reviewMove(reply.advice, p.move);
  return review ? { review, advice: reply.advice, late, hand: p.hand } : null;
}

export type SolverReviewState = {
  note: (a: Action) => void; // call with every action the player dispatches
  checking: boolean;
  verdict: Verdict | null;
  skin: SolverReview | null | undefined; // the skin's `review` prop
};

export function useSolverReview(state: GameState, seat: Seat, mode: SolverMode, view: SolverView): SolverReviewState {
  const [pending, setPending] = useState<Pending | null>(null);
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const latest = useRef({ state, mode });
  latest.current = { state, mode };

  const note = useCallback(
    (a: Action) => {
      const { state: st, mode: m } = latest.current;
      if (m !== "after") return;
      if ((a.type !== "BID" && a.type !== "PLAY_CARD") || a.seat !== seat || !isMyDecision(st, seat)) return;
      setVerdict(null); // any move of yours retires the last verdict, a forced one too
      const move = moveOf(st, seat, a);
      const key = positionKey(st);
      if (!move || !key) return;
      // Settled by the layout effect below, before the browser paints, so an
      // answer that was ready before you moved shows no "checking…" flash.
      setPending({ key, move, hand: handOf(st) });
      setVerdict(null);
    },
    [seat],
  );

  const ph = state.phase;
  const live = ph.kind === "bidding" || ph.kind === "playing";
  const hand = handOf(state);
  const decision = mode === "after" && isMyDecision(state, seat) ? positionKey(state) : null;
  const reply = view.latest;

  useLayoutEffect(() => {
    if (mode !== "after" || !live) {
      setPending(null);
      setVerdict(null);
      return;
    }
    if (verdict && (verdict.hand !== hand || (decision !== null && decision !== verdict.late))) setVerdict(null);
    if (!pending) return;
    if (pending.hand !== hand) {
      setPending(null);
      return;
    }
    const late = decision !== null && decision !== pending.key;
    if (!late && !(reply && reply.key === pending.key && reply.done)) return; // still checking
    setPending(null);
    setVerdict(settle(pending, reply, late ? decision : null));
  }, [mode, live, hand, decision, reply, pending, verdict]);

  let skin: SolverReview | null | undefined;
  if (mode === "after") {
    if (pending) skin = { state: "checking", text: "checking…" };
    else if (verdict) {
      const r = verdict.review;
      const base = { state: r.right ? ("right" as const) : ("wrong" as const) };
      if (verdict.late) skin = { ...base, text: `Last move: ${r.text}` };
      else if (r.kind === "play") skin = { ...base, text: r.text, played: { card: r.pick, right: r.right }, best: r.right ? undefined : r.best };
      else skin = { ...base, text: r.text, bid: { pick: String(r.pick), best: String(r.best), right: r.right } };
    } else skin = null;
  }

  return { note, checking: mode === "after" && pending !== null, verdict: mode === "after" ? verdict : null, skin };
}
