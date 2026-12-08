import { useEffect, useMemo, useRef, useState } from "react";
import type { GameState, Seat } from "../../engine/types";
import type { ForgeTheme } from "../forgeTheme";
import { buildRevealModel, type RevealModel } from "./revealModel";
import type { RevealSkin } from "./shell";
import { usePrefersReducedMotion, useRevealStep } from "./useReveal";
import FlipCardsReveal from "./FlipCardsReveal";

// Tracks the hand-result window for a live game. The scoring state is
// remembered so a game-ending hand can still be revealed once the phase has
// become gameOver (which no longer carries the hand's data).
export function useHandReveal(state: GameState, localSeat: Seat) {
  const snapRef = useRef<GameState | null>(null);
  if (state.phase.kind === "scoring") snapRef.current = state;
  else if (state.phase.kind !== "gameOver") snapRef.current = null;
  const source = state.phase.kind === "scoring" || state.phase.kind === "gameOver" ? snapRef.current : null;
  const model = useMemo(() => (source ? buildRevealModel(source, localSeat) : null), [source, localSeat]);
  const key = model ? `${state.gameId}:${state.randomSeed}:${model.hand}` : "";
  const [dismissed, setDismissed] = useState<string | null>(null);
  // Forget a dismissal once the result is gone: "Replay hand" after game over
  // replays a hand with the same key, and its result must show again.
  useEffect(() => {
    if (!model && dismissed !== null) setDismissed(null);
  }, [model, dismissed]);
  const visible = !!model && dismissed !== key;
  return {
    model,
    key,
    visible,
    gameOver: state.phase.kind === "gameOver",
    // This hand wins the game but its score isn't applied yet (an all-human
    // online table waits for a press): the button must not say "Next hand".
    endsGame: !!model?.gameOver,
    dismiss: () => setDismissed(key),
  };
}

export function RevealFooter({
  skin,
  gameOver,
  autoFinish,
  onContinue,
  onClose,
  onNewGame,
  keyHint = true,
  endsGame = false,
}: {
  skin: RevealSkin;
  gameOver: boolean;
  autoFinish: boolean;
  onContinue: () => void;
  onClose: () => void;
  onNewGame?: () => void; // game over: offer the next game right here
  keyHint?: boolean; // false where Space / Enter isn't wired up (online)
  endsGame?: boolean; // the result being shown ends the game
}) {
  const cls =
    skin === "B"
      ? "hlj-btn hlj-btn--solid"
      : "px-4 py-2 rounded-md bg-amber-300 text-slate-900 font-semibold shadow hover:bg-amber-200 transition";
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 4 }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
        {gameOver && onNewGame && (
          <button className={cls} onClick={onNewGame} data-testid="hlj-reveal-new-game">
            New game →
          </button>
        )}
        <button
          className={gameOver && onNewGame && skin === "B" ? "hlj-btn" : cls}
          onClick={gameOver ? onClose : onContinue}
          data-testid="hlj-reveal-next"
        >
          {gameOver ? "Close" : endsGame ? "Finish game →" : "Next hand →"}
        </button>
      </div>
      <span className={autoFinish ? "" : "max-sm:hidden"} style={{ fontSize: 11, opacity: 0.7, color: skin === "B" ? "var(--muted)" : "rgba(255,255,255,.75)" }}>
        {gameOver || endsGame ? "" : autoFinish ? "Auto-finish is on: next hand in a moment" : keyHint ? "Space / Enter" : ""}
      </span>
    </div>
  );
}

// Renders the flip-cards reveal for a model, driving the step timer.
export function RevealView({
  model,
  runKey,
  skin,
  theme,
  footer,
}: {
  model: RevealModel;
  runKey: string | number;
  skin: RevealSkin;
  theme: ForgeTheme;
  footer: React.ReactNode;
}) {
  const reduced = usePrefersReducedMotion();
  const [step, skip] = useRevealStep(runKey, reduced);
  return <FlipCardsReveal model={model} step={step} reduced={reduced} skin={skin} theme={theme} onSkip={skip} footer={footer} />;
}
