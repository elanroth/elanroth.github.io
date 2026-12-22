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
//          --adir / --bdir PATH  play one team with the bots of another checkout (its
//                      PATH/src/HiLoJack/bot/*), e.g. the code before a change, so old
//                      and new meet on the same deals in one process
//
// Besides games won (with a 95% interval) it reports points a hand for A minus
// B on the same deals: per round (one deal, or one game, played both ways) the
// mean of A's net score change a hand, with a 95% interval over rounds.

import type { Action, BotLevel, GameState, Seat } from "../src/HiLoJack/engine/types";
import { SEATS, teamOf } from "../src/HiLoJack/engine/types";
import { initialState, reducer } from "../src/HiLoJack/engine/reducer";
import * as heuristics from "../src/HiLoJack/bot/heuristics";
import * as medium from "../src/HiLoJack/bot/medium";
import * as hard from "../src/HiLoJack/bot/hard";
import { parseSkill } from "../src/HiLoJack/bot/skill";

function arg(name: string, dflt: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}

type Bots = { h: typeof heuristics; TUNE: Record<string, number>; HARD: Record<string, number> };
async function botsFrom(dir: string): Promise<Bots> {
  if (!dir) return { h: heuristics, TUNE: medium.TUNE as unknown as Record<string, number>, HARD: hard.HARD_DEFAULTS as unknown as Record<string, number> };
  const h = await import(`${dir}/src/HiLoJack/bot/heuristics.ts`);
  const m = await import(`${dir}/src/HiLoJack/bot/medium.ts`);
  const k = await import(`${dir}/src/HiLoJack/bot/hard.ts`);
  return { h, TUNE: m.TUNE, HARD: k.HARD_DEFAULTS };
}

const A = arg("a", "medium") as unknown as BotLevel; // a level, an old name or a skill spec; asBotLevel reads it
const B = arg("b", "easy") as unknown as BotLevel;
const GAMES = Number(arg("games", "100"));
const TARGET = Number(arg("target", "21")) as 7 | 11 | 21;
const SEED = Number(arg("seed", "1"));
const HANDS = Number(arg("hands", "0"));

// Per-team overrides of the Medium bot's constants and the Hard bot's
// settings, for tuning experiments. Each team's bots are set up before each of
// its decisions (and put back to their defaults first).
function parseOver(spec: string, into: Record<string, number>, what: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const kv of spec.split(",").filter(Boolean)) {
    const [k, v] = kv.split("=");
    if (!(k in into)) throw new Error(`unknown ${what} ${k}`);
    out[k] = Number(v);
  }
  return out;
}
type Side = { bots: Bots; tune: Record<string, number>; hard: Record<string, number>; baseTune: Record<string, number>; baseHard: Record<string, number> };
const SIDE: Record<string, Side> = {};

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
        const side = SIDE[ns ? tagNS : tagEW];
        Object.assign(side.bots.TUNE, side.baseTune, side.tune);
        Object.assign(side.bots.HARD, side.baseHard, side.hard);
        const t0 = performance.now();
        const lv = String(ns ? nsLevel : ewLevel);
        const r = lv.includes("=")
          ? side.bots.h.pickActionWithSkill(s, seat, parseSkill(lv))
          : side.bots.h.pickActionAtLevel(s, seat, lv as unknown as BotLevel);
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

async function main() {
for (const [tag, dir, ta, ha] of [[tagA, arg("adir", ""), arg("ta", ""), arg("ha", "")], [tagB, arg("bdir", ""), arg("tb", ""), arg("hb", "")]]) {
  const bots = await botsFrom(dir);
  SIDE[tag] = {
    bots,
    tune: parseOver(ta, bots.TUNE, "constant"),
    hard: parseOver(ha, bots.HARD, "setting"),
    baseTune: { ...bots.TUNE },
    baseHard: { ...bots.HARD },
  };
}
let winsA = 0;
let winsB = 0;
const t0 = Date.now();
const maxHands = HANDS > 0 ? HANDS : Infinity;
const rounds = GAMES;
const perRound: number[] = []; // A's net points a hand, per round
for (let g = 0; g < rounds; g++) {
  const seed = (SEED * 1000003 + g * 7919) >>> 0;
  const p0 = st(tagA).handPoints;
  const h0 = st(tagA).hands;
  const w1 = playGame(seed, A, B, tagA, tagB, maxHands); // A is North/South
  const w2 = playGame(seed, B, A, tagB, tagA, maxHands); // same cards, seats swapped
  perRound.push((st(tagA).handPoints - p0) / Math.max(1, st(tagA).hands - h0));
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
const pa = winsA / Math.max(1, total);
const half = 1.96 * Math.sqrt((pa * (1 - pa)) / Math.max(1, total));
const n = perRound.length;
const mean = perRound.reduce((x, y) => x + y, 0) / Math.max(1, n);
const sd = Math.sqrt(perRound.reduce((x, y) => x + (y - mean) * (y - mean), 0) / Math.max(1, n - 1));
const ci = (1.96 * sd) / Math.sqrt(Math.max(1, n));
console.log(
  `${A} vs ${B}, to ${TARGET}, seed ${SEED}: ${st(tagA).hands} hands in ${secs.toFixed(1)}s` +
    (total
      ? `  |  games ${winsA}-${winsB}  (A wins ${(100 * pa).toFixed(1)}% ± ${(100 * half).toFixed(1)})`
      : "") +
    `  |  A net/hand ${mean >= 0 ? "+" : ""}${mean.toFixed(3)} ± ${ci.toFixed(3)} over ${n} rounds`,
);
console.log(line(tagA));
console.log(line(tagB));
}

// Exit explicitly: a module imported from another checkout (--dir) keeps vite-node watching.
main().then(() => process.exit(0));
