// Keeps the record of the single-player game in progress: every event and log
// line goes into it as it happens. Three copies, from fastest to safest:
//   1. the localStorage slot, written synchronously on every move (resume);
//   2. the device store (IndexedDB), a second or so later;
//   3. the database, every few seconds, at the end of the game, and when the
//      page is hidden or closed.
// Nothing here can throw into the game.

import type { LogEntry } from "../log/logger";
import type { PracticeEvent } from "../practice/driver";
import { HUMAN_SEAT } from "../practice/driver";
import {
  type GameRecord, type GameSummary, type JournalEntry, type SyncMark, NO_SYNC, buildStamp, makeRecordId, summarize,
} from "./record";
import { type KV, slotOf, writeSlot } from "./slot";
import type { HistoryStore } from "./store";
import type { HistorySync } from "./sync";

export type RecorderDeps = {
  ls: KV | null;
  store: () => Promise<HistoryStore>;
  sync: HistorySync | null;
  now?: () => number;
  saveMs?: number; // device store, after the last change (default 800)
  syncMs?: number; // database, at most this often while playing (default 5000)
  onError?: (e: unknown) => void;
};

export function newRecord(seed: number, who: { uid: string; nickname: string }, now: number): GameRecord {
  return {
    v: 1,
    id: makeRecordId(who.uid, now),
    kind: "solo",
    uid: who.uid,
    nickname: who.nickname,
    seed,
    startedAt: now,
    updatedAt: now,
    build: buildStamp(),
    journal: [],
    log: [],
    sync: NO_SYNC,
  };
}

// Your own bids and cards: a game you never played in is not worth keeping.
export function humanMoved(journal: readonly JournalEntry[]): boolean {
  return journal.some(
    (j) => "action" in j && (j.action.type === "BID" || j.action.type === "PLAY_CARD") && j.action.seat === HUMAN_SEAT,
  );
}

export class SoloRecorder {
  private rec: GameRecord;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private syncTimer: ReturnType<typeof setTimeout> | null = null;
  private lastPush = 0;
  private mark: SyncMark = NO_SYNC; // what the database had at the last save
  private saving: Promise<GameSummary | null> = Promise.resolve(null);
  private readonly now: () => number;
  private readonly saveMs: number;
  private readonly syncMs: number;

  constructor(private readonly deps: RecorderDeps, record: GameRecord) {
    this.rec = record;
    this.now = deps.now ?? (() => Date.now());
    this.saveMs = deps.saveMs ?? 800;
    this.syncMs = deps.syncMs ?? 5000;
  }

  get record(): GameRecord {
    return this.rec;
  }

  get id(): string {
    return this.rec.id;
  }

  // ---- changes (synchronous) ----

  // `events` is the game's event list after this change (what resuming replays).
  append(ev: PracticeEvent, events: PracticeEvent[], opts: { final?: boolean } = {}) {
    this.rec = { ...this.rec, journal: this.rec.journal.concat([ev]), updatedAt: this.now() };
    this.writeSlot(events);
    this.schedule(opts.final);
  }

  // Redeal / Replay hand: the game continues from the first n events.
  cut(n: number) {
    this.rec = { ...this.rec, journal: this.rec.journal.concat([{ cut: n }]), updatedAt: this.now() };
    // The slot is written by the append that always follows (START_HAND).
  }

  addLog(e: LogEntry) {
    const last = this.rec.log.length ? this.rec.log[this.rec.log.length - 1].id : 0;
    if (e.id <= last) return;
    this.rec = { ...this.rec, log: this.rec.log.concat([e]), updatedAt: Math.max(this.rec.updatedAt, e.ts) };
    this.schedule(e.kind === "gameOver");
  }

  writeSlot(events: PracticeEvent[]) {
    writeSlot(this.deps.ls, slotOf(this.rec, events));
  }

  // ---- saving ----

  private schedule(now = false) {
    if (now) {
      void this.saveNow(true);
      return;
    }
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.saveNow(false);
    }, this.saveMs);
  }

  // Device store now; the database too if it is due (or `push`).
  saveNow(push: boolean): Promise<GameSummary | null> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    const rec = this.rec;
    if (!humanMoved(rec.journal)) return Promise.resolve(null);
    this.saving = this.saving.then(async () => {
      let summary: GameSummary;
      let withMark = rec;
      try {
        const store = await this.deps.store();
        const saved = await store.saveWithMark(rec);
        summary = saved.summary;
        withMark = { ...rec, sync: saved.sync }; // so the upload starts where the database is
        if (rec.id === this.rec.id) this.mark = saved.sync;
      } catch (e) {
        this.deps.onError?.(e);
        summary = summarize(rec);
      }
      this.maybePush(withMark, summary, push);
      return summary;
    });
    return this.saving;
  }

  private maybePush(rec: GameRecord, summary: GameSummary, force: boolean) {
    const sync = this.deps.sync;
    if (!sync) return;
    const due = this.now() - this.lastPush >= this.syncMs;
    if (force || due) {
      if (this.syncTimer) {
        clearTimeout(this.syncTimer);
        this.syncTimer = null;
      }
      this.lastPush = this.now();
      void sync.push(rec, summary);
    } else if (!this.syncTimer) {
      this.syncTimer = setTimeout(() => {
        this.syncTimer = null;
        void this.saveNow(true);
      }, this.syncMs - (this.now() - this.lastPush));
    }
  }

  // The page is being hidden or closed: start every write now. The slot is
  // already current, so a write cut short is recovered on the next visit.
  flushUrgent() {
    const rec = this.rec;
    if (!humanMoved(rec.journal)) return;
    void this.saveNow(false);
    if (this.deps.sync) {
      this.lastPush = this.now();
      void this.deps.sync.push({ ...rec, sync: this.mark }, summarize(rec), { urgent: true });
    }
  }

  // A new game: the old one is saved and uploaded, and recording moves on.
  switchTo(next: GameRecord): Promise<GameSummary | null> {
    const done = this.saveNow(true);
    if (this.syncTimer) {
      clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
    this.rec = next;
    this.mark = NO_SYNC;
    this.lastPush = 0;
    return done;
  }

  dispose() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    if (this.syncTimer) clearTimeout(this.syncTimer);
    this.saveTimer = this.syncTimer = null;
  }
}
