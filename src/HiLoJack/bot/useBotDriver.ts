import { useEffect, useRef } from "react";
import type { Seat } from "../engine/types";
import type { UseGameResult } from "../controller/useGame";
import { nextBotAction, botUid } from "./heuristics";
import { seatToHandToBot } from "../controller/guard";

// Delay between bot moves: slow enough to follow on the table.
const DEFAULT_BOT_DELAY_MS = 700;
// A full trick stays on the table this long before the driver resolves it
// (anyone can press "Next trick" sooner).
export const TRICK_RESOLVE_DELAY_MS = 2000;
// A seated player who is offline on their own turn for this long has their
// seat handed to a bot, so the table never waits forever. They take it back
// automatically when they reopen the room.
export const OFFLINE_GRACE_MS = 30000;

// The driver keeps an online table moving. Exactly one client is the driver
// (see electDriver in controller/guard.ts; if it drops, another takes over):
//   - plays every bot seat,
//   - resolves full tricks after TRICK_RESOLVE_DELAY_MS,
//   - hands a disconnected player's seat to a bot after OFFLINE_GRACE_MS on their turn.
// At most one timer is pending; it is rescheduled whenever the state version changes.
export function useBotDriver(
  game: UseGameResult,
  botSeats: ReadonlySet<Seat>,
  delayMs: number = DEFAULT_BOT_DELAY_MS,
) {
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gameRef = useRef(game);
  gameRef.current = game;
  const { isDriver, version, state } = game;

  // Bot moves and trick resolution.
  useEffect(() => {
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    timeoutRef.current = null;
    if (!isDriver) return;
    const phase = state.phase;

    if (phase.kind === "playing" && phase.trick.cards.length === 4) {
      timeoutRef.current = setTimeout(() => {
        const g = gameRef.current;
        const p = g.getState().phase;
        if (p.kind === "playing" && p.trick.cards.length === 4) {
          void g.dispatch({ type: "RESOLVE_TRICK" }, { source: "driver", reason: "trick complete" });
        }
      }, TRICK_RESOLVE_DELAY_MS);
      return () => {
        if (timeoutRef.current) clearTimeout(timeoutRef.current);
      };
    }

    if (botSeats.size === 0) return;
    // Only "is it a bot's turn?" here: Easy answers that as Hard would (null
    // exactly when Hard's is), without running Hard's search a second time.
    const next = nextBotAction(state, botSeats, "easy");
    if (!next || next.action.type === "RESOLVE_TRICK") return;
    timeoutRef.current = setTimeout(() => {
      const g = gameRef.current;
      // Re-check against the latest state: it may have moved on meanwhile.
      const again = nextBotAction(g.getState(), botSeats);
      if (!again || again.action.type === "RESOLVE_TRICK") return;
      // The bot's reason stays out of the debug log: every player can read
      // that log, and the reason gives away what the bot holds.
      void g.dispatch(again.action, { source: "bot" });
    }, delayMs);

    return () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    };
    // version changes on every applied action; state is read through it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDriver, version, botSeats, delayMs]);

  // Disconnected players: poll, since "offline for 30s" changes with time alone.
  useEffect(() => {
    if (!isDriver) return;
    const id = setInterval(() => {
      const g = gameRef.current;
      const st = g.getState();
      const seat = seatToHandToBot(st, g.online, g.offlineSince, Date.now(), OFFLINE_GRACE_MS);
      if (!seat || !g.state.gameId) return;
      const occ = st.players[seat];
      if (!occ) return;
      g.debug?.log("driver", `${occ.nickname} (${seat}) offline on their turn for ${OFFLINE_GRACE_MS / 1000}s+; a bot takes the seat`);
      void g.dispatch(
        {
          type: "REPLACE_SEAT",
          seat,
          fromUid: occ.uid,
          uid: botUid(st.gameId, seat),
          nickname: botStandIn(occ.nickname),
        },
        { source: "driver", reason: "player offline on their turn" },
      );
    }, 2000);
    return () => clearInterval(id);
  }, [isDriver]);
}

// "Sam" → "Sam (bot)". A bot covering a seat keeps the player's name so the
// table still reads the same; the suffix makes clear who is playing.
export function botStandIn(nickname: string): string {
  const base = nickname.replace(/ \(bot\)$/, "");
  return `${base} (bot)`;
}

// Helper: the bot seats in this game, from the engine's state.players.
export function deriveBotSeats(
  players: Record<Seat, { uid: string } | null>,
  gameId: string,
): Set<Seat> {
  const out = new Set<Seat>();
  for (const seat of ["N", "E", "S", "W"] as Seat[]) {
    const p = players[seat];
    if (p && p.uid.startsWith("bot-") && p.uid.endsWith(`-${gameId}`)) out.add(seat);
  }
  return out;
}
