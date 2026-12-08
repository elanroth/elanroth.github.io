// Runs the solver off the page's main thread, so the table stays responsive
// while it thinks. One request at a time: the page ends a worker that is busy
// with a position that no longer matters and starts another.

import type { BotLevel, GameState, Seat } from "../engine/types";
import { makeRng } from "./sim";
import { type Advice, type KnownBids, solve, solverOpts } from "./solver";

export type SolveRequest = {
  id: number;
  state: GameState;
  seat: Seat;
  level: BotLevel; // how the others are assumed to play
  bids: KnownBids | null;
  seed: number;
};
// `advice.done` is false on progress reports, true on the last one.
export type SolveReply = { id: number; advice: Advice | null; error?: string };

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<SolveRequest>) => void) | null;
  postMessage: (m: SolveReply) => void;
};

scope.onmessage = (e) => {
  const { id, state, seat, level, bids, seed } = e.data;
  try {
    const advice = solve(state, seat, solverOpts(level), makeRng(seed), bids ?? undefined, (a) => scope.postMessage({ id, advice: a }));
    scope.postMessage({ id, advice });
  } catch (err) {
    scope.postMessage({ id, advice: null, error: String(err) });
  }
};
