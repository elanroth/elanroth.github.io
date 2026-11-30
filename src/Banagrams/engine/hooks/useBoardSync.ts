import { useEffect, useRef, useState } from "react";
import type { GameState, TilesById } from "../types";
import { consumeGrants, ensurePlayer, saveMyTiles, subscribeGame, updateLastSeen } from "../firebase/rtdb";

function debounce<T extends (...args: any[]) => void>(fn: T, ms: number): T {
  let t: number | undefined;
  return ((...args: any[]) => { if (t) clearTimeout(t); t = window.setTimeout(() => fn(...args), ms); }) as T;
}

/**
 * Push my tiles -> RTDB; pull all boards -> reducer action.
 * Returns `hydrated`: false until the first snapshot has been read. On that snapshot, if RTDB already holds a
 * board for this player (a refresh / rejoin), it is restored instead of being overwritten by the empty local state.
 */
export function useBoardSync(
  gameId: string,
  userId: string,
  nickname: string,
  state: GameState,
  dispatch: (a: any) => void
) {
  const bootLogged = useRef(false);
  const [hydrated, setHydrated] = useState(false);
  const hydratedRef = useRef(false);
  const appliedGrantIds = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!gameId || !userId) throw new Error("useBoardSync requires gameId and userId");
    if (!bootLogged.current) {
      console.debug(`[boardSync] init game=${gameId} user=${userId}`);
      bootLogged.current = true;
    }
  }, [gameId, userId]);

  // Keep my player record present/updated in RTDB
  useEffect(() => {
    ensurePlayer(gameId, userId, nickname).catch(() => {});
    const tick = () => updateLastSeen(gameId, userId).catch(() => {});
    const id = window.setInterval(tick, 15000);
    return () => window.clearInterval(id);
  }, [gameId, userId, nickname]);

  // push local tiles (debounced)
  const lastTiles = useRef<TilesById>(state.tiles);
  const lastRack = useRef<GameState["rack"]>(state.rack);
  const initializedPush = useRef(false);
  const push = useRef(debounce(async (tiles: TilesById, rack: GameState["rack"]) => { try { await saveMyTiles(gameId, userId, tiles, rack); } catch {} }, 200));
  useEffect(() => {
    // Never push before the first snapshot: it might hold a saved board we are about to restore.
    if (!hydrated) return;
    // Always push once so the board path exists even before any moves
    if (!initializedPush.current) {
      initializedPush.current = true;
      lastTiles.current = state.tiles;
      lastRack.current = state.rack;
      push.current(state.tiles, state.rack);
      return;
    }

    if (lastTiles.current !== state.tiles || lastRack.current !== state.rack) {
      lastTiles.current = state.tiles;
      lastRack.current = state.rack;
      push.current(state.tiles, state.rack);
    }
  }, [state.tiles, state.rack, gameId, userId, hydrated]);

  // pull remote boards
  useEffect(() => {
    const unsub = subscribeGame(gameId, (snapshot) => {
      if (!hydratedRef.current) {
        hydratedRef.current = true;
        const mine = snapshot.boards?.[userId];
        if (mine && Object.keys(mine.tiles || {}).length > 0) {
          console.debug(`[boardSync] restoring saved board for ${userId}`);
          dispatch({ type: "SELF_RESTORE", tiles: mine.tiles, rack: mine.rack || [] });
        }
        setHydrated(true);
      }
      dispatch({ type: "REMOTE_BOARDS_MERGE", boards: snapshot.boards });
      dispatch({ type: "BAG_SET", bag: snapshot.bag || [] });
      dispatch({ type: "PLAYERS_MERGE", players: snapshot.players || {} });
      dispatch({ type: "STATUS_SET", status: snapshot.status || { phase: "active" } });
      dispatch({ type: "NEXT_LOBBY_SET", nextLobbyId: snapshot.nextLobbyId });
      if (snapshot.options) {
        dispatch({ type: "OPTIONS_SET", options: snapshot.options });
      }
      if (snapshot.requests) {
        dispatch({ type: "REQUESTS_SET", requests: snapshot.requests });
      }

      const grantsForMe = snapshot.grants?.[userId];
      if (grantsForMe && Object.keys(grantsForMe).length > 0) {
        // Apply each grant id at most once, even if the consume write fails or the snapshot repeats.
        const fresh = Object.entries(grantsForMe).filter(([gid]) => !appliedGrantIds.current.has(gid));
        if (fresh.length > 0) {
          for (const [gid] of fresh) appliedGrantIds.current.add(gid);
          dispatch({ type: "ADD_LETTERS", letters: fresh.map(([, letter]) => letter) });
        }
        consumeGrants(gameId, userId, Object.keys(grantsForMe)).catch(() => {});
      }
    });
    return unsub;
  }, [gameId, dispatch]);

  return { hydrated };
}
