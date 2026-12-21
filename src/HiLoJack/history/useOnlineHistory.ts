import { useEffect } from "react";
import type { GameState, Seat } from "../engine/types";
import { noteOnlineGame, onlineLine } from "./index";

// Notes the lobby game this device is sitting in for Past games: the room, the
// date and the score (the game itself is already in the database, under
// /hilojack/<room>/actions). Written a moment after the score changes.
export function useOnlineHistory(
  room: string | null,
  seat: Seat | null,
  nickname: string,
  state: GameState,
  hasBots: boolean,
) {
  const phase = state.phase.kind;
  useEffect(() => {
    if (!room || !seat || phase === "lobby") return;
    const t = setTimeout(() => {
      void noteOnlineGame(onlineLine({ room, nickname, seat, state, hasBots }));
    }, 1500);
    return () => clearTimeout(t);
    // Only what the list line shows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room, seat, nickname, phase, state.handsPlayed, state.score.NS, state.score.EW, state.targetScore, hasBots, state.botLevel]);
}
