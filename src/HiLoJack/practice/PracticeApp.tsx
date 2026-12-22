import { useCallback, useEffect, useState } from "react";
import type { Action } from "../engine/types";
import { useSkin } from "../view/SkinPicker";
import { SKINS } from "../view/skins";
import { GameChrome } from "../view/GameChrome";
import { useViewport } from "../view/shared/useViewport";
import { usePracticeGame } from "./usePracticeGame";
import { useForgeTheme } from "../view/forgeTheme";
import { RevealFooter, RevealView, useHandReveal } from "../view/reveal/HandReveal";
import { BotLevelPicker } from "../view/BotLevelPicker";
import { HLJ_HREF } from "../links";
import { hasSolverChoice, loadSolverMode, saveSolverMode, useSolver, type SolverMode } from "./useSolver";
import { useSolverReview } from "./useSolverReview";
import { SolverPanel, solverHints } from "../view/SolverPanel";
import { SolverPrompt } from "../view/SolverPrompt";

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

// The Solver setting in the menu offers all three. The question a new game
// opens with (SolverPrompt) offers only "after" and "off".
const SOLVER_MODES: { mode: SolverMode; label: string; title: string }[] = [
  { mode: "off", label: "Off", title: "No solver" },
  { mode: "after", label: "After", title: "Stays quiet until you have moved, then says whether it was the best move" },
  { mode: "before", label: "Before", title: "Shows everything: what each bid and card is worth before you choose, and who holds what" },
];

// Single player: you (South) vs three bots, on this device only.
export function PracticeApp() {
  const game = usePracticeGame(seedFromUrl());
  const [skin, setSkin] = useSkin();
  const SkinView = SKINS[skin];
  const [forgeTheme] = useForgeTheme();
  const reveal = useHandReveal(game.state, game.localSeat);
  const { compact } = useViewport();
  const [solverMode, setSolverMode] = useState<SolverMode>(loadSolverMode);
  const chooseSolver = useCallback((mode: SolverMode) => {
    setSolverMode(mode);
    saveSolverMode(mode);
  }, []);
  // The question every new game opens with: should the solver say afterwards
  // whether each move was right, or say nothing?
  //   "open"  over a game that has just been dealt (or a first visit)
  //   "new"   a New game button asked; the answer deals the new game
  const [ask, setAsk] = useState<null | "open" | "new">(() => (game.startedFresh || !hasSolverChoice() ? "open" : null));
  const askNewGame = useCallback(() => setAsk("new"), []);
  const { newGame } = game;
  const answer = useCallback(
    (mode: SolverMode) => {
      chooseSolver(mode);
      if (ask === "new") newGame();
      setAsk(null);
    },
    [ask, chooseSolver, newGame],
  );
  const solver = useSolver(game.state, game.localSeat, game.handBids, game.botLevel, solverMode);
  // "Reveal after": every bid and card you make goes past the review first,
  // which notes it (and the position) before the game moves on.
  const review = useSolverReview(game.state, game.localSeat, solverMode, solver);
  const { note } = review;
  const { dispatch: gameDispatch } = game;
  const dispatch = useCallback(
    (a: Action) => {
      note(a);
      gameDispatch(a);
    },
    [note, gameDispatch],
  );
  // Touch-sized controls inside the phone menu, small ones in the desktop toolbar.
  const btn = compact
    ? "px-3 py-2 rounded-md border border-white/20 bg-white/10 text-white text-sm"
    : "px-2 py-0.5 rounded border border-white/20 bg-white/10 hover:bg-white/25 text-white text-[11px]";
  const small = compact ? "text-sm" : "text-[11px]";

  // Space / Enter = "Next trick" / "Next hand" (ignored while typing or when a
  // button has focus, so a focused button's own Space/Enter click isn't doubled).
  const { continueGame } = game;
  useEffect(() => {
    if (ask) return; // the question is up: its own buttons take the keys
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
  }, [continueGame, ask]);

  return (
    <div className="fixed inset-0 overflow-hidden">
      <SkinView
        state={game.state}
        localSeat={game.localSeat}
        dispatch={dispatch}
        hideHandResult={reveal.visible}
        onNewGame={askNewGame}
        hints={solverMode === "before" ? solverHints(solver) ?? {} : undefined}
        review={review.skin}
      />
      {/* Only "Before" gets the read-out box. "After" says its piece on the
          table (the verdict line, the ring on your card) and nothing else. */}
      {solverMode === "before" && !reveal.visible && (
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
                onNewGame={askNewGame}
              />
            }
          />
        </div>
      )}

      {ask && (
        <SolverPrompt
          current={solverMode}
          theme={forgeTheme}
          onChoose={answer}
          onCancel={ask === "new" ? () => setAsk(null) : undefined}
        />
      )}

      <GameChrome
        skin={skin}
        setSkin={setSkin}
        logger={game.logger}
        logFilename={`hilojack-${game.recordId}.json`}
        onExit={() => window.location.assign(HLJ_HREF.menu)}
        panel={
          <>
        <div className="text-[10px] uppercase tracking-widest opacity-70">
          Single player · level {game.botLevel} bots
        </div>
        <BotLevelPicker value={game.botLevel} onChange={game.setBotLevel} large={compact} />
        <div className={`font-mono ${small}`}>
          seed <span className="text-amber-300">{game.seed}</span> · hand{" "}
          {/* handsPlayed already counts a scored hand: don't say "hand 8" over hand 7's result */}
          {game.state.handsPlayed +
            (game.state.phase.kind === "gameOver" || (game.state.phase.kind === "scoring" && game.state.phase.applied) ? 0 : 1)}
        </div>
        <div className={`flex flex-wrap ${compact ? "gap-2" : "gap-1"}`}>
          <button className={btn} onClick={askNewGame} data-menu-close>New game</button>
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
        <div className={`flex items-center ${compact ? "gap-2" : "gap-1.5"} ${small}`} role="group" aria-label="Solver">
          <span>Solver</span>
          <div className="inline-flex rounded-md border border-white/20 overflow-hidden">
            {SOLVER_MODES.map(({ mode, label, title }, i) => (
              <button
                key={mode}
                type="button"
                title={title}
                aria-pressed={solverMode === mode}
                data-testid={`hlj-solver-mode-${mode}`}
                onClick={() => chooseSolver(mode)}
                className={`${compact ? "px-3 py-2 text-sm min-w-[44px]" : "px-2 py-0.5 text-[11px]"} ${
                  i ? "border-l border-white/20" : ""
                } ${solverMode === mode ? "bg-amber-400 text-slate-900 font-semibold" : "bg-white/10 text-white hover:bg-white/25"}`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        {!game.autoFinish && !compact && (
          <div className="text-[10px] opacity-60">Space / Enter: next trick or hand</div>
        )}
        <div className={`flex flex-wrap ${compact ? "gap-4" : "gap-3"}`}>
          <a href={HLJ_HREF.history} className={`${small} underline opacity-80 hover:opacity-100 ${compact ? "py-2" : ""}`} data-testid="hlj-past-games-link">
            Past games →
          </a>
          <a href={HLJ_HREF.lobby} className={`${small} underline opacity-80 hover:opacity-100 ${compact ? "py-2" : ""}`}>
            Lobby →
          </a>
        </div>
          </>
        }
      />
    </div>
  );
}
