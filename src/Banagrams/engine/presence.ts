import type { PlayerId, PlayerInfo } from "./types";

/**
 * A player counts as present if their lastSeen heartbeat (written every 15s by useBoardSync) is this recent.
 * 90s rather than 60s so a backgrounded tab, whose timers browsers throttle to about once a minute,
 * is not dropped between heartbeats.
 */
export const PRESENCE_TIMEOUT_MS = 90_000;

export function isPlayerPresent(info: PlayerInfo | undefined, now: number, timeoutMs = PRESENCE_TIMEOUT_MS): boolean {
  if (!info || typeof info.lastSeen !== "number") return false;
  return now - info.lastSeen <= timeoutMs;
}

/** Self plus every other player seen recently, sorted for a stable order. */
export function activePlayerIds(
  players: Record<PlayerId, PlayerInfo> | undefined,
  selfId: PlayerId,
  now: number,
  timeoutMs = PRESENCE_TIMEOUT_MS
): PlayerId[] {
  const ids = new Set<PlayerId>([selfId]);
  for (const [pid, info] of Object.entries(players || {})) {
    if (pid !== selfId && isPlayerPresent(info, now, timeoutMs)) ids.add(pid);
  }
  return Array.from(ids).sort();
}

// ---------- Seat persistence (so a refresh can rejoin the same game) ----------
export type SavedSeat = { gameId: string; playerId: string; nickname: string };
const SEAT_KEY = "banagrams_seat";

function storage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

export function saveSeat(seat: SavedSeat): void {
  try { storage()?.setItem(SEAT_KEY, JSON.stringify(seat)); } catch { /* ignore */ }
}

export function loadSeat(): SavedSeat | null {
  try {
    const raw = storage()?.getItem(SEAT_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw);
    if (v && typeof v.gameId === "string" && typeof v.playerId === "string" && typeof v.nickname === "string") return v;
  } catch { /* ignore */ }
  return null;
}

export function clearSeat(): void {
  try { storage()?.removeItem(SEAT_KEY); } catch { /* ignore */ }
}
