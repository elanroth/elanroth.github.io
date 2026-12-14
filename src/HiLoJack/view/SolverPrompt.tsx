import { useEffect, useRef, type CSSProperties } from "react";
import type { SolverMode } from "../practice/useSolver";
import type { ForgeTheme } from "./forgeTheme";

const choice: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 4,
  padding: "12px 14px",
  borderRadius: 14,
  border: "2px solid var(--ink)",
  background: "var(--surface)",
  color: "var(--text)",
  textAlign: "left",
  cursor: "pointer",
  boxShadow: "4px 4px 0 var(--hard)",
};
const choiceTitle: CSSProperties = { fontFamily: "var(--serif)", fontWeight: 700, fontSize: 20, lineHeight: 1.15 };
const choiceText: CSSProperties = { fontFamily: "var(--serif)", fontSize: 14, color: "var(--muted)" };

// The two answers, and only these two. The third setting ("Before", which
// shows everything while you choose) is picked in the menu, never here.
const ANSWERS: { mode: SolverMode; title: string; text: string }[] = [
  { mode: "after", title: "Tell me afterwards", text: "After each bid and card, the solver says whether it was the best choice." },
  { mode: "off", title: "Don't tell me", text: "Just play. The solver stays out of it." },
];

// Single player, at the start of a game: should the solver say afterwards
// whether each move was right, or say nothing? `onCancel` is given when a
// "New game" button asked (backing out keeps the game in progress); without
// it the question has to be answered.
export function SolverPrompt({
  current,
  theme,
  onChoose,
  onCancel,
}: {
  current: SolverMode;
  theme: ForgeTheme;
  onChoose: (mode: SolverMode) => void;
  onCancel?: () => void;
}) {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => first.current?.focus(), []);
  useEffect(() => {
    if (!onCancel) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);
  // Focus starts on the answer in force, or "afterwards" if that is neither.
  const focused: SolverMode = current === "off" ? "off" : "after";

  return (
    <div
      className="hlj-forge hlj-bare fixed inset-0 z-[80] flex items-center justify-center p-3"
      data-theme={theme}
      data-testid="hlj-solver-prompt"
    >
      <div className="absolute inset-0 bg-black/55" onClick={onCancel} />
      <div
        className="hlj-panel relative w-full"
        style={{ maxWidth: 380 }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="hlj-solver-prompt-title"
      >
        <div className="hlj-panel-head">
          <h3 id="hlj-solver-prompt-title">New game</h3>
        </div>
        <div className="hlj-panel-body flex flex-col gap-3" style={{ padding: 16 }}>
          <div style={{ fontFamily: "var(--serif)", fontWeight: 600, fontSize: 17, lineHeight: 1.3 }}>
            Should the solver tell you the right choice after each move?
          </div>
          {ANSWERS.map(({ mode, title, text }) => (
            <button
              key={mode}
              ref={mode === focused ? first : undefined}
              type="button"
              style={choice}
              onClick={() => onChoose(mode)}
              data-testid={`hlj-solver-prompt-${mode}`}
            >
              <span style={choiceTitle}>{title}</span>
              <span style={choiceText}>{text}</span>
            </button>
          ))}
          <div style={{ fontFamily: "var(--mono)", fontSize: 11, color: "var(--muted)" }}>
            You can change this during the game, under Solver in the menu.
          </div>
        </div>
      </div>
    </div>
  );
}
