// Bot lab: play computer players against each other through the real game
// engine and report who wins.
//
//   npx vite-node scripts/hilojack-botlab.ts -- --a hard --b medium --games 200
//
// Team A sits North/South, team B East/West. Every deal is played twice with
// the teams swapping seats, so neither side benefits from better cards.
//
// Options: --a / --b  1..10 (or the old names easy | medium | hard)   --games N (pairs of games)
//          --target 7|11|21 (default 21)        --seed N
//          --a / --b may also be a skill, e.g. "slip=0.5" or "look=1,worlds=40" (bot/skill.ts)
//          --hands N   stop each game after N hands (--hands 1 --games 500: 500 deals from 0-0, each played both ways)
//          --ta / --tb "jumpMake=0.6,pip=0.04"  try other Medium constants for one team
//                      (e.g. --tb "topFirst=0" plays the old lead habits)
//          --ha / --hb "worlds=80,bidWorlds=96" try other Hard settings for one team

import type { Action, BotLevel, GameState, Seat } from "../src/HiLoJack/engine/types";
import { SEATS, teamOf } from "../src/HiLoJack/engine/types";
import { initialState, reducer } from "../src/HiLoJack/engine/reducer";
import { pickActionAtLevel, pickActionWithSkill } from "../src/HiLoJack/bot/heuristics";
import { parseSkill } from "../src/HiLoJack/bot/skill";
import { TUNE } from "../src/HiLoJack/bot/medium";
import { HARD_DEFAULTS } from "../src/HiLoJack/bot/hard";

function arg(name: string, dflt: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}

const A = arg("a", "medium") as BotLevel;
const B = arg("b", "easy") as BotLevel;
const GAMES = Number(arg("games", "100"));
const TARGET = Number(arg("target", "21")) as 7 | 11 | 21;
const SEED = Number(arg("seed", "1"));
const HANDS = Number(arg("hands", "0"));

// Per-team overrides of the Medium bot's constants, for tuning experiments.
const BASE_TUNE = { ...TUNE };
function parseTune(spec: string): Partial<typeof TUNE> {
  const out: Record<string, number> = {};
  for (const kv of spec.split(",").filter(Boolean)) {
    const [k, v] = kv.split("=");
    if (!(k in TUNE)) throw new Error(`unknown constant ${k}`);
    out[k] = Number(v);
  }
  return out;
}
const TUNE_OF: Record<string, Partial<typeof TUNE>> = {};
const BASE_HARD = { ...HARD_DEFAULTS };
const HARD_OF: Record<string, Record<string, number>> = {};
function parseHard(spec: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const kv of spec.split(",").filter(Boolean)) {
    const [k, v] = kv.split("=");
    if (!(k in HARD_DEFAULTS)) throw new Error(`unknown setting ${k}`);
    out[k] = Number(v);
  }
  return out;
}

type Stats = {
  decisions: number;
  ms: number;
  maxMs: number;
  pitched: number;
  made: number;
  bidSum: number;
  handPoints: number; // score change summed over hands
  hands: number;
};
const stats: Record<string, Stats> = {};
function st(k: string): Stats {
  return (stats[k] ??= { decisions: 0, ms: 0, maxMs: 0, pitched: 0, made: 0, bidSum: 0, handPoints: 0, hands: 0 });
}

function setup(seed: number): GameState {
  let s = initialState("lab", seed);
  s = reducer(s, { type: "SET_OPTIONS", targetScore: TARGET });
  for (const seat of SEATS) s = reducer(s, { type: "JOIN_SEAT", seat, uid: `bot-${seat}-lab`, nickname: seat });
  return s;
}

// nsLevel plays N/S. Returns the winning team, or null if maxHands ran out.
function playGame(seed: number, nsLevel: BotLevel, ewLevel: BotLevel, tagNS: string, tagEW: string, maxHands: number) {
  let s = setup(seed);
  s = reducer(s, { type: "START_HAND" });
  let hands = 0;
  let guard = 0;
  while (s.phase.kind !== "gameOver" && guard++ < 100000) {
    let action: Action | null = null;
    if (s.phase.kind === "scoring" && s.phase.applied) {
      if (hands >= maxHands) break;
      action = { type: "START_HAND" };
    } else if (s.phase.kind === "scoring") {
      const ph = s.phase;
      const pt = teamOf(ph.pitcher) === "NS" ? tagNS : tagEW;
      st(pt).pitched++;
      st(pt).bidSum += ph.bid;
      if (ph.pitcherMadeBid) st(pt).made++;
      st(tagNS).handPoints += ph.deltas.NS - ph.deltas.EW;
      st(tagEW).handPoints += ph.deltas.EW - ph.deltas.NS;
      st(tagNS).hands++;
      st(tagEW).hands++;
      hands++;
      action = { type: "SCORE_HAND" };
    } else if (s.phase.kind === "playing" && s.phase.trick.cards.length === 4) {
      action = { type: "RESOLVE_TRICK" };
    } else {
      for (const seat of SEATS as readonly Seat[]) {
        const ns = teamOf(seat) === "NS";
        Object.assign(TUNE, BASE_TUNE, TUNE_OF[ns ? tagNS : tagEW]);
        Object.assign(HARD_DEFAULTS, BASE_HARD, HARD_OF[ns ? tagNS : tagEW]);
        const t0 = performance.now();
        const lv: string = ns ? nsLevel : ewLevel;
        const r = lv.includes("=") ? pickActionWithSkill(s, seat, parseSkill(lv)) : pickActionAtLevel(s, seat, lv as BotLevel);
        if (!r || (r.action.type !== "BID" && r.action.type !== "PLAY_CARD")) continue;
        const dt = performance.now() - t0;
        const k = st(ns ? tagNS : tagEW);
        k.decisions++;
        k.ms += dt;
        if (dt > k.maxMs) k.maxMs = dt;
        action = r.action;
        break;
      }
    }
    if (!action) throw new Error(`stuck in phase ${s.phase.kind}`);
    const next = reducer(s, action);
    if (next === s) throw new Error(`engine refused ${JSON.stringify(action)}`);
    s = next;
  }
  return s.phase.kind === "gameOver" ? s.phase.winner : null;
}

const tagA = `A:${A}`;
const tagB = `B:${B}`;
TUNE_OF[tagA] = parseTune(arg("ta", ""));
TUNE_OF[tagB] = parseTune(arg("tb", ""));
HARD_OF[tagA] = parseHard(arg("ha", ""));
HARD_OF[tagB] = parseHard(arg("hb", ""));
let winsA = 0;
let winsB = 0;
const t0 = Date.now();
const maxHands = HANDS > 0 ? HANDS : Infinity;
const rounds = GAMES;
for (let g = 0; g < rounds; g++) {
  const seed = (SEED * 1000003 + g * 7919) >>> 0;
  const w1 = playGame(seed, A, B, tagA, tagB, maxHands); // A is North/South
  const w2 = playGame(seed, B, A, tagB, tagA, maxHands); // same cards, seats swapped
  if (w1 === "NS") winsA++;
  else if (w1 === "EW") winsB++;
  if (w2 === "EW") winsA++;
  else if (w2 === "NS") winsB++;
}
const secs = (Date.now() - t0) / 1000;

const line = (tag: string) => {
  const k = st(tag);
  return [
    tag.padEnd(10),
    `net/hand ${(k.handPoints / Math.max(1, k.hands)).toFixed(3).padStart(7)}`,
    `pitched ${String(k.pitched).padStart(5)} (${((100 * k.pitched) / Math.max(1, k.hands)).toFixed(0)}%)`,
    `made ${((100 * k.made) / Math.max(1, k.pitched)).toFixed(0)}%`,
    `avg bid ${(k.bidSum / Math.max(1, k.pitched)).toFixed(2)}`,
    `think ${(k.ms / Math.max(1, k.decisions)).toFixed(2)}ms avg, ${k.maxMs.toFixed(0)}ms max`,
  ].join("  ");
};
const total = winsA + winsB;
console.log(
  `${A} vs ${B}, to ${TARGET}, seed ${SEED}: ${st(tagA).hands} hands in ${secs.toFixed(1)}s` +
    (total ? `  |  games ${winsA}-${winsB}  (${A} wins ${((100 * winsA) / total).toFixed(1)}%)` : ""),
);
console.log(line(tagA));
console.log(line(tagB));
