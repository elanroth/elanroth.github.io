// Practice mode: a fully local solo game. The human sits at one seat (South by
// default); the other three seats are bots. Pure functions only — the React
// hook (usePracticeGame.ts) adds timers, persistence and logging on top.

import type { Action, GameState, Seat, Team } from "../engine/types";
import { SEATS, partnerOf, teamOf } from "../engine/types";
import { initialState, reducer } from "../engine/reducer";
import { BOT_NAMES, nextBotAction } from "../bot/heuristics";
import type { Namer } from "../log/describe";
import { GameLogger } from "../log/logger";

export const PRACTICE_GAME_ID = "practice";
export const HUMAN_SEAT: Seat = "S";

// Delays (ms) the driver waits before firing each kind of automatic action.
// Bot moves match useBotDriver's 700ms so practice feels like an online game.
export const PRACTICE_DELAYS = {
  firstDeal: 250,
  bot: 700,
  resolveTrick: 2000, // only when auto-finish is on; long enough to read the trick
  scoreHand: 900,
  // From the score being applied (~0.9s into the reveal) to the next deal:
  // the 3.5s reveal plus ~3s to read it.
  nextHand: 6000,
} as const;

// A persisted practice game is: seed + the list of accepted events. Replaying
// them through the reducer reconstructs the exact state (refresh-safe).
export type PracticeEvent = { action: Action } | { reseed: number };

export function randomSeed(): number {
  return (Math.floor(Math.random() * 0xffffffff) >>> 0) % 1_000_000_000;
}

// Names shown to the human: across = Alice, left = Bob, right = Charlie.
export function practiceName(seat: Seat, human: Seat = HUMAN_SEAT): string {
  return seat === human ? "You" : BOT_NAMES[seat];
}

export function practiceNamer(human: Seat = HUMAN_SEAT): Namer {
  const name = (s: Seat) => practiceName(s, human);
  const us: Team = teamOf(human);
  return {
    who: (s) => (s === human ? "You" : `${name(s)}(bot)`),
    name,
    isYou: (s) => s === human,
    team: (t) => (t === us ? "us" : "them"),
    teamSubject: (t) => (t === us ? "We" : "They"),
    teamFull: (t) => {
      if (t === us) return `${name(partnerOf(human))} & You`;
      const [a, b] = SEATS.filter((s) => teamOf(s) === t);
      // left opponent first (W when human is S), then right
      return a === "E" && b === "W" ? `${name("W")} & ${name("E")}` : `${name(a)} & ${name(b)}`;
    },
  };
}

// Fresh practice state: everyone seated, still in the lobby phase. The driver's
// first step is START_HAND, so the first hand deals itself.
export function setupPractice(seed: number, human: Seat = HUMAN_SEAT): GameState {
  let s = initialState(PRACTICE_GAME_ID, seed);
  for (const seat of SEATS) {
    s = reducer(s, {
      type: "JOIN_SEAT",
      seat,
      uid: seat === human ? "practice-human" : `bot-${seat}-${PRACTICE_GAME_ID}`,
      nickname: practiceName(seat, human),
    });
  }
  return s;
}

export function applyEvent(state: GameState, ev: PracticeEvent): GameState {
  if ("reseed" in ev) return { ...state, randomSeed: ev.reseed >>> 0 };
  return reducer(state, ev.action);
}

export function replayPractice(seed: number, events: PracticeEvent[], human: Seat = HUMAN_SEAT): GameState {
  return events.reduce(applyEvent, setupPractice(seed, human));
}

// "Redeal" (reseed: a new shuffle seed) and "Replay hand" (reseed: null):
// throw away the hand in progress and go back to just before its deal. Returns
// where the events are cut, the events added after the cut, the resulting
// event list and state (the caller then deals with START_HAND), or null if no
// hand has been dealt yet. A bot level set during the dropped hand is kept.
export function rewindPlan(
  events: readonly PracticeEvent[],
  seed: number,
  level: GameState["botLevel"],
  reseed: number | null,
  human: Seat = HUMAN_SEAT,
): { cut: number; extra: PracticeEvent[]; events: PracticeEvent[]; state: GameState } | null {
  let i = -1;
  for (let k = events.length - 1; k >= 0; k--) {
    const e = events[k];
    if ("action" in e && e.action.type === "START_HAND") {
      i = k;
      break;
    }
  }
  if (i < 0) return null;
  const base = events.slice(0, i);
  const extra: PracticeEvent[] = [];
  let state = base.reduce(applyEvent, setupPractice(seed, human));
  if (reseed !== null) {
    const ev: PracticeEvent = { reseed };
    extra.push(ev);
    state = applyEvent(state, ev);
  }
  if (level && level !== state.botLevel) {
    const ev: PracticeEvent = { action: { type: "SET_OPTIONS", botLevel: level } };
    extra.push(ev);
    state = applyEvent(state, ev);
  }
  return { cut: i, extra, events: base.concat(extra), state };
}

export type PracticeStep = {
  action: Action;
  reason?: string;
  delay: number;
};

export type PracticeSettings = {
  // When true, full tricks resolve and the next hand deals on timers. When
  // false (the default) both wait for the human ("Next trick" / "Next hand",
  // or Space/Enter) and nothing else moves meanwhile.
  autoFinish: boolean;
};

export const DEFAULT_SETTINGS: PracticeSettings = { autoFinish: false };

// What should happen automatically next? null = waiting on the human (or game over).
export function practiceStep(
  state: GameState,
  human: Seat = HUMAN_SEAT,
  settings: PracticeSettings = DEFAULT_SETTINGS,
): PracticeStep | null {
  const p = state.phase;
  if (p.kind === "gameOver") return null;
  if (p.kind === "lobby") {
    if (SEATS.every((s) => state.players[s])) {
      return { action: { type: "START_HAND" }, delay: PRACTICE_DELAYS.firstDeal };
    }
    return null;
  }
  if (p.kind === "playing" && p.trick.cards.length === 4) {
    return settings.autoFinish
      ? { action: { type: "RESOLVE_TRICK" }, delay: PRACTICE_DELAYS.resolveTrick }
      : null;
  }
  if (p.kind === "scoring" && p.applied) {
    return settings.autoFinish
      ? { action: { type: "START_HAND" }, delay: PRACTICE_DELAYS.nextHand }
      : null;
  }
  const bots = new Set(SEATS.filter((s) => s !== human));
  const next = nextBotAction(state, bots);
  if (!next) return null;
  const delay = next.action.type === "SCORE_HAND" ? PRACTICE_DELAYS.scoreHand : PRACTICE_DELAYS.bot;
  // Only card/bid choices carry an interesting reason.
  const reason =
    next.action.type === "BID" || next.action.type === "PLAY_CARD" ? next.reason : undefined;
  return { action: next.action, reason, delay };
}

// The action the human's "continue" (Next trick / Next hand / Space / Enter)
// should fire right now, if any.
export function continueAction(state: GameState): Action | null {
  const p = state.phase;
  if (p.kind === "playing" && p.trick.cards.length === 4) return { type: "RESOLVE_TRICK" };
  if (p.kind === "scoring") return p.applied ? { type: "START_HAND" } : { type: "SCORE_HAND" };
  return null;
}

// Headless run used by tests and for diagnosing seeds: the human seat is played
// by `humanPolicy` (default: the same bot heuristics). Every dispatched action
// is logged; any action the reducer refuses is counted as a rejection.
export function runPracticeGame(
  seed: number,
  opts: {
    human?: Seat;
    humanPolicy?: (state: GameState, seat: Seat) => Action | null;
    maxSteps?: number;
    logger?: GameLogger;
    settings?: PracticeSettings;
  } = {},
): { state: GameState; logger: GameLogger; rejections: number; steps: number; events: PracticeEvent[] } {
  const human = opts.human ?? HUMAN_SEAT;
  const logger = opts.logger ?? new GameLogger();
  const namer = practiceNamer(human);
  const settings = opts.settings ?? DEFAULT_SETTINGS;
  const maxSteps = opts.maxSteps ?? 20000;
  const humanPolicy =
    opts.humanPolicy ??
    ((st: GameState, seat: Seat) => nextBotAction(st, new Set([seat]))?.action ?? null);

  let state = setupPractice(seed, human);
  const events: PracticeEvent[] = [];
  let rejections = 0;
  let steps = 0;
  logger.info(`game — seed ${seed}; auto-finish tricks ${settings.autoFinish ? "on" : "off"}`);
  while (steps < maxSteps && state.phase.kind !== "gameOver") {
    const auto = practiceStep(state, human, settings);
    let action: Action | null = auto?.action ?? null;
    let reason = auto?.reason;
    if (!action) {
      // Waiting on the human: either a move, or "continue" past a full trick / scored hand.
      action = continueAction(state) ?? humanPolicy(state, human);
      reason = undefined;
    }
    if (!action) break;
    const next = reducer(state, action);
    logger.record(state, action, next, { namer, reason });
    if (next === state) {
      rejections++;
      break; // a refused action would loop forever
    }
    events.push({ action });
    state = next;
    steps++;
  }
  return { state, logger, rejections, steps, events };
}
