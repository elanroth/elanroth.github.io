import type { Action, Bid, GameState, Seat } from "../../engine/types";
import { lowestBid, standingBid } from "../../engine/rules";
import { displayName } from "./names";
import type { Hint } from "./SkinProps";

export function BidPanel({
  state,
  localSeat,
  dispatch,
  variant = "classic",
  compact = false,
  hints,
  verdict,
}: {
  state: GameState;
  localSeat: Seat;
  dispatch: (a: Action) => void;
  variant?: "classic" | "forge";
  // Phone layout: touch-sized bid buttons.
  compact?: boolean;
  // The solver's value for each bid ("pass", "2".."5"), shown under its button.
  // An empty object keeps the row's space while the solver is still thinking.
  hints?: Record<string, Hint>;
  // "Reveal after": once you have bid, your bid's note turns green (right) or
  // red, and when it was wrong the right bid's note says "best" in green.
  // null keeps the notes' row empty until then.
  verdict?: { pick: string; best: string; right: boolean } | null;
}) {
  if (state.phase.kind !== "bidding") return null;
  const turn = state.phase.turn;
  const isMyTurn = turn === localSeat;
  const priorBids = state.phase.bids;
  // The dealer, bidding last, may take the bid at the number it stands at.
  const lowest = lowestBid(priorBids, localSeat, state.dealerSeat);

  const standing = standingBid(priorBids);
  const canTake = isMyTurn && localSeat === state.dealerSeat && standing >= 2;

  const allPassed = Object.values(priorBids).every((b) => b === "pass");
  const isDealerStuck =
    localSeat === state.dealerSeat &&
    Object.keys(priorBids).length === 3 &&
    allPassed;

  const buttons: Bid[] = ["pass", 2, 3, 4, 5];
  const seatOrder: Seat[] = ["N", "E", "S", "W"];
  const startIdx = (seatOrder.indexOf(state.dealerSeat) + 1) % 4;
  const bidOrder = [0, 1, 2, 3].map((i) => seatOrder[(startIdx + i) % 4]);

  if (variant === "forge") {
    return (
      <div className="hlj-panel" style={{ minWidth: 300 }}>
        <div className="hlj-panel-head">
          <h3>{isMyTurn ? "Your bid" : `Waiting on ${displayName(state, turn, localSeat)}`}</h3>
          <span className="hlj-count">{state.dealerSeat === localSeat ? "you deal" : `${displayName(state, state.dealerSeat, localSeat)} deals`}</span>
        </div>
        <div className="hlj-panel-body" style={{ display: "flex", flexDirection: "column", gap: 10, alignItems: "center" }}>
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", gap: 10, fontFamily: "var(--mono)", fontSize: 12 }}>
            {bidOrder.map((s) => {
              const b = priorBids[s];
              return (
                <span key={s} style={{ color: s === turn ? "var(--hi)" : "var(--muted)", fontWeight: s === turn ? 700 : 400 }}>
                  {displayName(state, s, localSeat)} {b === undefined ? "·" : b === "pass" ? "pass" : b}
                </span>
              );
            })}
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            {buttons.map((b) => {
              const isPass = b === "pass";
              const tooLow = !isPass && (b as number) < lowest;
              const disabled = !isMyTurn || tooLow || (isPass && isDealerStuck);
              const key = String(b);
              const mark = !verdict
                ? null
                : key === verdict.pick
                  ? { text: verdict.right ? "✓ you" : "you", cls: verdict.right ? "best" : "wrong", role: "pick" }
                  : !verdict.right && key === verdict.best
                    ? { text: "best", cls: "best", role: "best" }
                    : null;
              const hint = disabled ? undefined : hints?.[key];
              return (
                <div key={String(b)}>
                  <button
                    disabled={disabled}
                    onClick={() => dispatch({ type: "BID", seat: localSeat, bid: b })}
                    data-testid={`hlj-bid-${b}`}
                    className={`hlj-btn ${isPass ? "" : "hlj-btn--solid"}`}
                    style={{ fontFamily: isPass ? undefined : "var(--mono)", minWidth: isPass ? 64 : 40 }}
                  >
                    {isPass ? "Pass" : `${b}`}
                  </button>
                  {mark ? (
                    <div className={`hlj-bid-hint hlj-bid-hint--${mark.cls}`} data-testid={`hlj-bid-hint-${b}`} data-review={mark.role}>
                      {mark.text}
                    </div>
                  ) : (
                    (hints || verdict !== undefined) && (
                      <div className={`hlj-bid-hint ${hint ? `hlj-bid-hint--${hint.tone}` : ""}`} data-testid={`hlj-bid-hint-${b}`}>
                        {hint ? hint.text : "\u00a0"}
                      </div>
                    )
                  )}
                </div>
              );
            })}
          </div>
          {isDealerStuck && (
            <div style={{ fontSize: 11, color: "var(--accent-warm)" }}>Dealer is stuck — must bid at least 2.</div>
          )}
          {canTake && (
            <div style={{ fontSize: 11, color: "var(--muted)" }} data-testid="hlj-dealer-take">
              You deal, so you may take it at {standing}.
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={`flex flex-col items-center gap-2 rounded-lg text-white ${compact ? "p-2 bg-black/55" : "p-3 bg-black/30"}`}>
      <div className="text-xs uppercase tracking-wider opacity-70">
        {isMyTurn ? "Your bid" : `Waiting on ${displayName(state, turn, localSeat)}`}
      </div>
      <div className="flex gap-2">
        {buttons.map((b) => {
          const isPass = b === "pass";
          const tooLow = !isPass && (b as number) < lowest;
          const disabled =
            !isMyTurn || tooLow || (isPass && isDealerStuck);
          return (
            <button
              key={String(b)}
              disabled={disabled}
              onClick={() => dispatch({ type: "BID", seat: localSeat, bid: b })}
                  data-testid={`hlj-bid-${b}`}
              className={`${compact ? "min-w-[44px] px-3.5 py-2.5 text-base" : "px-3 py-1 text-sm"} rounded-md font-semibold ${
                disabled ? "bg-slate-700 text-slate-400" : "bg-amber-400 text-slate-900 hover:bg-amber-300"
              }`}
            >
              {isPass ? "Pass" : `${b}`}
            </button>
          );
        })}
      </div>
      {isDealerStuck && (
        <div className="text-[11px] opacity-70">Dealer is stuck — must bid at least 2.</div>
      )}
      {canTake && <div className="text-[11px] opacity-70">You deal, so you may take it at {standing}.</div>}
    </div>
  );
}
