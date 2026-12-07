// Client-side checks run before an action is written to the shared log, and
// the "who drives the bots" election. Pure: no Firebase, no React.
//
// There is no game server, so these checks are what keeps a client from
// acting for someone else. The reducer already refuses out-of-turn moves; the
// guard adds seat ownership (you may only act for your own seat, or for bot
// seats if you are the elected driver) and refuses no-op actions locally, so
// the shared log stays clean and the refusal is logged with a reason.

import type { Action, GameState, Seat } from "../engine/types";
import { SEATS, nextSeatCW } from "../engine/types";
import { reducer } from "../engine/reducer";
import { rejectionReason, type Namer } from "../log/describe";

export function isBotUid(uid: string | null | undefined): boolean {
  return !!uid && uid.startsWith("bot-");
}

export function seatOf(state: GameState, uid: string): Seat | null {
  return SEATS.find((s) => state.players[s]?.uid === uid) ?? null;
}

export type GuardContext = {
  uid: string;
  isDriver: boolean; // the elected driver may act for bot seats
  namer?: Namer;
};

// Returns null when the action may be sent, otherwise a short reason.
export function guardAction(state: GameState, action: Action, ctx: GuardContext): string | null {
  const mySeat = seatOf(state, ctx.uid);
  switch (action.type) {
    case "BID":
    case "PLAY_CARD": {
      const occ = state.players[action.seat];
      const mine = occ?.uid === ctx.uid;
      const botForDriver = ctx.isDriver && isBotUid(occ?.uid);
      if (!mine && !botForDriver) {
        return mySeat
          ? `you sit at ${mySeat}; ${action.seat} is ${occ?.nickname ?? "empty"}'s seat`
          : "you are not seated in this game";
      }
      break;
    }
    case "JOIN_SEAT": {
      if (action.uid !== ctx.uid && !isBotUid(action.uid)) return "can only seat yourself or a bot";
      if (action.uid === ctx.uid && mySeat) return `you already sit at ${mySeat}`;
      break;
    }
    case "LEAVE_SEAT": {
      if (action.uid !== ctx.uid && !isBotUid(action.uid)) return "can only free your own seat or a bot's";
      break;
    }
    case "REPLACE_SEAT": {
      const takingForMe = action.uid === ctx.uid;
      const handingToBot = isBotUid(action.uid);
      if (!takingForMe && !handingToBot) return "can only take a seat yourself or hand it to a bot";
      if (takingForMe && mySeat && mySeat !== action.seat) return `you already sit at ${mySeat}`;
      if (takingForMe && !isBotUid(action.fromUid)) return "can only take over a bot's seat";
      break;
    }
    case "RESOLVE_TRICK":
    case "SCORE_HAND":
    case "START_HAND":
    case "SET_OPTIONS":
      // Table-wide actions: anyone at the table may advance the game.
      break;
  }
  if (reducer(state, action) === state) return rejectionReason(state, action, ctx.namer);
  return null;
}

// Whose action is the game waiting on (null for table-wide steps)?
export function turnSeat(state: GameState): Seat | null {
  const p = state.phase;
  if (p.kind === "bidding") return p.turn;
  if (p.kind === "playing") {
    const t = p.trick;
    if (t.cards.length === 4) return null;
    if (t.cards.length === 0) return t.leader;
    return nextSeatCW(t.cards[t.cards.length - 1].seat);
  }
  return null;
}

// Every client computes the same driver from the same inputs: the first
// seated human (N, E, S, W order) who is online; failing that the host if
// online; failing that the smallest online uid. The driver plays the bots,
// resolves full tricks and hands disconnected players' seats to bots. When
// the driver drops, the next client takes over, so no single tab (not even
// the room's creator) is needed to keep the game moving.
export function electDriver(
  state: GameState,
  online: ReadonlySet<string>,
  hostUid: string | null,
): string | null {
  for (const s of SEATS) {
    const uid = state.players[s]?.uid;
    if (uid && !isBotUid(uid) && online.has(uid)) return uid;
  }
  if (hostUid && online.has(hostUid)) return hostUid;
  const rest = [...online].filter((u) => !isBotUid(u)).sort();
  return rest[0] ?? null;
}

// A seated human whose turn it is and who has been offline for at least
// `graceMs`: their seat should go to a bot so the table is not stuck.
export function seatToHandToBot(
  state: GameState,
  online: ReadonlySet<string>,
  offlineSince: ReadonlyMap<string, number>,
  now: number,
  graceMs: number,
): Seat | null {
  if (state.phase.kind === "lobby" || state.phase.kind === "gameOver") return null;
  const seat = turnSeat(state);
  if (!seat) return null;
  const uid = state.players[seat]?.uid;
  if (!uid || isBotUid(uid) || online.has(uid)) return null;
  const since = offlineSince.get(uid);
  if (since === undefined) return null;
  return now - since >= graceMs ? seat : null;
}
