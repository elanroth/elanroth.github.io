// Structured per-client debug log for online games.
//
// Every client (each browser tab / phone) records what it saw and did:
// connection changes, presence of the other players, every action it sent,
// every action it applied (with the state version and a state hash), actions
// it refused and why, out-of-order rebuilds, driver hand-offs, page
// visibility, and errors. The log is viewable in-app (LogPanel → Debug tab),
// can be copied / shared from a phone, and is mirrored to the backend under
// /hilojack/{room}/logs/{clientId} so someone at a computer can pull it with
//   node scripts/hilojack-log.mjs ROOM
//
// Pure apart from the optional `sink` (the RTDB writer, injected) and
// localStorage persistence, so it is unit-testable.

import type { Seat } from "../engine/types";

export type ClientLogKind =
  | "session" // page load: app version, user agent, url, viewport
  | "conn" // connected / disconnected to the database
  | "presence" // another player came online / went offline
  | "seat" // this client's seat changed
  | "send" // this client wrote an action to the log
  | "apply" // an action from the shared log was folded into the state
  | "reject" // an action was refused (locally before sending, or as a no-op on apply)
  | "rebuild" // actions arrived out of order; the state was refolded
  | "driver" // this client started / stopped driving bots
  | "bot" // the driver chose a bot move
  | "ui" // page hidden / visible, settings changed, user clicks of note
  | "error"; // exceptions, failed writes, unhandled rejections

export type ClientLogEntry = {
  n: number; // per-client sequence number (1, 2, 3 …)
  ts: number; // epoch ms, client clock
  room: string;
  uid: string;
  client: string; // one id per page load (several tabs can share a uid)
  seat: Seat | null;
  v: number; // state version: number of actions folded when this was logged
  kind: ClientLogKind;
  msg: string;
  data?: unknown;
};

export type ClientLogSink = (room: string, client: string, entries: ClientLogEntry[]) => Promise<void>;

export type ClientLogOptions = {
  room: string;
  uid: string;
  client?: string;
  cap?: number; // kept in memory / localStorage (default 1500)
  remoteCap?: number; // max entries mirrored to the backend per client (default 4000)
  flushMs?: number; // batch window for the backend (default 1500)
  sink?: ClientLogSink;
  persist?: boolean; // keep a copy in localStorage (default true in the browser)
  now?: () => number;
  consoleMirror?: boolean;
};

export function newClientId(): string {
  const t = Date.now().toString(36).slice(-5);
  const r = Math.random().toString(36).slice(2, 6);
  return `c${t}${r}`;
}

// RTDB rejects `undefined` anywhere and keys containing . # $ [ ] /.
// A JSON round trip drops undefined and turns non-JSON values into strings.
export function sanitize(v: unknown): unknown {
  if (v === undefined) return undefined;
  try {
    return JSON.parse(JSON.stringify(v, (_k, x) => (x instanceof Error ? `${x.name}: ${x.message}` : x)));
  } catch {
    return String(v);
  }
}

const PERSIST_PREFIX = "hilojack_debuglog_";
// Rooms whose debug log copy is kept in localStorage (the current one included).
export const PERSIST_ROOMS = 5;

// Each room's copy is ~50–100 KB and nothing ever removed them, so after a few
// dozen online games localStorage (~5 MB, shared with the whole site) filled
// up and every later save failed silently — the practice game included. Keep
// only the `keep` rooms whose last entry is newest; `current` always stays.
export function pruneStoredRoomLogs(
  store: Pick<Storage, "length" | "key" | "getItem" | "removeItem">,
  current: string,
  keep: number = PERSIST_ROOMS,
): string[] {
  const rooms: { key: string; last: number }[] = [];
  for (let i = 0; i < store.length; i++) {
    const k = store.key(i);
    if (!k || !k.startsWith(PERSIST_PREFIX) || k === current) continue;
    let last = 0;
    try {
      const arr = JSON.parse(store.getItem(k) ?? "[]") as { ts?: number }[];
      last = Number(arr[arr.length - 1]?.ts) || 0;
    } catch {
      /* unreadable: oldest */
    }
    rooms.push({ key: k, last });
  }
  rooms.sort((a, b) => b.last - a.last);
  const drop = rooms.slice(Math.max(0, keep - 1)).map((r) => r.key);
  for (const k of drop) store.removeItem(k);
  return drop;
}

function pad(n: number, w = 2): string {
  return String(n).padStart(w, "0");
}

export function formatClock(ts: number): string {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

export function formatEntry(e: ClientLogEntry): string {
  const data = e.data === undefined ? "" : ` ${JSON.stringify(e.data)}`;
  return `${formatClock(e.ts)} #${e.n} v${e.v} ${e.seat ?? "-"} ${e.kind.toUpperCase()} ${e.msg}${data}`;
}

export class ClientLog {
  readonly room: string;
  readonly uid: string;
  readonly client: string;
  private entries: ClientLogEntry[] = [];
  private n = 0;
  private seat: Seat | null = null;
  private v = 0;
  private pending: ClientLogEntry[] = [];
  private remoteSent = 0;
  private remoteFailed = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<() => void>();
  private prev: ClientLogEntry[] = [];
  private readonly cap: number;
  private readonly remoteCap: number;
  private readonly flushMs: number;
  private sink?: ClientLogSink;
  private readonly persistKey: string | null;
  private readonly now: () => number;
  private readonly consoleMirror: boolean;

  constructor(opts: ClientLogOptions) {
    this.room = opts.room;
    this.uid = opts.uid;
    this.client = opts.client ?? newClientId();
    this.cap = opts.cap ?? 1500;
    this.remoteCap = opts.remoteCap ?? 4000;
    this.flushMs = opts.flushMs ?? 1500;
    this.sink = opts.sink;
    this.now = opts.now ?? (() => Date.now());
    this.consoleMirror = opts.consoleMirror ?? false;
    const canPersist = (opts.persist ?? true) && typeof localStorage !== "undefined";
    this.persistKey = canPersist ? `${PERSIST_PREFIX}${opts.room}` : null;
    if (this.persistKey) {
      try {
        pruneStoredRoomLogs(localStorage, this.persistKey);
      } catch {
        /* ignore */
      }
      try {
        const raw = localStorage.getItem(this.persistKey);
        this.prev = raw ? (JSON.parse(raw) as ClientLogEntry[]) : [];
      } catch {
        this.prev = [];
      }
    }
  }

  // ---- context ----
  setSeat(seat: Seat | null) {
    this.seat = seat;
  }
  setVersion(v: number) {
    this.v = v;
  }
  setSink(sink: ClientLogSink | undefined) {
    this.sink = sink;
    if (sink && this.pending.length) this.scheduleFlush(0);
  }

  // ---- reading ----
  getEntries = (): ClientLogEntry[] => this.entries;
  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  status() {
    return {
      room: this.room,
      client: this.client,
      uid: this.uid,
      total: this.n,
      sent: this.remoteSent,
      queued: this.pending.length,
      failedFlushes: this.remoteFailed,
    };
  }
  toText(): string {
    const head = `Hi-Lo-Jack debug log · room ${this.room} · client ${this.client} · uid ${this.uid}`;
    return [head, ...this.entries.map(formatEntry)].join("\n");
  }
  toJSON() {
    return { room: this.room, client: this.client, uid: this.uid, entries: this.entries };
  }

  // ---- writing ----
  log(kind: ClientLogKind, msg: string, data?: unknown): ClientLogEntry {
    const clean = sanitize(data);
    const e: ClientLogEntry = {
      n: ++this.n,
      ts: this.now(),
      room: this.room,
      uid: this.uid,
      client: this.client,
      seat: this.seat,
      v: this.v,
      kind,
      msg,
      ...(clean !== undefined ? { data: clean } : {}),
    };
    const next = this.entries.concat([e]);
    this.entries = next.length > this.cap ? next.slice(next.length - this.cap) : next;
    if (this.remoteSent + this.pending.length < this.remoteCap) {
      this.pending.push(e);
      this.scheduleFlush(kind === "error" || kind === "conn" ? 0 : this.flushMs);
    }
    if (this.consoleMirror && typeof console !== "undefined") {
      (kind === "error" ? console.warn : console.debug)(`[HLJ ${this.room}] ${formatEntry(e)}`);
    }
    this.persist();
    for (const fn of this.listeners) fn();
    return e;
  }

  private scheduleFlush(ms: number) {
    if (!this.sink) return;
    if (this.timer && ms > 0) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, ms);
  }

  // Push queued entries to the backend now. Returns how many were written.
  async flush(): Promise<number> {
    if (!this.sink || this.pending.length === 0) return 0;
    const batch = this.pending;
    this.pending = [];
    try {
      await this.sink(this.room, this.client, batch);
      this.remoteSent += batch.length;
      for (const fn of this.listeners) fn();
      return batch.length;
    } catch (err) {
      this.remoteFailed++;
      this.pending = batch.concat(this.pending); // retry on the next flush
      if (this.consoleMirror) console.warn("[HLJ] log upload failed", err);
      this.scheduleFlush(5000);
      return 0;
    }
  }

  dispose() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private persist() {
    if (!this.persistKey) return;
    try {
      localStorage.setItem(this.persistKey, JSON.stringify(this.entries.slice(-400)));
    } catch {
      /* storage full: memory copy still works */
    }
  }

  // Entries kept from earlier page loads in this browser for this room
  // (useful after a phone reloads: what happened just before?).
  previousSession(): ClientLogEntry[] {
    return this.prev.filter((e) => e.client !== this.client);
  }
}
