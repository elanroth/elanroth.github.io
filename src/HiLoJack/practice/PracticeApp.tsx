import { useEffect, useState } from "react";
import { useSkin } from "../view/SkinPicker";
import { SKINS } from "../view/skins";
import { GameChrome } from "../view/GameChrome";
import { useViewport } from "../view/shared/useViewport";
import { usePracticeGame } from "./usePracticeGame";
import { useForgeTheme } from "../view/forgeTheme";
import { RevealFooter, RevealView, useHandReveal } from "../view/reveal/HandReveal";
import { BOT_LEVEL_LABEL, BotLevelPicker } from "../view/BotLevelPicker";
import { HLJ_HREF } from "../links";
import { loadSolverPref, saveSolverPref, useSolver } from "./useSolver";
import { SolverPanel, solverHints } from "../view/SolverPanel";

// Opened from a home-screen icon? The icon keeps the URL it was added with,
// ?seed= included, so honouring that seed would throw away the game in
// progress every time the app is reopened after a "New game".
function launchedAsApp(): boolean {
  try {
    return (
      window.matchMedia("(display-mode: standalone)").matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true
    );
  } catch {
    return false;
  }
}

function seedFromUrl(): number | null {
  if (typeof window === "undefined") return null;
  if (launchedAsApp()) return null; // resume the stored game instead
  const raw = new URLSearchParams(window.location.search).get("seed");
  if (raw === null || raw.trim() === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.floor(Math.abs(n)) >>> 0 : null;
}

// Single player: you (South) vs three bots, on this device only.
export function PracticeApp() {
  const game = usePracticeGame(seedFromUrl());
  const [skin, setSkin] = useSkin();
  const SkinView = SKINS[skin];
  const [forgeTheme] = useForgeTheme();
  const reveal = useHandReveal(game.state, game.localSeat);
  const { compact } = useViewport();
  const [solverOn, setSolverOn] = useState<boolean>(loadSolverPref);
  const solver = useSolver(game.state, game.localSeat, game.handBids, game.botLevel, solverOn);
  // Touch-sized controls inside the phone menu, small ones in the desktop toolbar.
  const btn = compact
    ? "px-3 py-2 rounded-md border border-white/20 bg-white/10 text-white text-sm"
    : "px-2 py-0.5 rounded border border-white/20 bg-white/10 hover:bg-white/25 text-white text-[11px]";
  const small = compact ? "text-sm" : "text-[11px]";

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
    <div className="fixed inset-0 overflow-hidden">
      <SkinView
        state={game.state}
        localSeat={game.localSeat}
        dispatch={game.dispatch}
        hideHandResult={reveal.visible}
        onNewGame={() => game.newGame()}
        hints={solverOn ? solverHints(solver) ?? {} : undefined}
      />
      {solverOn && !reveal.visible && (
        <SolverPanel view={solver} state={game.state} localSeat={game.localSeat} level={game.botLevel} compact={compact} />
      )}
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
                autoFinish={game.autoFinish}
                onContinue={game.continueGame}
                onClose={reveal.dismiss}
                onNewGame={() => game.newGame()}
              />
            }
          />
        </div>
      )}

      <GameChrome
        skin={skin}
        setSkin={setSkin}
        logger={game.logger}
        logFilename={`hilojack-practice-${game.seed}.json`}
        onExit={() => window.location.assign(HLJ_HREF.menu)}
        panel={
          <>
        <div className="text-[10px] uppercase tracking-widest opacity-70">
          Single player · vs 3 {BOT_LEVEL_LABEL[game.botLevel].toLowerCase()} bots
        </div>
        <BotLevelPicker value={game.botLevel} onChange={game.setBotLevel} large={compact} />
        <div className={`font-mono ${small}`}>
          seed <span className="text-amber-300">{game.seed}</span> · hand{" "}
          {/* handsPlayed already counts a scored hand: don't say "hand 8" over hand 7's result */}
          {game.state.handsPlayed +
            (game.state.phase.kind === "gameOver" || (game.state.phase.kind === "scoring" && game.state.phase.applied) ? 0 : 1)}
        </div>
        <div className={`flex flex-wrap ${compact ? "gap-2" : "gap-1"}`}>
          <button className={btn} onClick={() => game.newGame()} data-menu-close>New game</button>
          <button className={btn} onClick={game.redeal} title="Fresh shuffle of this hand" data-menu-close>Redeal</button>
          <button className={btn} onClick={game.replayHand} title="Same cards again from the deal" data-menu-close>Replay hand</button>
        </div>
        <label className={`flex items-center gap-1.5 ${small} cursor-pointer select-none`} title="When off, finished tricks and hands wait for Next trick / Next hand (or Space/Enter)">
          <input
            type="checkbox"
            checked={game.autoFinish}
            onChange={(e) => game.setAutoFinish(e.target.checked)}
            data-testid="hlj-autofinish"
            aria-label="Auto-finish tricks"
          />
          Auto-finish tricks
        </label>
        <label
          className={`flex items-center gap-1.5 ${small} cursor-pointer select-none`}
          title="Shows what each of your bids and cards is worth, and who probably holds the cards that matter"
        >
          <input
            type="checkbox"
            checked={solverOn}
            onChange={(e) => {
              setSolverOn(e.target.checked);
              saveSolverPref(e.target.checked);
            }}
            data-testid="hlj-solver-toggle"
            aria-label="Solver"
          />
          Solver
        </label>
        {!game.autoFinish && !compact && (
          <div className="text-[10px] opacity-60">Space / Enter: next trick or hand</div>
        )}
        <a href={HLJ_HREF.lobby} className={`${small} underline opacity-80 hover:opacity-100`}>
          Lobby →
        </a>
          </>
        }
      />
    </div>
  );
}
