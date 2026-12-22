// Blunder audit: four bots of one level play hands through the real engine,
// and every card they choose (with a real choice to make) is judged against an
// oracle.
//
//   npm run hilojack:blunders -- --level 7 --hands 300
//
// The oracle. At each decision it imagines `--deals` ways the cards the seat
// cannot see might lie (consistent with every void shown; observe.ts
// sampleWorld), and in each one works out by exact search (exact.ts, every
// hand face up, best play all round) what every legal card is worth to the
// seat's side in points (from 0-0, so no game bonus). A choice is
//   dominated  — some other card is worth at least as much in EVERY imagined
//                deal and, on average, at least `--dom` points more;
//   costly     — on average it is worth at least `--cost` points less than the
//                best card (the oracle's choice).
// Neither is proof of a mistake: with hidden cards there is no single right
// card, and exact search lets everyone see everything once the card is
// chosen. A dominated choice is the strong signal; costly is a broader net.
//
// Choices are sorted into kinds (overtook partner, trumped a lost trick, fed
// points to the opponents, ...) and the report gives counts per kind with a few
// example positions.
//
// Options: --level 1..10 or a skill spec ("look=1,worlds=40")   --hands N   --seed N
//          --deals K (oracle deals per decision, default 24)   --dom 0.1   --cost 0.5
//          --show N (examples per kind, default 2)   --ta "pip=0.04,..." (TUNE overrides)
//          --dir PATH  audit the bots of another checkout (PATH/src/HiLoJack/bot/*)

import type { Action, BotLevel, GameState, Seat } from "../src/HiLoJack/engine/types";
import { SEATS } from "../src/HiLoJack/engine/types";
import { initialState, reducer } from "../src/HiLoJack/engine/reducer";
import { parseSkill } from "../src/HiLoJack/bot/skill";
import {
  PIPS, R_JACK, type Sim, beatsBest, cardId, cardText, legalMasks, loBit, makeRng, seatIndex, suitGlyph,
} from "../src/HiLoJack/bot/sim";
import { observe, sampleWorld, unseenCards } from "../src/HiLoJack/bot/observe";
import { exactValues } from "../src/HiLoJack/bot/exact";

function arg(name: string, dflt: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}

const LEVEL = arg("level", "7");
const HANDS = Number(arg("hands", "100"));
const SEED = Number(arg("seed", "1"));
const DEALS = Number(arg("deals", "24"));
const DOM = Number(arg("dom", "0.1"));
const COST = Number(arg("cost", "0.5"));
const SHOW = Number(arg("show", "2"));
const DIR = arg("dir", "");
const TA = arg("ta", "");

type Pick = (s: GameState, seat: Seat) => { action: Action; reason: string } | null;

type Kind = { n: number; dom: number; costly: number; loss: number; examples: string[] };

function movesOf(s: Sim, seat: number): number[] {
  const m = new Int32Array(4);
  legalMasks(s, seat, m);
  const out: number[] = [];
  for (let x = 0; x < 4; x++) {
    let mask = m[x];
    while (mask) {
      const r = loBit(mask);
      mask &= mask - 1;
      out.push(x * 13 + r);
    }
  }
  return out;
}

function prize(c: number, T: number): number {
  // pips, with the Jack of trump counted as a whole point (~30 pips)
  return PIPS[c % 13] + (((c / 13) | 0) === T && c % 13 === R_JACK ? 30 : 0);
}

// What kind of choice was this, given the better card?
function kindOf(s: Sim, me: number, chosen: number, better: number): string {
  const T = s.trump;
  const suitOf = (c: number) => (c / 13) | 0;
  if (T < 0) return "opening lead";
  if (s.n === 0) {
    const opp1 = (me + 1) & 3;
    const opp2 = (me + 3) & 3;
    const sc = suitOf(chosen);
    const intoVoid =
      sc !== T &&
      ((((s.voids[opp1] >> sc) & 1) && !((s.voids[opp1] >> T) & 1)) ||
        (((s.voids[opp2] >> sc) & 1) && !((s.voids[opp2] >> T) & 1)));
    if (intoVoid) return "lead: into a known void";
    if (suitOf(better) === T && sc !== T) return "lead: side suit, trump was better";
    if (sc === T && suitOf(better) !== T) return "lead: trump, side suit was better";
    if (sc === T) return "lead: wrong trump";
    if (sc === suitOf(better)) return "lead: wrong card of the suit";
    return "lead: wrong side suit";
  }
  const partner = (me + 2) & 3;
  const winSeat = s.tSeat[s.best];
  const partnerWinning = winSeat === partner;
  const winsC = beatsBest(s, chosen);
  const winsB = beatsBest(s, better);
  if (partnerWinning && winsC && !winsB) return "follow: overtook partner's winner";
  if (!winsC && winsB) return "follow: did not take the trick";
  if (winsC && !winsB) return partnerWinning ? "follow: overtook partner's winner" : "follow: took a trick better lost";
  if (winsC && winsB) {
    if (suitOf(chosen) === T && suitOf(better) !== T) return "follow: won with trump, side card would do";
    if (prize(chosen, T) > prize(better, T)) return "follow: won with a point card, needlessly";
    return "follow: won with the wrong card";
  }
  // neither wins
  if (partnerWinning) {
    if (prize(chosen, T) < prize(better, T)) return "follow: did not feed partner";
    if (suitOf(chosen) === T && suitOf(better) !== T) return "follow: wasted a trump under partner";
    return "follow: wrong card under partner";
  }
  if (suitOf(chosen) === T && suitOf(better) !== T) return "follow: threw a trump on a lost trick";
  if (prize(chosen, T) > prize(better, T)) return "follow: fed points to the opponents";
  return "follow: wrong discard";
}

function describe(s: Sim, me: number): string {
  const hand: string[] = [];
  for (let x = 0; x < 4; x++) {
    let m = s.hands[me * 4 + x];
    while (m) {
      const r = loBit(m);
      m &= m - 1;
      hand.push(cardText(x * 13 + r));
    }
  }
  const trick: string[] = [];
  for (let i = 0; i < s.n; i++) trick.push(`${"NESW"[s.tSeat[i]]}:${cardText(s.tCard[i])}`);
  const T = s.trump >= 0 ? suitGlyph(s.trump) : "-";
  const low = s.loRank < 13 ? ` low-so-far ${cardText(s.trump * 13 + s.loRank)}` : "";
  return `${"NESW"[me]} trick ${s.done + 1}, trump ${T}, pitcher ${"NESW"[s.pitcher]} bid ${s.bid}${low}; hand ${hand.join(" ")}; trick [${trick.join(" ")}]`;
}

async function main() {
  const mod = DIR ? await import(`${DIR}/src/HiLoJack/bot/heuristics.ts`) : await import("../src/HiLoJack/bot/heuristics");
  if (TA) {
    const med = DIR ? await import(`${DIR}/src/HiLoJack/bot/medium.ts`) : await import("../src/HiLoJack/bot/medium");
    for (const kv of TA.split(",").filter(Boolean)) {
      const [k, v] = kv.split("=");
      if (!(k in med.TUNE)) throw new Error(`unknown constant ${k}`);
      med.TUNE[k] = Number(v);
    }
  }
  const pick: Pick = LEVEL.includes("=")
    ? (s, seat) => mod.pickActionWithSkill(s, seat, parseSkill(LEVEL))
    : (s, seat) => mod.pickActionAtLevel(s, seat, Number(LEVEL) as BotLevel);

  const kinds: Record<string, Kind> = {};
  const byMode: Record<string, { n: number; dom: number; costly: number; loss: number }> = {};
  let decisions = 0;
  let choices = 0;
  let totalLoss = 0;
  const rand = makeRng(SEED * 7 + 3);
  const t0 = Date.now();

  for (let h = 0; h < HANDS; h++) {
    let s = initialState("audit", (SEED * 1000003 + h * 7919) >>> 0);
    s = reducer(s, { type: "SET_OPTIONS", targetScore: 21 });
    for (const seat of SEATS) s = reducer(s, { type: "JOIN_SEAT", seat, uid: `bot-${seat}`, nickname: seat });
    s = reducer(s, { type: "START_HAND" });
    let guard = 0;
    while (s.phase.kind !== "scoring" && s.phase.kind !== "gameOver" && guard++ < 1000) {
      let action: Action | null = null;
      if (s.phase.kind === "playing" && s.phase.trick.cards.length === 4) action = { type: "RESOLVE_TRICK" };
      else {
        for (const seat of SEATS as readonly Seat[]) {
          const r = pick(s, seat);
          if (!r || (r.action.type !== "BID" && r.action.type !== "PLAY_CARD")) continue;
          action = r.action;
          if (r.action.type === "PLAY_CARD" && s.phase.kind === "playing") {
            decisions++;
            const obs = observe(s, seat);
            const me = seatIndex(seat);
            const moves = movesOf(obs, me);
            if (moves.length > 1) {
              choices++;
              const chosen = cardId(r.action.card);
              const ci = moves.indexOf(chosen);
              const team = me & 1;
              const vals = moves.map(() => [] as number[]);
              const out = new Int32Array(moves.length);
              const pool = unseenCards(obs, me);
              for (let d = 0; d < DEALS; d++) {
                const w = sampleWorld(obs, me, rand, pool);
                exactValues(w, team, moves, out);
                for (let i = 0; i < moves.length; i++) vals[i].push(out[i]);
              }
              const mean = vals.map((v) => v.reduce((a, b) => a + b, 0) / v.length);
              let bi = 0;
              for (let i = 1; i < moves.length; i++) if (mean[i] > mean[bi] + 1e-9) bi = i;
              const loss = mean[bi] - mean[ci];
              let domBy = -1;
              for (let i = 0; i < moves.length; i++) {
                if (i === ci || mean[i] - mean[ci] < DOM - 1e-9) continue;
                if (vals[i].every((v, d) => v >= vals[ci][d])) {
                  if (domBy < 0 || mean[i] > mean[domBy]) domBy = i;
                }
              }
              const mode = /^(played ahead|searched every line)/.test(r.reason)
                ? "look-ahead"
                : /(lowest|highest|opening lead sets)/.test(r.reason) && !/%/.test(r.reason)
                  ? "simple rules"
                  : "counting";
              const bm = (byMode[mode] ??= { n: 0, dom: 0, costly: 0, loss: 0 });
              bm.n++;
              bm.loss += loss;
              totalLoss += loss;
              if (domBy >= 0 || loss >= COST - 1e-9) {
                const better = domBy >= 0 ? moves[domBy] : moves[bi];
                const kind = kindOf(obs, me, chosen, better);
                const k = (kinds[kind] ??= { n: 0, dom: 0, costly: 0, loss: 0, examples: [] });
                k.n++;
                k.loss += loss;
                if (domBy >= 0) {
                  k.dom++;
                  bm.dom++;
                }
                if (loss >= COST - 1e-9) {
                  k.costly++;
                  bm.costly++;
                }
                if (k.examples.length < SHOW) {
                  const list = moves
                    .map((m, i) => `${cardText(m)} ${mean[i] >= 0 ? "+" : ""}${mean[i].toFixed(2)}`)
                    .join(", ");
                  k.examples.push(
                    `${describe(obs, me)}\n      played ${cardText(chosen)} (${mode}: ${r.reason})\n      ${
                      domBy >= 0 ? `dominated by ${cardText(moves[domBy])}` : `best ${cardText(moves[bi])}`
                    }; oracle: ${list}`,
                  );
                }
              }
            }
          }
          break;
        }
      }
      if (!action) throw new Error(`stuck in ${s.phase.kind}`);
      s = reducer(s, action);
    }
  }

  const secs = (Date.now() - t0) / 1000;
  let dom = 0;
  let costly = 0;
  for (const k of Object.values(kinds)) {
    dom += k.dom;
    costly += k.costly;
  }
  console.log(
    `level ${LEVEL}${DIR ? ` (${DIR})` : ""}${TA ? ` tune ${TA}` : ""}: ${HANDS} hands, ${decisions} cards, ${choices} with a choice, ${DEALS} oracle deals each, ${secs.toFixed(0)}s`,
  );
  console.log(
    `  dominated ${dom} (${((1000 * dom) / Math.max(1, choices)).toFixed(1)} per 1000 choices)   costly (>= ${COST}) ${costly} (${(
      (1000 * costly) /
      Math.max(1, choices)
    ).toFixed(1)} per 1000)   mean loss vs oracle ${(totalLoss / Math.max(1, choices)).toFixed(3)} pts/choice`,
  );
  for (const [m, v] of Object.entries(byMode)) {
    console.log(
      `  by ${m.padEnd(12)} ${String(v.n).padStart(5)} choices  dominated ${String(v.dom).padStart(4)}  costly ${String(v.costly).padStart(4)}  mean loss ${(v.loss / v.n).toFixed(3)}`,
    );
  }
  const sorted = Object.entries(kinds).sort((a, b) => b[1].dom - a[1].dom || b[1].costly - a[1].costly);
  for (const [name, k] of sorted) {
    console.log(
      `\n  ${name}: dominated ${k.dom}, costly ${k.costly}, flagged ${k.n}, mean loss ${(k.loss / k.n).toFixed(2)}`,
    );
    for (const e of k.examples) console.log(`    - ${e}`);
  }
}

// Exit explicitly: a module imported from another checkout (--dir) keeps vite-node watching.
main().then(() => process.exit(0));
