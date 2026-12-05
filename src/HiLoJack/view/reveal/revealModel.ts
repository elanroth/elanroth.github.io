// Pure model + timing for the end-of-hand reveal window. No React.
// All three visual variants render the same RevealModel and step number.

import type { Card, GameState, Seat, Team } from "../../engine/types";
import { teamOf } from "../../engine/types";
import { cardStr, scoreDetail } from "../../log/describe";
import { teamMembers } from "../shared/names";

export type Side = "us" | "them";
export type BoxKey = "high" | "low" | "jack" | "game";

export type PointBox = {
  key: BoxKey;
  label: "High" | "Low" | "Jack" | "Game";
  status: "won" | "notDealt" | "tie";
  side: Side | null; // who took the point (null when not dealt / tied)
  card: Card | null; // the card that took High/Low/Jack
  detail: string; // "A♥", "33–9" (us–them pips), "not dealt", "tied 12–12"
};

export type RevealModel = {
  hand: number;
  boxes: PointBox[]; // always High, Low, Jack, Game in that order
  pitcherName: string; // "You", "Bob", …
  pitcherSide: Side;
  bid: number;
  took: Record<Side, number>; // scoring points captured this hand
  delta: Record<Side, number>; // change to the game score (−bid / −4 when set)
  score: Record<Side, number>; // running game score after this hand
  made: boolean;
  verdict: string; // "We made it" / "They were set"
  gameOver: string | null; // "We win" / "They win" when this hand ends the game
  note: string | null; // e.g. "5 bid missed (lost a trick): −4", "set: −3"
  teamNames: Record<Side, string>; // "Alice & You" / "Bob & Charlie"
  target: number;
};

const LABELS: Record<BoxKey, PointBox["label"]> = { high: "High", low: "Low", jack: "Jack", game: "Game" };

// Build the model from a state whose phase is "scoring" (applied or not).
export function buildRevealModel(state: GameState, localSeat: Seat): RevealModel | null {
  const p = state.phase;
  if (p.kind !== "scoring") return null;
  const usTeam: Team = teamOf(localSeat);
  const sideOf = (t: Team): Side => (t === usTeam ? "us" : "them");
  const teamFor = (s: Side): Team => (s === "us" ? usTeam : usTeam === "NS" ? "EW" : "NS");
  const d = scoreDetail(p.handLog, p.trump);

  const won = (key: BoxKey, x: { card: Card; team: Team } | null): PointBox =>
    x
      ? { key, label: LABELS[key], status: "won", side: sideOf(x.team), card: x.card, detail: cardStr(x.card) }
      : { key, label: LABELS[key], status: "notDealt", side: null, card: null, detail: "not dealt" };

  const usPips = d.pips[teamFor("us")];
  const themPips = d.pips[teamFor("them")];
  const game: PointBox =
    d.game === null
      ? { key: "game", label: "Game", status: "tie", side: null, card: null, detail: `tied ${usPips}–${themPips}` }
      : { key: "game", label: "Game", status: "won", side: sideOf(d.game), card: null, detail: `${usPips}–${themPips}` };

  const boxes = [won("high", d.high), won("low", d.low), won("jack", d.jack), game];
  const took: Record<Side, number> = { us: 0, them: 0 };
  for (const b of boxes) if (b.side) took[b.side]++;

  const delta = { us: p.deltas[teamFor("us")], them: p.deltas[teamFor("them")] };
  // Before SCORE_HAND is applied the state's score doesn't include this hand yet.
  const base = p.applied
    ? { us: state.score[teamFor("us")] - delta.us, them: state.score[teamFor("them")] - delta.them }
    : { us: state.score[teamFor("us")], them: state.score[teamFor("them")] };
  const score = { us: base.us + delta.us, them: base.them + delta.them };

  const pitcherSide = sideOf(teamOf(p.pitcher));
  const subject = pitcherSide === "us" ? "We" : "They";
  const made = p.pitcherMadeBid;
  const ends = made && score[pitcherSide] >= state.targetScore;

  let note: string | null = null;
  // A 5 bid can be missed with every point won (a trick went to the other
  // side); say so, or "we took every point but were set" reads as a bug.
  const lostTrick = p.handLog.some((t) => teamOf(t.winner) !== teamOf(p.pitcher));
  if (!made) note = p.bid === 5 ? `5 bid missed${lostTrick ? " (lost a trick)" : ""}: −4` : `set: −${p.bid}`;
  else if (p.bid === 5) note = "5 bid made: +5";

  return {
    hand: p.applied ? state.handsPlayed : state.handsPlayed + 1,
    boxes,
    pitcherName: p.pitcher === localSeat ? "You" : state.players[p.pitcher]?.nickname ?? "?",
    pitcherSide,
    bid: p.bid,
    took,
    delta,
    score,
    made,
    verdict: `${subject} ${made ? "made it" : "were set"}`,
    gameOver: ends ? `${subject} win` : null,
    note,
    teamNames: { us: teamMembers(state, teamFor("us"), localSeat), them: teamMembers(state, teamFor("them"), localSeat) },
    target: state.targetScore,
  };
}

// ---- timing ---------------------------------------------------------------
// Steps: 0 nothing, 1..4 = boxes High/Low/Jack/Game revealed, 5 = totals, 6 = verdict.
export const FINAL_STEP = 6;
export const STEP_TIMES_MS = [300, 900, 1500, 2100, 2800, 3500] as const; // when step i+1 begins
export const REVEAL_TOTAL_MS = STEP_TIMES_MS[STEP_TIMES_MS.length - 1];

export function stepAt(elapsedMs: number, reducedMotion = false): number {
  if (reducedMotion) return FINAL_STEP;
  let s = 0;
  for (const t of STEP_TIMES_MS) if (elapsedMs >= t) s++;
  return s;
}

export function signed(n: number): string {
  return n > 0 ? `+${n}` : n < 0 ? `−${-n}` : "0";
}
