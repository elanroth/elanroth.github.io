import { useEffect, useState, type CSSProperties } from "react";
import type { Seat } from "./engine/types";
import { DEFAULT_BOT_LEVEL, SEATS } from "./engine/types";
import { BotLevelPicker } from "./view/BotLevelPicker";
import { createGame, getMeta } from "./controller/rtdb";
import { storeNickname } from "./controller/identity";
import type { UseGameResult } from "./controller/useGame";
import { isBotUid } from "./controller/guard";
import { botNickname, botUid } from "./bot/heuristics";
import { botStandIn, OFFLINE_GRACE_MS } from "./bot/useBotDriver";
import { FORGE_CSS, useForgeFonts } from "./view/SkinB_Forge";
import { useForgeTheme } from "./view/forgeTheme";
import { copyText } from "./log/LogPanel";

type Props = {
  uid: string;
  nick: string;
  setNick: (n: string) => void;
  gameId: string | null;
  setGameId: (g: string | null) => void;
  game: UseGameResult; // shared, owned by HiLoJackApp
  onLeave: () => void;
};

const SEAT_LABEL: Record<Seat, string> = { N: "North", E: "East", S: "South", W: "West" };

export function inviteLink(gameId: string): string {
  const u = new URL(window.location.href);
  u.search = "";
  u.searchParams.set("tab", "hilojack");
  u.searchParams.set("full", "1");
  u.searchParams.set("lobby", "1");
  u.searchParams.set("room", gameId);
  return u.toString();
}

const input: CSSProperties = {
  width: "100%",
  padding: "10px 12px",
  borderRadius: 10,
  border: "2px solid var(--ink)",
  background: "var(--surface)",
  color: "var(--text)",
  fontFamily: "var(--sans)",
  fontSize: 16, // ≥16px stops iOS zooming into the field
};

// Online lobby in the Forge (purple, medium tone by default) look.
// Stage 1: nickname + create / join.  Stage 2: seats, invite link, start.
// Also shown mid-game to anyone in the room without a seat, so they can take
// over a bot's seat (e.g. a player coming back after their phone slept).
export function Lobby({ uid, nick, setNick, gameId, setGameId, game, onLeave }: Props) {
  const [theme] = useForgeTheme();
  useForgeFonts();
  const [joinCode, setJoinCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [targetScore, setTargetScore] = useState<7 | 11 | 21>(21);

  const players = game.state.players; // engine state is the source of truth
  const filledSeats = SEATS.filter((s) => players[s]).length;
  const allFourSeated = filledSeats === 4;
  const inLobbyPhase = game.state.phase.kind === "lobby";
  const localSeat = game.localSeat;

  useEffect(() => {
    if (nick.trim()) storeNickname(nick.trim());
  }, [nick]);

  async function run(label: string, fn: () => Promise<string | null | void>) {
    setBusy(true);
    setErr(null);
    try {
      const problem = await fn();
      if (problem) setErr(problem);
    } catch (e) {
      setErr(`${label} failed: ${e instanceof Error ? e.message : "unknown"}`);
      game.debug?.log("error", `${label} failed`, { err: String(e) });
    } finally {
      setBusy(false);
    }
  }

  const handleCreate = () =>
    run("create", async () => {
      if (!nick.trim()) return "Pick a nickname first";
      const id = await createGame({ hostUid: uid, nickname: nick.trim(), targetScore });
      setGameId(id);
    });

  const handleJoin = () =>
    run("join", async () => {
      // Accept the invite link itself too (people paste what they were sent).
      const code = (joinCode.match(/[?&]room=([A-Z0-9]+)/i)?.[1] ?? joinCode).trim().toUpperCase();
      if (!nick.trim()) return "Pick a nickname first";
      if (!code) return "Enter the room code";
      const m = await getMeta(code);
      if (!m) return `No game with code ${code}`;
      setGameId(code);
    });

  const takeSeat = (seat: Seat) =>
    run("take seat", async () => {
      if (!nick.trim()) return "Pick a nickname first";
      const occ = players[seat];
      const r = occ
        ? await game.dispatch({ type: "REPLACE_SEAT", seat, fromUid: occ.uid, uid, nickname: nick.trim() })
        : await game.dispatch({ type: "JOIN_SEAT", seat, uid, nickname: nick.trim() });
      if (!r.ok) return r.reason ?? "could not take that seat";
    });

  const standUp = () =>
    run("stand up", async () => {
      if (!localSeat) return;
      const r = await game.dispatch({ type: "LEAVE_SEAT", seat: localSeat, uid });
      if (!r.ok) return r.reason;
    });

  const addBot = (seat: Seat) =>
    run("add bot", async () => {
      if (!gameId) return;
      const r = await game.dispatch({ type: "JOIN_SEAT", seat, uid: botUid(gameId, seat), nickname: botNickname(seat) });
      if (!r.ok) return r.reason;
    });

  const removeBot = (seat: Seat) =>
    run("remove bot", async () => {
      const occ = players[seat];
      if (!occ || !isBotUid(occ.uid)) return;
      const r = await game.dispatch({ type: "LEAVE_SEAT", seat, uid: occ.uid });
      if (!r.ok) return r.reason;
    });

  const botForOffline = (seat: Seat) =>
    run("replace with bot", async () => {
      const occ = players[seat];
      if (!occ || !gameId) return;
      const r = await game.dispatch({
        type: "REPLACE_SEAT",
        seat,
        fromUid: occ.uid,
        uid: botUid(gameId, seat),
        nickname: botStandIn(occ.nickname),
      });
      if (!r.ok) return r.reason;
    });

  const fillWithBots = () =>
    run("fill with bots", async () => {
      if (!gameId) return;
      for (const seat of SEATS) {
        if (!game.getState().players[seat]) {
          // eslint-disable-next-line no-await-in-loop
          await game.dispatch({ type: "JOIN_SEAT", seat, uid: botUid(gameId, seat), nickname: botNickname(seat) });
        }
      }
    });

  const start = () =>
    run("start", async () => {
      const r = await game.dispatch({ type: "START_HAND" });
      if (!r.ok) return r.reason;
    });

  const copyInvite = async () => {
    if (!gameId) return;
    const link = inviteLink(gameId);
    if (await copyText(link)) setNote("Invite link copied");
    else setNote(link);
    setTimeout(() => setNote(null), 4000);
  };

  const shell = (body: React.ReactNode) => (
    <div className="hlj-forge fixed inset-0 overflow-y-auto" data-theme={theme} data-testid="hlj-lobby">
      <style>{FORGE_CSS}</style>
      {/* Touch-sized buttons on phones (the table does the same via .hlj-compact). */}
      <style>{`@media (max-width: 639px) { .hlj-forge[data-testid="hlj-lobby"] .hlj-btn { padding: 11px 15px; font-size: 12px; } }`}</style>
      {/* pt-12 keeps the card clear of the Settings button in the top-left corner,
          pb-16 the last line clear of the Log button in the bottom-right one */}
      <div className="min-h-full flex items-center justify-center px-3 pb-16 pt-12 sm:p-12">
        <div className="w-full max-w-lg flex flex-col gap-4">{body}</div>
      </div>
    </div>
  );

  const connBadge = (
    <span
      className="hlj-count"
      title="Connection to the game server"
      data-testid="hlj-conn"
      style={{ color: game.conn === "online" ? "var(--label)" : "var(--accent-warm)" }}
    >
      {game.conn === "online" ? "● connected" : game.conn === "offline" ? "○ offline" : "… connecting"}
    </span>
  );

  // ---------- Stage 1: no room yet ----------
  if (!gameId) {
    return shell(
      <>
        <div className="hlj-panel">
          <div className="hlj-panel-head">
            <h3>Hi-Lo-Jack online</h3>
          </div>
          <div className="hlj-panel-body flex flex-col gap-4">
            <p style={{ fontFamily: "var(--serif)", fontSize: 15, margin: 0 }}>
              Four seats, two teams. Make a room and send the link, or join with a code. Empty seats can be bots.
            </p>
            <label className="block">
              <span className="hlj-label">Your name</span>
              <input
                value={nick}
                onChange={(e) => setNick(e.target.value)}
                style={{ ...input, marginTop: 6 }}
                maxLength={16}
                data-testid="hlj-nick"
                autoComplete="nickname"
              />
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="flex flex-col gap-2">
                <span className="hlj-label">New room</span>
                <label className="text-sm flex items-center gap-2">
                  Play to
                  <select
                    value={targetScore}
                    onChange={(e) => setTargetScore(Number(e.target.value) as 7 | 11 | 21)}
                    style={{ ...input, width: "auto", padding: "4px 8px" }}
                  >
                    <option value={7}>7</option>
                    <option value={11}>11</option>
                    <option value={21}>21</option>
                  </select>
                </label>
                <button className="hlj-btn hlj-btn--solid" onClick={handleCreate} disabled={busy} data-testid="hlj-create">
                  {busy ? "…" : "Create room"}
                </button>
              </div>
              <div className="flex flex-col gap-2">
                <span className="hlj-label">Join a room</span>
                <input
                  value={joinCode}
                  onChange={(e) => setJoinCode(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !busy) handleJoin();
                  }}
                  placeholder="CODE"
                  style={{ ...input, padding: "4px 10px", textTransform: "uppercase", fontFamily: "var(--mono)" }}
                  maxLength={300}
                  data-testid="hlj-join-code"
                  autoCapitalize="characters"
                />
                <button className="hlj-btn" onClick={handleJoin} disabled={busy} data-testid="hlj-join">
                  {busy ? "…" : "Join"}
                </button>
              </div>
            </div>
            {err && <div style={{ color: "var(--accent-warm)", fontSize: 14 }}>{err}</div>}
          </div>
        </div>
        <a href="?tab=hilojack&full=1" className="text-sm underline self-start" style={{ color: "var(--label)" }}>
          ← Practice vs bots
        </a>
      </>,
    );
  }

  // ---------- room code that does not exist ----------
  if (game.metaLoaded && !game.meta) {
    return shell(
      <div className="hlj-panel">
        <div className="hlj-panel-head">
          <h3>Room {gameId}</h3>
        </div>
        <div className="hlj-panel-body flex flex-col gap-3">
          <p style={{ margin: 0 }}>There is no game with code {gameId}. It may have been mistyped or deleted.</p>
          <button className="hlj-btn hlj-btn--solid self-start" onClick={() => setGameId(null)}>
            Back
          </button>
        </div>
      </div>,
    );
  }

  // ---------- Stage 2: in a room, not at the table ----------
  // A finished game has nothing to take over: say so instead.
  const finished = game.state.phase.kind === "gameOver";
  const inProgress = !inLobbyPhase && !finished;
  return shell(
    <>
      <div className="hlj-panel">
        <div className="hlj-panel-head">
          <h3>
            Room <span style={{ fontFamily: "var(--mono)", letterSpacing: ".1em" }} data-testid="hlj-room-code">{gameId}</span>
          </h3>
          {connBadge}
        </div>
        <div className="hlj-panel-body flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <button className="hlj-btn" onClick={copyInvite} data-testid="hlj-copy-invite">
              Copy invite link
            </button>
            <button className="hlj-btn" onClick={onLeave}>
              Leave room
            </button>
            <span className="text-sm" style={{ color: "var(--muted)" }}>
              Play to {game.meta?.targetScore ?? 21}
            </span>
          </div>
          <BotLevelPicker
            variant="lobby"
            value={game.state.botLevel ?? DEFAULT_BOT_LEVEL}
            disabled={busy}
            onChange={(level) => void game.dispatch({ type: "SET_OPTIONS", botLevel: level })}
          />
          {note && (
            <div className="text-xs break-all" style={{ color: "var(--label)" }}>
              {note}
            </div>
          )}
          {!localSeat && (
            <label className="block">
              <span className="hlj-label">Your name</span>
              <input value={nick} onChange={(e) => setNick(e.target.value)} style={{ ...input, marginTop: 6 }} maxLength={16} data-testid="hlj-nick" />
            </label>
          )}
          {inProgress && !localSeat && (
            <p className="text-sm" style={{ margin: 0 }}>
              This game has started. Take over a bot's seat to play.
            </p>
          )}
          {finished && (
            <p className="text-sm" style={{ margin: 0 }} data-testid="hlj-lobby-finished">
              This game is over. Leave the room to start a new one.
            </p>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        {SEATS.map((seat) => {
          const occ = players[seat];
          const mine = occ?.uid === uid;
          const bot = !!occ && isBotUid(occ.uid);
          const human = !!occ && !bot;
          const isOnline = human && game.online.has(occ!.uid);
          const offlineFor = human && !isOnline ? Date.now() - (game.offlineSince.get(occ!.uid) ?? Date.now()) : 0;
          const team = seat === "N" || seat === "S" ? "Team 1" : "Team 2";
          return (
            <div key={seat} className="hlj-panel" data-testid={`hlj-seat-${seat}`} style={mine ? { boxShadow: "5px 5px 0 var(--hard)", borderColor: "var(--hi)" } : undefined}>
              <div className="hlj-panel-head" style={{ padding: "6px 10px" }}>
                <span className="hlj-label">{SEAT_LABEL[seat]}</span>
                <span className="hlj-count">{team}</span>
              </div>
              <div className="hlj-panel-body flex flex-col gap-2" style={{ padding: "10px" }}>
                <div style={{ fontFamily: "var(--serif)", fontWeight: 600, fontSize: 16 }} className="truncate">
                  {occ ? occ.nickname : <i style={{ color: "var(--muted)" }}>open</i>}
                  {mine && " (you)"}
                </div>
                {occ && (
                  <div className="text-xs" style={{ color: "var(--muted)" }}>
                    {bot ? "bot" : isOnline ? "● online" : `○ offline${offlineFor > 5000 ? ` ${Math.round(offlineFor / 1000)}s` : ""}`}
                  </div>
                )}
                <div className="flex flex-wrap gap-1.5">
                  {!occ && inLobbyPhase && !localSeat && (
                    <button className="hlj-btn hlj-btn--solid" onClick={() => takeSeat(seat)} disabled={busy} data-testid={`hlj-take-${seat}`}>
                      Sit here
                    </button>
                  )}
                  {!occ && inLobbyPhase && (
                    <button className="hlj-btn" onClick={() => addBot(seat)} disabled={busy} data-testid={`hlj-bot-${seat}`}>
                      + Bot
                    </button>
                  )}
                  {bot && inLobbyPhase && (
                    <button className="hlj-btn" onClick={() => removeBot(seat)} disabled={busy}>
                      Remove
                    </button>
                  )}
                  {bot && inProgress && !localSeat && (
                    <button className="hlj-btn hlj-btn--solid" onClick={() => takeSeat(seat)} disabled={busy} data-testid={`hlj-takeover-${seat}`}>
                      Take this seat
                    </button>
                  )}
                  {mine && inLobbyPhase && (
                    <button className="hlj-btn" onClick={standUp} disabled={busy}>
                      Stand up
                    </button>
                  )}
                  {human && !mine && !isOnline && inProgress && (
                    <button className="hlj-btn" onClick={() => botForOffline(seat)} disabled={busy}>
                      Bot plays for them
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {inLobbyPhase && (
        <div className="flex flex-col gap-2">
          {!allFourSeated && (
            <button className="hlj-btn" onClick={fillWithBots} disabled={busy} data-testid="hlj-fill-bots">
              Fill empty seats with bots
            </button>
          )}
          {allFourSeated ? (
            <button className="hlj-btn hlj-btn--solid" onClick={start} disabled={busy} data-testid="hlj-start">
              Deal first hand →
            </button>
          ) : (
            <div className="text-center text-sm" style={{ color: "var(--muted)" }}>
              {filledSeats}/4 seated · waiting for {4 - filledSeats} more
            </div>
          )}
        </div>
      )}
      {inProgress && (
        <div className="text-xs text-center" style={{ color: "var(--muted)" }}>
          A player who is offline on their turn for {OFFLINE_GRACE_MS / 1000}s is covered by a bot; they get their seat back when they return.
        </div>
      )}
      {err && <div style={{ color: "var(--accent-warm)", fontSize: 14 }} data-testid="hlj-lobby-error">{err}</div>}
    </>,
  );
}
