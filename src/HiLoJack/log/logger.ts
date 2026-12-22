// Game event log: monotonically increasing ids, timestamps, hand/trick numbers,
// and a short human line per event. Used by practice mode (primary) and by
// online games (fed from useGame's replayed actions).
//
// Line format:  #41 H2 T3 W(bot) plays 9♥ — follow suit, lowest
//   #id  H<hand>  T<trick, omitted when not in a trick>  text

import type { Action, GameState, Seat } from "../engine/types";
import { describeTransition, type DescribeOpts, type LogDraft, type LogKind } from "./describe";

export type LogEntry = {
  id: number;
  ts: number; // epoch ms
  hand: number;
  trick: number;
  seat: Seat | null;
  kind: LogKind;
  text: string;
  line: string; // fully formatted, what Copy produces
  data?: unknown;
};

export function formatLine(e: Pick<LogEntry, "id" | "hand" | "trick" | "text">): string {
  return `#${e.id} H${e.hand}${e.trick > 0 ? ` T${e.trick}` : ""} ${e.text}`;
}

export type LoggerOptions = {
  cap?: number; // max entries kept (oldest dropped); default 2000
  storageKey?: string; // persist to localStorage under this key
  consoleMirror?: boolean; // console.debug("[HLJ] ...") each line
  now?: () => number;
};

type Persisted = { nextId: number; entries: LogEntry[] };

export class GameLogger {
  private entries: LogEntry[] = [];
  private nextId = 1;
  private listeners = new Set<() => void>();
  private entryListeners = new Set<(e: LogEntry) => void>();
  private readonly cap: number;
  private readonly storageKey?: string;
  private readonly consoleMirror: boolean;
  private readonly now: () => number;

  constructor(opts: LoggerOptions = {}) {
    this.cap = opts.cap ?? 2000;
    this.storageKey = opts.storageKey;
    this.consoleMirror = opts.consoleMirror ?? false;
    this.now = opts.now ?? (() => Date.now());
    this.load();
  }

  // ---- reading ----
  getEntries = (): LogEntry[] => this.entries;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  // Each new entry as it is added (the saved-game recorder keeps them all,
  // past the cap and past clear()).
  subscribeEntries = (fn: (e: LogEntry) => void): (() => void) => {
    this.entryListeners.add(fn);
    return () => {
      this.entryListeners.delete(fn);
    };
  };

  toText(filterHand?: number | null): string {
    return this.entries
      .filter((e) => filterHand == null || e.hand === filterHand)
      .map((e) => e.line)
      .join("\n");
  }

  toJSON(): { exportedAt: string; entries: LogEntry[] } {
    return { exportedAt: new Date(this.now()).toISOString(), entries: this.entries };
  }

  // ---- writing ----
  add(draft: LogDraft): LogEntry {
    const id = this.nextId++;
    const entry: LogEntry = {
      id,
      ts: this.now(),
      hand: draft.hand,
      trick: draft.trick,
      seat: draft.seat,
      kind: draft.kind,
      text: draft.text,
      line: formatLine({ id, hand: draft.hand, trick: draft.trick, text: draft.text }),
      ...(draft.data !== undefined ? { data: draft.data } : {}),
    };
    const next = this.entries.concat([entry]);
    this.entries = next.length > this.cap ? next.slice(next.length - this.cap) : next;
    if (this.consoleMirror && typeof console !== "undefined") console.debug(`[HLJ] ${entry.line}`);
    for (const fn of this.entryListeners) {
      try {
        fn(entry);
      } catch {
        /* a listener must not stop the log */
      }
    }
    this.changed();
    return entry;
  }

  info(text: string, hand = 0, trick = 0, data?: unknown): LogEntry {
    return this.add({ kind: "info", hand, trick, seat: null, text, data });
  }

  // Log the effect of one reducer step. `next === prev` is treated as a rejection.
  record(prev: GameState, action: Action, next: GameState, opts: DescribeOpts = {}): LogEntry[] {
    return describeTransition(prev, action, next, opts).map((d) => this.add(d));
  }

  clear(): void {
    this.entries = [];
    this.nextId = 1;
    this.changed();
  }

  // ---- persistence ----
  private changed() {
    this.save();
    for (const fn of this.listeners) fn();
  }

  private save() {
    if (!this.storageKey) return;
    try {
      const payload: Persisted = { nextId: this.nextId, entries: this.entries };
      localStorage.setItem(this.storageKey, JSON.stringify(payload));
    } catch {
      /* storage full / unavailable: the in-memory log still works */
    }
  }

  private load() {
    if (!this.storageKey) return;
    try {
      const raw = localStorage.getItem(this.storageKey);
      if (!raw) return;
      const p = JSON.parse(raw) as Persisted;
      if (Array.isArray(p.entries) && typeof p.nextId === "number") {
        this.entries = p.entries.slice(-this.cap);
        this.nextId = p.nextId;
      }
    } catch {
      /* corrupted: start fresh */
    }
  }
}
