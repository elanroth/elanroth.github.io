// Solver lab: check the solver's numbers against what really happens.
//
//   npx vite-node scripts/hilojack-solverlab.ts -- --mode ranges --level medium --hands 300
//
// Modes
//   agree   how often a level's bots do what the Medium rules would do with the
//           same cards (the solver's `agree` settings come from this)
//   ranges  South watches a table of bots; at every point of every hand the
//           solver says "East holds the J of trump 40%": are such claims right
//           40% of the time? Also prints how much better than no inference.
//   bids    South's bid advice against what happens when South makes each bid
//           in turn and the bots play the hand out (same cards every time)
//   make    the "chance the bid is made" shown beside a card, against how
//           often the bid really was made after a bot played that card
//   play    a side that plays the solver's top card against a side of bots
//   time    how long advice takes at each point of a hand
//
// Options: --level easy|medium|hard (the bots at the table)   --hands N   --seed N
//          --agreePlay X --agreeBid X --candidates N --worlds N --bidWorlds N

import type { Action, Bid, BotLevel as Level, GameState, LegacyBotLevel, Seat } from "../src/HiLoJack/engine/types";
import { BOT_LEVELS, asBotLevel } from "../src/HiLoJack/engine/types";
import { SEATS, teamOf } from "../src/HiLoJack/engine/types";
import { initialState, reducer } from "../src/HiLoJack/engine/reducer";
import { pickActionAtLevel } from "../src/HiLoJack/bot/heuristics";
import { cardId, makeRng, seatIndex } from "../src/HiLoJack/bot/sim";
import { type KnownBids, type SolverOpts, agreeFor, believability, solveBid, solvePlay, solverOpts } from "../src/HiLoJack/bot/solver";

// --level takes 1..10 or an old name (easy = 1, medium = 7, hard = 10).
type BotLevel = Level | LegacyBotLevel;
import { legalPlays } from "../src/HiLoJack/engine/rules";

function arg(name: string, dflt: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}
const MODE = arg("mode", "ranges");
const LEVEL = (asBotLevel(arg("level", "medium")) ?? 7) as Level;
const HANDS = Number(arg("hands", "200"));
const SEED = Number(arg("seed", "1"));
const OPTS: SolverOpts = solverOpts(LEVEL);
for (const k of ["agreePlay", "agreeBid", "candidates", "kept", "minEffective", "chains", "burn", "moves", "worlds", "bidWorlds"] as const) {
  const v = arg(k, "");
  if (v !== "") OPTS[k] = Number(v);
}

function setup(seed: number): GameState {
  let s = initialState("lab", seed);
  s = reducer(s, { type: "SET_OPTIONS", targetScore: 21 });
  for (const seat of SEATS) s = reducer(s, { type: "JOIN_SEAT", seat, uid: `bot-${seat}-lab`, nickname: seat });
  return s;
}

type Hooks = {
  // Called before every bid or card. Return an action to override the bot's.
  before?: (state: GameState, seat: Seat, bids: KnownBids, botAction: Action) => Action | void;
  handEnd?: (state: GameState) => void;
};

// Play hand number `i` of the series (a fresh 0-0 game each, always the same
// cards for the same `i` and --seed) with bots of `level` in every seat.
function playHandAt(i: number, level: BotLevel, hooks: Hooks): void {
  let s = setup(SEED * 100003 + i);
  s = reducer(s, { type: "START_HAND" });
  const bids: KnownBids = [-1, -1, -1, -1];
  for (let guard = 0; guard < 200; guard++) {
    if (s.phase.kind === "scoring" || s.phase.kind === "gameOver") break;
    let acted = false;
    for (const seat of SEATS) {
      const r = pickActionAtLevel(s, seat, level);
      if (!r) continue;
      let a = r.action;
      if (a.type === "BID" || a.type === "PLAY_CARD") {
        const o = hooks.before?.(s, seat, bids, a);
        if (o) a = o;
        if (a.type === "BID") bids[seatIndex(seat)] = a.bid === "pass" ? 0 : (a.bid as number);
      }
      s = reducer(s, a);
      acted = true;
      break;
    }
    if (!acted) throw new Error("stuck");
  }
  hooks.handEnd?.(s);
}

function playHands(n: number, level: BotLevel, hooks: Hooks): void {
  for (let i = 0; i < n; i++) playHandAt(i, level, hooks);
}

const pct = (x: number) => `${(100 * x).toFixed(1)}%`;

if (MODE === "agree") {
  for (const level of BOT_LEVELS) {
    let plays = 0;
    let same = 0;
    let bidsN = 0;
    let bidSame = 0;
    playHands(level > 7 ? Math.min(HANDS, 150) : HANDS, level, {
      before(state, seat, _b, a) {
        const m = pickActionAtLevel(state, seat, "medium");
        if (!m) return;
        if (a.type === "PLAY_CARD" && m.action.type === "PLAY_CARD" && state.phase.kind === "playing") {
          const legal = state.phase.trump
            ? legalPlays(state.hands[seat], state.phase.trick.cards, state.phase.trump)
            : state.hands[seat];
          if (legal.length < 2) return;
          plays++;
          if (cardId(a.card) === cardId(m.action.card)) same++;
        } else if (a.type === "BID" && m.action.type === "BID") {
          bidsN++;
          if (a.bid === m.action.bid) bidSame++;
        }
      },
    });
    const used = agreeFor(level);
    console.log(`level ${String(level).padStart(2)}: plays the Medium card ${pct(same / plays)} of ${plays} (solver assumes ${pct(used.play)}); bids the Medium bid ${pct(bidSame / bidsN)} of ${bidsN} (assumes ${pct(used.bid)})`);
  }
}

if (MODE === "ranges") {
  // Buckets of claimed chance -> how often true. With and without inference.
  const B = 10;
  const mk = () => ({ n: new Float64Array(B), p: new Float64Array(B), hit: new Float64Array(B), brier: 0, logloss: 0, count: 0 });
  const withInf = mk();
  const noInf = mk();
  // "No inference": agree 0 switches the weighing off, so every allowed deal counts the same.
  const flat: SolverOpts = { ...OPTS, worlds: 1, agreePlay: 0, agreeBid: 0 };
  const sharp: SolverOpts = { ...OPTS, worlds: 1 };
  let ess = 0;
  let essN = 0;
  let minEss = Infinity;
  let truthN = 0;
  let truthOdd = 0;
  let shuffledN = 0;
  let solveMs = 0;
  const rand = makeRng(SEED);
  const add = (acc: ReturnType<typeof mk>, p: number, truth: boolean) => {
    const b = Math.min(B - 1, Math.floor(p * B));
    acc.n[b]++;
    acc.p[b] += p;
    if (truth) acc.hit[b]++;
    acc.brier += (p - (truth ? 1 : 0)) ** 2;
    const q = Math.min(1 - 1e-4, Math.max(1e-4, p));
    acc.logloss += -(truth ? Math.log(q) : Math.log(1 - q));
    acc.count++;
  };
  playHands(HANDS, LEVEL, {
    before(state, seat, bids) {
      if (state.phase.kind !== "playing" || state.phase.trump === null) return;
      if (seat !== "S" && rand() > 0.34) return; // South's own turns, and a third of the others
      // On the true hands the model should find nothing odd at a Medium table.
      truthN++;
      if (believability(state, "S", { ...OPTS, agreePlay: 0.999999, agreeBid: 0.999999 }, bids) < 0.99) truthOdd++;
      const trump = state.phase.trump;
      for (const [acc, o] of [[withInf, sharp], [noInf, flat]] as const) {
        const t0 = performance.now();
        const adv = solvePlay(state, "S", o, rand, bids);
        if (o === sharp) solveMs += performance.now() - t0;
        if (o !== flat) {
          ess += adv.effective;
          essN++;
          if (adv.effective < minEss) minEss = adv.effective;
          if (adv.shuffled) shuffledN++;
        }
        for (const line of adv.ranges) {
          for (const st of SEATS) {
            const p = line.seats[st];
            if (p === undefined) continue;
            const truth = line.card
              ? state.hands[st].some((c) => c.suit === line.card!.suit && c.rank === line.card!.rank)
              : state.hands[st].some((c) => c.suit === trump);
            add(acc, p, truth);
          }
        }
      }
    },
  });
  for (const [name, acc] of [["with inference", withInf], ["no inference", noInf]] as const) {
    console.log(`\n${name}: ${acc.count} claims, Brier ${(acc.brier / acc.count).toFixed(4)}, log loss ${(acc.logloss / acc.count).toFixed(4)}`);
    console.log("  claimed   actual   claims");
    for (let b = 0; b < B; b++) {
      if (!acc.n[b]) continue;
      console.log(`  ${pct(acc.p[b] / acc.n[b]).padStart(6)}   ${pct(acc.hit[b] / acc.n[b]).padStart(6)}   ${acc.n[b]}`);
    }
  }
  console.log(`\ntrue hands: in ${truthOdd} of ${truthN} positions someone had done something the Medium rules would not`);
  console.log(`\neffective deals: mean ${(ess / essN).toFixed(0)}, lowest ${minEss} (of ${OPTS.candidates}); walked in ${pct(shuffledN / essN)} of positions; ${(solveMs / essN).toFixed(0)} ms each`);
}

if (MODE === "bids") {
  // South gets advice on its first bid, then the hand is played by the bots
  // with South making each bid in turn (same cards each time).
  const rand = makeRng(SEED);
  const rows: Record<string, { n: number; value: number; actual: number; make: number; made: number; pitched: number }> = {};
  let t = 0;
  let nAdv = 0;
  for (let i = 0; i < HANDS; i++) {
    let advice: ReturnType<typeof solveBid> | null = null;
    playHandAt(i, LEVEL, {
      before(state, seat) {
        if (seat === "S" && state.phase.kind === "bidding" && !advice) {
          const t0 = performance.now();
          advice = solveBid(state, "S", OPTS, rand);
          t += performance.now() - t0;
          nAdv++;
        }
      },
    });
    if (!advice) continue;
    const adv = advice as ReturnType<typeof solveBid>;
    for (const line of adv.options) {
      let delta = 0;
      let pitched = false;
      let made = false;
      playHandAt(i, LEVEL, {
        before(state, seat, _b, a) {
          if (seat === "S" && a.type === "BID") return { type: "BID", seat: "S", bid: line.bid as Bid };
        },
        handEnd(end) {
          if (end.phase.kind !== "scoring") return;
          delta = end.phase.deltas.NS - end.phase.deltas.EW;
          pitched = end.phase.pitcher === "S";
          made = end.phase.pitcherMadeBid;
        },
      });
      const key = String(line.bid);
      const r = (rows[key] ??= { n: 0, value: 0, actual: 0, make: 0, made: 0, pitched: 0 });
      r.n++;
      r.value += line.value;
      r.actual += delta;
      if (pitched && line.make !== null) {
        r.pitched++;
        r.make += line.make;
        if (made) r.made++;
      }
    }
  }
  console.log(`bid advice: ${(t / nAdv).toFixed(0)} ms each (${nAdv} hands, bots: ${LEVEL})`);
  console.log("  bid    solver value   actual points   solver make   actually made   (when South pitched)");
  for (const k of ["pass", "2", "3", "4", "5"]) {
    const r = rows[k];
    if (!r) continue;
    console.log(
      `  ${k.padEnd(5)}  ${(r.value / r.n).toFixed(2).padStart(8)}       ${(r.actual / r.n).toFixed(2).padStart(8)}        ${r.pitched ? pct(r.make / r.pitched).padStart(6) : "     -"}        ${r.pitched ? pct(r.made / r.pitched).padStart(6) : "     -"}        ${r.pitched}`,
    );
  }
}

if (MODE === "make") {
  const rand = makeRng(SEED);
  const B = 5;
  const n = new Float64Array(B);
  const p = new Float64Array(B);
  const hit = new Float64Array(B);
  for (let i = 0; i < HANDS; i++) {
    const claims: number[] = [];
    playHandAt(i, LEVEL, {
      before(state, seat, bids, a) {
        if (seat !== "S" || state.phase.kind !== "playing" || a.type !== "PLAY_CARD") return;
        const adv = solvePlay(state, "S", OPTS, rand, bids);
        const line = adv.cards.find((l) => cardId(l.card) === cardId(a.card));
        if (line && adv.cards.length > 1) claims.push(line.make);
      },
      handEnd(end) {
        if (end.phase.kind !== "scoring") return;
        for (const c of claims) {
          const b = Math.min(B - 1, Math.floor(c * B));
          n[b]++;
          p[b] += c;
          if (end.phase.pitcherMadeBid) hit[b]++;
        }
      },
    });
  }
  console.log(`"bid is made" beside the card a ${LEVEL} bot then played, against what happened:`);
  console.log("  claimed   actual   claims");
  for (let b = 0; b < B; b++) if (n[b]) console.log(`  ${pct(p[b] / n[b]).padStart(6)}   ${pct(hit[b] / n[b]).padStart(6)}   ${n[b]}`);
}

if (MODE === "play") {
  // North/South play the solver's top choice (cards only, or bids too with
  // --bids 1); East/West are bots. Then the same deals with bots all round.
  const useBids = arg("bids", "0") === "1";
  const rand = makeRng(SEED);
  let solverPts = 0;
  let botPts = 0;
  let n = 0;
  for (let i = 0; i < HANDS; i++) {
    let a = 0;
    let b = 0;
    playHandAt(i, LEVEL, {
      before(state, seat, bids) {
        if (teamOf(seat) !== "NS") return;
        if (state.phase.kind === "playing") {
          const adv = solvePlay(state, seat, OPTS, rand, bids);
          if (adv.cards.length) return { type: "PLAY_CARD", seat, card: adv.cards[0].card };
        } else if (useBids && state.phase.kind === "bidding") {
          const adv = solveBid(state, seat, OPTS, rand);
          let best = adv.options[0];
          for (const o of adv.options) if (o.value > best.value) best = o;
          return { type: "BID", seat, bid: best.bid };
        }
      },
      handEnd(end) {
        if (end.phase.kind === "scoring") a = end.phase.deltas.NS - end.phase.deltas.EW;
      },
    });
    playHandAt(i, LEVEL, {
      handEnd(end) {
        if (end.phase.kind === "scoring") b = end.phase.deltas.NS - end.phase.deltas.EW;
      },
    });
    solverPts += a;
    botPts += b;
    n++;
    if (n % 25 === 0) console.log(`  ${n} hands: solver side ${(solverPts / n).toFixed(3)} per hand, bots in the same seats ${(botPts / n).toFixed(3)}`);
  }
  console.log(`North/South net points per hand over ${n} deals against ${LEVEL} bots (${useBids ? "bids and cards" : "cards only"}):`);
  console.log(`  solver's top choice ${(solverPts / n).toFixed(3)}    ${LEVEL} bots ${(botPts / n).toFixed(3)}    gain ${((solverPts - botPts) / n).toFixed(3)}`);
}

if (MODE === "time") {
  const rand = makeRng(SEED);
  const byTrick: { n: number; ms: number; max: number }[] = Array.from({ length: 7 }, () => ({ n: 0, ms: 0, max: 0 }));
  playHands(HANDS, LEVEL, {
    before(state, seat, bids) {
      if (seat !== "S") return;
      const t0 = performance.now();
      const slot = state.phase.kind === "bidding" ? 0 : state.phase.kind === "playing" ? state.phase.handLog.length + 1 : -1;
      if (slot < 0) return;
      if (state.phase.kind === "bidding") solveBid(state, "S", OPTS, rand);
      else solvePlay(state, "S", OPTS, rand, bids);
      const dt = performance.now() - t0;
      byTrick[slot].n++;
      byTrick[slot].ms += dt;
      if (dt > byTrick[slot].max) byTrick[slot].max = dt;
    },
  });
  byTrick.forEach((r, i) => {
    if (r.n) console.log(`${i === 0 ? "bid    " : `trick ${i}`}: ${(r.ms / r.n).toFixed(0)} ms average, ${r.max.toFixed(0)} ms worst (${r.n})`);
  });
}
