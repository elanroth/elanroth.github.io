import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Action, BotLevel, GameState, Seat } from "../engine/types";
import { SEATS, botLevelOf } from "../engine/types";
import { loadBotLevelPref, saveBotLevelPref } from "../view/BotLevelPicker";
import { reducer } from "../engine/reducer";
import { GameLogger } from "../log/logger";
import { handNo, trickNo } from "../log/describe";
import {
  HUMAN_SEAT, type PracticeEvent, applyEvent, continueAction, practiceNamer, practiceStep,
  randomSeed, replayPractice, setupPractice,
} from "./driver";

const STATE_KEY = "hilojack_practice_v1";
const LOG_KEY = "hilojack_practice_log_v1";
const AUTO_KEY = "hilojack_practice_autofinish"; // "1" | "0"; default off

function loadAutoFinish(): boolean {
  try {
    return localStorage.getItem(AUTO_KEY) === "1";
  } catch {
    return false;
  }
}

type Stored = { v: 1; seed: number; events: PracticeEvent[] };

function loadStored(): Stored | null {
  try {
    const raw = localStorage.getItem(STATE_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Stored;
    if (p && p.v === 1 && typeof p.seed === "number" && Array.isArray(p.events)) return p;
  } catch {
    /* ignore */
  }
  return null;
}

function saveStored(s: Stored) {
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify(s));
  } catch {
    /* ignore */
  }
}

// What the main page needs to know about the single-player game left on this
// device, to offer "Resume game" next to "Start new game".
export type SavedPractice = { us: number; them: number; target: number; hand: number };

// null when there is nothing worth resuming: no saved game, a finished one, or
// one where you have not made a move yet.
export function savedPractice(): SavedPractice | null {
  const stored = loadStored();
  if (!stored) return null;
  try {
    const st = replayPractice(stored.seed, stored.events);
    if (st.phase.kind === "gameOver") return null;
    const youMoved = stored.events.some(
      (e) => "action" in e && (e.action.type === "BID" || e.action.type === "PLAY_CARD") && e.action.seat === HUMAN_SEAT,
    );
    if (!youMoved && st.handsPlayed === 0) return null;
    const between = st.phase.kind === "scoring" && st.phase.applied;
    return { us: st.score.NS, them: st.score.EW, target: st.targetScore, hand: st.handsPlayed + (between ? 0 : 1) };
  } catch {
    return null;
  }
}

// "Start new game" from the main page: forget the saved game, so single
// player deals a fresh one when it opens.
export function clearSavedPractice() {
  try {
    localStorage.removeItem(STATE_KEY);
  } catch {
    /* ignore */
  }
}

function setUrlSeed(seed: number) {
  try {
    const url = new URL(window.location.href);
    url.searchParams.set("seed", String(seed));
    window.history.replaceState(null, "", url.toString());
  } catch {
    /* ignore */
  }
}

export type PracticeGame = {
  state: GameState;
  seed: number;
  localSeat: Seat;
  logger: GameLogger;
  dispatch: (a: Action) => void;
  newGame: (seed?: number) => void;
  startedFresh: boolean; // opened on a newly dealt game, not a stored one
  redeal: () => void; // fresh shuffle of the current hand (score kept)
  replayHand: () => void; // same cards again from the start of the current hand
  autoFinish: boolean;
  setAutoFinish: (on: boolean) => void;
  continueGame: () => void; // Next trick / Next hand (also Space/Enter)
  botLevel: BotLevel;
  setBotLevel: (level: BotLevel) => void; // takes effect on the bots' next move
  // This hand's bids so far, per seat in N, E, S, W order: -1 not yet, 0 pass,
  // 2..5. The game state forgets them once play starts; the solver wants them.
  handBids: number[];
};

declare global {
  interface Window {
    __hlj?: unknown;
  }
}

// Fully local solo game: the pure reducer in React state + bot heuristics.
// `seedParam` comes from ?seed=; a stored game with the same seed is resumed.
export function usePracticeGame(seedParam: number | null): PracticeGame {
  const namer = useMemo(() => practiceNamer(HUMAN_SEAT), []);
  const [autoFinish, setAutoFinishState] = useState<boolean>(loadAutoFinish);
  const autoRef = useRef(autoFinish);
  autoRef.current = autoFinish;
  const loggerRef = useRef<GameLogger | null>(null);
  if (!loggerRef.current) {
    loggerRef.current = new GameLogger({ storageKey: LOG_KEY, consoleMirror: true });
  }
  const logger = loggerRef.current;

  // Decide on mount: resume the stored game or start a fresh one.
  const initRef = useRef<{ seed: number; events: PracticeEvent[]; fresh: boolean } | null>(null);
  if (!initRef.current) {
    const stored = loadStored();
    if (stored && (seedParam === null || stored.seed === seedParam)) {
      initRef.current = { seed: stored.seed, events: stored.events, fresh: false };
    } else {
      initRef.current = { seed: seedParam ?? randomSeed(), events: [], fresh: true };
    }
  }

  const seedRef = useRef(initRef.current.seed);
  const eventsRef = useRef<PracticeEvent[]>(initRef.current.events);
  const stateRef = useRef<GameState>(replayPractice(seedRef.current, eventsRef.current));
  const [state, setState] = useState<GameState>(stateRef.current);
  const [seed, setSeed] = useState(seedRef.current);

  const persist = useCallback(() => {
    saveStored({ v: 1, seed: seedRef.current, events: eventsRef.current });
  }, []);

  const commit = useCallback(
    (next: GameState) => {
      stateRef.current = next;
      setState(next);
      persist();
    },
    [persist],
  );

  const announce = useCallback(
    (s: number) => {
      logger.info(
        `practice game — seed ${s} (replay: ?tab=hilojack&full=1&seed=${s}); auto-finish tricks ${autoRef.current ? "on" : "off"}`,
      );
    },
    [logger],
  );

  // First mount bookkeeping.
  // Runs once per real mount. Guarded because StrictMode and Vite Fast Refresh
  // re-run effects while keeping refs, which used to clear the log mid-game.
  const bootedRef = useRef(false);
  useEffect(() => {
    if (bootedRef.current) return;
    bootedRef.current = true;
    const init = initRef.current!;
    if (init.fresh) {
      logger.clear();
      announce(init.seed);
      applyPreferredLevel();
      persist();
    } else {
      const h = handNo(stateRef.current);
      logger.info(`resumed practice game — seed ${init.seed}, ${init.events.length} events replayed`, h, trickNo(stateRef.current));
    }
    setUrlSeed(init.seed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const dispatchWith = useCallback(
    (action: Action, reason?: string) => {
      const prev = stateRef.current;
      const next = reducer(prev, action);
      logger.record(prev, action, next, { namer, reason });
      if (next === prev) return;
      eventsRef.current = eventsRef.current.concat([{ action }]);
      commit(next);
    },
    [commit, namer, logger],
  );

  const dispatch = useCallback((a: Action) => dispatchWith(a), [dispatchWith]);

  // Bot strength lives in the game state (SET_OPTIONS), so it is saved and
  // replayed with the game; the last choice is also remembered for new games.
  const applyPreferredLevel = useCallback(() => {
    const want = loadBotLevelPref();
    if (want && want !== botLevelOf(stateRef.current)) {
      dispatchWith({ type: "SET_OPTIONS", botLevel: want });
    }
  }, [dispatchWith]);

  const setBotLevel = useCallback(
    (level: BotLevel) => {
      saveBotLevelPref(level);
      if (level !== botLevelOf(stateRef.current)) {
        dispatchWith({ type: "SET_OPTIONS", botLevel: level });
      }
    },
    [dispatchWith],
  );

  // The driver: bots act, tricks resolve, hands score and redeal on timers.
  useEffect(() => {
    const step = practiceStep(state, HUMAN_SEAT, { autoFinish });
    if (!step) return;
    const t = setTimeout(() => dispatchWith(step.action, step.reason), step.delay);
    return () => clearTimeout(t);
  }, [state, dispatchWith, autoFinish]);

  const setAutoFinish = useCallback(
    (on: boolean) => {
      setAutoFinishState(on);
      try {
        localStorage.setItem(AUTO_KEY, on ? "1" : "0");
      } catch {
        /* ignore */
      }
      const st = stateRef.current;
      logger.info(`setting: auto-finish tricks ${on ? "on" : "off"}`, handNo(st), trickNo(st));
    },
    [logger],
  );

  // "Next trick" / "Next hand": on a scored hand this applies the score if the
  // bots haven't yet and deals straight away, so one press always moves on.
  const continueGame = useCallback(() => {
    const a = continueAction(stateRef.current);
    if (!a) return;
    dispatchWith(a);
    if (a.type === "SCORE_HAND") {
      const st = stateRef.current;
      if (st.phase.kind === "scoring" && st.phase.applied) dispatchWith({ type: "START_HAND" });
    }
  }, [dispatchWith]);

  const newGame = useCallback(
    (s?: number) => {
      const ns = s ?? randomSeed();
      seedRef.current = ns;
      eventsRef.current = [];
      setSeed(ns);
      logger.clear();
      announce(ns);
      setUrlSeed(ns);
      commit(setupPractice(ns));
      applyPreferredLevel();
    },
    [announce, commit, logger, applyPreferredLevel],
  );

  const rewindHand = useCallback(
    (reshuffle: boolean) => {
      const evs = eventsRef.current;
      let i = -1;
      for (let k = evs.length - 1; k >= 0; k--) {
        const e = evs[k];
        if ("action" in e && e.action.type === "START_HAND") {
          i = k;
          break;
        }
      }
      if (i < 0) return;
      const base = evs.slice(0, i);
      const h = handNo(stateRef.current);
      if (reshuffle) {
        const rs = randomSeed();
        base.push({ reseed: rs });
        logger.info(`REDEAL hand ${h}: new shuffle (game seed now ${rs}; ?seed= no longer reproduces this hand)`, h);
      } else {
        logger.info(`REPLAY hand ${h}: same cards from the deal`, h);
      }
      // A level change made during this hand would be cut off with it: keep it.
      const level = stateRef.current.botLevel;
      let pre = base.reduce(applyEvent, setupPractice(seedRef.current));
      if (level && level !== pre.botLevel) {
        const ev: PracticeEvent = { action: { type: "SET_OPTIONS", botLevel: level } };
        base.push(ev);
        pre = applyEvent(pre, ev);
      }
      eventsRef.current = base;
      stateRef.current = pre;
      dispatchWith({ type: "START_HAND" });
    },
    [dispatchWith, logger],
  );

  const redeal = useCallback(() => rewindHand(true), [rewindHand]);
  const replayHand = useCallback(() => rewindHand(false), [rewindHand]);

  // Agent hook: window.__hlj = { state, log, dispatch, ... } (always fresh via getters).
  useEffect(() => {
    const api = {
      get state() {
        return stateRef.current;
      },
      get log() {
        return logger.getEntries();
      },
      get seed() {
        return seedRef.current;
      },
      dispatch,
      logText: (hand?: number) => logger.toText(hand ?? null),
      newGame,
      redeal,
      replayHand,
      continueGame,
      setAutoFinish,
      setBotLevel,
    };
    window.__hlj = api;
    return () => {
      if (window.__hlj === api) delete window.__hlj;
    };
  }, [dispatch, logger, newGame, redeal, replayHand, continueGame, setAutoFinish, setBotLevel]);

  const handBids = useMemo(() => {
    const out = [-1, -1, -1, -1];
    const evs = eventsRef.current;
    for (let k = evs.length - 1; k >= 0; k--) {
      const e = evs[k];
      if (!("action" in e)) continue;
      if (e.action.type === "START_HAND") break;
      if (e.action.type === "BID") out[SEATS.indexOf(e.action.seat)] = e.action.bid === "pass" ? 0 : e.action.bid;
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  return {
    state, seed, localSeat: HUMAN_SEAT, logger, dispatch, newGame, redeal, replayHand,
    autoFinish, setAutoFinish, continueGame,
    botLevel: botLevelOf(state), setBotLevel, handBids,
    startedFresh: initRef.current.fresh,
  };
}
