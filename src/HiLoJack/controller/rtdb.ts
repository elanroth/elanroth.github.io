import {
  child, get, off, onChildAdded, onChildRemoved, onDisconnect, onValue, push, ref, remove,
  runTransaction, serverTimestamp, set, update,
} from "firebase/database";
import type { Action, Seat } from "../engine/types";
import type { ClientLogEntry } from "../log/clientLog";
import { nextActionKey } from "./actionLog";
import { db } from "./firebase";

const HJ = "hilojack";
const HJ_META = "hilojackMeta";

export type GameMeta = {
  gameId: string;
  hostUid: string;
  createdAt: number;
  targetScore: 7 | 11 | 21;
  randomSeed: number;
  lobbyName?: string;
};

export type PlayerEntry = { uid: string; nickname: string; lastSeen: number };

function genGameId(): string {
  // 6 chars, A–Z + 2–9 (excluding visually confusable 0/O/1/I).
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < 6; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return out;
}

export async function createGame(opts: {
  hostUid: string;
  nickname: string;
  targetScore: 7 | 11 | 21;
  lobbyName?: string;
}): Promise<string> {
  const gameId = genGameId();
  // Build meta without ever assigning `undefined` — Firebase RTDB rejects writes
  // containing undefined fields, which would silently break createGame.
  const meta: GameMeta = {
    gameId,
    hostUid: opts.hostUid,
    createdAt: Date.now(),
    targetScore: opts.targetScore,
    randomSeed: Math.floor(Math.random() * 0x7fffffff) + 1,
    ...(opts.lobbyName ? { lobbyName: opts.lobbyName } : {}),
  };
  await set(ref(db, `${HJ}/${gameId}/meta`), meta);
  await set(ref(db, `${HJ_META}/${gameId}`), {
    gameId,
    createdAt: meta.createdAt,
    lobbyName: opts.lobbyName ?? null,
  });
  return gameId;
}

export async function getMeta(gameId: string): Promise<GameMeta | null> {
  const snap = await get(ref(db, `${HJ}/${gameId}/meta`));
  return snap.exists() ? (snap.val() as GameMeta) : null;
}

export function subscribeMeta(gameId: string, cb: (m: GameMeta | null) => void): () => void {
  const r = ref(db, `${HJ}/${gameId}/meta`);
  return onValue(r, (snap) => cb(snap.val() ?? null));
}

export function subscribePlayers(
  gameId: string,
  cb: (m: Record<Seat, PlayerEntry | null>) => void,
): () => void {
  const r = ref(db, `${HJ}/${gameId}/players`);
  return onValue(r, (snap) => {
    const val = snap.val() ?? {};
    cb({
      N: val.N ?? null,
      E: val.E ?? null,
      S: val.S ?? null,
      W: val.W ?? null,
    });
  });
}

// Atomic seat claim. Returns true if the seat was claimed (or was already this uid),
// false if a different uid already owns the seat.
export async function claimSeat(
  gameId: string,
  seat: Seat,
  uid: string,
  nickname: string,
): Promise<boolean> {
  const seatRef = ref(db, `${HJ}/${gameId}/players/${seat}`);
  const tx = await runTransaction(seatRef, (curr: PlayerEntry | null) => {
    if (curr && curr.uid !== uid) return; // someone else owns it; abort
    return { uid, nickname, lastSeen: Date.now() };
  });
  return tx.committed;
}

export async function releaseSeat(gameId: string, seat: Seat, uid: string): Promise<void> {
  const seatRef = ref(db, `${HJ}/${gameId}/players/${seat}`);
  await runTransaction(seatRef, (curr: PlayerEntry | null) => {
    if (!curr || curr.uid !== uid) return curr; // not ours; leave alone
    return null;
  });
}

export async function pushAction(gameId: string, action: Action): Promise<void> {
  await push(ref(db, `${HJ}/${gameId}/actions`), {
    action,
    ts: Date.now(),
  });
}

// Subscribe to actions in arrival order. Replays existing actions to new subscribers first.
export function subscribeActions(
  gameId: string,
  onAction: (action: Action) => void,
): () => void {
  const r = ref(db, `${HJ}/${gameId}/actions`);
  const handler = (snap: { val: () => { action?: Action } | null }) => {
    const v = snap.val();
    if (v?.action) onAction(v.action);
  };
  onChildAdded(r, handler);
  return () => off(r, "child_added", handler);
}

// Like subscribeActions, but with each action's push key and removals, so the
// caller can keep the log in key order (see actionLog.ts). A write the server
// rejects is first shown locally and then removed again: onRemoved fires.
export function subscribeActionLog(
  gameId: string,
  handlers: {
    onAdded: (key: string, action: Action) => void;
    onRemoved: (key: string) => void;
    onError?: (err: Error) => void;
  },
): () => void {
  const r = ref(db, `${HJ}/${gameId}/actions`);
  const added = onChildAdded(
    r,
    (snap) => {
      const v = snap.val() as { action?: Action } | null;
      if (snap.key && v?.action) handlers.onAdded(snap.key, v.action);
    },
    (err) => handlers.onError?.(err),
  );
  const removed = onChildRemoved(r, (snap) => {
    if (snap.key) handlers.onRemoved(snap.key);
  });
  return () => {
    added();
    removed();
  };
}

// Writes an action and returns its key. The key is known (and the local
// child_added has fired) before the server acknowledges; `acked` settles then.
//
// Keys are causally ordered after `afterKey`; see nextActionKey in actionLog.ts.
export function pushActionKeyed(
  gameId: string,
  action: Action,
  afterKey: string | null = null,
): { key: string; acked: Promise<void> } {
  const list = ref(db, `${HJ}/${gameId}/actions`);
  const key = nextActionKey(push(list).key ?? "", afterKey);
  const acked = set(child(list, key), { action, ts: Date.now() });
  return { key, acked };
}

// ---- connection + presence ----

// true / false as the client's socket to the database comes and goes.
export function subscribeConnected(cb: (connected: boolean) => void): () => void {
  return onValue(ref(db, ".info/connected"), (snap) => cb(snap.val() === true));
}

// Server time offset (ms) as estimated by the SDK, for log timestamps.
export function subscribeServerOffset(cb: (offsetMs: number) => void): () => void {
  return onValue(ref(db, ".info/serverTimeOffset"), (snap) => cb(Number(snap.val()) || 0));
}

export type PresenceEntry = { nickname: string; since: number | object; ua?: string };

// Marks this page load as present in the room while connected. The server
// removes the entry when the socket drops (tab closed, phone asleep, network
// gone). Several page loads of one uid each get their own entry.
export function trackPresence(
  gameId: string,
  uid: string,
  clientId: string,
  info: { nickname: string; ua?: string },
): () => void {
  const me = ref(db, `${HJ}/${gameId}/presence/${uid}/${clientId}`);
  const unsub = onValue(ref(db, ".info/connected"), (snap) => {
    if (snap.val() !== true) return;
    void onDisconnect(me)
      .remove()
      .then(() =>
        set(me, {
          nickname: info.nickname || "?",
          since: serverTimestamp(),
          ...(info.ua ? { ua: info.ua.slice(0, 160) } : {}),
        }),
      )
      .catch(() => {
        /* logged by the caller via connection state */
      });
  });
  return () => {
    unsub();
    void onDisconnect(me).cancel().catch(() => {});
    void remove(me).catch(() => {});
  };
}

// uids with at least one connected page load.
export function subscribePresence(gameId: string, cb: (online: Set<string>) => void): () => void {
  return onValue(ref(db, `${HJ}/${gameId}/presence`), (snap) => {
    const val = (snap.val() ?? {}) as Record<string, Record<string, PresenceEntry> | null>;
    const out = new Set<string>();
    for (const [uid, clients] of Object.entries(val)) {
      if (clients && Object.keys(clients).length > 0) out.add(uid);
    }
    cb(out);
  });
}

// Keep /players (the seat-claim helper) in step after a mid-game seat change.
export async function setPlayerEntry(gameId: string, seat: Seat, uid: string, nickname: string): Promise<void> {
  await set(ref(db, `${HJ}/${gameId}/players/${seat}`), { uid, nickname, lastSeen: Date.now() });
}

// ---- debug log mirror ----
//   /hilojack/{gameId}/logs/{clientId}/info     who this client is
//   /hilojack/{gameId}/logs/{clientId}/e/{n}    entries, keyed by sequence number
export async function writeLogInfo(
  gameId: string,
  clientId: string,
  info: Record<string, string | number | boolean>,
): Promise<void> {
  await update(ref(db, `${HJ}/${gameId}/logs/${clientId}/info`), info);
}

export async function writeLogEntries(
  gameId: string,
  clientId: string,
  entries: ClientLogEntry[],
): Promise<void> {
  if (!entries.length) return;
  const patch: Record<string, unknown> = {};
  for (const e of entries) {
    const { room: _room, client: _client, ...rest } = e; // implied by the path
    patch[`e/${String(e.n).padStart(6, "0")}`] = rest;
  }
  await update(ref(db, `${HJ}/${gameId}/logs/${clientId}`), patch);
}
