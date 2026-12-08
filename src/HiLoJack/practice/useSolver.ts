import { useEffect, useRef, useState } from "react";
import type { BotLevel, GameState, Seat } from "../engine/types";
import { SEATS } from "../engine/types";
import type { Advice, KnownBids } from "../bot/solver";
import type { SolveReply, SolveRequest } from "../bot/solver.worker";

const PREF_KEY = "hilojack_solver"; // "1" | "0"; default off

export function loadSolverPref(): boolean {
  try {
    return localStorage.getItem(PREF_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveSolverPref(on: boolean) {
  try {
    localStorage.setItem(PREF_KEY, on ? "1" : "0");
  } catch {
    /* ignore */
  }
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

export type SolverView = {
  advice: Advice | null; // the latest advice received
  current: boolean; // it is for the position on the table now
  thinking: boolean;
};

const NOTHING: SolverView = { advice: null, current: false, thinking: false };

// Asks the solver (in a worker) about each new position while `enabled`.
// During the bidding it only speaks when it is `seat`'s turn; during the play
// it keeps the card odds up to date after every card.
export function useSolver(state: GameState, seat: Seat, bids: KnownBids, level: BotLevel, enabled: boolean): SolverView {
  const [got, setGot] = useState<{ key: string; advice: Advice | null; done: boolean } | null>(null);
  const worker = useRef<Worker | null>(null);
  const busy = useRef(false);
  const nextId = useRef(0);

  const wanted =
    enabled && (state.phase.kind === "playing" || (state.phase.kind === "bidding" && state.phase.turn === seat));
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

  if (!enabled || !got) return key ? { advice: null, current: false, thinking: true } : NOTHING;
  const current = got.key === key;
  return { advice: got.advice, current, thinking: key !== null && (!current || !got.done) };
}
