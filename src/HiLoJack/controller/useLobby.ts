import { useCallback, useEffect, useRef, useState } from "react";
import type { BotLevel } from "../engine/types";
import { MAIN_LOBBY, openTable, subscribeLobby, type LobbyPointer, type SeatCarry } from "./rtdb";

// Which lobby this page is in. Always the main one, unless the URL names
// another (?hjlobby=NAME): the multi-client test does, so it gets a table of
// its own and never disturbs the one people are playing at.
export function lobbyFromUrl(): string {
  if (typeof window === "undefined") return MAIN_LOBBY;
  const raw = new URLSearchParams(window.location.search).get("hjlobby") ?? "";
  const clean = raw.trim().toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 24);
  return clean || MAIN_LOBBY;
}

export type NewTableOpts = {
  targetScore: 7 | 11 | 21;
  botLevel?: BotLevel;
  seats?: (gameId: string) => SeatCarry[];
};

export type UseLobbyResult = {
  gameId: string | null; // the table the lobby points at (null until known)
  error: string | null;
  newTable: (opts: NewTableOpts) => Promise<string>;
};

// Follows the lobby's pointer to its current table, and opens the very first
// table if the lobby has never had one.
export function useLobby(lobby: string, uid: string): UseLobbyResult {
  const [pointer, setPointer] = useState<LobbyPointer | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const opening = useRef(false);

  useEffect(() => {
    setPointer(null);
    setLoaded(false);
    return subscribeLobby(
      lobby,
      (p) => {
        setPointer(p);
        setLoaded(true);
        setError(null);
      },
      (e) => setError(e.message),
    );
  }, [lobby]);

  useEffect(() => {
    if (!loaded || pointer || opening.current) return;
    opening.current = true;
    openTable({ lobby, hostUid: uid, targetScore: 21, replacing: null })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => {
        opening.current = false;
      });
  }, [loaded, pointer, lobby, uid]);

  const current = pointer?.gameId ?? null;
  const newTable = useCallback(
    (opts: NewTableOpts) => openTable({ lobby, hostUid: uid, replacing: current, ...opts }),
    [lobby, uid, current],
  );

  return { gameId: current, error, newTable };
}
