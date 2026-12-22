// How long a bot thinks, per decision, through the real engine.
//
//   npm run hilojack:timing -- --level 10 --games 20
//
// Four bots of the given level play whole games (to 21). Every bid and every
// card choice is timed as the drivers call it (pickActionAtLevel), and the
// report gives mean, 95th percentile and worst case for bids and for cards by
// trick number. Run it on an idle machine; the first decisions include warm-up.
//
// Options: --level 1..10 (or a skill spec, e.g. "look=1,worlds=120")   --games N   --seed N
//          --dir PATH  time the bots of another checkout (PATH/src/HiLoJack/bot/heuristics.ts)

import type { Action, BotLevel, GameState, Seat } from "../src/HiLoJack/engine/types";
import { SEATS } from "../src/HiLoJack/engine/types";
import { initialState, reducer } from "../src/HiLoJack/engine/reducer";
import { parseSkill } from "../src/HiLoJack/bot/skill";

function arg(name: string, dflt: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}

const LEVEL = arg("level", "10");
const GAMES = Number(arg("games", "10"));
const SEED = Number(arg("seed", "7"));
const DIR = arg("dir", "");

type Pick = (s: GameState, seat: Seat) => { action: Action; reason: string } | null;

async function main() {
  const mod = DIR
    ? await import(`${DIR}/src/HiLoJack/bot/heuristics.ts`)
    : await import("../src/HiLoJack/bot/heuristics");
  const pick: Pick = LEVEL.includes("=")
    ? (s, seat) => mod.pickActionWithSkill(s, seat, parseSkill(LEVEL))
    : (s, seat) => mod.pickActionAtLevel(s, seat, Number(LEVEL) as BotLevel);

  const times: Record<string, number[]> = {};
  const note = (k: string, ms: number) => (times[k] ??= []).push(ms);

  for (let g = 0; g < GAMES; g++) {
    let s = initialState("timing", (SEED * 1000003 + g * 7919) >>> 0);
    s = reducer(s, { type: "SET_OPTIONS", targetScore: 21 });
    for (const seat of SEATS) s = reducer(s, { type: "JOIN_SEAT", seat, uid: `bot-${seat}`, nickname: seat });
    s = reducer(s, { type: "START_HAND" });
    let guard = 0;
    while (s.phase.kind !== "gameOver" && guard++ < 100000) {
      let action: Action | null = null;
      if (s.phase.kind === "scoring") action = s.phase.applied ? { type: "START_HAND" } : { type: "SCORE_HAND" };
      else if (s.phase.kind === "playing" && s.phase.trick.cards.length === 4) action = { type: "RESOLVE_TRICK" };
      else {
        for (const seat of SEATS as readonly Seat[]) {
          const t0 = performance.now();
          const r = pick(s, seat);
          const dt = performance.now() - t0;
          if (!r || (r.action.type !== "BID" && r.action.type !== "PLAY_CARD")) continue;
          if (r.action.type === "BID") note("bid", dt);
          else if (s.phase.kind === "playing") note(`card t${s.phase.handLog.length + 1}`, dt);
          action = r.action;
          break;
        }
      }
      if (!action) throw new Error(`stuck in ${s.phase.kind}`);
      s = reducer(s, action);
    }
  }

  const row = (k: string, xs: number[]) => {
    const a = xs.slice().sort((p, q) => p - q);
    const mean = a.reduce((p, q) => p + q, 0) / a.length;
    const p95 = a[Math.min(a.length - 1, Math.floor(0.95 * a.length))];
    return `${k.padEnd(9)} n ${String(a.length).padStart(5)}  mean ${mean.toFixed(1).padStart(6)} ms  p95 ${p95
      .toFixed(1)
      .padStart(6)} ms  max ${a[a.length - 1].toFixed(1).padStart(6)} ms`;
  };
  console.log(`level ${LEVEL}${DIR ? ` (${DIR})` : ""}, ${GAMES} games`);
  const all: number[] = [];
  for (const k of Object.keys(times).sort()) {
    console.log(row(k, times[k]));
    if (k !== "bid") all.push(...times[k]);
  }
  console.log(row("cards", all));
}

// Exit explicitly: a module imported from another checkout (--dir) keeps vite-node watching.
main().then(() => process.exit(0));
