import { useEffect } from "react";
import { SkinPicker, useSkin } from "../view/SkinPicker";
import { SKINS } from "../view/skins";
import { LogPanel } from "../log/LogPanel";
import { usePracticeGame } from "./usePracticeGame";
import { useForgeTheme } from "../view/forgeTheme";
import { RevealFooter, RevealView, useHandReveal } from "../view/reveal/HandReveal";

function seedFromUrl(): number | null {
  if (typeof window === "undefined") return null;
  const raw = new URLSearchParams(window.location.search).get("seed");
  if (raw === null || raw.trim() === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.floor(Math.abs(n)) >>> 0 : null;
}

const ONLINE_HREF = "?tab=hilojack&full=1&lobby=1";

// Practice mode: you (South) vs three bots, no Firebase, no lobby.
export function PracticeApp() {
  const game = usePracticeGame(seedFromUrl());
  const [skin, setSkin] = useSkin();
  const SkinView = SKINS[skin];
  const [forgeTheme] = useForgeTheme();
  const reveal = useHandReveal(game.state, game.localSeat);
  const btn =
    "px-2 py-0.5 rounded border border-white/20 bg-white/10 hover:bg-white/25 text-white text-[11px]";

  // Space / Enter = "Next trick" / "Next hand" (ignored while typing or when a
  // button has focus, so a focused button's own Space/Enter click isn't doubled).
  const { continueGame } = game;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== " " && e.key !== "Enter") return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      const tag = t?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "BUTTON" || tag === "A" || t?.isContentEditable) return;
      e.preventDefault();
      continueGame();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [continueGame]);

  return (
    <div className="relative w-full h-screen overflow-hidden">
      <SkinPicker value={skin} onChange={setSkin} />
      <SkinView
        state={game.state}
        localSeat={game.localSeat}
        dispatch={game.dispatch}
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
                autoFinish={game.autoFinish}
                onContinue={game.continueGame}
                onClose={reveal.dismiss}
              />
            }
          />
        </div>
      )}

      <div
        className="fixed bottom-3 left-3 z-[60] flex flex-col gap-1.5 p-2 rounded-md bg-zinc-900/85 text-white shadow-lg border border-white/15"
        data-testid="hlj-practice-bar"
      >
        <div className="text-[10px] uppercase tracking-widest opacity-70">
          Practice · vs 3 bots
        </div>
        <div className="font-mono text-[11px]">
          seed <span className="text-amber-300">{game.seed}</span> · hand{" "}
          {game.state.handsPlayed + (game.state.phase.kind === "gameOver" ? 0 : 1)}
        </div>
        <div className="flex flex-wrap gap-1">
          <button className={btn} onClick={() => game.newGame()}>New game</button>
          <button className={btn} onClick={game.redeal} title="Fresh shuffle of this hand">Redeal</button>
          <button className={btn} onClick={game.replayHand} title="Same cards again from the deal">Replay hand</button>
        </div>
        <label className="flex items-center gap-1.5 text-[11px] cursor-pointer select-none" title="When off, finished tricks and hands wait for Next trick / Next hand (or Space/Enter)">
          <input
            type="checkbox"
            checked={game.autoFinish}
            onChange={(e) => game.setAutoFinish(e.target.checked)}
            data-testid="hlj-autofinish"
            aria-label="Auto-finish tricks"
          />
          Auto-finish tricks
        </label>
        {!game.autoFinish && (
          <div className="text-[10px] opacity-60">Space / Enter: next trick or hand</div>
        )}
        <a href={ONLINE_HREF} className="text-[11px] underline opacity-80 hover:opacity-100">
          Play online →
        </a>
      </div>

      <LogPanel logger={game.logger} filename={`hilojack-practice-${game.seed}.json`} />
    </div>
  );
}
