// Uploads saved games to the database, so they can be read from a computer.
//
// The device store is the truth; the database is a copy. Each record carries a
// mark of what the database has acknowledged (record.sync). Uploading sends
// what lies past the mark as one multi-path update (new events, new log lines,
// the head and the device's list line), and moves the mark only when the
// server acknowledges. So:
//   - offline: the write waits in the SDK's queue; nothing moves the mark;
//   - tab closed before the acknowledgement: the next visit sends it again
//     (the same keys with the same values, so a repeat is harmless);
//   - failures never reach the game: every promise here resolves.

import {
  type GameRecord, type GameSummary, type SyncMark, NO_SYNC, buildPatch, clean, indexPath, summarize,
} from "./record";
import type { HistoryStore } from "./store";

export type Sink = (patch: Record<string, unknown>) => Promise<void>;

type PerRecord = {
  acked: SyncMark;
  inflight: boolean;
  again: boolean; // something changed while a send was in flight
  waiters: (() => void)[];
  failedAt: number;
};

export type SyncOptions = {
  store: () => Promise<HistoryStore>;
  sink: () => Promise<Sink | null>;
  uid: string; // this device: whose list lobby games go in
  chunk?: number; // events + log lines per write (default 400)
  retryMs?: number; // wait after a failed write before trying again (default 15 s)
  now?: () => number;
  onError?: (e: unknown) => void;
};

function maxMark(a: SyncMark, b: SyncMark): SyncMark {
  return { events: Math.max(a.events, b.events), logId: Math.max(a.logId, b.logId), at: Math.max(a.at, b.at) };
}

export class HistorySync {
  private readonly per = new Map<string, PerRecord>();
  private readonly latest = new Map<string, { record: GameRecord; summary: GameSummary }>();
  private readonly chunk: number;
  private readonly retryMs: number;
  private readonly now: () => number;
  private syncingAll: Promise<void> | null = null;

  constructor(private readonly opts: SyncOptions) {
    this.chunk = opts.chunk ?? 400;
    this.retryMs = opts.retryMs ?? 15_000;
    this.now = opts.now ?? (() => Date.now());
  }

  private st(id: string, from: SyncMark = NO_SYNC): PerRecord {
    let p = this.per.get(id);
    if (!p) {
      p = { acked: from, inflight: false, again: false, waiters: [], failedAt: 0 };
      this.per.set(id, p);
    } else {
      p.acked = maxMark(p.acked, from);
    }
    return p;
  }

  // What this page knows the database has for a record.
  acked(id: string): SyncMark | null {
    return this.per.get(id)?.acked ?? null;
  }

  // Upload what the database lacks of this record. Resolves when it is all
  // acknowledged, or when this attempt gives up (offline for good, error).
  //
  // urgent (the page is being hidden): send right away, even while an earlier
  // write is still waiting for its acknowledgement. It starts from the last
  // *acknowledged* mark (repeating what is in flight), so its own
  // acknowledgement alone proves everything up to its end arrived.
  push(record: GameRecord, summary: GameSummary = summarize(record), opts: { urgent?: boolean } = {}): Promise<void> {
    const p = this.st(record.id, record.sync);
    this.latest.set(record.id, { record, summary });
    if (opts.urgent) {
      void this.sendOnce(record, summary, p, p.acked, true);
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      p.waiters.push(resolve);
      if (p.inflight) {
        p.again = true;
        return;
      }
      void this.run(record.id);
    });
  }

  private async run(id: string): Promise<void> {
    const p = this.per.get(id)!;
    const finish = () => {
      const w = p.waiters.splice(0);
      for (const f of w) f();
    };
    if (p.failedAt && this.now() - p.failedAt < this.retryMs) return finish();
    p.inflight = true;
    try {
      for (;;) {
        p.again = false;
        const cur = this.latest.get(id)!;
        const ok = await this.sendOnce(cur.record, cur.summary, p, p.acked, false);
        if (!ok) break;
        const done =
          p.acked.events >= cur.record.journal.length &&
          p.acked.logId >= (cur.record.log.at(-1)?.id ?? 0) &&
          p.acked.at >= cur.record.updatedAt;
        const newer = this.latest.get(id)!;
        if (done && !p.again && newer === cur) break;
      }
    } finally {
      p.inflight = false;
      finish();
    }
  }

  // One write. Returns whether it was acknowledged.
  private async sendOnce(record: GameRecord, summary: GameSummary, p: PerRecord, from: SyncMark, urgent: boolean): Promise<boolean> {
    let sink: Sink | null = null;
    try {
      sink = await this.opts.sink();
    } catch (e) {
      this.opts.onError?.(e);
    }
    if (!sink) return false;
    const { patch, mark } = buildPatch(record, summary, from, urgent ? 100_000 : this.chunk);
    try {
      await sink(patch);
    } catch (e) {
      p.failedAt = this.now();
      this.opts.onError?.(e);
      return false;
    }
    p.failedAt = 0;
    p.acked = maxMark(p.acked, mark);
    try {
      const store = await this.opts.store();
      await store.markSynced(record.id, mark);
    } catch (e) {
      this.opts.onError?.(e); // the mark stays behind: a later visit re-sends (harmlessly)
    }
    return true;
  }

  // Everything on the device that the database lacks (called on every visit).
  syncAll(): Promise<void> {
    if (this.syncingAll) return this.syncingAll;
    this.syncingAll = (async () => {
      try {
        const store = await this.opts.store();
        const lines = await store.list();
        for (const line of lines) {
          if (!line.dirty) continue;
          if (line.kind === "online") {
            await this.pushOnline(line);
            continue;
          }
          const rec = await store.get(line.id);
          if (!rec) continue;
          // The game in progress may be newer in memory than in the store.
          const live = this.latest.get(line.id);
          await this.push(live && live.record.journal.length >= rec.journal.length ? live.record : rec);
        }
      } catch (e) {
        this.opts.onError?.(e);
      } finally {
        this.syncingAll = null;
      }
    })();
    return this.syncingAll;
  }

  // A lobby game's list line.
  async pushOnline(line: GameSummary): Promise<boolean> {
    let sink: Sink | null = null;
    try {
      sink = await this.opts.sink();
    } catch (e) {
      this.opts.onError?.(e);
    }
    if (!sink) return false;
    const { dirty: _d, ...rest } = line;
    try {
      await sink({ [indexPath(this.opts.uid, line.id)]: clean(rest) });
      const store = await this.opts.store();
      await store.markOnlineSynced(line.id, line.updatedAt);
      return true;
    } catch (e) {
      this.opts.onError?.(e);
      return false;
    }
  }
}

// The real database, loaded lazily so tests and the game never wait on it.
// Gives up (null) if Firebase cannot be set up in this build.
let sinkPromise: Promise<Sink | null> | null = null;
export function rtdbSink(): Promise<Sink | null> {
  if (!sinkPromise) {
    sinkPromise = (async () => {
      try {
        const [{ db }, { ref, update }] = await Promise.all([import("../controller/firebase"), import("firebase/database")]);
        return (patch: Record<string, unknown>) => update(ref(db), patch);
      } catch (e) {
        console.warn("[hilojack history] database unavailable; games stay on this device for now", e);
        return null;
      }
    })();
  }
  return sinkPromise;
}
