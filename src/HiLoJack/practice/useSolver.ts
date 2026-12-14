import { useEffect, useRef, useState } from "react";
import type { BotLevel, GameState, Seat } from "../engine/types";
import { SEATS, nextSeatCW } from "../engine/types";
import type { Advice, KnownBids } from "../bot/solver";
import type { SolveReply, SolveRequest } from "../bot/solver.worker";

const PREF_KEY = "hilojack_solver"; // "off" | "before" | "after"; default off

// How the solver speaks: not at all, before you choose (a note on every bid and
// card), or only after you have moved (was that the best move?).
export type SolverMode = "off" | "before" | "after";

// The stored setting. Before the three modes it was "1" (on) / "0" (off).
export function parseSolverMode(raw: string | null): SolverMode {
  if (raw === "before" || raw === "1") return "before";
  if (raw === "after") return "after";
  return "off";
}

export function loadSolverMode(): SolverMode {
  try {
    return parseSolverMode(localStorage.getItem(PREF_KEY));
  } catch {
    return "off";
  }
}

// Has the player ever answered? (The question a new game opens with, or the
// Solver setting in the menu.) Until then the game asks.
export function hasSolverChoice(): boolean {
  try {
    return localStorage.getItem(PREF_KEY) !== null;
  } catch {
    return true; // nowhere to keep an answer: don't ask on every visit
  }
}

export function saveSolverMode(mode: SolverMode) {
  try {
    localStorage.setItem(PREF_KEY, mode);
  } catch {
    /* ignore */
  }
}

// Is it `seat`'s turn to bid or play?
export function isMyDecision(state: GameState, seat: Seat): boolean {
  const ph = state.phase;
  if (ph.kind === "bidding") return ph.turn === seat;
  if (ph.kind !== "playing") return false;
  const cards = ph.trick.cards;
  if (cards.length >= 4) return false;
  if (cards.length === 0) return ph.trick.leader === seat;
  return nextSeatCW(cards[cards.length - 1].seat) === seat;
}

// A position, as far as the solver cares: it changes with every bid and every
// card, but not when a finished trick is cleared off the table. The bids and
// cards themselves are part of it, since "Replay hand" deals the same cards
// again and the hand may then go differently.
export function positionKey(state: GameState): string | null {
  const ph = state.phase;
  const head = `${state.randomSeed}:${state.handsPlayed}`;
  if (ph.kind === "bidding") {
    return `${head}:b:${SEATS.map((s) => ph.bids[s] ?? "-").join("")}`;
  }
  if (ph.kind === "playing") {
    const cards = ph.handLog.flatMap((t) => t.cards).concat(ph.trick.cards);
    return `${head}:p${ph.pitcher}${ph.bid}:${cards.map((p) => `${p.card.rank}${p.card.suit}`).join("")}`;
  }
  return null;
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

export type SolverReply = { key: string; advice: Advice | null; done: boolean };

export type SolverView = {
  advice: Advice | null; // the latest advice received
  current: boolean; // it is for the position on the table now
  thinking: boolean;
  // The latest reply and the position it is about, which may be one already
  // left behind (the "after" mode judges your move with it).
  latest: SolverReply | null;
};

const NOTHING: SolverView = { advice: null, current: false, thinking: false, latest: null };

// Asks the solver (in a worker) about each new position unless `mode` is off.
// During the bidding it only speaks when it is `seat`'s turn; during the play
// it keeps the card odds up to date after every card ("before"), or works
// only on `seat`'s own turns ("after"). A position left behind is not
// abandoned: the worker finishes it unless a new position needs it first.
export function useSolver(state: GameState, seat: Seat, bids: KnownBids, level: BotLevel, mode: SolverMode): SolverView {
  const enabled = mode !== "off";
  const [got, setGot] = useState<SolverReply | null>(null);
  const worker = useRef<Worker | null>(null);
  const busy = useRef(false);
  const nextId = useRef(0);

  const wanted =
    enabled &&
    (mode === "after"
      ? isMyDecision(state, seat)
      : state.phase.kind === "playing" || (state.phase.kind === "bidding" && state.phase.turn === seat));
  const key = wanted ? positionKey(state) : null;
  // The effect below must see the state that belongs to `key`, without
  // re-running when the state object changes but the position does not.
  const latest = useRef({ state, bids });
  latest.current = { state, bids };

  useEffect(() => {
    if (!key || typeof Worker === "undefined") return;
    if (busy.current && worker.current) {
      worker.current.terminate();
      worker.current = null;
    }
    if (!worker.current) {
      worker.current = new Worker(new URL("../bot/solver.worker.ts", import.meta.url), { type: "module" });
    }
    const w = worker.current;
    const id = ++nextId.current;
    busy.current = true;
    w.onmessage = (e: MessageEvent<SolveReply>) => {
      if (e.data.id !== id) return;
      const done = !e.data.advice || e.data.advice.done;
      if (done) busy.current = false;
      setGot({ key, advice: e.data.advice, done });
    };
    w.onerror = () => {
      busy.current = false;
      setGot({ key, advice: null, done: true });
    };
    const req: SolveRequest = { id, state: latest.current.state, seat, level, bids: latest.current.bids, seed: hash(key) };
    w.postMessage(req);
  }, [key, seat, level]);

  // Switched off, or the page is going away: stop the worker.
  useEffect(() => {
    if (enabled) return;
    worker.current?.terminate();
    worker.current = null;
    busy.current = false;
    setGot(null);
  }, [enabled]);
  useEffect(
    () => () => {
      worker.current?.terminate();
      worker.current = null;
    },
    [],
  );

  if (!enabled || !got) return key ? { advice: null, current: false, thinking: true, latest: null } : NOTHING;
  const current = got.key === key;
  return { advice: got.advice, current, thinking: key !== null && (!current || !got.done), latest: got };
}
