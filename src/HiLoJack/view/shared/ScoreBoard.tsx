import type { GameState, Seat, Team } from "../../engine/types";
import { teamOf } from "../../engine/types";
import { teamShort } from "./names";

// Our team first, labelled Us / Them (never by compass seats).
export function ScoreBoard({
  state,
  localSeat = "S",
  variant = "classic",
  compact = false,
}: {
  state: GameState;
  localSeat?: Seat;
  variant?: "classic" | "forge";
  // One short row for the phone layout's top bar.
  compact?: boolean;
}) {
  const us: Team = teamOf(localSeat);
  const them: Team = us === "NS" ? "EW" : "NS";
  if (variant === "forge" && compact) {
    const cell = (label: string, v: number) => (
      <div style={{ display: "flex", alignItems: "baseline", gap: 5 }}>
        <span className="hlj-label">{label}</span>
        <span style={{ fontFamily: "var(--mono)", fontSize: 16, fontWeight: 700, color: v < 0 ? "var(--accent-warm)" : "var(--text)" }}>
          {v}
        </span>
      </div>
    );
    return (
      <div
        className="hlj-panel"
        title={`Playing to ${state.targetScore}`}
        style={{ display: "flex", alignItems: "center", gap: 8, padding: "4px 10px", height: 36, borderRadius: 12, boxShadow: "3px 3px 0 var(--hard)" }}
      >
        {cell(teamShort(us, localSeat), state.score[us])}
        <div style={{ width: 2, alignSelf: "stretch", background: "var(--rule-soft)" }} />
        {cell(teamShort(them, localSeat), state.score[them])}
      </div>
    );
  }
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
    <div
      className={`flex items-center rounded-md bg-black/40 text-white text-sm ${
        compact ? "gap-2 px-2 h-9 leading-tight" : "gap-4 px-3 py-2"
      }`}
    >
      {col(us)}
      <div className={`opacity-50 ${compact ? "text-[10px]" : "text-xs"}`}>to {state.targetScore}</div>
      {col(them)}
    </div>
  );
}
