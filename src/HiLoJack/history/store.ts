// The device's archive of games: every single-player game in full, plus a
// one-line entry for each lobby game this device sat in. A new game never
// touches the old ones.
//
// IndexedDB when the browser has it (room for hundreds of games); otherwise
// localStorage (a few MB, oldest uploaded games' bodies dropped when full);
// otherwise memory for this visit only. Every method may reject; callers
// treat a failure as "not saved on the device this time", never as a reason
// to stop the game.

import {
  type GameRecord, type GameSummary, type SyncMark, isDirty, mergeRecords, summarize,
} from "./record";

export type StoreKind = "idb" | "local" | "memory";

type Pair = { rec: GameRecord | null; sum: GameSummary | null };
type Change = { rec?: GameRecord | null; sum?: GameSummary | null };

// The one primitive each backend provides: read a game's record and list line,
// and write a change to both, atomically.
export interface Backend {
  readonly kind: StoreKind;
  getRecord(id: string): Promise<GameRecord | null>;
  getSummaries(): Promise<GameSummary[]>;
  transact(id: string, fn: (cur: Pair) => Change): Promise<void>;
}

export class HistoryStore {
  constructor(private readonly be: Backend) {}

  get kind(): StoreKind {
    return this.be.kind;
  }

  // Newest first.
  async list(): Promise<GameSummary[]> {
    const all = await this.be.getSummaries();
    return all.sort((a, b) => b.startedAt - a.startedAt || b.updatedAt - a.updatedAt);
  }

  get(id: string): Promise<GameRecord | null> {
    return this.be.getRecord(id);
  }

  // Save a single-player game (merging with what the device already has).
  async save(record: GameRecord): Promise<GameSummary> {
    return (await this.saveWithMark(record)).summary;
  }

  // The same, also returning how much of it the database already has.
  async saveWithMark(record: GameRecord): Promise<{ summary: GameSummary; sync: SyncMark }> {
    let out: { summary: GameSummary; sync: SyncMark } | null = null;
    await this.be.transact(record.id, ({ rec }) => {
      const merged = mergeRecords(rec, record);
      const summary = summarize(merged);
      out = { summary, sync: merged.sync };
      return { rec: merged, sum: summary };
    });
    return out!;
  }

  // The database acknowledged everything up to `mark`.
  async markSynced(id: string, mark: SyncMark): Promise<void> {
    await this.be.transact(id, ({ rec, sum }) => {
      if (!rec) return {};
      const sync: SyncMark = {
        events: Math.max(rec.sync.events, mark.events),
        logId: Math.max(rec.sync.logId, mark.logId),
        at: Math.max(rec.sync.at, mark.at),
      };
      const next = { ...rec, sync };
      return { rec: next, sum: sum ? { ...sum, dirty: isDirty(next) } : summarize(next) };
    });
  }

  // A lobby game this device took part in: a list line only (the game itself
  // is in the database under /hilojack/<room>/actions).
  // Returns the line as written, or null when nothing changed.
  async saveOnline(line: GameSummary): Promise<GameSummary | null> {
    let out: GameSummary | null = null;
    await this.be.transact(line.id, ({ sum }) => {
      if (sum && sum.kind !== "online") return {}; // never overwrite a solo game
      const same =
        sum &&
        !sum.dirty &&
        sum.hands === line.hands && sum.us === line.us && sum.them === line.them &&
        sum.finished === line.finished && sum.target === line.target &&
        sum.botLevels.join() === line.botLevels.join() && sum.seat === line.seat &&
        sum.nickname === line.nickname;
      if (same) return {};
      out = { ...line, startedAt: Math.min(sum?.startedAt ?? line.startedAt, line.startedAt), dirty: true };
      return { sum: out };
    });
    return out;
  }

  async markOnlineSynced(id: string, updatedAt: number): Promise<void> {
    await this.be.transact(id, ({ sum }) => {
      if (!sum || sum.kind !== "online" || sum.updatedAt > updatedAt) return {};
      return { sum: { ...sum, dirty: false } };
    });
  }
}

// ---------------------------------------------------------------------------
// Memory (tests, and the last resort).

export class MemoryBackend implements Backend {
  readonly kind: StoreKind = "memory";
  readonly records = new Map<string, GameRecord>();
  readonly summaries = new Map<string, GameSummary>();
  async getRecord(id: string) {
    const r = this.records.get(id);
    return r ? structuredCloneSafe(r) : null;
  }
  async getSummaries() {
    return [...this.summaries.values()].map(structuredCloneSafe);
  }
  async transact(id: string, fn: (cur: Pair) => Change) {
    const ch = fn({ rec: (await this.getRecord(id)) ?? null, sum: this.summaries.get(id) ?? null });
    if (ch.rec !== undefined) {
      if (ch.rec) this.records.set(id, structuredCloneSafe(ch.rec));
      else this.records.delete(id);
    }
    if (ch.sum !== undefined) {
      if (ch.sum) this.summaries.set(id, structuredCloneSafe(ch.sum));
      else this.summaries.delete(id);
    }
  }
}

function structuredCloneSafe<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

// ---------------------------------------------------------------------------
// localStorage: used when IndexedDB will not open (some private modes).

const LS_REC = "hilojack_history_rec_v1:";
const LS_SUM = "hilojack_history_sum_v1";

type KV = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export class LocalBackend implements Backend {
  readonly kind: StoreKind = "local";
  constructor(private readonly ls: KV) {}

  private sums(): Record<string, GameSummary> {
    try {
      return JSON.parse(this.ls.getItem(LS_SUM) ?? "{}") as Record<string, GameSummary>;
    } catch {
      return {};
    }
  }

  async getRecord(id: string) {
    try {
      const raw = this.ls.getItem(LS_REC + id);
      return raw ? (JSON.parse(raw) as GameRecord) : null;
    } catch {
      return null;
    }
  }

  async getSummaries() {
    return Object.values(this.sums());
  }

  async transact(id: string, fn: (cur: Pair) => Change) {
    const sums = this.sums();
    const ch = fn({ rec: await this.getRecord(id), sum: sums[id] ?? null });
    if (ch.rec !== undefined) {
      if (ch.rec) this.setWithRoom(LS_REC + id, JSON.stringify(ch.rec), sums, id);
      else this.ls.removeItem(LS_REC + id);
    }
    if (ch.sum !== undefined) {
      if (ch.sum) sums[id] = ch.sum;
      else delete sums[id];
      this.setWithRoom(LS_SUM, JSON.stringify(sums), sums, id);
    }
  }

  // Full? Drop the bodies of the oldest games that are already uploaded (their
  // list lines stay) and try again.
  private setWithRoom(key: string, value: string, sums: Record<string, GameSummary>, keep: string) {
    try {
      this.ls.setItem(key, value);
      return;
    } catch {
      /* fall through */
    }
    const old = Object.values(sums)
      .filter((s) => s.kind === "solo" && !s.dirty && s.id !== keep)
      .sort((a, b) => a.startedAt - b.startedAt);
    for (const s of old) {
      if (this.ls.getItem(LS_REC + s.id) === null) continue;
      this.ls.removeItem(LS_REC + s.id);
      try {
        this.ls.setItem(key, value);
        return;
      } catch {
        /* keep dropping */
      }
    }
    this.ls.setItem(key, value); // throws: the caller logs it
  }
}

// ---------------------------------------------------------------------------
// IndexedDB.

const IDB_NAME = "hilojack_history";
const IDB_VERSION = 1;

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

export class IdbBackend implements Backend {
  readonly kind: StoreKind = "idb";
  private constructor(private readonly db: IDBDatabase) {}

  static open(idb: IDBFactory, timeoutMs = 4000): Promise<IdbBackend> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (f: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(t);
        f();
      };
      // Safari has been known to leave open() hanging forever.
      const t = setTimeout(() => done(() => reject(new Error("IndexedDB open timed out"))), timeoutMs);
      let r: IDBOpenDBRequest;
      try {
        r = idb.open(IDB_NAME, IDB_VERSION);
      } catch (e) {
        done(() => reject(e));
        return;
      }
      r.onupgradeneeded = () => {
        const db = r.result;
        if (!db.objectStoreNames.contains("records")) db.createObjectStore("records", { keyPath: "id" });
        if (!db.objectStoreNames.contains("summaries")) db.createObjectStore("summaries", { keyPath: "id" });
      };
      r.onsuccess = () => done(() => resolve(new IdbBackend(r.result)));
      r.onerror = () => done(() => reject(r.error ?? new Error("IndexedDB open failed")));
      r.onblocked = () => done(() => reject(new Error("IndexedDB open blocked")));
    });
  }

  async getRecord(id: string) {
    const tx = this.db.transaction("records", "readonly");
    return ((await req(tx.objectStore("records").get(id))) as GameRecord | undefined) ?? null;
  }

  async getSummaries() {
    const tx = this.db.transaction("summaries", "readonly");
    return (await req(tx.objectStore("summaries").getAll())) as GameSummary[];
  }

  transact(id: string, fn: (cur: Pair) => Change): Promise<void> {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(["records", "summaries"], "readwrite");
      const recs = tx.objectStore("records");
      const sums = tx.objectStore("summaries");
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
      const gr = recs.get(id);
      gr.onsuccess = () => {
        const gs = sums.get(id);
        gs.onsuccess = () => {
          let ch: Change;
          try {
            ch = fn({ rec: (gr.result as GameRecord | undefined) ?? null, sum: (gs.result as GameSummary | undefined) ?? null });
          } catch (e) {
            tx.abort();
            reject(e);
            return;
          }
          if (ch.rec !== undefined) {
            if (ch.rec) recs.put(ch.rec);
            else recs.delete(id);
          }
          if (ch.sum !== undefined) {
            if (ch.sum) sums.put(ch.sum);
            else sums.delete(id);
          }
        };
      };
    });
  }
}

// ---------------------------------------------------------------------------

let opened: Promise<HistoryStore> | null = null;

function workingLocalStorage(): Storage | null {
  try {
    const ls = globalThis.localStorage;
    if (!ls) return null;
    ls.setItem("hilojack_history_probe", "1");
    ls.removeItem("hilojack_history_probe");
    return ls;
  } catch {
    return null;
  }
}

// The device store, opened once per page.
export function openHistoryStore(): Promise<HistoryStore> {
  if (!opened) {
    opened = (async () => {
      try {
        const idb = globalThis.indexedDB;
        if (idb) {
          const be = await IdbBackend.open(idb);
          // Ask the browser not to clear it under storage pressure (granted for
          // Home Screen apps on iOS; a no-op where unsupported).
          void globalThis.navigator?.storage?.persist?.().catch(() => {});
          return new HistoryStore(be);
        }
      } catch (e) {
        console.warn("[hilojack history] IndexedDB unavailable, using localStorage", e);
      }
      const ls = workingLocalStorage();
      if (ls) return new HistoryStore(new LocalBackend(ls));
      console.warn("[hilojack history] no device storage; games are kept for this visit and uploaded");
      return new HistoryStore(new MemoryBackend());
    })();
  }
  return opened;
}

// Tests: use this store instead of opening one.
export function setHistoryStoreForTests(store: HistoryStore | null) {
  opened = store ? Promise.resolve(store) : null;
}
