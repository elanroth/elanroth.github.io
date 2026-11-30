import React, { useEffect, useMemo, useRef, useState } from "react";
import { createLobby, getSeatInfo, joinLobby, listLobbies, setGameStatus, subscribeLobbies, type LobbyMeta } from "./firebase/rtdb";
import { clearSeat, loadSeat, saveSeat, type SavedSeat } from "./presence";

export type LobbyChoice = { gameId: string; playerId: string; nickname: string; skipWaiting?: boolean };

type Props = {
  onEnter: (choice: LobbyChoice) => void;
  onShowInstructions: () => void;
};

function describeLobbyError(fallback: string, err: unknown): string {
  const code = typeof err === "object" && err !== null && "code" in err && typeof (err as { code?: unknown }).code === "string"
    ? (err as { code: string }).code
    : "";
  const message = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  const details = [code, message].filter(Boolean).join(" ");
  return details ? `${fallback}: ${details}` : fallback;
}

function getOrCreatePlayerId(): string {
  const url = new URL(window.location.href);
  const fromQuery = url.searchParams.get("user");
  if (fromQuery) {
    sessionStorage.setItem("banagrams_userId_session", fromQuery);
    // Strip the user param so shared links don't reuse the same player id.
    url.searchParams.delete("user");
    window.history.replaceState({}, "", url.toString());
    return fromQuery;
  }

  const session = sessionStorage.getItem("banagrams_userId_session");
  if (session) return session;

  // Base persisted id for convenience (per device), but make it unique per tab/session
  const baseKey = "banagrams_userId_base";
  let base = localStorage.getItem(baseKey);
  if (!base) {
    base = `guest-${Math.random().toString(36).slice(2, 7)}`;
    localStorage.setItem(baseKey, base);
  }

  const id = `${base}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 4)}`;
  sessionStorage.setItem("banagrams_userId_session", id);
  return id;
}

export function LobbyGate({ onEnter, onShowInstructions }: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [nickname, setNickname] = useState(() => localStorage.getItem("banagrams_nick") || "");
  const [lobbies, setLobbies] = useState<LobbyMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lobbyName, setLobbyName] = useState("");
  // Options now live in the waiting room; keep lobby creation lightweight here.

  const playerId = useMemo(() => getOrCreatePlayerId(), []);
  const [rejoin, setRejoin] = useState<(SavedSeat & { lobbyName?: string; phase: string }) | null>(null);

  // After a refresh the in-memory choice is gone; look for a seat saved in this tab and offer it back.
  // An active game is rejoined automatically (the waiting room forwards straight into the game).
  useEffect(() => {
    const seat = loadSeat();
    if (!seat || seat.playerId !== playerId) return;
    let cancelled = false;
    getSeatInfo(seat.gameId, seat.playerId)
      .then((info) => {
        if (cancelled) return;
        if (!info.exists || !info.isPlayer || info.phase === "banana-split") {
          clearSeat();
          return;
        }
        if (info.phase === "active") {
          onEnter({ gameId: seat.gameId, playerId: seat.playerId, nickname: seat.nickname });
          return;
        }
        setRejoin({ ...seat, lobbyName: info.lobbyName, phase: info.phase });
      })
      .catch((err) => console.warn("[banagrams] seat lookup failed", err));
    return () => { cancelled = true; };
  }, [playerId, onEnter]);

  useEffect(() => {
    setLoading(true);
    listLobbies().then(setLobbies).finally(() => setLoading(false));
    const unsub = subscribeLobbies(setLobbies);
    return unsub;
  }, []);

  useEffect(() => {
    const logLayout = (label: string) => {
      const root = document.getElementById("root");
      const doc = document.documentElement;
      const body = document.body;
      const container = containerRef.current;

      console.log("[banagrams-layout]", label, {
        userAgent: navigator.userAgent,
        dpr: window.devicePixelRatio,
        inner: { width: window.innerWidth, height: window.innerHeight },
        screen: { width: window.screen.width, height: window.screen.height },
        doc: { clientWidth: doc.clientWidth, clientHeight: doc.clientHeight, scrollWidth: doc.scrollWidth, scrollHeight: doc.scrollHeight },
        body: { clientWidth: body.clientWidth, clientHeight: body.clientHeight, scrollWidth: body.scrollWidth, scrollHeight: body.scrollHeight },
        root: root ? root.getBoundingClientRect() : null,
        container: container ? container.getBoundingClientRect() : null,
      });
    };

    const onResize = () => logLayout("resize");
    logLayout("mount");
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  async function enter(lobby: LobbyMeta) {
    const nick = nickname.trim();
    if (!nick) {
      setError("Enter a nickname");
      return;
    }
    if (lobby.status !== "waiting") {
      setError("Game already in progress");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await joinLobby(lobby.gameId, playerId, nick);
      localStorage.setItem("banagrams_nick", nick);
      saveSeat({ gameId: lobby.gameId, playerId, nickname: nick });
      onEnter({ gameId: lobby.gameId, playerId, nickname: nick });
    } catch (err) {
      console.error("[banagrams] joinLobby failed", err);
      setError(describeLobbyError("Could not join lobby", err));
    } finally {
      setBusy(false);
    }
  }

  async function createAndEnter() {
    const nick = nickname.trim();
    if (!nick) {
      setError("Enter a nickname");
      return;
    }
    const trimmedLobbyName = lobbyName.trim();
    setError(null);
    setBusy(true);
    try {
      const { gameId } = await createLobby({
        lobbyName: trimmedLobbyName,
        hostId: playerId,
      });
      await joinLobby(gameId, playerId, nick);
      localStorage.setItem("banagrams_nick", nick);
      saveSeat({ gameId, playerId, nickname: nick });
      onEnter({ gameId, playerId, nickname: nick });
    } catch (err) {
      console.error("[banagrams] createLobby failed", err);
      setError(describeLobbyError("Could not create lobby", err));
    } finally {
      setBusy(false);
    }
  }

  async function createTestGame() {
    const nick = nickname.trim();
    if (!nick) {
      setError("Enter a nickname");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const { gameId } = await createLobby({
        lobbyName: "Test game",
        bagSize: 8,
        startingHand: 3,
        minLength: 2,
        hostId: playerId,
        customBag: ["A", "A", "A", "A", "A"],
      });
      await joinLobby(gameId, playerId, nick);
      // Start immediately so we skip the waiting room
      await setGameStatus(gameId, { phase: "active", updatedAt: Date.now() });
      localStorage.setItem("banagrams_nick", nick);
      saveSeat({ gameId, playerId, nickname: nick });
      onEnter({ gameId, playerId, nickname: nick, skipWaiting: true });
    } catch (err) {
      console.error("[banagrams] createTestLobby failed", err);
      setError(describeLobbyError("Could not create test lobby", err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div ref={containerRef} className="min-h-screen flex items-center justify-center" style={{ background: "linear-gradient(180deg,#fff8e1 0%, #fff3bf 60%, #fffbe6 100%)", fontFamily: "'Fredoka', system-ui, sans-serif" }}>
      <div style={{ width: "min(820px, 96vw)", background: "rgba(255,255,255,0.92)", padding: 24, borderRadius: 16, boxShadow: "0 12px 32px rgba(0,0,0,0.08)" }}>
        <div style={{ display: "flex", gap: 12, alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
          <div>
            <div style={{ fontWeight: 800, fontSize: 22 }}>Banagrams</div>
            <div style={{ color: "#6b7280", fontSize: 14 }}>Pick a nickname, create a lobby, tweak settings in the waiting room.</div>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              onClick={onShowInstructions}
              style={{
                padding: "10px 12px",
                background: "#e5e7eb",
                borderRadius: 12,
                border: "none",
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              Instructions
            </button>
            <button
              type="button"
              onClick={createTestGame}
              disabled={busy}
              style={{
                padding: "10px 12px",
                background: "#d1fae5",
                color: "#065f46",
                borderRadius: 12,
                border: "1px solid #a7f3d0",
                fontWeight: 800,
                cursor: busy ? "not-allowed" : "pointer",
              }}
            >
              Test game
            </button>
            <button
              type="button"
              onClick={createAndEnter}
              disabled={busy}
              style={{
                padding: "10px 14px",
                background: "#ffd54f",
                borderRadius: 12,
                border: "none",
                boxShadow: "0 6px 18px rgba(0,0,0,0.08)",
                fontWeight: 800,
                cursor: busy ? "not-allowed" : "pointer",
              }}
            >
              Start new lobby
            </button>
          </div>
        </div>

        <div style={{ display: "grid", gap: 12, marginBottom: 16 }}>
          <div>
            <label htmlFor="nickname-input" style={{ display: "block", fontWeight: 600, marginBottom: 6 }}>
              Nickname
            </label>
            <input
              id="nickname-input"
              name="nickname"
              autoComplete="nickname"
              value={nickname}
              onChange={(e) => setNickname(e.target.value)}
              placeholder="Your name"
              style={{
                width: "100%",
                padding: "10px 12px",
                borderRadius: 10,
                border: "1px solid #e5e7eb",
                boxShadow: "inset 0 1px 2px rgba(0,0,0,0.04)",
                fontSize: 16,
              }}
            />
          </div>

          <div>
            <label htmlFor="lobby-name" style={{ display: "block", fontWeight: 600, marginBottom: 6 }}>
              Lobby name (optional)
            </label>
            <input
              id="lobby-name"
              value={lobbyName}
              onChange={(e) => setLobbyName(e.target.value)}
              placeholder="Auto-named if left blank"
              style={{
                width: "100%",
                padding: "10px 12px",
                borderRadius: 10,
                border: "1px solid #e5e7eb",
                boxShadow: "inset 0 1px 2px rgba(0,0,0,0.04)",
                fontSize: 15,
              }}
            />
          </div>
        </div>

        {rejoin && (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 12, padding: "10px 14px", borderRadius: 12, background: "#dbeafe", color: "#1e3a8a", fontWeight: 700 }}>
            <span>You were in {rejoin.lobbyName || rejoin.gameId} as {rejoin.nickname}.</span>
            <span style={{ display: "flex", gap: 8 }}>
              <button
                type="button"
                onClick={() => onEnter({ gameId: rejoin.gameId, playerId: rejoin.playerId, nickname: rejoin.nickname })}
                style={{ padding: "8px 12px", background: "#2563eb", color: "white", border: "none", borderRadius: 10, fontWeight: 800, cursor: "pointer" }}
              >
                Rejoin
              </button>
              <button
                type="button"
                onClick={() => { clearSeat(); setRejoin(null); }}
                style={{ padding: "8px 12px", background: "white", color: "#374151", border: "1px solid #e5e7eb", borderRadius: 10, fontWeight: 700, cursor: "pointer" }}
              >
                Dismiss
              </button>
            </span>
          </div>
        )}

        {error && <div style={{ color: "#b3261e", marginBottom: 12, fontWeight: 700 }}>{error}</div>}

        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {loading && <div style={{ color: "#6b7280" }}>Loading lobbies…</div>}
          {!loading && lobbies.length === 0 && <div style={{ color: "#6b7280" }}>No lobbies yet. Start one!</div>}
          {lobbies.map((lobby) => (
            <div key={lobby.gameId} style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "12px 14px",
              borderRadius: 12,
              background: "linear-gradient(180deg,#fffef9,#fff7d6)",
              boxShadow: "0 4px 12px rgba(0,0,0,0.06)",
            }}>
              <div>
                <div style={{ fontWeight: 800 }}>{lobby.lobbyName}</div>
                <div style={{ color: "#6b7280", fontSize: 14 }}>
                  {lobby.playerCount} player{lobby.playerCount === 1 ? "" : "s"} ·
                  {lobby.status === "waiting" ? " Waiting" : lobby.status === "active" ? " Active" : " Finished"}
                </div>
              </div>
              <button
                onClick={() => enter(lobby)}
                disabled={busy || lobby.status !== "waiting"}
                style={{
                  padding: "8px 12px",
                  background: lobby.status === "waiting" ? "#2563eb" : "#cbd5e1",
                  color: lobby.status === "waiting" ? "white" : "#475569",
                  border: "none",
                  borderRadius: 10,
                  fontWeight: 700,
                  cursor: busy || lobby.status !== "waiting" ? "not-allowed" : "pointer",
                }}
              >
                {lobby.status === "waiting" ? "Join" : lobby.status === "banana-split" ? "Finished" : "In Progress"}
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
