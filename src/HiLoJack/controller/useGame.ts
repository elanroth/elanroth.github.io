import { useEffect, useRef, useState } from "react";
import type { Action, GameState, Seat } from "../engine/types";
import { initialState, reducer } from "../engine/reducer";
import { GameLogger } from "../log/logger";
import type { Namer } from "../log/describe";
import { SEATS, teamOf } from "../engine/types";
import {
  GameMeta, PlayerEntry, pushAction, subscribeActions, subscribeMeta, subscribePlayers,
} from "./rtdb";

export type UseGameResult = {
  state: GameState;
  meta: GameMeta | null;
  players: Record<Seat, PlayerEntry | null>;
  dispatch: (a: Action) => Promise<void>;
  localSeat: Seat | null;
  logger: GameLogger; // event log fed from the replayed action stream
};

// Drives a live GameState from the Firebase action log.
// All mutation goes through `dispatch` which writes the action to /actions/;
// the same subscription then echoes it back and applies it locally.
export function useGame(gameId: string | null, localUid: string): UseGameResult {
  const [meta, setMeta] = useState<GameMeta | null>(null);
  const [players, setPlayers] = useState<Record<Seat, PlayerEntry | null>>({
    N: null, E: null, S: null, W: null,
  });
  const [state, setState] = useState<GameState>(() => initialState(gameId ?? "_pending", 0));
  const loggerRef = useRef<GameLogger | null>(null);
  if (!loggerRef.current) loggerRef.current = new GameLogger();
  const logger = loggerRef.current;

  // meta
  useEffect(() => {
    if (!gameId) return;
    return subscribeMeta(gameId, setMeta);
  }, [gameId]);

  // players (UI helper; the engine learns about seats via JOIN_SEAT actions)
  useEffect(() => {
    if (!gameId) return;
    return subscribePlayers(gameId, setPlayers);
  }, [gameId]);

  // actions: when meta is known, init state and subscribe to the action log.
  useEffect(() => {
    if (!gameId || !meta) return;
    let live: GameState = initialState(gameId, meta.randomSeed);
    live = reducer(live, { type: "SET_OPTIONS", targetScore: meta.targetScore });
    setState(live);
    logger.clear();
    logger.info(`online game ${gameId} — seed ${meta.randomSeed}, target ${meta.targetScore}`);
    // Online players have real nicknames; the log uses them, never seat letters.
    const nick = (s: Seat) => live.players[s]?.nickname ?? "open seat";
    const namer: Namer = {
      who: nick,
      name: nick,
      isYou: () => false,
      team: (t) => SEATS.filter((s) => teamOf(s) === t).map(nick).join(" & "),
      teamSubject: (t) => SEATS.filter((s) => teamOf(s) === t).map(nick).join(" & "),
      teamFull: (t) => SEATS.filter((s) => teamOf(s) === t).map(nick).join(" & "),
    };
    return subscribeActions(gameId, (action) => {
      const prev = live;
      live = reducer(live, action);
      logger.record(prev, action, live, { namer });
      setState(live);
    });
  }, [gameId, meta?.randomSeed, meta?.targetScore, logger]);

  const dispatch = async (a: Action) => {
    if (!gameId) return;
    await pushAction(gameId, a);
  };

  const localSeat: Seat | null =
    (["N", "E", "S", "W"] as Seat[]).find((s) => players[s]?.uid === localUid) ?? null;

  return { state, meta, players, dispatch, localSeat, logger };
}
