import { DISTRIBUTIONS } from './_distribution';
import type { GameOptions } from './types';

// Fisher-Yates shuffle
export function shuffleArray<T>(arr: T[]): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export const DEFAULT_OPTIONS: GameOptions = {
  minLength: 3,
  bagSize: 60,
  startingHand: 20,
  timed: false,
};

export function createBag(options?: Partial<GameOptions>): string[] {
  const size = (options?.bagSize ?? DEFAULT_OPTIONS.bagSize);
  const dist = DISTRIBUTIONS[size] ?? DISTRIBUTIONS[DEFAULT_OPTIONS.bagSize];
  const bag: string[] = [];
  for (const [letter, count] of Object.entries(dist)) {
    for (let i = 0; i < count; i++) bag.push(letter);
  }
  return bag;
}

/**
 * Why a game cannot start with these settings, or null if it can: every player must be able to draw a
 * full starting hand (otherwise the last players start with nothing and can call Bananas immediately).
 */
export function startingHandProblem(startingHand: number, playerCount: number, bagCount: number): string | null {
  const need = startingHand * Math.max(1, playerCount);
  if (need <= bagCount) return null;
  const maxHand = Math.floor(bagCount / Math.max(1, playerCount));
  return `${playerCount} players x ${startingHand} tiles = ${need}, but the bag has ${bagCount}. ` +
    (maxHand >= 1 ? `Use ${maxHand} or fewer starting tiles, or a bigger bag.` : "Use a bigger bag.");
}

export function drawFromBag(bag: string[], count = 1): { tiles: string[]; bag: string[] } {
  const taken = bag.slice(0, count);
  const remaining = bag.slice(count);
  return { tiles: taken, bag: remaining };
}
