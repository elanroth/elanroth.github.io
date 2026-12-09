// Skin B — "Forge". Elan's forge design system (paper + purple glow, white
// surfaces with a 2px ink border and an offset purple hard shadow, accent-soft
// section heads, Fraunces / Inter / JetBrains Mono). Table geometry:
// you at the bottom, partner across, opponents left/right with rotated
// backs. Shared components are reused with variant="forge".

import { useEffect, type CSSProperties } from "react";
import type { Card as CardT, GameState, Phase, Seat, Suit } from "../engine/types";
import { SEATS, nextSeatCW, partnerOf, teamOf } from "../engine/types";
import { legalPlays, rankValue } from "../engine/rules";
import { CardFace } from "./shared/Card";
import { BidPanel } from "./shared/BidPanel";
import { ScoreBoard } from "./shared/ScoreBoard";
import { LastTrickButton } from "./shared/LastTrickButton";
import { relPos, rotationFor } from "./shared/orientation";
import type { Hints, SkinProps, SolverReview } from "./shared/SkinProps";
import { displayName, initialOf, teamMembers, teamShort } from "./shared/names";
import { useForgeTheme } from "./forgeTheme";
import { handStep, useViewport, type Viewport, CORNER_SCORE_LEFT, cornerMode } from "./shared/useViewport";

const SUIT_GLYPH: Record<Suit, string> = { C: "♣", D: "♦", H: "♥", S: "♠" };
const FONT_HREF =
  "https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,400;9..144,600;9..144,700;9..144,800&family=Inter:wght@400;600;700;800&family=JetBrains+Mono:wght@400;600;700&display=swap";

// Scoped to .hlj-forge so nothing leaks into the site or the other skin.
export const FORGE_CSS = `
/* Palette defined once as variables; dark mode only swaps values. */
.hlj-forge {
  --paper: #fbfaf6; --paper-2: #fdfcf8; --glow: #e9e1f6; --glow-mid: rgba(233,225,246,.55); --glow-0: rgba(233,225,246,0);
  --surface: #fff; --surface-head: #e7e1f3;
  --ink: #0d0d0d; --text: #0d0d0d; --muted: #7a7468; --rule-soft: #d4cfc0;
  --accent: #4a3590; --accent-dark: #291d5f; --accent-soft: #e7e1f3; --accent-hi: #b9a8ec;
  --accent-warm: #c2410c;
  --hi: #4a3590;            /* emphasis text: active seat, bids */
  --label: #291d5f;         /* section-head labels */
  --hard: #4a3590;          /* offset hard shadow */
  --btn-fg: #291d5f; --btn-border: #4a3590; --btn-solid-bg: #4a3590; --btn-solid-fg: #fff; --btn-solid-hover: #291d5f;
  --legal: #4a3590;         /* ring on legal cards */
  --card-face: #fff; --card-border: #0d0d0d; --card-shadow: #4a3590;
  --felt-border: #b9a8ec; --felt-fill: rgba(255,255,255,.7);
  --seat-shadow: #d4cfc0;
  --shadow-amb: rgba(41, 29, 95, 0.2);
  --serif: "Fraunces", "Iowan Old Style", Charter, Georgia, serif;
  --sans: "Inter", -apple-system, system-ui, sans-serif;
  --mono: "JetBrains Mono", "SF Mono", ui-monospace, Menlo, monospace;
  --radius: 16px;
}
.hlj-forge[data-theme="dusk"] {
  --paper: #e6e1ee; --paper-2: #ebe7f2; --glow: #d6c9ef; --glow-mid: rgba(200,184,236,.6); --glow-0: rgba(200,184,236,0);
  --surface: #f4f1f8; --surface-head: #ddd5ec;
  --ink: #2a2440; --text: #241f33; --muted: #6a6480; --rule-soft: #c9c2d8;
  --hi: #4a3590; --label: #291d5f; --hard: #4a3590;
  --btn-fg: #291d5f; --btn-border: #4a3590; --btn-solid-bg: #4a3590; --btn-solid-fg: #fff; --btn-solid-hover: #291d5f;
  --legal: #4a3590;
  --card-face: #fff; --card-border: #2a2440; --card-shadow: #4a3590;
  --felt-border: #a99bd0; --felt-fill: rgba(244,241,248,.6);
  --seat-shadow: #c9c2d8;
  --shadow-amb: rgba(41, 29, 95, 0.25);
}
.hlj-forge[data-theme="dark"] {
  --paper: #15131c; --paper-2: #1a1724; --glow: #3a2d63; --glow-mid: rgba(74,53,144,.35); --glow-0: rgba(74,53,144,0);
  --surface: #1f1b2a; --surface-head: #2c2540;
  --ink: #ece9f5; --text: #ece9f5; --muted: #a39db4; --rule-soft: #3a3450;
  --accent-warm: #ea580c;
  --hi: #b9a8ec;
  --label: #b9a8ec;
  --hard: #b9a8ec;
  --btn-fg: #e7e1f3; --btn-border: #b9a8ec; --btn-solid-bg: #b9a8ec; --btn-solid-fg: #15131c; --btn-solid-hover: #e7e1f3;
  --legal: #b9a8ec;
  --card-face: #fff; --card-border: #0d0d0d; --card-shadow: #b9a8ec;
  --felt-border: #4a3f6b; --felt-fill: rgba(74,53,144,.18);
  --seat-shadow: #3a3450;
  --shadow-amb: rgba(0, 0, 0, 0.45);
}
.hlj-forge {
  background-color: var(--paper);
  background-image:
    radial-gradient(1100px 720px at 50% 46%, var(--glow) 0%, var(--glow-mid) 36%, var(--glow-0) 66%),
    linear-gradient(180deg, var(--paper-2) 0%, var(--paper) 46%);
  color: var(--text);
  font-family: var(--sans);
  -webkit-font-smoothing: antialiased;
  transition: background-color .2s ease;
}
.hlj-forge .hlj-panel {
  background: var(--surface); border: 2px solid var(--ink); border-radius: var(--radius);
  box-shadow: 5px 5px 0 var(--hard), 9px 11px 24px -8px var(--shadow-amb);
  overflow: hidden; color: var(--text);
}
.hlj-forge .hlj-panel-head {
  display: flex; align-items: center; gap: 10px; padding: 8px 14px;
  background: var(--surface-head); border-bottom: 2px solid var(--ink);
}
.hlj-forge .hlj-panel-head h3, .hlj-forge .hlj-label {
  font-family: var(--sans); font-size: 11px; letter-spacing: .2em; text-transform: uppercase;
  font-weight: 800; color: var(--label); margin: 0;
}
.hlj-forge .hlj-label { font-size: 10px; letter-spacing: .16em; }
.hlj-forge .hlj-count {
  font-family: var(--mono); font-size: 11px; color: var(--label); background: var(--surface);
  border: 1px solid var(--accent-hi); border-radius: 999px; padding: 1px 8px; margin-left: auto; white-space: nowrap;
}
.hlj-forge .hlj-panel-body { padding: 12px 14px; }
.hlj-forge .hlj-btn {
  font-family: var(--sans); font-size: 11px; font-weight: 700; letter-spacing: .1em; text-transform: uppercase;
  color: var(--btn-fg); background: var(--surface); border: 1.5px solid var(--btn-border); border-radius: 999px;
  padding: 6px 14px; cursor: pointer; transition: background .12s, color .12s;
}
.hlj-forge .hlj-btn:hover:not(:disabled) { background: var(--btn-solid-bg); color: var(--btn-solid-fg); }
.hlj-forge .hlj-btn--solid { background: var(--btn-solid-bg); color: var(--btn-solid-fg); }
.hlj-forge .hlj-btn--solid:hover:not(:disabled) { background: var(--btn-solid-hover); }
.hlj-forge .hlj-btn:disabled { opacity: .4; cursor: not-allowed; }
.hlj-forge .hlj-hint {
  position: absolute; left: 50%; top: -9px; transform: translateX(-50%); z-index: 2; pointer-events: none;
  font-family: var(--mono); font-size: 10px; font-weight: 700; line-height: 1; white-space: nowrap;
  padding: 3px 6px; border-radius: 999px; border: 1.5px solid #0d0d0d; color: #0d0d0d; background: #fde68a;
}
.hlj-forge .hlj-hint--best { background: #86efac; }
.hlj-forge .hlj-hint--worse { background: #fda4af; }
.hlj-forge .hlj-bid-hint { font-family: var(--mono); font-size: 11px; font-weight: 700; text-align: center; margin-top: 3px; color: var(--muted); }
.hlj-forge .hlj-bid-hint--best { color: #15803d; }
.hlj-forge .hlj-bid-hint--worse { color: var(--accent-warm); }
.hlj-forge[data-theme="dark"] .hlj-bid-hint--best { color: #86efac; }
.hlj-forge .hlj-bid-hint--wrong { color: #dc2626; }
.hlj-forge[data-theme="dark"] .hlj-bid-hint--wrong { color: #fca5a5; }
/* "Reveal after": a ring round the card you played (green right, red wrong) or
   the right card in your hand. It pulses three times, then stays. Drawn over
   the card's own rings (legal, trick winner) so it is never hidden by them. */
.hlj-forge .hlj-review { position: relative; }
.hlj-forge .hlj-review::after {
  content: ""; position: absolute; inset: -5px; border-radius: inherit; pointer-events: none; z-index: 3;
  border: 3px solid var(--rev); animation: hljReviewPulse 500ms ease-in-out 3;
}
.hlj-forge .hlj-review--right { --rev: #16a34a; --rev-glow: rgba(22, 163, 74, .75); }
.hlj-forge .hlj-review--wrong { --rev: #dc2626; --rev-glow: rgba(220, 38, 38, .75); }
@keyframes hljReviewPulse {
  0%, 100% { box-shadow: 0 0 0 0 var(--rev-glow); }
  50% { box-shadow: 0 0 18px 7px var(--rev-glow); }
}
@media (prefers-reduced-motion: reduce) { .hlj-forge .hlj-review::after { animation: none; } }
.hlj-forge .hlj-verdict {
  display: inline-block; font-family: var(--sans); font-size: 13px; font-weight: 700; line-height: 1.3;
  padding: 4px 12px; border-radius: 12px; border: 2px solid var(--ink); text-align: center;
  background: var(--surface); color: var(--muted); box-shadow: 2px 2px 0 var(--seat-shadow);
}
.hlj-forge .hlj-verdict--right { background: #dcfce7; color: #14532d; border-color: #16a34a; box-shadow: 2px 2px 0 #16a34a; }
.hlj-forge .hlj-verdict--wrong { background: #fee2e2; color: #7f1d1d; border-color: #dc2626; box-shadow: 2px 2px 0 #dc2626; }
.hlj-forge.hlj-compact .hlj-verdict { font-size: 12px; padding: 3px 10px; }
.hlj-forge .hlj-forge-card--click:hover { transform: translateY(-8px); }
.hlj-forge .hlj-seat {
  display: inline-flex; align-items: center; gap: 8px; background: var(--surface); border: 2px solid var(--ink);
  border-radius: 999px; padding: 3px 12px 3px 4px; box-shadow: 3px 3px 0 var(--seat-shadow);
  font-family: var(--serif); font-weight: 600; font-size: 15px; white-space: nowrap; color: var(--text);
}
.hlj-forge .hlj-seat-tag {
  font-family: var(--serif); font-size: 12px; font-weight: 700; border-radius: 999px; width: 22px; height: 22px;
  display: inline-flex; align-items: center; justify-content: center;
  background: var(--surface-head); color: var(--label); border: 1px solid var(--accent-hi);
}
.hlj-forge .hlj-seat--active { box-shadow: 3px 3px 0 var(--hard); border-color: var(--hi); }
.hlj-forge .hlj-seat--active .hlj-seat-tag { background: var(--hi); color: var(--surface); border-color: var(--hi); }
.hlj-forge .hlj-seat-bid { font-family: var(--mono); font-size: 12px; color: var(--hi); font-weight: 700; }
.hlj-forge .hlj-trump {
  display: inline-flex; align-items: center; gap: 8px; background: var(--accent-warm); color: #fff;
  border: 2px solid var(--ink); border-radius: 999px; padding: 4px 14px; box-shadow: 3px 3px 0 var(--ink);
  font-family: var(--sans); font-size: 11px; font-weight: 800; letter-spacing: .18em; text-transform: uppercase;
}
.hlj-forge .hlj-trump b { font-size: 20px; letter-spacing: 0; line-height: 1; }
.hlj-forge .hlj-felt {
  border: 2px dashed var(--felt-border); border-radius: 50%;
  background: radial-gradient(ellipse at center, var(--felt-fill) 0%, var(--glow-mid) 70%, var(--glow-0) 100%);
}
/* Phone layout: smaller seat tags, touch-sized buttons, panels never wider than the screen. */
.hlj-forge.hlj-compact .hlj-panel { min-width: 0 !important; max-width: calc(100vw - 20px); }
.hlj-forge.hlj-compact .hlj-btn { padding: 11px 15px; font-size: 12px; }
.hlj-forge.hlj-compact .hlj-btn.hlj-btn--sm { padding: 0 11px; height: 36px; font-size: 10px; white-space: nowrap; }
.hlj-forge.hlj-compact .hlj-seat { font-size: 13px; gap: 5px; padding: 2px 9px 2px 3px; box-shadow: 2px 2px 0 var(--seat-shadow); }
.hlj-forge.hlj-compact .hlj-seat--active { box-shadow: 2px 2px 0 var(--hard); }
.hlj-forge.hlj-compact .hlj-seat-tag { width: 18px; height: 18px; font-size: 10px; }
.hlj-forge.hlj-compact .hlj-seat-bid { font-size: 11px; }
.hlj-forge.hlj-compact .hlj-trump { padding: 0 10px; height: 36px; gap: 5px; font-size: 9px; letter-spacing: .12em; box-shadow: 2px 2px 0 var(--ink); }
.hlj-forge.hlj-compact .hlj-panel-body { padding: 10px 12px; }
@media (hover: none) { .hlj-forge .hlj-forge-card--click:hover { transform: none; } }
/* Corner buttons (back arrow, Settings, phone menu): the same ink-bordered pills as the seat tags. */
.hlj-forge .hlj-corner-btn {
  display: inline-flex; align-items: center; gap: 6px; height: 32px; padding: 0 12px;
  font-family: var(--sans); font-size: 11px; font-weight: 800; letter-spacing: .12em; text-transform: uppercase;
  line-height: 1; white-space: nowrap; cursor: pointer;
  color: var(--label); background: var(--surface); border: 2px solid var(--ink); border-radius: 999px;
  box-shadow: 2px 2px 0 var(--hard); transition: background .12s;
}
.hlj-forge .hlj-corner-btn:hover { background: var(--surface-head); }
.hlj-forge .hlj-corner-btn:active { transform: translate(1px, 1px); box-shadow: 1px 1px 0 var(--hard); }
.hlj-forge .hlj-corner-btn .hlj-corner-glyph { font-size: 15px; letter-spacing: 0; }
.hlj-forge .hlj-corner-btn--icon { width: 34px; height: 34px; padding: 0; justify-content: center; }
.hlj-forge .hlj-corner-btn--icon .hlj-corner-glyph { font-size: 17px; }
/* Forge palette without the page background (used by overlays such as the hand reveal). */
.hlj-forge.hlj-bare { background: transparent; background-image: none; }
@keyframes hljForgeIn { from { opacity: 0; transform: scale(.92); } to { opacity: 1; transform: scale(1); } }
.hlj-forge .hlj-played { animation: hljForgeIn 180ms ease-out; }
`;

export function useForgeFonts() {
  useEffect(() => {
    if (typeof document === "undefined") return;
    if (document.querySelector(`link[data-hlj-forge-fonts]`)) return;
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = FONT_HREF;
    link.setAttribute("data-hlj-forge-fonts", "1");
    document.head.appendChild(link);
  }, []);
}

// ---------- helpers ----------

const PLAYED_POS: Record<"bottom" | "top" | "left" | "right", CSSProperties> = {
  bottom: { left: "50%", top: "68%" },
  top: { left: "50%", top: "32%" },
  left: { left: "33%", top: "50%" },
  right: { left: "67%", top: "50%" },
};


function currentTrump(phase: Phase): Suit | null {
  if (phase.kind === "playing" || phase.kind === "scoring") return phase.trump;
  return null;
}

function nextToPlay(phase: Phase): Seat | null {
  if (phase.kind !== "playing") return null;
  const played = phase.trick.cards;
  if (played.length === 4) return null;
  if (played.length === 0) return phase.trick.leader;
  return nextSeatCW(played[played.length - 1].seat);
}

function activeSeat(state: GameState): Seat | null {
  const p = state.phase;
  if (p.kind === "bidding") return p.turn;
  if (p.kind === "playing") return nextToPlay(p);
  return null;
}

const SUIT_DISPLAY_ORDER: Record<Suit, number> = { C: 0, D: 1, S: 2, H: 3 };
function sortedForDisplay(cards: CardT[]): CardT[] {
  return [...cards].sort(
    (a, b) => SUIT_DISPLAY_ORDER[a.suit] - SUIT_DISPLAY_ORDER[b.suit] || rankValue(a.rank) - rankValue(b.rank),
  );
}

const cardKey = (c: CardT) => `${c.suit}${c.rank}`;
// Corner radius of the Forge card faces (shared/Card.tsx FORGE_DIMS), for the review ring.
const CARD_RADIUS = { xs: 8, sm: 10, md: 12, lg: 16 } as const;

// "Reveal after": the verdict on your last move, in a line of plain words.
function VerdictLine({ review }: { review: SolverReview }) {
  return (
    <div
      className={`hlj-verdict ${review.state === "checking" ? "" : `hlj-verdict--${review.state}`}`}
      data-testid="hlj-solver-verdict"
      data-verdict={review.state}
      role="status"
      aria-live="polite"
    >
      {review.text}
    </div>
  );
}

// ---------- sub-components ----------

function SeatTag({
  state,
  seat,
  localSeat,
  active,
  stacked,
}: {
  state: GameState;
  seat: Seat;
  localSeat: Seat;
  active: boolean;
  // Phone side seats: the bid / pitching note goes under the name, so the tag
  // stays narrow enough to leave the table clear.
  stacked?: boolean;
}) {
  const p = state.phase;
  let note: string | null = null;
  if (p.kind === "bidding" && p.bids[seat] !== undefined) {
    const b = p.bids[seat];
    note = b === "pass" ? "pass" : `bid ${b}`;
  } else if ((p.kind === "playing" || p.kind === "scoring") && p.pitcher === seat) {
    note = `pitching ${p.bid}`;
  }
  const isDealer = state.dealerSeat === seat && p.kind !== "lobby";
  if (stacked) {
    return (
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 3 }}>
        <div className={`hlj-seat ${active ? "hlj-seat--active" : ""}`}>
          <span className="hlj-seat-tag">{initialOf(state, seat, localSeat)}</span>
          <span>{displayName(state, seat, localSeat)}</span>
        </div>
        {(isDealer || note) && (
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", lineHeight: 1.25 }}>
            {isDealer && <span className="hlj-label" style={{ fontSize: 9 }}>dealer</span>}
            {note && <span className="hlj-seat-bid">{note}</span>}
          </div>
        )}
      </div>
    );
  }
  return (
    <div className={`hlj-seat ${active ? "hlj-seat--active" : ""}`}>
      <span className="hlj-seat-tag">{initialOf(state, seat, localSeat)}</span>
      <span>{displayName(state, seat, localSeat)}</span>
      {isDealer && (
        <span className="hlj-label" style={{ fontSize: 9 }}>dealer</span>
      )}
      {note && <span className="hlj-seat-bid">{note}</span>}
    </div>
  );
}

function PartnerHand({ count }: { count: number }) {
  return (
    <div
      style={{
        display: "flex",
        transform: "perspective(800px) rotateX(35deg) scale(0.9)",
        transformOrigin: "50% 100%",
      }}
    >
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} style={{ marginLeft: i ? -14 : 0 }}>
          <CardFace variant="forge" size="sm" faceDown />
        </div>
      ))}
    </div>
  );
}

// Opponents' backs: landscape (rotated 90°) cards in a vertical stack.
function SideHand({ count, side, compact }: { count: number; side: "left" | "right"; compact?: boolean }) {
  const tilt = side === "left" ? 18 : -18;
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          style={{
            width: compact ? 48 : 62,
            height: compact ? 19 : 26,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            transform: `perspective(420px) rotateY(${tilt}deg)`,
          }}
        >
          <div style={{ transform: "rotate(90deg)" }}>
            <CardFace variant="forge" size={compact ? "xs" : "sm"} faceDown />
          </div>
        </div>
      ))}
    </div>
  );
}

function LocalHand({
  state,
  localSeat,
  dispatch,
  vp,
  hints,
  review,
}: {
  state: GameState;
  localSeat: Seat;
  dispatch: SkinProps["dispatch"];
  vp: Viewport;
  hints?: Hints;
  review?: SolverReview | null;
}) {
  const raw = state.hands[localSeat] ?? [];
  // Large cards overlap as much as needed to fit a phone's width; a landscape
  // phone has no height to spare, so it gets medium cards.
  const size = vp.short ? "md" : "lg";
  const cardW = vp.short ? 62 : 84;
  const step = handStep(raw.length, cardW, cardW - 10, vp.w - 56);
  const deg = vp.compact ? 3 : 4;
  const hand = sortedForDisplay(raw);
  const phase = state.phase;
  const myTurn = phase.kind === "playing" && nextToPlay(phase) === localSeat;
  const trump = currentTrump(phase);
  const legal =
    myTurn && phase.kind === "playing" && trump ? legalPlays(raw, phase.trick.cards, trump) : raw;
  const legalSet = new Set(legal.map(cardKey));
  return (
    <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "center" }}>
      {hand.map((card, i) => {
        const playable = myTurn && legalSet.has(cardKey(card));
        const isBest = !!review?.best && cardKey(review.best) === cardKey(card);
        const mid = (hand.length - 1) / 2;
        const off = i - mid;
        return (
          <div
            key={cardKey(card)}
            data-testid={`hlj-card-${card.rank}${card.suit}`}
            data-playable={playable ? "1" : "0"}
            style={{
              marginLeft: i ? step - cardW : 0,
              transform: `translateY(${Math.abs(off) * 4}px) rotate(${off * deg}deg)`,
              transformOrigin: "50% 120%",
              zIndex: i,
              position: "relative",
            }}
          >
            {/* The solver's note on this card. It sits on the card's top edge:
                above it, a fanned neighbour would cover it. */}
            {playable && hints?.cards?.[cardKey(card)] && (
              <div className={`hlj-hint hlj-hint--${hints.cards[cardKey(card)].tone}`} data-testid={`hlj-hint-${card.rank}${card.suit}`}>
                {hints.cards[cardKey(card)].text}
              </div>
            )}
            {/* "Reveal after": the card you should have played. */}
            {isBest && (
              <div className="hlj-hint hlj-hint--best" data-testid={`hlj-review-best-${card.rank}${card.suit}`}>
                best
              </div>
            )}
            <div
              className={isBest ? "hlj-review hlj-review--right" : undefined}
              data-review={isBest ? "best" : undefined}
              style={{ borderRadius: CARD_RADIUS[size] + 5 }}
            >
              <CardFace
                variant="forge"
                size={size}
                card={card}
                highlight={playable}
                disabled={myTurn && !playable}
                onClick={playable ? () => dispatch({ type: "PLAY_CARD", seat: localSeat, card }) : undefined}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

// A landscape phone's trick area is too short for medium cards: they cover
// each other (your own card disappears under your partner's).
function PlayedTrick({
  state,
  localSeat,
  short,
  review,
}: {
  state: GameState;
  localSeat: Seat;
  short?: boolean;
  review?: SolverReview | null;
}) {
  if (state.phase.kind !== "playing") return null;
  const { cards, winner } = state.phase.trick;
  return (
    <>
      {cards.map((p) => {
        const pos = relPos(p.seat, localSeat);
        const size = short ? "sm" : "md";
        const judged =
          review?.played && p.seat === localSeat && cardKey(review.played.card) === cardKey(p.card) ? review.played : null;
        return (
          <div
            key={`${p.seat}-${cardKey(p.card)}`}
            style={{ position: "absolute", ...PLAYED_POS[pos], transform: "translate(-50%, -50%)" }}
          >
            <div className="hlj-played" style={{ transform: `rotate(${rotationFor(p.seat, localSeat)}deg)` }}>
              {/* "Reveal after": your card flashes green (best) or red. */}
              <div
                className={judged ? `hlj-review hlj-review--${judged.right ? "right" : "wrong"}` : undefined}
                data-testid={judged ? "hlj-review-played" : undefined}
                data-review={judged ? (judged.right ? "right" : "wrong") : undefined}
                style={{ borderRadius: CARD_RADIUS[size] + 5 }}
              >
                <CardFace variant="forge" size={size} card={p.card} highlight={winner === p.seat} />
              </div>
            </div>
          </div>
        );
      })}
    </>
  );
}

function CenterPanel({
  state,
  localSeat,
  dispatch,
  onNewGame,
}: {
  state: GameState;
  localSeat: Seat;
  dispatch: SkinProps["dispatch"];
  onNewGame?: () => void;
}) {
  const p = state.phase;
  if (p.kind === "playing" && p.trump === null) {
    return (
      <div className="hlj-panel" style={{ maxWidth: "min(320px, calc(100vw - 130px))" }}>
        <div className="hlj-panel-head"><h3>Opening lead</h3><span className="hlj-count">bid {p.bid}</span></div>
        <div className="hlj-panel-body" style={{ fontFamily: "var(--serif)", fontSize: 16, textAlign: "center" }}>
          {p.pitcher === localSeat
            ? "You won the bid. Lead a card — its suit becomes trump."
            : `${displayName(state, p.pitcher, localSeat)} is leading; their card sets trump.`}
        </div>
      </div>
    );
  }
  if (p.kind === "scoring") {
    const { deltas, pitcher, bid, pitcherMadeBid, applied } = p;
    const cell = (t: "NS" | "EW") => (
      <div style={{ textAlign: "center", minWidth: 70 }}>
        <div className="hlj-label">{teamShort(t, localSeat)}</div>
        <div style={{ fontFamily: "var(--mono)", fontSize: 30, fontWeight: 700, color: deltas[t] < 0 ? "var(--accent-warm)" : deltas[t] > 0 ? "var(--hi)" : "var(--muted)" }}>
          {deltas[t] > 0 ? "+" : ""}
          {deltas[t]}
        </div>
      </div>
    );
    return (
      <div className="hlj-panel" style={{ minWidth: 300 }}>
        <div className="hlj-panel-head"><h3>Hand complete</h3><span className="hlj-count">{pitcher === localSeat ? "you" : displayName(state, pitcher, localSeat)} bid {bid}</span></div>
        <div className="hlj-panel-body" style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 10 }}>
          <div style={{ fontFamily: "var(--serif)", fontSize: 17 }}>
            {teamOf(pitcher) === teamOf(localSeat) ? "We" : "They"} {pitcherMadeBid ? "made it" : "were set"}
          </div>
          <div style={{ display: "flex", gap: 24 }}>{cell("NS")}{cell("EW")}</div>
          <button
            className="hlj-btn hlj-btn--solid"
            onClick={() => dispatch(applied ? { type: "START_HAND" } : { type: "SCORE_HAND" })}
          >
            {applied ? "Next hand →" : "Apply score →"}
          </button>
        </div>
      </div>
    );
  }
  if (p.kind === "gameOver") {

    return (
      <div className="hlj-panel" style={{ minWidth: 320 }}>
        <div className="hlj-panel-head"><h3>Game over</h3><span className="hlj-count">{state.handsPlayed} hands</span></div>
        <div className="hlj-panel-body" style={{ textAlign: "center" }}>
          <div style={{ fontFamily: "var(--serif)", fontSize: 34, fontWeight: 800, color: "var(--label)" }}>
            {teamOf(localSeat) === p.winner ? "We win" : "They win"}
          </div>
          <div style={{ fontFamily: "var(--serif)", fontSize: 15, color: "var(--muted)" }}>
            {teamMembers(state, p.winner, localSeat)}
          </div>
          <div style={{ fontFamily: "var(--mono)", fontSize: 18, marginTop: 8 }}>
            {teamShort(teamOf(localSeat), localSeat)} {state.score[teamOf(localSeat)]} – {state.score[teamOf(localSeat) === "NS" ? "EW" : "NS"]} {teamShort(teamOf(localSeat) === "NS" ? "EW" : "NS", localSeat)}
          </div>
          {onNewGame && (
            <button className="hlj-btn hlj-btn--solid" style={{ marginTop: 12 }} onClick={onNewGame} data-testid="hlj-new-game">
              New game →
            </button>
          )}
        </div>
      </div>
    );
  }
  if (p.kind === "lobby") {
    const allSeated = SEATS.every((s) => state.players[s]);
    return (
      <div className="hlj-panel" style={{ minWidth: 280 }}>
        <div className="hlj-panel-head"><h3>Lobby</h3></div>
        <div className="hlj-panel-body" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
          {SEATS.map((s) => (
            <div key={s} style={{ fontFamily: "var(--serif)" }}>
              <span className="hlj-seat-tag">{initialOf(state, s, localSeat)}</span> {state.players[s] ? displayName(state, s, localSeat) : <i style={{ color: "var(--muted)" }}>open</i>}
            </div>
          ))}
          {allSeated && (
            <button className="hlj-btn hlj-btn--solid" style={{ gridColumn: "span 2" }} onClick={() => dispatch({ type: "START_HAND" })}>
              Deal first hand →
            </button>
          )}
        </div>
      </div>
    );
  }
  return null;
}

// ---------- main ----------

export default function SkinBForge({ state, localSeat, dispatch, devPhaseSwitcher, hideHandResult, onNewGame, hints, review }: SkinProps) {
  useForgeFonts();
  const [theme] = useForgeTheme();
  const partner = partnerOf(localSeat);
  const trump = currentTrump(state.phase);
  const active = activeSeat(state);
  const seatAt = {
    top: partner,
    left: SEATS.find((s) => relPos(s, localSeat) === "left") as Seat,
    right: SEATS.find((s) => relPos(s, localSeat) === "right") as Seat,
  };
  const n = (s: Seat) => state.hands[s]?.length ?? 0;
  const vp = useViewport();
  const { compact, short } = vp;
  // Where the verdict line goes, so it covers neither your cards, the trick
  // nor the bid buttons: beside the hand where there is room on either side of
  // it (desktop, a phone held sideways); on a phone held upright the hand fills
  // the width, so on top of the column at the bottom (above the bid panel or
  // the hand), which only grows upward into the free middle of the table.
  const verdictBeside = !compact || short;

  return (
    <div
      className={`hlj-forge relative w-full h-full overflow-hidden select-none ${compact ? "hlj-compact" : ""}`}
      style={{ touchAction: "manipulation" }}
      data-theme={theme}
    >
      <style>{FORGE_CSS}</style>

      {/* table oval */}
      <div className="hlj-felt absolute pointer-events-none" style={compact ? { left: "5%", right: "5%", top: "21%", bottom: "27%" } : { left: "14%", right: "14%", top: "20%", bottom: "24%" }} />

      {/* top-left: score + trump (offset below the fixed SkinPicker) */}
      {/* Phone: one top bar — back and menu buttons (GameChrome), score, trump, last trick. */}
      <div
        className="absolute z-30"
        style={
          compact
            ? { top: 8, left: CORNER_SCORE_LEFT[cornerMode(vp.w)], display: "flex", gap: 6, alignItems: "center" }
            : { top: 52, left: 16, display: "flex", flexDirection: "column", gap: 12, alignItems: "flex-start" }
        }
      >
        <ScoreBoard state={state} localSeat={localSeat} variant="forge" compact={compact} />
        {/* On a narrow phone the top bar (back, menu, score, trump, last trick)
            is wider than the screen and "Last trick" covered the trump suit:
            there the chip drops the word and keeps the (orange) suit, and
            under 400px "Last trick" shortens to "Last". */}
        {trump && (
          <div className="hlj-trump" title="Trump" aria-label={`Trump ${SUIT_GLYPH[trump]}`}>
            {compact && vp.w < 480 ? null : "Trump "}
            <b>{SUIT_GLYPH[trump]}</b>
          </div>
        )}
      </div>

      <div className="absolute z-30" style={compact ? { top: 8, right: 10 } : { top: 16, right: 16 }}>
        <LastTrickButton state={state} localSeat={localSeat} variant="forge" compact={compact} short={compact && vp.w < 400} />
      </div>

      {devPhaseSwitcher}

      {/* partner */}
      <div className="absolute left-1/2 -translate-x-1/2 z-20 flex flex-col items-center gap-2" style={{ top: short ? 10 : compact ? 54 : 14 }}>
        <SeatTag state={state} seat={seatAt.top} localSeat={localSeat} active={active === seatAt.top} />
        {/* A phone held sideways has no room for the partner's card backs. */}
        {!short && <PartnerHand count={n(seatAt.top)} />}
      </div>

      {/* left / right opponents */}
      <div className="absolute -translate-y-1/2 z-20 flex flex-col items-center gap-3" style={compact ? { left: 4, top: "41%" } : { left: 16, top: "50%" }}>
        <SeatTag state={state} seat={seatAt.left} localSeat={localSeat} active={active === seatAt.left} stacked={compact} />
        <SideHand count={n(seatAt.left)} side="left" compact={compact} />
      </div>
      <div className="absolute -translate-y-1/2 z-20 flex flex-col items-center gap-3" style={compact ? { right: 8, top: "41%" } : { right: 16, top: "50%" }}>
        <SeatTag state={state} seat={seatAt.right} localSeat={localSeat} active={active === seatAt.right} stacked={compact} />
        <SideHand count={n(seatAt.right)} side="right" compact={compact} />
      </div>

      {/* played cards. While a full trick waits, this layer goes above the hand
          (z-30): on a short laptop window "Next trick" otherwise sits under the
          cards and can't be seen or pressed. */}
      <div
        className={`absolute inset-0 flex items-center justify-center pointer-events-none ${
          state.phase.kind === "playing" && state.phase.trick.cards.length === 4 ? "z-[35]" : "z-10"
        }`}
      >
        <div className="relative" style={short ? { width: "40%", height: "40%", marginTop: -72 } : compact ? { width: "86%", height: "44%", marginTop: "-12%" } : { width: "56%", height: "52%", marginTop: "-4%" }}>
          <PlayedTrick state={state} localSeat={localSeat} short={short} review={review} />
          {state.phase.kind === "playing" && state.phase.trick.cards.length === 4 && (
            <div className="pointer-events-auto" style={
                short
                  ? { position: "absolute", left: "100%", top: "50%", transform: "translate(16px, -50%)", zIndex: 25, whiteSpace: "nowrap" }
                  : { position: "absolute", left: "50%", top: "calc(68% + 56px)", transform: "translateX(-50%)", zIndex: 25 }
              }>
              {/* The winning card's ring is hard to pick out on the felt: say it. */}
              {state.phase.trick.winner && (
                <div data-testid="hlj-trick-winner" style={{ textAlign: "center", fontFamily: "var(--serif)", fontWeight: 600, fontSize: 14, marginBottom: 6, color: "var(--label)" }}>
                  {state.phase.trick.winner === localSeat
                    ? "You take it"
                    : `${displayName(state, state.phase.trick.winner, localSeat)} takes it`}
                </div>
              )}
              <button className="hlj-btn hlj-btn--solid" onClick={() => dispatch({ type: "RESOLVE_TRICK" })} data-testid="hlj-next-trick">
                Next trick →
              </button>
            </div>
          )}
        </div>
      </div>

      {/* center overlays */}
      <div className="absolute inset-0 flex items-center justify-center z-20 pointer-events-none" style={{ marginTop: "-4%" }}>
        <div className="pointer-events-auto">
          {!(hideHandResult && (state.phase.kind === "scoring" || state.phase.kind === "gameOver")) && (
            <CenterPanel state={state} localSeat={localSeat} dispatch={dispatch} onNewGame={onNewGame} />
          )}
        </div>
      </div>

      {/* you */}
      <div
        className={`absolute left-0 right-0 z-30 flex flex-col items-center ${compact ? "gap-2" : "gap-3"}`}
        style={{ bottom: compact ? "calc(8px + env(safe-area-inset-bottom, 0px))" : 16 }}
      >
        {review && !verdictBeside && <VerdictLine review={review} />}
        {state.phase.kind === "bidding" && (
          <BidPanel
            state={state}
            localSeat={localSeat}
            dispatch={dispatch}
            variant="forge"
            compact={compact}
            hints={hints ? hints.bids ?? {} : undefined}
            verdict={review === undefined ? undefined : review?.bid ?? null}
          />
        )}
        <div style={{ position: "relative" }}>
          <LocalHand state={state} localSeat={localSeat} dispatch={dispatch} vp={vp} hints={hints} review={review} />
          {review && verdictBeside && (
            <div
              style={{
                position: "absolute",
                left: "100%",
                top: "50%",
                transform: "translateY(-50%)",
                marginLeft: 24,
                width: "max-content",
                maxWidth: "max(140px, calc((100vw - 100%) / 2 - 40px))",
              }}
            >
              <VerdictLine review={review} />
            </div>
          )}
        </div>
        <SeatTag state={state} seat={localSeat} localSeat={localSeat} active={active === localSeat} />
      </div>
    </div>
  );
}
