import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Action, GameState, Seat } from "../engine/types";
import { initialState, reducer } from "../engine/reducer";
import { GameLogger } from "../log/logger";
import { describeTransition, type Namer } from "../log/describe";
import { ClientLog, newClientId } from "../log/clientLog";
import { SEATS, teamOf } from "../engine/types";
import {
  GameMeta, PlayerEntry, pushActionKeyed, subscribeActionLog, subscribeConnected, subscribeMeta,
  subscribePlayers, subscribePresence, trackPresence, writeLogEntries, writeLogInfo,
} from "./rtdb";
import { OrderedActionLog, stateHash, type ApplyStep } from "./actionLog";
import { electDriver, guardAction, isBotUid, seatOf } from "./guard";

export type DispatchResult = { ok: boolean; reason?: string; key?: string };
export type DispatchOpts = { reason?: string; source?: "user" | "bot" | "driver" | "auto" };

export type ConnState = "connecting" | "online" | "offline";

export type UseGameResult = {
  state: GameState;
  version: number; // actions folded so far
  meta: GameMeta | null;
  metaLoaded: boolean; // false until /meta has answered once (null then means "no such room")
  players: Record<Seat, PlayerEntry | null>;
  dispatch: (a: Action, opts?: DispatchOpts) => Promise<DispatchResult>;
  localSeat: Seat | null;
  logger: GameLogger; // human game log (deal, bids, plays, scoring)
  debug: ClientLog | null; // structured per-client debug log, mirrored to the backend
  conn: ConnState;
  online: ReadonlySet<string>; // uids with a live connection to the room
  offlineSince: ReadonlyMap<string, number>; // uid → when this client saw it go (or found it) offline
  isDriver: boolean; // this client plays the bots and keeps the table moving
  getState: () => GameState; // always the latest folded state (for async handlers)
};

const EMPTY_PLAYERS: Record<Seat, PlayerEntry | null> = { N: null, E: null, S: null, W: null };

function actionSummary(a: Action): string {
  switch (a.type) {
    case "BID":
      return `BID ${a.seat} ${a.bid}`;
    case "PLAY_CARD":
      return `PLAY_CARD ${a.seat} ${a.card.rank}${a.card.suit}`;
    case "JOIN_SEAT":
      return `JOIN_SEAT ${a.seat} ${a.nickname}`;
    case "LEAVE_SEAT":
      return `LEAVE_SEAT ${a.seat}`;
    case "REPLACE_SEAT":
      return `REPLACE_SEAT ${a.seat} → ${a.nickname}`;
    default:
      return a.type;
  }
}

// Drives a live GameState from the Firebase action log, plus the presence,
// connection and logging that online play needs.
//
// All mutation goes through `dispatch`, which checks the action locally
// (guard.ts), then writes it to /actions. The subscription echoes it back and
// every client folds the log in key order (actionLog.ts).
export function useGame(gameId: string | null, localUid: string, nickname = ""): UseGameResult {
  const [meta, setMeta] = useState<GameMeta | null>(null);
  const [metaLoaded, setMetaLoaded] = useState(false);
  const [players, setPlayers] = useState<Record<Seat, PlayerEntry | null>>(EMPTY_PLAYERS);
  const [state, setState] = useState<GameState>(() => initialState(gameId ?? "_pending", 0));
  const [version, setVersion] = useState(0);
  const [conn, setConn] = useState<ConnState>("connecting");
  const [online, setOnline] = useState<ReadonlySet<string>>(new Set());
  const [offlineSince, setOfflineSince] = useState<ReadonlyMap<string, number>>(new Map());

  const liveRef = useRef<GameState>(state);
  const logRef = useRef<OrderedActionLog | null>(null);
  const loggerRef = useRef<GameLogger | null>(null);
  if (!loggerRef.current) loggerRef.current = new GameLogger();
  const logger = loggerRef.current;
  const clientIdRef = useRef<string>(newClientId());
  const nickRef = useRef(nickname);
  nickRef.current = nickname;

  // ---- debug log: one per room per page load ----
  const debug = useMemo(() => {
    if (!gameId) return null;
    return new ClientLog({
      room: gameId,
      uid: localUid,
      client: clientIdRef.current,
      consoleMirror: true,
      sink: (room, client, entries) => writeLogEntries(room, client, entries),
    });
  }, [gameId, localUid]);
  const debugRef = useRef(debug);
  debugRef.current = debug;

  useEffect(() => {
    if (!debug || !gameId) return;
    const ua = typeof navigator !== "undefined" ? navigator.userAgent : "?";
    const vp = typeof window !== "undefined" ? `${window.innerWidth}x${window.innerHeight}` : "?";
    debug.log("session", `page load: room ${gameId}, uid ${localUid}, client ${debug.client}`, {
      ua,
      viewport: vp,
      url: typeof location !== "undefined" ? location.pathname + location.search : "",
      build: import.meta.env?.MODE ?? "?",
    });
    const prev = debug.previousSession();
    if (prev.length) {
      const last = prev[prev.length - 1];
      debug.log("session", `previous page load in this browser ended after #${last.n} (${last.kind}: ${last.msg})`);
    }
    void writeLogInfo(gameId, debug.client, {
      uid: localUid,
      nickname: nickRef.current || "?",
      ua: ua.slice(0, 200),
      viewport: vp,
      startedAt: Date.now(),
    }).catch((e) => debug.log("error", "could not write log info", { err: String(e) }));

    const onErr = (ev: ErrorEvent) =>
      debug.log("error", `window error: ${ev.message}`, { src: ev.filename, line: ev.lineno, col: ev.colno });
    const onRej = (ev: PromiseRejectionEvent) =>
      debug.log("error", `unhandled rejection: ${String(ev.reason?.message ?? ev.reason)}`);
    const onVis = () => {
      debug.log("ui", `page ${document.visibilityState}`);
      if (document.visibilityState === "hidden") void debug.flush();
    };
    const onOnline = () => debug.log("conn", `browser network: ${navigator.onLine ? "online" : "offline"}`);
    window.addEventListener("error", onErr);
    window.addEventListener("unhandledrejection", onRej);
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOnline);
    return () => {
      window.removeEventListener("error", onErr);
      window.removeEventListener("unhandledrejection", onRej);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOnline);
      void debug.flush();
      debug.dispose();
    };
  }, [debug, gameId, localUid]);

  // Keep the uploaded client info's nickname current (it is often typed after load).
  useEffect(() => {
    if (!debug || !gameId || !nickname) return;
    const id = setTimeout(() => {
      void writeLogInfo(gameId, debug.client, { nickname }).catch(() => {});
    }, 800);
    return () => clearTimeout(id);
  }, [debug, gameId, nickname]);

  // ---- connection ----
  useEffect(() => {
    return subscribeConnected((c) => {
      setConn(c ? "online" : "offline");
      debugRef.current?.log("conn", c ? "connected to database" : "disconnected from database");
    });
  }, []);

  // ---- meta ----
  useEffect(() => {
    setMeta(null);
    setMetaLoaded(false);
    if (!gameId) return;
    return subscribeMeta(gameId, (m) => {
      setMeta(m);
      setMetaLoaded(true);
    });
  }, [gameId]);

  // ---- players (seat-claim helper; the engine's state.players is the truth) ----
  useEffect(() => {
    setPlayers(EMPTY_PLAYERS);
    if (!gameId) return;
    return subscribePlayers(gameId, setPlayers);
  }, [gameId]);

  // ---- presence ----
  useEffect(() => {
    if (!gameId) return;
    return trackPresence(gameId, localUid, clientIdRef.current, {
      nickname: nickRef.current,
      ua: typeof navigator !== "undefined" ? navigator.userAgent : undefined,
    });
  }, [gameId, localUid]);

  const onlineRef = useRef<ReadonlySet<string>>(online);
  useEffect(() => {
    if (!gameId) return;
    const mountedAt = Date.now();
    let first = true;
    return subscribePresence(gameId, (now) => {
      const before = onlineRef.current;
      onlineRef.current = now;
      setOnline(now);
      setOfflineSince((prev) => {
        const next = new Map(prev);
        for (const u of now) next.delete(u);
        for (const u of before) if (!now.has(u)) next.set(u, Date.now());
        // seated humans we have never seen online count as offline since we arrived
        for (const s of SEATS) {
          const u = liveRef.current.players[s]?.uid;
          if (u && !isBotUid(u) && !now.has(u) && !next.has(u)) next.set(u, mountedAt);
        }
        return next;
      });
      const d = debugRef.current;
      if (!d) return;
      if (first) {
        d.log("presence", `online in room: ${[...now].join(", ") || "nobody"}`);
        first = false;
        return;
      }
      for (const u of now) if (!before.has(u)) d.log("presence", `${nameOf(u)} came online`, { uid: u });
      for (const u of before) if (!now.has(u)) d.log("presence", `${nameOf(u)} went offline`, { uid: u });
    });
  }, [gameId]);

  function nameOf(uid: string): string {
    const s = seatOf(liveRef.current, uid);
    return s ? `${liveRef.current.players[s]?.nickname ?? uid} (${s})` : uid;
  }

  // ---- actions: fold the log in key order ----
  useEffect(() => {
    logRef.current = null;
    if (!gameId || !meta) {
      // Leaving a room (or switching to another one) must not keep showing the
      // previous room's seats and table until the new room's meta arrives.
      const blank = initialState(gameId ?? "_pending", 0);
      liveRef.current = blank;
      setState(blank);
      setVersion(0);
      return;
    }
    let base: GameState = initialState(gameId, meta.randomSeed);
    base = reducer(base, { type: "SET_OPTIONS", targetScore: meta.targetScore });
    const log = new OrderedActionLog(base);
    logRef.current = log;
    liveRef.current = base;
    setState(base);
    setVersion(0);
    logger.clear();
    logger.info(`online game ${gameId}, target ${meta.targetScore}`);
    debugRef.current?.log("session", `room meta loaded: target ${meta.targetScore}, host ${meta.hostUid}`);

    // Online players have real nicknames; the log uses them, never seat letters.
    const nick = (s: Seat) => liveRef.current.players[s]?.nickname ?? "open seat";
    const namer: Namer = {
      who: nick,
      name: nick,
      isYou: () => false,
      team: (t) => SEATS.filter((s) => teamOf(s) === t).map(nick).join(" & "),
      teamSubject: (t) => SEATS.filter((s) => teamOf(s) === t).map(nick).join(" & "),
      teamFull: (t) => SEATS.filter((s) => teamOf(s) === t).map(nick).join(" & "),
    };

    // Both logs are on screen for every player (and can be copied or shared),
    // so they hold only what this player may know: their own dealt cards, no
    // seed, no bot reasons. See DescribeOpts.viewer.
    const describe = (st: ApplyStep) =>
      describeTransition(st.prev, st.action, st.next, { namer, viewer: seatOf(st.next, localUid) });

    let lastSeat: Seat | null = null;
    const applySteps = (steps: ApplyStep[], rebuilt: boolean) => {
      const d = debugRef.current;
      for (const st of steps) {
        liveRef.current = st.next; // the namer reads nicknames from here
        const lines = describe(st);
        if (!rebuilt) for (const l of lines) logger.add(l);
        if (d) {
          d.setVersion(st.version);
          const text = lines.map((l) => l.text).join(" | ");
          if (st.next === st.prev) {
            d.log("reject", `applied as no-op: ${actionSummary(st.action)} — ${text}`, { key: st.key });
          } else {
            d.log("apply", `${actionSummary(st.action)} — ${text}`, {
              key: st.key,
              phase: st.next.phase.kind,
              h: stateHash(st.next),
            });
          }
        }
      }
      liveRef.current = log.state;
      setState(log.state);
      setVersion(log.version);
      const seat = seatOf(log.state, localUid);
      if (seat !== lastSeat) {
        d?.setSeat(seat);
        d?.log("seat", seat ? `this client now sits at ${seat}` : "this client is not seated");
        lastSeat = seat;
      }
    };

    return subscribeActionLog(gameId, {
      onAdded: (key, action) => {
        const r = log.insert(key, action);
        if (r.mode === "duplicate") return;
        if (r.mode === "rebuild") {
          debugRef.current?.log("rebuild", `action ${key} arrived out of order; refolded ${r.steps.length} actions`, {
            key,
          });
          // Regenerate the readable game log from scratch so it matches the new order.
          logger.clear();
          logger.info(`online game ${gameId}, target ${meta.targetScore}`);
          for (const st of log.allSteps()) {
            liveRef.current = st.next; // the namer reads nicknames from here
            for (const l of describe(st)) logger.add(l);
          }
          applySteps(r.steps, true);
        } else {
          applySteps(r.steps, false);
        }
      },
      onRemoved: (key) => {
        const r = log.remove(key);
        if (r.mode === "missing") return;
        debugRef.current?.log("rebuild", `action ${key} was removed (write rejected by the server?)`, { key });
        applySteps(r.steps, true);
      },
      onError: (err) => debugRef.current?.log("error", `action subscription failed: ${err.message}`),
    });
  }, [gameId, meta?.randomSeed, meta?.targetScore, logger, localUid]);

  const getState = useCallback(() => liveRef.current, []);

  const hostUid = meta?.hostUid ?? null;
  const driverUid = useMemo(() => electDriver(state, online, hostUid), [state, online, hostUid]);
  const isDriver = driverUid === localUid;
  const isDriverRef = useRef(isDriver);
  isDriverRef.current = isDriver;
  useEffect(() => {
    if (!debug) return;
    debug.log("driver", isDriver ? "this client now drives bots and table steps" : `driver is ${driverUid ?? "nobody"}`);
  }, [isDriver, driverUid, debug]);

  const dispatch = useCallback(
    async (a: Action, opts: DispatchOpts = {}): Promise<DispatchResult> => {
      const d = debugRef.current;
      if (!gameId) return { ok: false, reason: "no room" };
      const live = liveRef.current;
      const reason = guardAction(live, a, { uid: localUid, isDriver: isDriverRef.current });
      if (reason) {
        d?.log("reject", `refused locally: ${actionSummary(a)} — ${reason}`, {
          source: opts.source ?? "user",
          ...(opts.reason ? { why: opts.reason } : {}),
        });
        return { ok: false, reason };
      }
      try {
        const { key, acked } = pushActionKeyed(gameId, a, logRef.current?.lastKey ?? null);
        d?.log("send", actionSummary(a), {
          key,
          source: opts.source ?? "user",
          ...(opts.reason ? { why: opts.reason } : {}),
        });
        // Don't wait for the server: the local echo has already been folded,
        // and while offline the SDK queues the write until it reconnects.
        acked.catch((e) => d?.log("error", `server refused ${actionSummary(a)}: ${String(e?.message ?? e)}`, { key }));
        return { ok: true, key };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        d?.log("error", `write failed: ${actionSummary(a)} — ${msg}`);
        return { ok: false, reason: msg };
      }
    },
    [gameId, localUid],
  );

  const localSeat: Seat | null = seatOf(state, localUid);

  return {
    state,
    version,
    meta,
    metaLoaded,
    players,
    dispatch,
    localSeat,
    logger,
    debug,
    conn,
    online,
    offlineSince,
    isDriver,
    getState,
  };
}
