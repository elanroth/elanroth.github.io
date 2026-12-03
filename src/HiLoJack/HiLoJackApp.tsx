import { useEffect, useMemo, useState } from "react";
import { Lobby } from "./Lobby";
import { useGame } from "./controller/useGame";
import { getOrCreateUid, getStoredNickname } from "./controller/identity";
import { SkinPicker, useSkin } from "./view/SkinPicker";
import { SKINS } from "./view/skins";
import { PhaseSwitcher } from "./view/shared/PhaseSwitcher";
import { FIXTURES, type FixturePhase } from "./view/shared/__fixtures__/midHand";
import { deriveBotSeats, useBotDriver } from "./bot/useBotDriver";
import { PracticeApp } from "./practice/PracticeApp";
import { GameChrome } from "./view/GameChrome";
import { RevealFooter, RevealView, useHandReveal } from "./view/reveal/HandReveal";
import { useForgeTheme } from "./view/forgeTheme";

type Mode = "practice" | "online" | "dev";

function modeFromUrl(): Mode {
  if (typeof window === "undefined") return "practice";
  const q = new URLSearchParams(window.location.search);
  if (q.get("hjdev") === "1") return "dev";
  if (q.get("lobby") === "1") return "online";
  return "practice";
}

// Routing:
//   ?tab=hilojack&full=1            → practice mode (you vs 3 bots, local, default)
//   ?tab=hilojack&full=1&lobby=1    → online lobby (Firebase)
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
  if (mode === "dev") return <DevApp />;
  if (mode === "online") return <OnlineApp />;
  return <PracticeApp />;
}

function DevApp() {
  const [skin, setSkin] = useSkin();
  const [fixturePhase, setFixturePhase] = useState<FixturePhase>("playing");
  const SkinView = SKINS[skin];
  return (
    <div className="fixed inset-0 overflow-hidden">
      <SkinPicker value={skin} onChange={setSkin} />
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
  const initialNick = useMemo(() => getStoredNickname(), []);
  const [gameId, setGameId] = useState<string | null>(null);
  const [skin, setSkin] = useSkin();

  const game = useGame(gameId, uid);
  const SkinView = SKINS[skin];

  // Only the HOST drives bots — otherwise multiple tabs would race on bot
  // dispatch. The hostUid lives on /meta and is the uid that called createGame.
  const isHost = !!(game.meta && game.meta.hostUid === uid);
  const botSeats = useMemo(
    () => (isHost && gameId ? deriveBotSeats(game.state.players, gameId) : new Set<never>()),
    [isHost, gameId, game.state.players],
  );
  useBotDriver(game, botSeats as Set<any>);

  const [forgeTheme] = useForgeTheme();
  const reveal = useHandReveal(game.state, game.localSeat ?? "S");

  // Live mode: lobby until seated AND past the lobby phase, then the skin.
  if (game.localSeat && game.state.phase.kind !== "lobby") {
    return (
      <div className="fixed inset-0 overflow-hidden">
        <SkinView
          state={game.state}
          localSeat={game.localSeat}
          dispatch={(a) => {
            void game.dispatch(a);
          }}
          hideHandResult={reveal.visible}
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
                  autoFinish={false}
                  onClose={reveal.dismiss}
                  onContinue={async () => {
                    const p = game.state.phase;
                    if (p.kind === "scoring" && !p.applied) await game.dispatch({ type: "SCORE_HAND" });
                    await game.dispatch({ type: "START_HAND" });
                  }}
                />
              }
            />
          </div>
        )}
        <GameChrome
          skin={skin}
          setSkin={setSkin}
          logger={game.logger}
          logFilename={`hilojack-${gameId ?? "online"}.json`}
        />
      </div>
    );
  }

  return (
    <>
      <SkinPicker value={skin} onChange={setSkin} />
      <Lobby
        uid={uid}
        initialNick={initialNick}
        gameId={gameId}
        setGameId={setGameId}
        game={game}
      />
      <a
        href="?tab=hilojack&full=1"
        className="fixed bottom-3 left-3 z-50 px-3 py-1.5 rounded-md bg-black/70 text-white text-xs underline"
      >
        ← Practice vs bots
      </a>
    </>
  );
}
