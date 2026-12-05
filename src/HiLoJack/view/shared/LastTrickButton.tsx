import { useState } from "react";
import type { GameState, Seat } from "../../engine/types";
import { CardFace } from "./Card";
import { displayName } from "./names";

// Per §3 of EXECPLAN: only the immediately preceding trick is ever visible.
// Hover/press to reveal; release/un-hover to hide. Hidden entirely if lastTrick is null.
export function LastTrickButton({
  state,
  localSeat = "S",
  variant = "classic",
  compact = false,
  short = false,
}: {
  state: GameState;
  localSeat?: Seat;
  variant?: "classic" | "forge";
  // Phone layout: a 36px-tall button that lines up with the top bar.
  compact?: boolean;
  short?: boolean; // very narrow phones: "Last" so the top bar fits
}) {
  const forge = variant === "forge";
  // Mouse: hovering the button (or the open popover) reveals the trick; moving
  // away hides it; clicks change nothing. Touch has no hover, so a tap toggles.
  const [hover, setHover] = useState(false);
  const [pinned, setPinned] = useState(false);
  if (!state.lastTrick) return null;
  const open = hover || pinned;
  return (
    <div
      className="relative"
      onPointerEnter={(e) => {
        if (e.pointerType === "mouse") setHover(true);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === "mouse") setHover(false);
      }}
    >
      <button
        type="button"
        aria-expanded={open}
        onPointerUp={(e) => {
          if (e.pointerType === "touch" || e.pointerType === "pen") setPinned((p) => !p);
        }}
        className={
          forge
            ? `hlj-btn ${compact ? "hlj-btn--sm" : ""}`
            : `${compact ? "px-3 h-9" : "px-2 py-1"} text-xs rounded-md bg-amber-300 text-slate-900 font-semibold shadow`
        }
      >
        {short ? "last" : "last trick"}
      </button>
      {open && (
        // pt-2 (not margin) keeps the gap under the button inside the hover area.
        <div className="absolute right-0 top-full pt-2 z-50">
        <div
          className={
            forge
              ? "hlj-panel"
              : "p-2 rounded-md bg-black/85 text-white shadow-lg flex items-center gap-2"
          }
          style={forge ? { display: "flex", alignItems: "center", gap: 10, padding: 12 } : undefined}
        >
          {state.lastTrick.cards.map((p, i) => (
            <div key={i} className="flex flex-col items-center">
              <div className="text-[10px] opacity-70">{displayName(state, p.seat, localSeat)}</div>
              <CardFace card={p.card} size="sm" variant={variant} />
            </div>
          ))}
          <div className="text-[10px] opacity-70 ml-2">won by {displayName(state, state.lastTrick.winner, localSeat)}</div>
        </div>
        </div>
      )}
    </div>
  );
}
