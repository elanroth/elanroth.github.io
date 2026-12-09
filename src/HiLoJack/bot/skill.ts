// What a bot of a given strength does differently. One Skill is a handful of
// dials; the ten levels the player picks from (LEVELS, at the bottom) are ten
// settings of those dials, spaced so that each level beats the one below it
// in about the same share of games (58 to 60%, measured with
// scripts/hilojack-botlab.ts; EXECPLAN §8, entry of 2026-12-08).
//
// A bot has three ways to choose a bid or a card:
//   - the simple fixed rules (heuristics.ts): no memory, no sense of the points;
//   - counting cards (medium.ts): every legal card weighed by what the trick is
//     worth and how likely our side is to take it;
//   - looking ahead (hard.ts, solver.ts): imagine the hidden hands many times
//     and play each option forward.
// `slip` and `look` say how often it uses the first and the third; the rest of
// the time it counts cards. Which one decides a given choice comes from the
// position (heuristics.ts decisionSeed), so a replay plays the same way.

import type { BotLevel } from "../engine/types";

export type Skill = {
  // Share of choices made by the simple fixed rules: a lapse.
  slip: number;
  // Share of choices made by looking ahead.
  look: number;
  // Imagined deals per card, and per bid, when it looks ahead.
  worlds: number;
  bidWorlds: number;
  // Reading the table: 0 = it looks ahead in plain random deals of the unseen
  // cards. Above 0, the deals it looks ahead in are picked in proportion to how
  // well they explain what the others have bid and played (solver.ts
  // likelyDeals), and `read` is how far those players are trusted to play by
  // the book. Used once trump is set.
  read: number;
  // With `read`: how many deals are imagined and weighed to pick from.
  candidates: number;
};

export const COUNTING: Skill = { slip: 0, look: 0, worlds: 80, bidWorlds: 96, read: 0, candidates: 800 };

// "slip=0.5" or "look=1,worlds=40": COUNTING with those dials changed (lab use).
export function parseSkill(spec: string): Skill {
  const out: Skill = { ...COUNTING };
  for (const kv of spec.split(",").filter(Boolean)) {
    const [k, v] = kv.split("=");
    if (!(k in out) || !Number.isFinite(Number(v))) throw new Error(`bad skill setting ${kv}`);
    (out as Record<string, number>)[k] = Number(v);
  }
  return out;
}

// The ten levels. Level 1 is the simple rules alone, level 7 counts cards on
// every choice, level 10 looks ahead on every choice and reads the table. In
// between, a level lapses (below 7) or looks ahead (above 7) on a share of
// its choices, in equal steps.
const LOOKING: Skill = { ...COUNTING, read: 0.7 };
export const LEVELS: Record<BotLevel, Skill> = {
  1: { ...COUNTING, slip: 1 },
  2: { ...COUNTING, slip: 5 / 6 },
  3: { ...COUNTING, slip: 4 / 6 },
  4: { ...COUNTING, slip: 3 / 6 },
  5: { ...COUNTING, slip: 2 / 6 },
  6: { ...COUNTING, slip: 1 / 6 },
  7: COUNTING,
  8: { ...LOOKING, look: 1 / 3 },
  9: { ...LOOKING, look: 2 / 3 },
  10: { ...LOOKING, look: 1 },
};

// One line on how a level plays, for the picker.
export function describeLevel(level: BotLevel): string {
  const k = LEVELS[level];
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  if (k.slip >= 1) return "Plays by a few fixed rules and doesn't watch the points.";
  if (k.slip > 0) return `Counts cards on ${pct(1 - k.slip)} of its choices; the rest it plays by simple rules.`;
  if (k.look <= 0) return "Counts cards, protects the Jack and Low, feeds tens to its partner.";
  if (k.look < 1) return `Counts cards, and on ${pct(k.look)} of its choices plays every option ahead first.`;
  return "Plays every option ahead, in the deals that fit what has been bid and played.";
}
