import type { GameState, Seat, Team } from "../../engine/types";
import { teamOf } from "../../engine/types";
import { teamShort } from "./names";

// Our team first, labelled Us / Them (never by compass seats).
export function ScoreBoard({
  state,
  localSeat = "S",
  variant = "classic",
}: {
  state: GameState;
  localSeat?: Seat;
  variant?: "classic" | "forge";
}) {
  const us: Team = teamOf(localSeat);
  const them: Team = us === "NS" ? "EW" : "NS";
  if (variant === "forge") {
    const cell = (label: string, v: number) => (
      <div style={{ textAlign: "center", minWidth: 44 }}>
        <div className="hlj-label">{label}</div>
        <div style={{ fontFamily: "var(--mono)", fontSize: 22, fontWeight: 700, color: v < 0 ? "var(--accent-warm)" : "var(--text)" }}>
          {v}
        </div>
      </div>
    );
    return (
      <div className="hlj-panel">
        <div className="hlj-panel-head">
          <h3>Score</h3>
          <span className="hlj-count">to {state.targetScore}</span>
        </div>
        <div className="hlj-panel-body" style={{ display: "flex", gap: 14, alignItems: "center", padding: "8px 14px" }}>
          {cell(teamShort(us, localSeat), state.score[us])}
          <div style={{ width: 2, alignSelf: "stretch", background: "var(--rule-soft)" }} />
          {cell(teamShort(them, localSeat), state.score[them])}
        </div>
      </div>
    );
  }
  const col = (t: Team) => (
    <div>
      <div className="text-[10px] uppercase tracking-wider opacity-70">{teamShort(t, localSeat)}</div>
      <div className={`font-bold ${state.score[t] < 0 ? "text-rose-400" : ""}`}>{state.score[t]}</div>
    </div>
  );
  return (
    <div className="flex items-center gap-4 px-3 py-2 rounded-md bg-black/40 text-white text-sm">
      {col(us)}
      <div className="text-xs opacity-50">to {state.targetScore}</div>
      {col(them)}
    </div>
  );
}
