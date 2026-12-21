// Saved games: the page-wide pieces (one device store, one uploader) and the
// entry points the app calls. See record.ts for the record, store.ts for the
// device store, sync.ts for the upload, slot.ts for the game in progress.

import type { GameState, Seat } from "../engine/types";
import { botLevelOf, teamOf } from "../engine/types";
import { getOrCreateUid, getStoredNickname } from "../controller/identity";
import { type GameRecord, type GameSummary } from "./record";
import { humanMoved } from "./recorder";
import { defaultKV, recordFromSlot } from "./slot";
import { openHistoryStore } from "./store";
import { HistorySync, rtdbSink } from "./sync";

export function deviceWho(): { uid: string; nickname: string } {
  return { uid: getOrCreateUid(), nickname: getStoredNickname() };
}

function warn(e: unknown) {
  console.warn("[hilojack history]", e);
}

let syncer: HistorySync | null = null;
export function historySync(): HistorySync {
  if (!syncer) syncer = new HistorySync({ store: openHistoryStore, sink: rtdbSink, uid: getOrCreateUid(), onError: warn });
  return syncer;
}

// Keep a finished-with game (its last moves may not have reached the store).
export function archiveRecord(rec: GameRecord | null): Promise<void> {
  if (!rec || !humanMoved(rec.journal)) return Promise.resolve();
  return (async () => {
    try {
      const store = await openHistoryStore();
      const { summary, sync } = await store.saveWithMark(rec);
      await historySync().push({ ...rec, sync }, summary);
    } catch (e) {
      warn(e);
    }
  })();
}

let booted = false;
// Once per page, in every mode: adopt the game in the slot into the store (the
// first visit after saved games shipped turns the game in progress into a
// record here), then upload whatever an earlier visit left behind.
export function bootHistory(): void {
  if (booted || typeof window === "undefined") return;
  booted = true;
  let rec: GameRecord | null = null;
  try {
    rec = recordFromSlot(defaultKV(), deviceWho());
  } catch (e) {
    warn(e);
  }
  void (async () => {
    try {
      if (rec && humanMoved(rec.journal)) await (await openHistoryStore()).save(rec);
    } catch (e) {
      warn(e);
    }
    await historySync().syncAll();
  })();
  // Back online, or the app brought back to the front: try again.
  window.addEventListener("online", () => void historySync().syncAll());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void historySync().syncAll();
  });
}

// ---- lobby games ----

const firstSeen = new Map<string, number>();

export function onlineLine(opts: {
  room: string;
  nickname: string;
  seat: Seat;
  state: GameState;
  hasBots: boolean;
  now?: number;
}): GameSummary {
  const now = opts.now ?? Date.now();
  const st = opts.state;
  const us = teamOf(opts.seat);
  const them = us === "NS" ? "EW" : "NS";
  if (!firstSeen.has(opts.room)) firstSeen.set(opts.room, now);
  return {
    id: opts.room,
    kind: "online",
    startedAt: firstSeen.get(opts.room)!,
    updatedAt: now,
    nickname: opts.nickname,
    hands: st.handsPlayed,
    us: st.score[us],
    them: st.score[them],
    target: st.targetScore,
    botLevels: opts.hasBots ? [botLevelOf(st)] : [],
    finished: st.phase.kind === "gameOver",
    winner: st.phase.kind === "gameOver" ? (st.phase.winner === us ? "us" : "them") : null,
    moves: 0,
    seat: opts.seat,
    dirty: true,
  };
}

// Note a lobby game this device is sitting in (its list line only).
export async function noteOnlineGame(line: GameSummary): Promise<void> {
  try {
    const store = await openHistoryStore();
    const saved = await store.saveOnline(line);
    if (saved) await historySync().pushOnline(saved);
  } catch (e) {
    warn(e);
  }
}
