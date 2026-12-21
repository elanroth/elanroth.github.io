// The game in progress, in localStorage. This slot is what a reload (or the
// Home Screen app being reopened) resumes from, synchronously, exactly as
// before; it is also the write-ahead copy of the current record: it is written
// on every move, so whatever the device store or the database missed when the
// page was closed is recovered from here on the next visit.
//
// Shape: the old {v:1, seed, events} plus the record's id, journal and
// metadata. A slot without an id was written by the code before saved games
// (or is the game that was in progress when it shipped): reading it adopts it
// as a record, once, and writes the id back.

import type { LogEntry } from "../log/logger";
import type { PracticeEvent } from "../practice/driver";
import { type GameRecord, type JournalEntry, NO_SYNC, buildStamp, eventsFromJournal, makeRecordId } from "./record";

export const STATE_KEY = "hilojack_practice_v1";
export const LOG_KEY = "hilojack_practice_log_v1";

export type KV = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type Slot = {
  v: 1;
  seed: number;
  events: PracticeEvent[];
  id?: string;
  journal?: JournalEntry[];
  startedAt?: number;
  uid?: string;
  nickname?: string;
  build?: string;
};

export function defaultKV(): KV | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function readSlot(ls: KV | null): Slot | null {
  if (!ls) return null;
  try {
    const raw = ls.getItem(STATE_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Slot;
    if (p && p.v === 1 && typeof p.seed === "number" && Array.isArray(p.events)) return p;
  } catch {
    /* unreadable */
  }
  return null;
}

export function writeSlot(ls: KV | null, slot: Slot): boolean {
  if (!ls) return false;
  try {
    ls.setItem(STATE_KEY, JSON.stringify(slot));
    return true;
  } catch {
    // Full: keep at least what resuming needs (the device store has the rest).
    try {
      const { journal: _j, ...lean } = slot;
      ls.setItem(STATE_KEY, JSON.stringify(lean));
    } catch {
      /* the game goes on in memory */
    }
    return false;
  }
}

export function clearSlot(ls: KV | null) {
  try {
    ls?.removeItem(STATE_KEY);
  } catch {
    /* ignore */
  }
}

// The current game's log as the logger persisted it.
export function readSlotLog(ls: KV | null): LogEntry[] {
  if (!ls) return [];
  try {
    const raw = ls.getItem(LOG_KEY);
    if (!raw) return [];
    const p = JSON.parse(raw) as { entries?: LogEntry[] };
    return Array.isArray(p.entries) ? p.entries : [];
  } catch {
    return [];
  }
}

function sameEvents(a: readonly PracticeEvent[], b: readonly PracticeEvent[]): number {
  // length of the common prefix
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (JSON.stringify(a[i]) !== JSON.stringify(b[i])) return i;
  return n;
}

// The record for the game in the slot (adopting a slot from before saved
// games), or null when there is none. `log` defaults to the logger's copy.
export function recordFromSlot(
  ls: KV | null,
  who: { uid: string; nickname: string },
  now: number = Date.now(),
  log: LogEntry[] = readSlotLog(ls),
): GameRecord | null {
  const slot = readSlot(ls);
  if (!slot) return null;
  let journal: JournalEntry[];
  if (Array.isArray(slot.journal)) {
    journal = slot.journal;
    // An older page may have written only `events` since: the events decide
    // the game, so bring the journal in line (keeping what it had).
    const derived = eventsFromJournal(journal);
    const common = sameEvents(derived, slot.events);
    if (common !== derived.length || common !== slot.events.length) {
      journal = journal.concat(common < derived.length ? [{ cut: common }] : [], slot.events.slice(common));
    }
  } else {
    journal = slot.events.slice();
  }
  const startedAt = slot.startedAt ?? (log.length ? log[0].ts : now);
  const uid = slot.uid ?? who.uid;
  const rec: GameRecord = {
    v: 1,
    id: slot.id ?? makeRecordId(uid, startedAt),
    kind: "solo",
    uid,
    nickname: slot.nickname ?? who.nickname,
    seed: slot.seed,
    startedAt,
    updatedAt: Math.max(startedAt, log.length ? log[log.length - 1].ts : 0),
    build: slot.build ?? (slot.id ? buildStamp() : "before saved games"),
    journal,
    log,
    sync: NO_SYNC,
  };
  if (!slot.id || journal !== slot.journal) writeSlot(ls, slotOf(rec, eventsFromJournal(journal)));
  return rec;
}

export function slotOf(r: GameRecord, events: PracticeEvent[]): Slot {
  return {
    v: 1,
    seed: r.seed,
    events,
    id: r.id,
    journal: r.journal,
    startedAt: r.startedAt,
    uid: r.uid,
    nickname: r.nickname,
    build: r.build,
  };
}
