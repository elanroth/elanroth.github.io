import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Action, GameState } from "../engine/types";
import { reducer } from "../engine/reducer";
import { nextBotAction } from "../bot/heuristics";
import { GameLogger, type LogEntry } from "../log/logger";
import {
  HUMAN_SEAT, type PracticeEvent, continueAction, practiceNamer, practiceStep, replayPractice, rewindPlan, setupPractice,
} from "../practice/driver";
import {
  type GameRecord, type JournalEntry, NO_SYNC, buildPatch, eventsFromJournal, isSoloRecordId, makeRecordId,
  mergeRecords, replayRecord, summarize,
} from "./record";
import { HistoryStore, LocalBackend, MemoryBackend } from "./store";
import { HistorySync, type Sink } from "./sync";
import { SoloRecorder, humanMoved, newRecord } from "./recorder";
import { LOG_KEY, STATE_KEY, type KV, readSlot, recordFromSlot } from "./slot";

// ---------------------------------------------------------------------------
// Fakes

class FakeKV implements KV {
  m = new Map<string, string>();
  constructor(private quota = Infinity) {}
  getItem(k: string) {
    return this.m.has(k) ? this.m.get(k)! : null;
  }
  setItem(k: string, v: string) {
    let size = v.length;
    for (const [kk, vv] of this.m) if (kk !== k) size += vv.length;
    if (size > this.quota) throw new Error("QuotaExceededError");
    this.m.set(k, v);
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
}

// A database that applies multi-path updates like RTDB, can be offline (writes
// wait) or unreachable (writes fail), and counts writes.
class FakeDb {
  root: Record<string, unknown> = {};
  writes = 0;
  mode: "online" | "offline" | "down" = "online";
  private queued: (() => void)[] = [];
  sink: Sink = (patch) => {
    this.writes++;
    if (this.mode === "down") return Promise.reject(new Error("unreachable"));
    const apply = () => {
      for (const [path, v] of Object.entries(patch)) this.set(path, v);
    };
    if (this.mode === "offline") return new Promise<void>((res) => this.queued.push(() => (apply(), res())));
    apply();
    return Promise.resolve();
  };
  goOnline() {
    this.mode = "online";
    const q = this.queued.splice(0);
    for (const f of q) f();
  }
  // The page is closed: the SDK's queue of unsent writes is gone.
  dropQueue() {
    this.queued = [];
  }
  private set(path: string, v: unknown) {
    const parts = path.split("/");
    let node = this.root as Record<string, unknown>;
    for (const p of parts.slice(0, -1)) {
      if (typeof node[p] !== "object" || node[p] === null) node[p] = {};
      node = node[p] as Record<string, unknown>;
    }
    const last = parts[parts.length - 1];
    if (v === null) delete node[last];
    else node[last] = JSON.parse(JSON.stringify(v));
  }
  get(path: string): unknown {
    let node: unknown = this.root;
    for (const p of path.split("/")) {
      if (typeof node !== "object" || node === null) return undefined;
      node = (node as Record<string, unknown>)[p];
    }
    return node;
  }
  // What scripts/hilojack-history.mjs reads back.
  record(id: string): { info: Record<string, unknown>; journal: JournalEntry[]; log: LogEntry[] } | null {
    const node = this.get(`hilojack/${id}`) as Record<string, Record<string, unknown>> | undefined;
    if (!node) return null;
    const ordered = <T,>(o: Record<string, unknown> | undefined) =>
      Object.entries(o ?? {})
        .sort((a, b) => Number(a[0]) - Number(b[0]))
        .map(([, v]) => v as T);
    return { info: node.info as Record<string, unknown>, journal: ordered<JournalEntry>(node.events), log: ordered<LogEntry>(node.log) };
  }
}

const WHO = { uid: "g-mabc12-x7k2qz", nickname: "Elan" };

function memStore() {
  return new HistoryStore(new MemoryBackend());
}

function syncFor(store: HistoryStore, db: FakeDb, extra: Partial<ConstructorParameters<typeof HistorySync>[0]> = {}) {
  return new HistorySync({ store: async () => store, sink: async () => db.sink, uid: WHO.uid, retryMs: 0, ...extra });
}

// Mirrors usePracticeGame: the reducer, the logger feeding the recorder, the
// event list, Redeal / Replay hand through rewindPlan.
class Table {
  logger = new GameLogger();
  namer = practiceNamer();
  events: PracticeEvent[] = [];
  state: GameState;
  recorder: SoloRecorder;
  private unsub: () => void;
  constructor(
    public seed: number,
    deps: ConstructorParameters<typeof SoloRecorder>[0],
    record: GameRecord = newRecord(seed, WHO, 1_700_000_000_000 + seed),
  ) {
    this.recorder = new SoloRecorder(deps, record);
    this.events = eventsFromJournal(record.journal);
    this.state = replayPractice(seed, this.events);
    this.unsub = this.logger.subscribeEntries((e) => this.recorder.addLog(e));
    this.logger.info(`new game — seed ${seed}`);
    this.recorder.writeSlot(this.events);
  }
  dispatch(action: Action, reason?: string): boolean {
    const next = reducer(this.state, action);
    this.logger.record(this.state, action, next, { namer: this.namer, reason });
    if (next === this.state) return false;
    const ev: PracticeEvent = { action };
    this.events = this.events.concat([ev]);
    this.recorder.append(ev, this.events, { final: next.phase.kind === "gameOver" });
    this.state = next;
    return true;
  }
  step(): boolean {
    if (this.state.phase.kind === "gameOver") return false;
    const auto = practiceStep(this.state, HUMAN_SEAT, { autoFinish: false });
    const action =
      auto?.action ?? continueAction(this.state) ?? nextBotAction(this.state, new Set([HUMAN_SEAT]))?.action ?? null;
    if (!action) return false;
    return this.dispatch(action, auto?.reason);
  }
  play(n: number) {
    for (let i = 0; i < n && this.step(); i++);
  }
  playToEnd(max = 5000) {
    for (let i = 0; i < max && this.step(); i++);
  }
  rewind(reseed: number | null) {
    const plan = rewindPlan(this.events, this.seed, this.state.botLevel, reseed);
    if (!plan) return;
    this.logger.info(reseed === null ? "REPLAY hand" : `REDEAL hand (seed ${reseed})`);
    this.recorder.cut(plan.cut);
    for (const ev of plan.extra) this.recorder.append(ev, plan.events);
    this.events = plan.events;
    this.state = plan.state;
    this.dispatch({ type: "START_HAND" });
  }
  close() {
    this.unsub();
    this.recorder.dispose();
  }
}

function deps(store: HistoryStore, ls: KV | null, sync: HistorySync | null) {
  return { ls, store: async () => store, sync, saveMs: 10_000, syncMs: 0 };
}

const flushPromises = () => new Promise<void>((r) => setTimeout(r, 0));

// ---------------------------------------------------------------------------

describe("record", () => {
  it("ids are valid database keys, distinct from lobby table ids", () => {
    const id = makeRecordId("g-mabc12-x7k2qz", 1_766_000_000_000);
    expect(id).toBe(`solo-x7k2qz-${(1_766_000_000_000).toString(36)}`);
    expect(isSoloRecordId(id)).toBe(true);
    expect(id).not.toMatch(/[.#$[\]/]/);
    expect(id).not.toMatch(/^[A-Z2-9]{6}$/);
    expect(makeRecordId("t-Bob.Smith/x", 5)).toMatch(/^solo-[a-z0-9]+-5$/);
  });

  it("cuts in the journal give the same events Redeal / Replay hand leaves", () => {
    const t = new Table(7, deps(memStore(), null, null));
    t.play(30);
    t.rewind(12345);
    t.play(10);
    t.rewind(null);
    t.play(5);
    expect(t.recorder.record.journal.some((j) => "cut" in j)).toBe(true);
    expect(eventsFromJournal(t.recorder.record.journal)).toEqual(t.events);
    expect(replayRecord(t.recorder.record)).toEqual(t.state);
    t.close();
  });

  it("merging keeps log lines the logger's cap dropped, and the live journal", () => {
    const base = newRecord(1, WHO, 1000);
    const entry = (id: number) => ({ id, ts: 1000 + id, hand: 0, trick: 0, seat: null, kind: "info" as const, text: `x${id}`, line: `#${id} H0 x${id}` });
    const stored: GameRecord = { ...base, journal: [{ action: { type: "START_HAND" } }], log: [1, 2, 3, 4].map(entry), sync: { events: 1, logId: 4, at: 5 } };
    const fresh: GameRecord = { ...base, journal: [{ action: { type: "START_HAND" } }, { reseed: 9 }], log: [3, 4, 5].map(entry) };
    const m = mergeRecords(stored, fresh);
    expect(m.log.map((e) => e.id)).toEqual([1, 2, 3, 4, 5]);
    expect(m.journal).toHaveLength(2);
    expect(m.sync).toEqual(stored.sync);
  });
});

describe("device store", () => {
  for (const [name, make] of [
    ["memory", () => memStore()],
    ["localStorage", () => new HistoryStore(new LocalBackend(new FakeKV()))],
  ] as const) {
    it(`${name}: keeps every game, newest first, and tracks what is uploaded`, async () => {
      const store = make();
      const games: GameRecord[] = [];
      for (const seed of [11, 12, 13]) {
        const t = new Table(seed, deps(store, null, null));
        t.play(60);
        games.push(t.recorder.record);
        await store.save(t.recorder.record);
        t.close();
      }
      const list = await store.list();
      expect(list.map((s) => s.seed)).toEqual([13, 12, 11]);
      expect(list.every((s) => s.dirty && s.moves > 0 && s.kind === "solo")).toBe(true);
      const back = await store.get(games[1].id);
      expect(back?.journal).toEqual(games[1].journal);
      expect(back?.log.length).toBe(games[1].log.length);
      await store.markSynced(games[1].id, { events: games[1].journal.length, logId: games[1].log.at(-1)!.id, at: games[1].updatedAt });
      const after = await store.list();
      expect(after.find((s) => s.id === games[1].id)!.dirty).toBe(false);
      expect(after.find((s) => s.id === games[0].id)!.dirty).toBe(true);
    });
  }

  it("localStorage fallback: when full, drops the bodies of the oldest uploaded games, never the list", async () => {
    const kv = new FakeKV(400_000);
    const store = new HistoryStore(new LocalBackend(kv));
    const ids: string[] = [];
    for (let seed = 1; seed <= 12; seed++) {
      const t = new Table(seed, deps(store, null, null), newRecord(seed, WHO, 1000 * seed));
      t.play(120);
      const r = t.recorder.record;
      t.close();
      try {
        await store.save(r);
      } catch {
        break; // only un-uploaded games left: a save may fail, the game goes on
      }
      await store.markSynced(r.id, { events: r.journal.length, logId: r.log.at(-1)!.id, at: r.updatedAt });
      ids.push(r.id);
    }
    const list = await store.list();
    expect(list.length).toBe(ids.length);
    expect(ids.length).toBeGreaterThan(3);
    expect(await store.get(ids[0])).toBeNull(); // oldest body dropped
    expect(await store.get(ids[ids.length - 1])).not.toBeNull();
  });

  it("lobby games get a list line that only changes with the score", async () => {
    const store = memStore();
    const line = {
      id: "ABC234", kind: "online" as const, startedAt: 5, updatedAt: 6, nickname: "Elan", hands: 2, us: 3, them: 1,
      target: 21, botLevels: [7], finished: false, winner: null, moves: 0, seat: "S" as const, dirty: true,
    };
    expect(await store.saveOnline(line)).not.toBeNull();
    await store.markOnlineSynced("ABC234", 6);
    expect(await store.saveOnline({ ...line, updatedAt: 9 })).toBeNull();
    expect(await store.saveOnline({ ...line, updatedAt: 9, us: 5 })).not.toBeNull();
    expect((await store.list())[0]).toMatchObject({ us: 5, startedAt: 5, dirty: true });
  });
});

describe("the game in progress (slot) and migration", () => {
  it("adopts a game saved before saved games existed, keeps it resumable, and gives it a stable id", () => {
    const kv = new FakeKV();
    // What the old code left: {v:1, seed, events} and the logger's copy.
    const old = new Table(424242, deps(memStore(), null, null));
    old.play(80);
    const legacyEvents = old.events;
    const legacyLog = old.logger.getEntries();
    old.close();
    kv.setItem(STATE_KEY, JSON.stringify({ v: 1, seed: 424242, events: legacyEvents }));
    kv.setItem(LOG_KEY, JSON.stringify({ nextId: legacyLog.length + 1, entries: legacyLog }));

    const rec = recordFromSlot(kv, WHO, 99_999)!;
    expect(rec.id).toBe(makeRecordId(WHO.uid, legacyLog[0].ts));
    expect(rec.journal).toEqual(legacyEvents);
    expect(rec.log).toEqual(legacyLog);
    expect(rec.build).toBe("before saved games");
    expect(replayRecord(rec)).toEqual(replayPractice(424242, legacyEvents));
    expect(humanMoved(rec.journal)).toBe(true);

    // The slot now names the record; resuming reads the same events as before.
    const slot = readSlot(kv)!;
    expect(slot.id).toBe(rec.id);
    expect(slot.events).toEqual(legacyEvents);
    expect(recordFromSlot(kv, WHO, 123)!.id).toBe(rec.id); // stable on the next visit
  });

  it("an older page that wrote only events is reconciled into the journal", () => {
    const kv = new FakeKV();
    const t = new Table(5, deps(memStore(), kv, null));
    t.play(40);
    const rec = t.recorder.record;
    const slot = readSlot(kv)!;
    // An old tab moved on and rewrote `events` (dropping two, adding one).
    const events = t.events.slice(0, -2).concat([{ reseed: 77 }]);
    kv.setItem(STATE_KEY, JSON.stringify({ ...slot, events }));
    const back = recordFromSlot(kv, WHO)!;
    expect(back.id).toBe(rec.id);
    expect(eventsFromJournal(back.journal)).toEqual(events);
    expect(back.journal.slice(0, rec.journal.length)).toEqual(rec.journal);
    t.close();
  });

  it("savedPractice offers the adopted game for resuming", async () => {
    const kv = new FakeKV();
    const t = new Table(3, deps(memStore(), kv, null));
    t.play(25);
    t.close();
    const g = globalThis as { localStorage?: unknown };
    const prev = g.localStorage;
    g.localStorage = kv;
    try {
      const { savedPractice } = await import("../practice/usePracticeGame");
      const s = savedPractice();
      expect(s?.id).toBe(t.recorder.record.id);
    } finally {
      g.localStorage = prev;
    }
  });
});

describe("upload", () => {
  beforeEach(() => vi.useRealTimers());
  afterEach(() => vi.useRealTimers());

  it("replay from the uploaded record equals the live game (Redeal, Replay hand, level change)", async () => {
    const store = memStore();
    const db = new FakeDb();
    const sync = syncFor(store, db, { chunk: 50 });
    const t = new Table(2024, deps(store, null, sync));
    t.play(25);
    t.dispatch({ type: "SET_OPTIONS", botLevel: 3 });
    t.play(20);
    t.rewind(999);
    t.play(30);
    t.rewind(null);
    t.playToEnd();
    expect(t.state.phase.kind).toBe("gameOver");
    await t.recorder.saveNow(true);
    await sync.syncAll();

    const local = (await store.get(t.recorder.id))!;
    expect(replayRecord(local)).toEqual(t.state);
    const remote = db.record(t.recorder.id)!;
    expect(remote.journal).toEqual(local.journal);
    expect(remote.log.map((e) => e.line)).toEqual(local.log.map((e) => e.line));
    expect(replayRecord({ seed: remote.info.seed as number, journal: remote.journal })).toEqual(t.state);
    const line = db.get(`hilojackMeta/_history/${WHO.uid}/${t.recorder.id}`) as Record<string, unknown>;
    expect(line).toMatchObject({ kind: "solo", finished: true, seed: 2024 });
    expect((line.botLevels as number[]).includes(3)).toBe(true);
    expect((await store.list())[0].dirty).toBe(false);
    // the bots' reasons are in the uploaded log
    expect(remote.log.some((e) => e.kind === "play" && / — /.test(e.text))).toBe(true);
    t.close();
  });

  it("offline, then online: one write waits, the rest follows when it lands", async () => {
    const store = memStore();
    const db = new FakeDb();
    db.mode = "offline";
    const sync = syncFor(store, db);
    const t = new Table(31, deps(store, null, sync));
    t.play(40);
    const first = t.recorder.saveNow(true);
    await first;
    await flushPromises();
    t.play(40);
    await t.recorder.saveNow(true);
    await t.recorder.saveNow(true);
    await flushPromises();
    expect(db.writes).toBe(1); // later saves wait behind the unacknowledged one
    expect((await store.list())[0].dirty).toBe(true);
    db.goOnline();
    for (let i = 0; i < 10; i++) await flushPromises();
    const local = (await store.get(t.recorder.id))!;
    expect(db.record(t.recorder.id)!.journal).toEqual(local.journal);
    expect((await store.list())[0].dirty).toBe(false);
    t.close();
  });

  it("unreachable database: play goes on, nothing is marked, a later visit uploads it all", async () => {
    const store = memStore();
    const db = new FakeDb();
    db.mode = "down";
    const errors: unknown[] = [];
    const t = new Table(41, deps(store, null, syncFor(store, db, { onError: (e) => errors.push(e) })));
    t.play(50);
    await t.recorder.saveNow(true);
    await flushPromises();
    expect(errors.length).toBeGreaterThan(0);
    expect(db.record(t.recorder.id)).toBeNull();
    t.play(20);
    t.close();
    db.mode = "online";
    await syncFor(store, db).syncAll(); // next visit
    expect(db.record(t.recorder.id)!.journal.length).toBe((await store.get(t.recorder.id))!.journal.length);
  });

  it("tab closed mid-game: the slot has the last moves; the next visit stores and uploads them", async () => {
    const kv = new FakeKV();
    const store = memStore();
    const db = new FakeDb();
    db.mode = "offline";
    const t = new Table(55, { ...deps(store, kv, syncFor(store, db)), saveMs: 60_000, syncMs: 60_000 });
    t.play(30);
    await t.recorder.saveNow(false); // an earlier save reached the store
    t.play(25); // ...these moves only reached the slot and the logger's copy
    t.recorder.flushUrgent(); // pagehide: writes start, but the page dies first
    db.dropQueue();
    const liveState = t.state;
    const id = t.recorder.id;
    t.close();

    // Next visit (Home Screen app reopened).
    db.mode = "online";
    const rec = recordFromSlot(kv, WHO, Date.now(), t.logger.getEntries())!;
    expect(rec.id).toBe(id);
    expect(replayRecord(rec)).toEqual(liveState);
    await store.save(rec);
    await syncFor(store, db).syncAll();
    const remote = db.record(id)!;
    expect(replayRecord({ seed: 55, journal: remote.journal })).toEqual(liveState);
    expect(remote.log.at(-1)!.id).toBe(t.logger.getEntries().at(-1)!.id);
  });

  it("two games in a row: both kept on the device and in the database", async () => {
    const kv = new FakeKV();
    const store = memStore();
    const db = new FakeDb();
    const sync = syncFor(store, db);
    const t = new Table(61, deps(store, kv, sync));
    t.play(60);
    const firstId = t.recorder.id;
    const firstJournal = t.recorder.record.journal;
    // New game: the hook's newGame, in order.
    await t.recorder.switchTo(newRecord(62, WHO, 1_800_000_000_000));
    t.logger.clear();
    t.logger.info("new game — seed 62");
    t.events = [];
    t.state = setupPractice(62);
    t.seed = 62;
    t.recorder.writeSlot([]);
    t.play(60);
    await t.recorder.saveNow(true);
    await sync.syncAll();

    const list = await store.list();
    expect(list.map((s) => s.id)).toEqual([t.recorder.id, firstId]);
    expect(readSlot(kv)!.id).toBe(t.recorder.id);
    expect((await store.get(firstId))!.journal).toEqual(firstJournal);
    expect(db.record(firstId)!.journal).toEqual(firstJournal);
    expect(db.record(t.recorder.id)!.log[0].text).toBe("new game — seed 62");
    expect(Object.keys(db.get(`hilojackMeta/_history/${WHO.uid}`) as object).sort()).toEqual([firstId, t.recorder.id].sort());
    t.close();
  });

  it("debounces: moves are written in batches, not one database write per card", async () => {
    vi.useFakeTimers();
    const store = memStore();
    const db = new FakeDb();
    const sync = syncFor(store, db);
    const t = new Table(71, { ls: null, store: async () => store, sync, saveMs: 800, syncMs: 5000 });
    for (let i = 0; i < 12; i++) {
      t.play(10);
      await vi.advanceTimersByTimeAsync(1000);
    }
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.recorder.record.journal.length).toBeGreaterThan(60);
    expect(db.writes).toBeGreaterThan(0);
    expect(db.writes).toBeLessThanOrEqual(5);
    expect(db.record(t.recorder.id)!.journal).toEqual(t.recorder.record.journal);
    t.close();
  });

  it("a game you never moved in is not kept", async () => {
    const store = memStore();
    const db = new FakeDb();
    const t = new Table(81, deps(store, null, syncFor(store, db)));
    t.dispatch({ type: "START_HAND" });
    await t.recorder.saveNow(true);
    expect(await store.list()).toEqual([]);
    expect(db.writes).toBe(0);
    t.close();
  });

  it("the patch never holds undefined and only touches the record and its list line", () => {
    const t = new Table(91, deps(memStore(), null, null));
    t.play(30);
    const r = t.recorder.record;
    const { patch } = buildPatch(r, summarize(r), NO_SYNC);
    expect(JSON.stringify(patch)).not.toContain("undefined");
    for (const k of Object.keys(patch)) {
      expect(k.startsWith(`hilojack/${r.id}/`) || k === `hilojackMeta/_history/${WHO.uid}/${r.id}`).toBe(true);
    }
    t.close();
  });
});
