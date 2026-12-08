// Fits the Medium bot's "chance of taking at least k points" curves
// (BID_W in src/HiLoJack/bot/medium.ts).
//
//   npx vite-node scripts/hilojack-bidfit.ts -- --hands 400000
//
// Deals random hands, has one seat pitch in a chosen suit, lets four Medium
// bots play it out in the fast simulator, and fits a logistic curve per k to
// the facts in bidFeatures(). Prints the weights to paste into medium.ts and a
// check of predicted against actual on hands it was not fitted on.
// `--check` skips the fit and only checks the weights already in medium.ts;
// run it after changing how the Medium bot plays its cards.

import { cloneSim, handOver, makeRng, newSim, play, result, shuffleInPlace, turnOf, type Sim } from "../src/HiLoJack/bot/sim";
import { BID_NF, BID_W, bidFeatures, mediumCard, trumpFor } from "../src/HiLoJack/bot/medium";

function arg(name: string, dflt: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}
const N = Number(arg("hands", "400000"));
const SEED = Number(arg("seed", "7"));
const CHECK_ONLY = process.argv.includes("--check"); // only test the weights already in medium.ts

const rand = makeRng(SEED);
const deck = Array.from({ length: 52 }, (_, i) => i);
const X = new Float64Array(N * BID_NF);
const K = new Uint8Array(N); // points the pitching side took
const OPP = new Uint8Array(N);
const f = new Float64Array(BID_NF);

function playOut(s: Sim, pitcher: number, suit: number): void {
  play(s, pitcher, mediumCard(s, pitcher, undefined, suit));
  while (!handOver(s)) {
    const seat = turnOf(s);
    play(s, seat, mediumCard(s, seat));
  }
}

for (let i = 0; i < N; i++) {
  shuffleInPlace(deck, rand);
  const pitcher = i & 3;
  const s = newSim(pitcher, 2, [0, 0], 21);
  for (let seat = 0; seat < 4; seat++) {
    for (let c = 0; c < 6; c++) {
      const id = deck[seat * 6 + c];
      s.hands[seat * 4 + ((id / 13) | 0)] |= 1 << id % 13;
    }
  }
  // Mostly the suit the bot would choose, sometimes another it holds.
  let suit = trumpFor(s.hands, pitcher * 4, 2 + (i % 3));
  if (rand() < 0.35) {
    const held = [0, 1, 2, 3].filter((x) => s.hands[pitcher * 4 + x] !== 0);
    suit = held[(rand() * held.length) | 0];
  }
  bidFeatures(s.hands, pitcher * 4, suit, f);
  X.set(f, i * BID_NF);
  const w = cloneSim(s);
  playOut(w, pitcher, suit);
  const r = result(w);
  K[i] = r.points[pitcher & 1];
  OPP[i] = r.points[(pitcher & 1) ^ 1];
}

const TRAIN = Math.floor(N * 0.8);

// Logistic regression by Newton's method (iteratively reweighted least squares).
function fit(k: number): number[] {
  const w = new Array<number>(BID_NF).fill(0);
  for (let iter = 0; iter < 25; iter++) {
    const H = Array.from({ length: BID_NF }, () => new Array<number>(BID_NF).fill(0));
    const g = new Array<number>(BID_NF).fill(0);
    for (let i = 0; i < TRAIN; i++) {
      const o = i * BID_NF;
      let z = 0;
      for (let j = 0; j < BID_NF; j++) z += w[j] * X[o + j];
      const p = 1 / (1 + Math.exp(-z));
      const y = K[i] >= k ? 1 : 0;
      const d = p * (1 - p) + 1e-9;
      for (let a = 0; a < BID_NF; a++) {
        const xa = X[o + a];
        if (xa === 0) continue;
        g[a] += (y - p) * xa;
        for (let b = a; b < BID_NF; b++) H[a][b] += d * xa * X[o + b];
      }
    }
    for (let a = 0; a < BID_NF; a++) {
      H[a][a] += 1e-3 * TRAIN * 1e-3; // a touch of ridge, keeps rare facts tame
      for (let b = 0; b < a; b++) H[a][b] = H[b][a];
    }
    // Solve H step = g by Gaussian elimination.
    const A = H.map((row, a) => [...row, g[a]]);
    for (let c = 0; c < BID_NF; c++) {
      let piv = c;
      for (let r = c + 1; r < BID_NF; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
      [A[c], A[piv]] = [A[piv], A[c]];
      for (let r = 0; r < BID_NF; r++) {
        if (r === c) continue;
        const m = A[r][c] / A[c][c];
        if (m === 0) continue;
        for (let q = c; q <= BID_NF; q++) A[r][q] -= m * A[c][q];
      }
    }
    let move = 0;
    for (let a = 0; a < BID_NF; a++) {
      const step = A[a][BID_NF] / A[a][a];
      w[a] += step;
      move += Math.abs(step);
    }
    if (move < 1e-6) break;
  }
  return w;
}

if (!CHECK_ONLY) {
  const W = [1, 2, 3, 4].map(fit);
  console.log("export const BID_W: number[][] = [");
  for (const w of W) console.log(`  [${w.map((x) => x.toFixed(3)).join(", ")}],`);
  console.log("];");
  for (let k = 0; k < 4; k++) BID_W[k] = W[k];
}

// Check on the held-out fifth: predicted chance of "at least k" against how
// often it happened, in ten bands of the prediction.
for (const k of [2, 3, 4]) {
  const n = new Array<number>(10).fill(0);
  const pred = new Array<number>(10).fill(0);
  const got = new Array<number>(10).fill(0);
  for (let i = TRAIN; i < N; i++) {
    const o = i * BID_NF;
    let z = 0;
    for (let j = 0; j < BID_NF; j++) z += BID_W[k - 1][j] * X[o + j];
    const p = 1 / (1 + Math.exp(-z));
    const band = Math.min(9, (p * 10) | 0);
    n[band]++;
    pred[band] += p;
    got[band] += K[i] >= k ? 1 : 0;
  }
  console.log(`\nat least ${k} points: predicted -> actual (hands)`);
  for (let b = 0; b < 10; b++) {
    if (n[b] < 50) continue;
    console.log(`  ${(100 * pred[b] / n[b]).toFixed(0).padStart(3)}% -> ${(100 * got[b] / n[b]).toFixed(0).padStart(3)}%  (${n[b]})`);
  }
}
let mine = 0;
let opp = 0;
for (let i = 0; i < N; i++) {
  mine += K[i];
  opp += OPP[i];
}
console.log(`\naverage points per hand: pitching side ${(mine / N).toFixed(3)}, other side ${(opp / N).toFixed(3)}, in play ${((mine + opp) / N).toFixed(3)}`);
