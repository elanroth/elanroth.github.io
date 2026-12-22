import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Lobby } from "./Lobby";
import { StartMenu } from "./StartMenu";
import { HLJ_HREF, lobbyLink } from "./links";
import { useGame } from "./controller/useGame";
import { lobbyFromUrl, useLobby } from "./controller/useLobby";
import { carrySeats } from "./controller/carrySeats";
import { getOrCreateUid, getStoredNickname, rememberSeat, rememberedSeat } from "./controller/identity";
import { CornerBar, SettingsButton, useSkin } from "./view/SkinPicker";
import type { Action, BotLevel, Seat } from "./engine/types";
import { SEATS, botLevelOf } from "./engine/types";
import { BotLevelPicker } from "./view/BotLevelPicker";
import { isBotUid } from "./controller/guard";
import { botUid } from "./bot/heuristics";
import { botStandIn, OFFLINE_GRACE_MS } from "./bot/useBotDriver";
import { LogPanel, copyText } from "./log/LogPanel";
import { SKINS } from "./view/skins";
import { PhaseSwitcher } from "./view/shared/PhaseSwitcher";
import { FIXTURES, type FixturePhase } from "./view/shared/__fixtures__/midHand";
import { deriveBotSeats, useBotDriver } from "./bot/useBotDriver";
import { PracticeApp } from "./practice/PracticeApp";
import { GameChrome } from "./view/GameChrome";
import { RevealFooter, RevealView, useHandReveal } from "./view/reveal/HandReveal";
import { useForgeTheme } from "./view/forgeTheme";
import { useViewport } from "./view/shared/useViewport";
import { bootHistory } from "./history";
import { PastGames } from "./history/PastGames";
import { useOnlineHistory } from "./history/useOnlineHistory";

type Mode = "menu" | "practice" | "online" | "dev" | "history";

function modeFromUrl(): Mode {
  if (typeof window === "undefined") return "menu";
  const q = new URLSearchParams(window.location.search);
  if (q.get("hjdev") === "1") return "dev";
  if (q.get("lobby") === "1") return "online";
  if (q.get("history") === "1") return "history";
  // ?seed= links (a particular practice deal) predate the start screen.
  if (q.get("solo") === "1" || q.has("seed")) return "practice";
  return "menu";
}

// Routing:
//   ?tab=hilojack&full=1            → start screen: Single player or Lobby
//   ?tab=hilojack&full=1&solo=1     → single player (you vs 3 bots, on this device)
//   ?tab=hilojack&full=1&lobby=1    → the lobby: one shared online table (Firebase)
//   ?tab=hilojack&full=1&history=1  → Past games (&game=<id> opens one)
//   ?tab=hilojack&full=1&hjdev=1    → fixture view with phase switcher
// Makes "Add to Home Screen" on a phone behave like an app: the icon is named
// Hi-Lo-Jack and opens full-screen at this URL (no browser bars).
function useHomeScreenApp() {
  useEffect(() => {
    const prevTitle = document.title;
    document.title = "Hi-Lo-Jack";
    const added: HTMLMetaElement[] = [];
    const meta = (name: string, content: string) => {
      if (document.querySelector(`meta[name="${name}"]`)) return;
      const m = document.createElement("meta");
      m.name = name;
      m.content = content;
      document.head.appendChild(m);
      added.push(m);
    };
    meta("apple-mobile-web-app-capable", "yes");
    meta("mobile-web-app-capable", "yes");
    meta("apple-mobile-web-app-title", "Hi-Lo-Jack");
    meta("apple-mobile-web-app-status-bar-style", "default");
    return () => {
      document.title = prevTitle;
      for (const m of added) m.remove();
    };
  }, []);
}

export function HiLoJackApp() {
  const mode = useMemo(modeFromUrl, []);
  useHomeScreenApp();
  // Saved games: keep the game in progress and upload what is not uploaded yet.
  useEffect(() => {
    if (mode !== "dev") bootHistory();
  }, [mode]);
  if (mode === "dev") return <DevApp />;
  if (mode === "history") return <PastGames />;
  if (mode === "online") return <OnlineApp />;
  if (mode === "practice") return <PracticeApp />;
  return <StartMenu />;
}

function DevApp() {
  const [skin] = useSkin();
  const [fixturePhase, setFixturePhase] = useState<FixturePhase>("playing");
  const SkinView = SKINS[skin];
  return (
    <div className="fixed inset-0 overflow-hidden">
      <SettingsButton />
      <SkinView
        state={FIXTURES[fixturePhase]}
        localSeat="S"
        dispatch={() => {}}
        devPhaseSwitcher={<PhaseSwitcher current={fixturePhase} onChange={setFixturePhase} />}
      />
    </div>
  );
}

function OnlineApp() {
  const uid = useMemo(() => getOrCreateUid(), []);
  const [nick, setNick] = useState(() => getStoredNickname());
  // No room codes: the lobby has one table, and this is whichever game is on it now.
  const lobbyName = useMemo(lobbyFromUrl, []);
  const lobby = useLobby(lobbyName, uid);
  const gameId = lobby.gameId;
  const [skin, setSkin] = useSkin();
  const [toast, setToast] = useState<string | null>(null);

  const game = useGame(gameId, uid, nick.trim());
  const SkinView = SKINS[skin];
  const { localSeat, state, debug } = game;

  // Bots are played by whichever client is the elected driver (useGame →
  // electDriver), not just the room's creator, so the table keeps going if
  // the creator leaves.
  const botSeats = useMemo(
    () => (gameId ? deriveBotSeats(state.players, gameId) : new Set<Seat>()),
    [gameId, state.players],
  );
  useBotDriver(game, botSeats);
  // Past games lists the lobby games this device sat in, too.
  useOnlineHistory(gameId, localSeat, nick.trim(), state, botSeats.size > 0);

  // Remember our seat; if a bot covered for us while we were away, take it back.
  useEffect(() => {
    if (gameId && localSeat) rememberSeat(gameId, localSeat);
  }, [gameId, localSeat]);
  const reclaimAt = useRef(0);
  useEffect(() => {
    if (!gameId || localSeat || !game.meta || game.version === 0) return;
    const seat = rememberedSeat(gameId) as Seat | null;
    if (!seat || !SEATS.includes(seat)) return;
    const occ = state.players[seat];
    if (!occ || !isBotUid(occ.uid) || state.phase.kind === "lobby") return;
    if (Date.now() - reclaimAt.current < 3000) return;
    reclaimAt.current = Date.now();
    debug?.log("seat", `returning player: taking seat ${seat} back from ${occ.nickname}`);
    const name = nick.trim() || occ.nickname.replace(/ \(bot\)$/, "");
    void game.dispatch(
      { type: "REPLACE_SEAT", seat, fromUid: occ.uid, uid, nickname: name },
      { source: "auto", reason: "rejoin" },
    );
  }, [gameId, localSeat, game.version, game.meta, state, uid, nick, debug, game]);

  const leaveRoom = useCallback(async () => {
    if (gameId && localSeat) {
      const occ = game.getState().players[localSeat];
      if (game.getState().phase.kind === "lobby") {
        await game.dispatch({ type: "LEAVE_SEAT", seat: localSeat, uid }, { reason: "left the room" });
      } else if (occ) {
        // Mid-game: a bot finishes the game in our seat.
        await game.dispatch(
          { type: "REPLACE_SEAT", seat: localSeat, fromUid: uid, uid: botUid(gameId, localSeat), nickname: botStandIn(occ.nickname) },
          { reason: "left the game" },
        );
      }
    }
    if (gameId) rememberSeat(gameId, null);
    debug?.log("ui", "left the lobby");
    await debug?.flush();
    window.location.assign(HLJ_HREF.menu);
  }, [gameId, localSeat, uid, game, debug]);

  // A new game is a fresh table that the whole lobby moves to. With
  // keepSeats, everyone still here (and the bots) is already sitting at it.
  const { newTable } = lobby;
  const newGame = useCallback(
    async (keepSeats: boolean) => {
      const st = game.getState();
      const online = game.online;
      debug?.log("ui", keepSeats ? "new game, same seats" : "cleared the table");
      await debug?.flush();
      await newTable({
        targetScore: st.targetScore,
        ...(st.botLevel ? { botLevel: st.botLevel } : {}),
        ...(keepSeats ? { seats: (id: string) => carrySeats(st, online, uid, id) } : {}),
      });
    },
    [game, debug, newTable, uid],
  );

  // Read-only hook for the multi-client test (scripts/hilojack-multiclient.mjs)
  // and for poking at a live game from the console. Moves still go through the UI.
  useEffect(() => {
    const w = window as unknown as { __hljOnline?: unknown };
    const g = game;
    w.__hljOnline = {
      get state() { return g.getState(); },
      renderedState: state, // what the DOM currently shows (set after commit)
      room: gameId,
      lobby: lobbyName,
      uid,
      localSeat,
      version: game.version,
      conn: game.conn,
      isDriver: game.isDriver,
      online: [...game.online],
      debugText: () => debug?.toText() ?? "",
      flushLog: () => debug?.flush(),
    };
  }, [game, gameId, lobbyName, uid, localSeat, debug, state]);

  const [forgeTheme] = useForgeTheme();
  const reveal = useHandReveal(state, localSeat ?? "S");

  // One timer, so an earlier toast's timeout can't clear a newer toast early.
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
  }, []);
  const act = useCallback(
    (a: Action) => {
      void game.dispatch(a).then((r) => {
        // Two players pressing "Next trick" together is normal: the slower
        // press is refused as a no-op ("trick has 0/4 cards"). Not worth a toast.
        const advance = a.type === "RESOLVE_TRICK" || a.type === "SCORE_HAND" || a.type === "START_HAND";
        if (!r.ok && r.reason && !advance) {
          setToast(r.reason);
          if (toastTimer.current) clearTimeout(toastTimer.current);
          toastTimer.current = setTimeout(() => setToast(null), 2500);
        }
      });
    },
    [game],
  );

  // Seated humans who have dropped off (shown as a banner at the table).
  const offlineSeats = SEATS.filter((s) => {
    const u = state.players[s]?.uid;
    return u && !isBotUid(u) && u !== uid && !game.online.has(u);
  });

  // Live mode: lobby until seated AND past the lobby phase, then the table.
  if (localSeat && state.phase.kind !== "lobby") {
    return (
      <div className="fixed inset-0 overflow-hidden">
        <SkinView
          state={state}
          localSeat={localSeat}
          dispatch={act}
          hideHandResult={reveal.visible}
          onNewGame={() => void newGame(true)}
        />
        {reveal.visible && reveal.model && (
          <div className="fixed inset-0 z-[55]">
            <RevealView
              model={reveal.model}
              runKey={reveal.key}
              skin={skin}
              theme={forgeTheme}
              footer={
                <RevealFooter
                  skin={skin}
                  gameOver={reveal.gameOver}
                  endsGame={reveal.endsGame}
                  autoFinish={false}
                  keyHint={false}
                  onClose={reveal.dismiss}
                  onNewGame={() => void newGame(true)}
                  onContinue={async () => {
                    const p = game.getState().phase;
                    if (p.kind === "scoring" && !p.applied) await game.dispatch({ type: "SCORE_HAND" });
                    if (game.getState().phase.kind === "scoring") await game.dispatch({ type: "START_HAND" });
                  }}
                />
              }
            />
          </div>
        )}
        {(game.conn !== "online" || offlineSeats.length > 0 || toast) && (
          <div
            className="fixed left-1/2 -translate-x-1/2 z-[58] flex flex-col items-center gap-1 pointer-events-none"
            style={{ top: 56 }}
            data-testid="hlj-net-banner"
          >
            {game.conn !== "online" && (
              <div className="px-3 py-1 rounded-full bg-amber-600 text-white text-xs shadow">
                {game.conn === "offline" ? "Reconnecting… your moves will send when you're back" : "Connecting…"}
              </div>
            )}
            {offlineSeats.map((s) => {
              const p = state.players[s]!;
              const since = game.offlineSince.get(p.uid);
              const secs = since ? Math.max(0, Math.round((Date.now() - since) / 1000)) : 0;
              return (
                <div key={s} className="px-3 py-1 rounded-full bg-zinc-900/85 text-white text-xs shadow">
                  {p.nickname} is offline{secs > 3 ? ` (${secs}s)` : ""} — a bot covers if it's their turn for {OFFLINE_GRACE_MS / 1000}s
                </div>
              );
            })}
            {toast && <div className="px-3 py-1 rounded-full bg-rose-700 text-white text-xs shadow">{toast}</div>}
          </div>
        )}
        <GameChrome
          skin={skin}
          setSkin={setSkin}
          logger={game.logger}
          debug={debug}
          logFilename={`hilojack-${gameId ?? "online"}.json`}
          onExit={() => {
            // One stray tap shouldn't hand your seat away mid-game.
            const midGame = state.phase.kind !== "gameOver";
            if (!midGame || window.confirm("Leave this game? A bot will play your seat until you come back.")) void leaveRoom();
          }}
          panel={
            <OnlinePanel
              conn={game.conn}
              isDriver={game.isDriver}
              version={game.version}
              onNewGame={() => void newGame(true)}
              midGame={state.phase.kind !== "gameOver"}
              botLevel={botSeats.size > 0 ? botLevelOf(state) : null}
              onBotLevel={(level) => void game.dispatch({ type: "SET_OPTIONS", botLevel: level }, { source: "user" })}
            />
          }
        />
      </div>
    );
  }

  return (
    <>
      <Lobby
        uid={uid}
        nick={nick}
        setNick={setNick}
        gameId={gameId}
        lobbyError={lobby.error}
        game={game}
        onNewTable={newGame}
      />
      <CornerBar onBack={() => void leaveRoom()} />
      {gameId && <LogPanel logger={game.logger} debug={debug} filename={`hilojack-${gameId}.json`} />}
    </>
  );
}

function OnlinePanel({
  conn,
  isDriver,
  version,
  onNewGame,
  midGame,
  botLevel,
  onBotLevel,
}: {
  conn: string;
  isDriver: boolean;
  version: number;
  onNewGame: () => void;
  midGame: boolean; // a new game ends this one for the whole table, so confirm first
  botLevel: BotLevel | null; // null: no bots at the table
  onBotLevel: (level: BotLevel) => void;
}) {
  const [copied, setCopied] = useState(false);
  // Same sizing as the practice panel: touch-sized inside the phone menu.
  const { compact } = useViewport();
  const btn = compact
    ? "px-3 py-2 rounded-md border border-white/20 bg-white/10 text-white text-sm"
    : "px-2 py-0.5 rounded border border-white/20 bg-white/10 hover:bg-white/25";
  return (
    <div className={`flex flex-col ${compact ? "gap-3 text-sm" : "gap-1.5 text-[11px]"}`} data-testid="hlj-online-panel">
      <div className="text-[10px] uppercase tracking-widest opacity-70">Online · the lobby</div>
      <div className="font-mono opacity-80">
        {conn === "online" ? "● connected" : conn === "offline" ? "○ offline" : "… connecting"} · v{version}
        {isDriver ? " · driving bots" : ""}
      </div>
      <div className={`flex flex-wrap ${compact ? "gap-2" : "gap-1"}`}>
        <button
          className={btn}
          onClick={async () => {
            if (await copyText(lobbyLink())) {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            }
          }}
        >
          {copied ? "Copied" : "Copy link"}
        </button>
        <button
          className={btn}
          data-menu-close
          onClick={() => {
            // It restarts the game for the whole table, so never on one stray tap.
            if (!midGame || window.confirm("Start a new game for everyone at the table? This one ends now.")) onNewGame();
          }}
        >
          New game
        </button>
      </div>
      {botLevel && <BotLevelPicker value={botLevel} onChange={onBotLevel} large={compact} />}
    </div>
  );
}
