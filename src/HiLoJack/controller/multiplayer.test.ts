import { describe, expect, it } from "vitest";
import type { Action, GameState, Seat } from "../engine/types";
import { SEATS } from "../engine/types";
import { initialState, reducer } from "../engine/reducer";
import { legalPlays } from "../engine/rules";
import { OrderedActionLog, nextActionKey, stateHash } from "./actionLog";
import { electDriver, guardAction, seatToHandToBot, turnSeat } from "./guard";
import { nextBotAction } from "../bot/heuristics";
import { botStandIn } from "../bot/useBotDriver";
import { ClientLog, formatEntry, pruneStoredRoomLogs, sanitize } from "../log/clientLog";

const UIDS: Record<Seat, string> = { N: "g-ann", E: "g-ben", S: "bot-S-ROOM", W: "g-cat" };

function seated(seed = 7): GameState {
  let s = initialState("ROOM", seed);
  for (const seat of SEATS) {
    s = reducer(s, { type: "JOIN_SEAT", seat, uid: UIDS[seat], nickname: seat === "S" ? "Dana" : seat });
  }
  return s;
}

describe("REPLACE_SEAT (engine)", () => {
  it("hands a seat to a bot mid-hand and back, keeping the hand intact", () => {
    let s = reducer(seated(), { type: "START_HAND" });
    const handBefore = s.hands.E;
    s = reducer(s, { type: "REPLACE_SEAT", seat: "E", fromUid: "g-ben", uid: "bot-E-ROOM", nickname: "E (bot)" });
    expect(s.players.E).toEqual({ uid: "bot-E-ROOM", nickname: "E (bot)" });
    expect(s.hands.E).toBe(handBefore);
    expect(s.phase.kind).toBe("bidding");
    s = reducer(s, { type: "REPLACE_SEAT", seat: "E", fromUid: "bot-E-ROOM", uid: "g-ben", nickname: "Ben" });
    expect(s.players.E?.uid).toBe("g-ben");
  });

  it("is compare-and-swap: refuses when the seat is no longer held by fromUid", () => {
    const s = reducer(seated(), { type: "START_HAND" });
    const a: Action = { type: "REPLACE_SEAT", seat: "E", fromUid: "someone-else", uid: "bot-E-ROOM", nickname: "x" };
    expect(reducer(s, a)).toBe(s);
  });

  it("refuses to seat one uid twice", () => {
    const s = reducer(seated(), { type: "START_HAND" });
    const a: Action = { type: "REPLACE_SEAT", seat: "S", fromUid: "bot-S-ROOM", uid: "g-ann", nickname: "Ann" };
    expect(reducer(s, a)).toBe(s);
  });

  it("two clients racing to take the same bot seat: only the first in log order wins", () => {
    let s = reducer(seated(), { type: "START_HAND" });
    s = reducer(s, { type: "REPLACE_SEAT", seat: "S", fromUid: "bot-S-ROOM", uid: "g-dan", nickname: "Dan" });
    const s2 = reducer(s, { type: "REPLACE_SEAT", seat: "S", fromUid: "bot-S-ROOM", uid: "g-eve", nickname: "Eve" });
    expect(s2).toBe(s);
    expect(s.players.S?.uid).toBe("g-dan");
  });
});

describe("OrderedActionLog", () => {
  const joins: Action[] = SEATS.map((seat) => ({ type: "JOIN_SEAT", seat, uid: UIDS[seat], nickname: seat }));

  it("appends in-order actions and reports versions", () => {
    const log = new OrderedActionLog(initialState("ROOM", 1));
    const r1 = log.insert("a1", joins[0]);
    expect(r1.mode).toBe("append");
    expect(r1.version).toBe(1);
    log.insert("a2", joins[1]);
    expect(log.version).toBe(2);
    expect(log.state.players.E?.uid).toBe(UIDS.E);
  });

  it("ignores duplicate keys", () => {
    const log = new OrderedActionLog(initialState("ROOM", 1));
    log.insert("a1", joins[0]);
    expect(log.insert("a1", joins[0]).mode).toBe("duplicate");
    expect(log.version).toBe(1);
  });

  it("converges regardless of arrival order (the optimistic-write race)", () => {
    // Two clients try to sit in the same seat. Key order says Ann was first.
    const ann: Action = { type: "JOIN_SEAT", seat: "N", uid: "g-ann", nickname: "Ann" };
    const ben: Action = { type: "JOIN_SEAT", seat: "N", uid: "g-ben", nickname: "Ben" };
    const c1 = new OrderedActionLog(initialState("ROOM", 1));
    c1.insert("k1", ann);
    c1.insert("k2", ben);
    // Ben's client sees its own write first, then Ann's (earlier key) arrives.
    const c2 = new OrderedActionLog(initialState("ROOM", 1));
    c2.insert("k2", ben);
    expect(c2.state.players.N?.uid).toBe("g-ben");
    const r = c2.insert("k1", ann);
    expect(r.mode).toBe("rebuild");
    expect(c2.state.players.N?.uid).toBe("g-ann");
    expect(stateHash(c2.state)).toBe(stateHash(c1.state));
    expect(c2.keys()).toEqual(["k1", "k2"]);
  });

  it("a removed (server-rejected) action is unfolded", () => {
    const log = new OrderedActionLog(initialState("ROOM", 1));
    log.insert("a1", joins[0]);
    log.insert("a2", joins[1]);
    const r = log.remove("a1");
    expect(r.mode).toBe("rebuild");
    expect(log.state.players.N).toBeNull();
    expect(log.state.players.E?.uid).toBe(UIDS.E);
    expect(log.remove("zzz").mode).toBe("missing");
  });

  it("random arrival orders of a whole game's log all fold to the same state", () => {
    // Build a real action log: 4 bots play one full hand.
    let s = initialState("ROOM", 99);
    const bots = new Set<Seat>(SEATS);
    const actions: Action[] = [];
    const push = (a: Action) => {
      actions.push(a);
      s = reducer(s, a);
    };
    for (const seat of SEATS) push({ type: "JOIN_SEAT", seat, uid: `bot-${seat}-ROOM`, nickname: seat });
    push({ type: "START_HAND" });
    for (let i = 0; i < 200 && !(s.phase.kind === "scoring" && s.phase.applied); i++) {
      const n = nextBotAction(s, bots);
      if (!n) break;
      push(n.action);
    }
    expect(s.phase.kind).toBe("scoring");
    const keys = actions.map((_, i) => `k${String(i).padStart(4, "0")}`);
    const reference = stateHash(s);
    let seed = 12345;
    const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (let trial = 0; trial < 20; trial++) {
      const order = keys.map((k, i) => [k, actions[i]] as const).sort(() => rand() - 0.5);
      const log = new OrderedActionLog(initialState("ROOM", 99));
      for (const [k, a] of order) log.insert(k, a);
      expect(stateHash(log.state)).toBe(reference);
    }
  });
});

describe("guardAction", () => {
  const base = () => reducer(seated(), { type: "START_HAND" });

  it("lets the seat whose turn it is bid", () => {
    const s = base();
    const turn = turnSeat(s)!;
    const uid = s.players[turn]!.uid;
    expect(guardAction(s, { type: "BID", seat: turn, bid: "pass" }, { uid, isDriver: false })).toBeNull();
  });

  it("refuses acting for another player's seat", () => {
    const s = base();
    const turn = turnSeat(s)!;
    const other = SEATS.find((x) => x !== turn && !s.players[x]!.uid.startsWith("bot-"))!;
    const reason = guardAction(s, { type: "BID", seat: turn, bid: "pass" }, { uid: s.players[other]!.uid, isDriver: false });
    expect(reason).toMatch(/seat/);
  });

  it("refuses out-of-turn moves with the reducer's reason", () => {
    const s = base();
    const turn = turnSeat(s)!;
    const notTurn = SEATS.find((x) => x !== turn && !s.players[x]!.uid.startsWith("bot-"))!;
    const reason = guardAction(s, { type: "BID", seat: notTurn, bid: 2 }, { uid: s.players[notTurn]!.uid, isDriver: false });
    expect(reason).toMatch(/turn/);
  });

  it("only the driver may move for a bot", () => {
    let s = base();
    // advance bidding until it's the bot's (S) turn
    for (let i = 0; i < 4 && turnSeat(s) !== "S"; i++) {
      const t = turnSeat(s)!;
      s = reducer(s, { type: "BID", seat: t, bid: "pass" });
    }
    if (turnSeat(s) !== "S") return; // dealer-stuck path; covered elsewhere
    const a: Action = { type: "BID", seat: "S", bid: 2 };
    expect(guardAction(s, a, { uid: "g-ann", isDriver: false })).toMatch(/seat/);
    expect(guardAction(s, a, { uid: "g-ann", isDriver: true })).toBeNull();
  });

  it("refuses an illegal card even on your turn", () => {
    let s = base();
    // everyone bids: first player bids 2, rest pass
    let first = true;
    while (s.phase.kind === "bidding") {
      const t = turnSeat(s)!;
      s = reducer(s, { type: "BID", seat: t, bid: first ? 2 : "pass" });
      first = false;
    }
    const leader = turnSeat(s)!;
    s = reducer(s, { type: "PLAY_CARD", seat: leader, card: s.hands[leader][0] });
    const next = turnSeat(s)!;
    const hand = s.hands[next];
    const legal = legalPlays(hand, (s.phase as any).trick.cards, (s.phase as any).trump);
    const illegal = hand.find((c) => !legal.some((l) => l.suit === c.suit && l.rank === c.rank));
    if (!illegal) return; // every card legal in this deal
    const uid = s.players[next]!.uid;
    expect(guardAction(s, { type: "PLAY_CARD", seat: next, card: illegal }, { uid, isDriver: true })).toMatch(/must/);
  });

  it("seating rules: yourself once, bots freely, takeover only from bots", () => {
    const lobby = initialState("ROOM", 1);
    expect(guardAction(lobby, { type: "JOIN_SEAT", seat: "N", uid: "g-x", nickname: "X" }, { uid: "g-x", isDriver: false })).toBeNull();
    expect(guardAction(lobby, { type: "JOIN_SEAT", seat: "N", uid: "g-y", nickname: "Y" }, { uid: "g-x", isDriver: false })).toMatch(/yourself/);
    expect(guardAction(lobby, { type: "JOIN_SEAT", seat: "N", uid: "bot-N-ROOM", nickname: "B" }, { uid: "g-x", isDriver: false })).toBeNull();
    const s = base();
    // taking a human's seat for yourself is refused
    expect(
      guardAction(s, { type: "REPLACE_SEAT", seat: "N", fromUid: "g-ann", uid: "g-zed", nickname: "Z" }, { uid: "g-zed", isDriver: false }),
    ).toMatch(/bot/);
    // taking a bot's seat is fine
    expect(
      guardAction(s, { type: "REPLACE_SEAT", seat: "S", fromUid: "bot-S-ROOM", uid: "g-zed", nickname: "Z" }, { uid: "g-zed", isDriver: false }),
    ).toBeNull();
    // handing an offline human's seat to a bot is fine
    expect(
      guardAction(s, { type: "REPLACE_SEAT", seat: "N", fromUid: "g-ann", uid: "bot-N-ROOM", nickname: botStandIn("N") }, { uid: "g-ben", isDriver: false }),
    ).toBeNull();
  });

  it("table-wide steps are refused when they would be no-ops", () => {
    const s = base();
    expect(guardAction(s, { type: "RESOLVE_TRICK" }, { uid: "g-ann", isDriver: false })).toMatch(/not playing/);
    expect(guardAction(s, { type: "START_HAND" }, { uid: "g-ann", isDriver: false })).toMatch(/in progress/);
  });
});

describe("driver election and offline hand-off", () => {
  const s = reducer(seated(), { type: "START_HAND" });

  it("first seated online human drives", () => {
    expect(electDriver(s, new Set(["g-ann", "g-ben"]), "g-ben")).toBe("g-ann");
    expect(electDriver(s, new Set(["g-ben", "g-cat"]), "g-ann")).toBe("g-ben");
  });

  it("falls back to the host, then any online uid, never a bot", () => {
    expect(electDriver(s, new Set(["g-host"]), "g-host")).toBe("g-host");
    expect(electDriver(s, new Set(["g-zz", "g-aa"]), "g-host")).toBe("g-aa");
    expect(electDriver(s, new Set(), "g-host")).toBeNull();
  });

  it("hands an offline player's seat to a bot only on their turn after the grace period", () => {
    const turn = turnSeat(s)!;
    const uid = s.players[turn]!.uid;
    const online = new Set(SEATS.map((x) => s.players[x]!.uid).filter((u) => u !== uid));
    const since = new Map([[uid, 1000]]);
    if (uid.startsWith("bot-")) return;
    expect(seatToHandToBot(s, online, since, 1000 + 29_000, 30_000)).toBeNull();
    expect(seatToHandToBot(s, online, since, 1000 + 30_000, 30_000)).toBe(turn);
    // back online → nothing to do
    expect(seatToHandToBot(s, new Set([...online, uid]), since, 1000 + 60_000, 30_000)).toBeNull();
  });

  it("does nothing in the lobby", () => {
    expect(seatToHandToBot(seated(), new Set(), new Map([["g-ann", 0]]), 1e9, 1)).toBeNull();
  });

  it("stand-in names", () => {
    expect(botStandIn("Sam")).toBe("Sam (bot)");
    expect(botStandIn("Sam (bot)")).toBe("Sam (bot)");
  });
});

describe("ClientLog", () => {
  it("stamps room, uid, client, seat and version on every entry", () => {
    let t = 1000;
    const log = new ClientLog({ room: "ROOM", uid: "g-ann", client: "c1", persist: false, now: () => t++ });
    log.setSeat("N");
    log.setVersion(12);
    const e = log.log("send", "BID N 2", { key: "-Nabc" });
    expect(e).toMatchObject({ n: 1, ts: 1000, room: "ROOM", uid: "g-ann", client: "c1", seat: "N", v: 12, kind: "send" });
    expect(formatEntry(e)).toMatch(/#1 v12 N SEND BID N 2 \{"key":"-Nabc"\}/);
    expect(log.toText()).toMatch(/room ROOM · client c1/);
  });

  it("batches entries to the sink and retries after a failure", async () => {
    const sent: number[][] = [];
    let fail = true;
    const log = new ClientLog({
      room: "ROOM",
      uid: "u",
      client: "c",
      persist: false,
      flushMs: 1_000_000, // flush only when asked
      sink: async (_r, _c, entries) => {
        if (fail) throw new Error("offline");
        sent.push(entries.map((e) => e.n));
      },
    });
    log.log("apply", "a");
    log.log("apply", "b");
    expect(await log.flush()).toBe(0);
    expect(log.status()).toMatchObject({ sent: 0, queued: 2, failedFlushes: 1 });
    fail = false;
    log.log("apply", "c");
    expect(await log.flush()).toBe(3);
    expect(sent).toEqual([[1, 2, 3]]);
    expect(log.status()).toMatchObject({ sent: 3, queued: 0 });
    log.dispose();
  });

  it("caps what is mirrored to the backend", async () => {
    const got: number[] = [];
    const log = new ClientLog({
      room: "R",
      uid: "u",
      persist: false,
      remoteCap: 3,
      flushMs: 1_000_000,
      sink: async (_r, _c, es) => {
        got.push(...es.map((e) => e.n));
      },
    });
    for (let i = 0; i < 5; i++) log.log("ui", `x${i}`);
    await log.flush();
    expect(got).toEqual([1, 2, 3]);
    expect(log.getEntries()).toHaveLength(5);
    log.dispose();
  });

  it("sanitize drops undefined (which RTDB rejects) and stringifies errors", () => {
    expect(sanitize({ a: 1, b: undefined, c: [undefined, 2] })).toEqual({ a: 1, c: [null, 2] });
    expect(sanitize({ e: new Error("boom") })).toEqual({ e: "Error: boom" });
    expect(sanitize(undefined)).toBeUndefined();
  });
});

describe("nextActionKey (causal ordering)", () => {
  it("keeps a fresh push id that already sorts after what we've seen", () => {
    expect(nextActionKey("-P2", "-P1")).toBe("-P2");
    expect(nextActionKey("-P1", null)).toBe("-P1");
  });
  it("otherwise sorts right after the last key seen (clock skew)", () => {
    const k = nextActionKey("-P1aaa", "-P2bbb");
    expect(k > "-P2bbb").toBe(true);
    expect(k.startsWith("-P2bbb_")).toBe(true);
    expect(k < "-P2bbc").toBe(true); // still before anything later than the seen key
    expect(k).not.toMatch(/[.#$[\]/]/);
  });
});

describe("pruneStoredRoomLogs", () => {
  // A minimal in-memory Storage.
  function fakeStore(init: Record<string, string>) {
    const m = new Map(Object.entries(init));
    return {
      get length() {
        return m.size;
      },
      key: (i: number) => [...m.keys()][i] ?? null,
      getItem: (k: string) => m.get(k) ?? null,
      removeItem: (k: string) => void m.delete(k),
      keys: () => [...m.keys()].sort(),
    };
  }
  const log = (ts: number) => JSON.stringify([{ ts: ts - 1 }, { ts }]);

  it("keeps the current room plus the most recent others, and leaves other keys alone", () => {
    const st = fakeStore({
      hilojack_debuglog_A: log(100),
      hilojack_debuglog_B: log(500),
      hilojack_debuglog_C: log(300),
      hilojack_debuglog_D: "not json",
      hilojack_debuglog_CUR: log(1),
      hilojack_practice_v1: "{}",
    });
    const dropped = pruneStoredRoomLogs(st, "hilojack_debuglog_CUR", 3);
    expect(dropped.sort()).toEqual(["hilojack_debuglog_A", "hilojack_debuglog_D"]);
    expect(st.keys()).toEqual(["hilojack_debuglog_B", "hilojack_debuglog_C", "hilojack_debuglog_CUR", "hilojack_practice_v1"]);
  });
});
