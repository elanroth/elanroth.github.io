// Pure transaction bodies used by rtdb.ts. Kept free of Firebase imports so they can be unit-tested.
// Each returns the value to write back plus the outcome; callers must re-derive the outcome on every
// invocation because RTDB may re-run a transaction body several times with fresher data.
import type { GameStatus, PlayerId } from "../types";
import { shuffleArray } from "../utils";

export const MIN_BAG_FOR_DUMP = 3;

export type DumpTxResult =
  | { ok: true; nextBag: string[]; drawn: string[] }
  | { ok: false; nextBag: string[] | null; drawn: [] };

/** Return `letters` to the bag and draw 3 per letter, but only if the bag already holds at least 3 per letter. */
export function dumpTx(curr: unknown, letters: string[], shuffle: (a: string[]) => string[] = shuffleArray): DumpTxResult {
  const current: string[] = Array.isArray(curr) ? [...curr] : [];
  const need = MIN_BAG_FOR_DUMP * letters.length;
  if (letters.length === 0 || current.length < need) {
    // Leave the bag untouched (write back what we saw; null stays null)
    return { ok: false, nextBag: Array.isArray(curr) ? (curr as string[]) : null, drawn: [] };
  }
  const bag = shuffle([...current, ...letters]);
  const drawn = bag.slice(0, need);
  return { ok: true, nextBag: bag.slice(need), drawn };
}

export type TakeTxResult = { nextBag: string[] | null; drawn: string[] };

/** Take up to `count` letters from the front of the bag. With `exact`, take nothing unless `count` are available. */
export function takeTx(curr: unknown, count: number, exact = false): TakeTxResult {
  const bag: string[] = Array.isArray(curr) ? (curr as string[]) : [];
  if (count <= 0 || bag.length === 0 || (exact && bag.length < count)) {
    return { nextBag: Array.isArray(curr) ? bag : null, drawn: [] };
  }
  const take = Math.min(count, bag.length);
  return { nextBag: bag.slice(take), drawn: bag.slice(0, take) };
}

export type BananasTxResult = { next: GameStatus; won: boolean; winnerId?: PlayerId };

/** First caller flips the game to banana-split; later callers keep the existing winner. */
export function bananasTx(curr: unknown, winnerId: PlayerId, now: number): BananasTxResult {
  const status = (curr ?? null) as GameStatus | null;
  if (status && status.phase === "banana-split") {
    return { next: status, won: false, winnerId: status.winnerId };
  }
  return { next: { phase: "banana-split", winnerId, updatedAt: now }, won: true, winnerId };
}

export type ClaimTxResult = { next: unknown; claimed: boolean };

/** Claim an open, unexpired request for `claimer` (who must not be the requester). */
export function claimRequestTx(curr: unknown, claimer: PlayerId, now: number): ClaimTxResult {
  const req = curr as { from?: string; status?: string; expiresAt?: number } | null;
  if (!req || typeof req !== "object") return { next: curr ?? null, claimed: false };
  if (req.status !== "open") return { next: req, claimed: false };
  if (req.from === claimer) return { next: req, claimed: false };
  if (typeof req.expiresAt === "number" && req.expiresAt <= now) return { next: req, claimed: false };
  return { next: { ...req, status: "accepted", acceptedBy: claimer, resolvedAt: now }, claimed: true };
}
