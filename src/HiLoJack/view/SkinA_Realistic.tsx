import type { CSSProperties } from "react";
import type {
  Card as CardT,
  GameState,
  PlayedCard,
  Phase,
  Seat,
  Suit,
} from "../engine/types";
import { SEATS, partnerOf, teamOf } from "../engine/types";
import { legalPlays, rankValue } from "../engine/rules";
import { CardFace } from "./shared/Card";
import { BidPanel } from "./shared/BidPanel";
import { ScoreBoard } from "./shared/ScoreBoard";
import { LastTrickButton } from "./shared/LastTrickButton";
import { relPos, rotationFor } from "./shared/orientation";
import type { SkinProps } from "./shared/SkinProps";
import { displayName, teamMembers, teamShort } from "./shared/names";
import { handStep, useViewport, type Viewport } from "./shared/useViewport";

// ---------- helpers ----------

const SUIT_GLYPH: Record<Suit, string> = { C: "♣", D: "♦", H: "♥", S: "♠" };
const SUIT_COLOR: Record<Suit, string> = {
  C: "text-slate-900",
  S: "text-slate-900",
  D: "text-rose-600",
  H: "text-rose-600",
};

const SUITS_DISPLAY: Suit[] = ["C", "D", "H", "S"];

// Offsets from table center, in % of the felt area. Used to slot played cards
// near the seat they came from while still clustering them inside the oval.
const PLAYED_POS: Record<"bottom" | "top" | "left" | "right", CSSProperties> = {
  bottom: { left: "50%", top: "65%", transform: "translate(-50%, -50%)" },
  top: { left: "50%", top: "35%", transform: "translate(-50%, -50%)" },
  left: { left: "35%", top: "50%", transform: "translate(-50%, -50%)" },
  right: { left: "65%", top: "50%", transform: "translate(-50%, -50%)" },
};


// Returns the trump suit of the current phase if any (playing/scoring).
function currentTrump(phase: Phase): Suit | null {
  if (phase.kind === "playing" || phase.kind === "scoring") return phase.trump;
  return null;
}

// Fan-curve helpers for the local hand. We use a mild arc so the hand looks
// like it's being held in two hands rather than laid out flat.
function fanTransform(idx: number, total: number, degPerCard = 6): CSSProperties {
  if (total <= 1) return {};
  const mid = (total - 1) / 2;
  const offset = idx - mid;
  const rot = offset * degPerCard; // degrees per card
  const lift = -Math.abs(offset) * 4; // px — outer cards droop down
  return {
    transform: `translateY(${lift}px) rotate(${rot}deg)`,
    transformOrigin: "50% 100%",
    transition: "transform 200ms ease",
  };
}

// ---------- sub-components ----------

function PartnerHand({ count }: { count: number }) {
  // Face-down, tilted back with perspective for a sense of distance.
  return (
    <div
      className="flex justify-center items-end gap-1"
      style={{
        transform: "perspective(800px) rotateX(35deg) scale(0.9)",
        transformOrigin: "50% 100%",
      }}
    >
      {Array.from({ length: count }).map((_, i) => (
        <CardFace key={i} size="sm" faceDown />
      ))}
    </div>
  );
}

function SideHand({ count, side, compact }: { count: number; side: "left" | "right"; compact?: boolean }) {
  // A vertical stack of LANDSCAPE face-down cards — each card's long edge
  // runs horizontally, as if held by a player seated to the side of the table
  // facing inward. We don't rotate the container (the old version did, which
  // collapsed the strip into a horizontal row along the bottom corner). A
  // subtle perspective + rotateY tilts each card toward the table center for
  // a touch of 3D, matching the partner-row's "across-the-table" look.
  const tilt = side === "left" ? 18 : -18;
  return (
    <div className="flex flex-col items-center">
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          className={`${compact ? "w-10 h-7" : "w-14 h-9"} rounded-md bg-gradient-to-br from-indigo-700 to-indigo-950 border border-indigo-300/40 shadow-md`}
          style={{
            marginTop: i > 0 ? (compact ? "-1rem" : "-1.25rem") : 0,
            transform: `perspective(420px) rotateY(${tilt}deg)`,
            transformOrigin: side === "left" ? "right center" : "left center",
          }}
        />
      ))}
    </div>
  );
}

function SeatLabel({
  state,
  seat,
  localSeat,
  highlight,
}: {
  state: GameState;
  seat: Seat;
  localSeat: Seat;
  highlight?: boolean;
}) {
  return (
    <div
      className={`text-xs uppercase tracking-wider px-2 py-0.5 rounded ${
        highlight
          ? "bg-amber-300 text-slate-900 font-semibold shadow"
          : "bg-black/40 text-white/90"
      }`}
    >
      {displayName(state, seat, localSeat)}
      {state.dealerSeat === seat && state.phase.kind !== "lobby" && (
        <span className="opacity-60 normal-case"> · dealer</span>
      )}
    </div>
  );
}

// Display order for the local user's hand: C, D, S, H (alternates black-red-black-red).
// Within each suit, sorted low-to-high left-to-right.
const SUIT_DISPLAY_ORDER: Record<Suit, number> = { C: 0, D: 1, S: 2, H: 3 };
function sortedForDisplay(cards: CardT[]): CardT[] {
  return [...cards].sort((a, b) => {
    const ds = SUIT_DISPLAY_ORDER[a.suit] - SUIT_DISPLAY_ORDER[b.suit];
    if (ds !== 0) return ds;
    return rankValue(a.rank) - rankValue(b.rank);
  });
}

function LocalHand({
  state,
  localSeat,
  dispatch,
  vp,
}: {
  state: GameState;
  localSeat: Seat;
  dispatch: SkinProps["dispatch"];
  vp: Viewport;
}) {
  // Phone (portrait): big cards for thumbs, overlapped just enough to fit the
  // screen width. Otherwise the original medium fan.
  const big = vp.compact && !vp.short;
  const cardW = big ? 80 : 56;
  const step = handStep((state.hands[localSeat] ?? []).length, cardW, big ? 56 : 40, vp.w - 44);
  const rawHand = state.hands[localSeat] ?? [];
  const hand = sortedForDisplay(rawHand);
  const phase = state.phase;
  const isPlaying = phase.kind === "playing";
  const isMyPlayTurn =
    isPlaying && nextToPlay(phase) === localSeat;

  const trump = currentTrump(phase);
  // legalPlays operates on the raw hand; legalSet keys are suit+rank so the
  // sorted-for-display order doesn't matter for the legality check.
  const legal: CardT[] =
    isMyPlayTurn && trump
      ? legalPlays(rawHand, phase.trick.cards, trump)
      : rawHand.slice();

  const legalSet = new Set(legal.map(cardKey));

  return (
    <div className="flex justify-center items-end">
      {hand.map((card, i) => {
        const k = cardKey(card);
        const playable = isMyPlayTurn && legalSet.has(k);
        const disabled = isPlaying && isMyPlayTurn && !playable;
        return (
          <div
            key={k + ":" + i}
            style={{ ...fanTransform(i, hand.length, big ? 3 : 6), marginLeft: i ? step - cardW : 0 }}
          >
            <CardFace
              card={card}
              size={big ? "lg" : "md"}
              disabled={disabled}
              highlight={playable}
              onClick={
                isMyPlayTurn && playable
                  ? () =>
                      dispatch({
                        type: "PLAY_CARD",
                        seat: localSeat,
                        card,
                      })
                  : undefined
              }
            />
          </div>
        );
      })}
    </div>
  );
}

function nextToPlay(phase: Phase): Seat | null {
  if (phase.kind !== "playing") return null;
  const played = phase.trick.cards;
  if (played.length === 4) return null;
  // Whose turn is it? Leader plays first, then clockwise.
  if (played.length === 0) return phase.trick.leader;
  const last = played[played.length - 1].seat;
  // Walk clockwise from last by one.
  const order: Seat[] = ["N", "E", "S", "W"];
  const idx = order.indexOf(last);
  return order[(idx + 1) % 4];
}

function cardKey(c: CardT): string {
  return `${c.suit}${c.rank}`;
}

function TrumpBadge({ suit, compact }: { suit: Suit; compact?: boolean }) {
  if (compact) {
    return (
      <div
        className={`h-9 px-2 flex items-center gap-1 rounded-md bg-white/90 shadow text-xl font-bold leading-none ${SUIT_COLOR[suit]}`}
        title="Trump"
      >
        <span className="text-[9px] uppercase tracking-wider text-slate-600">trump</span>
        {SUIT_GLYPH[suit]}
      </div>
    );
  }
  return (
    <div
      className={`px-2 py-1 rounded-md bg-white/90 shadow text-base font-bold ${SUIT_COLOR[suit]}`}
      title="Trump"
    >
      Trump {SUIT_GLYPH[suit]}
    </div>
  );
}

function PlayedTrick({
  state,
  localSeat,
}: {
  state: GameState;
  localSeat: Seat;
}) {
  if (state.phase.kind !== "playing") return null;
  const cards = state.phase.trick.cards;
  return (
    <>
      {cards.map((p, i) => {
        const pos = relPos(p.seat, localSeat);
        const rot = rotationFor(p.seat, localSeat);
        return (
          <div
            key={`${p.seat}-${i}`}
            className="absolute"
            style={{
              ...PLAYED_POS[pos],
              transition: "transform 250ms ease, top 250ms ease, left 250ms ease",
            }}
          >
            <div style={{ transform: `rotate(${rot}deg)` }}>
              <CardFace card={p.card} size="md" />
            </div>
          </div>
        );
      })}
    </>
  );
}

// Banner shown when the pitcher is about to play the opening lead (which sets
// trump under the house rule). For other players, shows that the pitcher is
// about to lead.
function OpeningLeadBanner({
  state,
  localSeat,
}: {
  state: GameState;
  localSeat: Seat;
}) {
  if (state.phase.kind !== "playing") return null;
  if (state.phase.trump !== null) return null;
  const pitcher = state.phase.pitcher;
  const isPitcher = pitcher === localSeat;
  return (
    <div className="flex flex-col items-center gap-2 p-3 rounded-lg bg-black/40 text-white max-w-[min(420px,calc(100vw-120px))]">
      <div className="text-xs uppercase tracking-wider opacity-80 text-center">
        {isPitcher
          ? `You won the bid (${state.phase.bid}). Lead a card — its suit becomes trump.`
          : `${displayName(state, pitcher, localSeat)} is leading — their card sets trump.`}
      </div>
    </div>
  );
}

function NextTrickButton({
  state,
  dispatch,
  compact,
}: {
  state: GameState;
  dispatch: SkinProps["dispatch"];
  compact?: boolean;
}) {
  if (state.phase.kind !== "playing") return null;
  if (state.phase.trick.cards.length !== 4) return null;
  return (
    <button
      onClick={() => dispatch({ type: "RESOLVE_TRICK" })}
      className={`${compact ? "px-5 py-3 whitespace-nowrap" : "px-4 py-2"} rounded-md bg-amber-300 text-slate-900 font-semibold shadow hover:bg-amber-200 transition`}
    >
      Next trick →
    </button>
  );
}

function ScoringPanel({
  state,
  localSeat,
  dispatch,
}: {
  state: GameState;
  localSeat: Seat;
  dispatch: SkinProps["dispatch"];
}) {
  if (state.phase.kind !== "scoring") return null;
  const { deltas, pitcher, bid, pitcherMadeBid, applied } = state.phase;
  const us = teamOf(localSeat);
  const them = us === "NS" ? "EW" : "NS";
  const delta = (t: "NS" | "EW") => (
    <div className="flex flex-col items-center">
      <div className="text-[10px] uppercase tracking-wider opacity-70">{teamShort(t, localSeat)}</div>
      <div
        className={`text-2xl font-bold ${
          deltas[t] > 0 ? "text-emerald-300" : deltas[t] < 0 ? "text-rose-300" : "opacity-60"
        }`}
      >
        {deltas[t] > 0 ? "+" : ""}
        {deltas[t]}
      </div>
    </div>
  );
  return (
    <div className="flex flex-col items-center gap-3 p-4 rounded-xl bg-black/60 text-white shadow-2xl border border-amber-400/30">
      <div className="text-sm uppercase tracking-wider opacity-80">Hand complete</div>
      <div className="text-xs opacity-80">
        <span className={`text-base font-semibold ${pitcherMadeBid ? "text-emerald-300" : "text-rose-300"}`}>
          {teamOf(pitcher) === teamOf(localSeat) ? "We" : "They"}{" "}
          {pitcherMadeBid ? "made it" : "were set"}
        </span>{" "}
        <span className="opacity-70">
          ({pitcher === localSeat ? "you" : displayName(state, pitcher, localSeat)} bid {bid})
        </span>
      </div>
      <div className="flex gap-6 items-center">
        {delta(us)}
        {delta(them)}
      </div>
      <button
        onClick={() =>
          dispatch(applied ? { type: "START_HAND" } : { type: "SCORE_HAND" })
        }
        className="px-4 py-2 rounded-md bg-amber-300 text-slate-900 font-semibold shadow hover:bg-amber-200 transition"
      >
        {applied ? "Next hand →" : "Apply score →"}
      </button>
    </div>
  );
}

function GameOverPanel({ state, localSeat }: { state: GameState; localSeat: Seat }) {
  if (state.phase.kind !== "gameOver") return null;
  const winners = state.phase.winner;
  const us = teamOf(localSeat);
  const them = us === "NS" ? "EW" : "NS";
  return (
    <div className="flex flex-col items-center gap-4 p-8 rounded-2xl bg-black/70 text-white shadow-2xl border-2 border-amber-300">
      <div className="text-amber-300 text-xs uppercase tracking-[0.3em]">Game over</div>
      <div className="text-3xl font-bold text-amber-200">{winners === us ? "We win!" : "They win!"}</div>
      <div className="text-sm opacity-80">{teamMembers(state, winners, localSeat)}</div>
      <div className="flex gap-6 mt-2 text-sm">
        <div>
          Us: <span className="font-bold">{state.score[us]}</span>
        </div>
        <div>
          Them: <span className="font-bold">{state.score[them]}</span>
        </div>
      </div>
    </div>
  );
}

function LobbyPanel({
  state,
  localSeat,
  dispatch,
}: {
  state: GameState;
  localSeat: Seat;
  dispatch: SkinProps["dispatch"];
}) {
  if (state.phase.kind !== "lobby") return null;
  const allSeated = SEATS.every((s) => state.players[s] !== null);
  return (
    <div className="flex flex-col items-center gap-3 p-5 rounded-xl bg-black/50 text-white shadow-xl">
      <div className="text-sm uppercase tracking-wider opacity-80">Lobby</div>
      <div className="grid grid-cols-2 gap-2 text-sm">
        {SEATS.map((s) => {
          const p = state.players[s];
          return (
            <div
              key={s}
              className={`px-3 py-1.5 rounded-md ${
                p ? "bg-emerald-700/80" : "bg-slate-700/60"
              } ${s === localSeat ? "ring-2 ring-amber-300" : ""}`}
            >
              {p ? displayName(state, s, localSeat) : <span className="opacity-60">open seat</span>}
            </div>
          );
        })}
      </div>
      {allSeated && (
        <button
          onClick={() => dispatch({ type: "START_HAND" })}
          className="px-4 py-2 rounded-md bg-amber-300 text-slate-900 font-semibold shadow hover:bg-amber-200 transition"
        >
          Deal first hand →
        </button>
      )}
    </div>
  );
}

// Whose turn is it overall? Used to highlight the seat label.
function activeSeat(state: GameState): Seat | null {
  const p = state.phase;
  if (p.kind === "bidding") return p.turn;
  if (p.kind === "playing") return nextToPlay(p);
  return null;
}

// ---------- main ----------

export default function SkinA(props: SkinProps) {
  const { state, localSeat, dispatch, devPhaseSwitcher, hideHandResult } = props;
  const partner = partnerOf(localSeat);
  const phase = state.phase;
  const trump = currentTrump(phase);
  const active = activeSeat(state);
  const vp = useViewport();
  const { compact, short } = vp;

  // Figure out which seat sits at each compass position relative to local.
  const seatAt: Record<"bottom" | "top" | "left" | "right", Seat> = {
    bottom: localSeat,
    top: partner,
    left: SEATS.find(
      (s) => s !== localSeat && s !== partner && relPos(s, localSeat) === "left",
    ) as Seat,
    right: SEATS.find(
      (s) => s !== localSeat && s !== partner && relPos(s, localSeat) === "right",
    ) as Seat,
  };

  // Card counts for the hidden seats. During lobby and gameOver these may be 0.
  const handLen = (s: Seat) => state.hands[s]?.length ?? 0;

  return (
    <div
      className="relative w-full h-full overflow-hidden text-white select-none"
      style={{
        touchAction: "manipulation",
        background:
          "radial-gradient(ellipse at center, #065f46 0%, #064e3b 45%, #022c22 100%)",
      }}
    >
      {/* Felt-table darker oval in the middle */}
      <div
        className="absolute pointer-events-none"
        style={{
          left: compact ? "4%" : "10%",
          right: compact ? "4%" : "10%",
          top: compact ? "21%" : "18%",
          bottom: compact ? "25%" : "18%",
          borderRadius: "50%",
          background:
            "radial-gradient(ellipse at center, rgba(0,0,0,0.25) 0%, rgba(0,0,0,0.55) 70%, rgba(0,0,0,0.65) 100%)",
          boxShadow: "inset 0 0 80px rgba(0,0,0,0.5)",
        }}
      />

      {/* Top-left: scoreboard + (when in play) trump badge */}
      {/* top-14 clears the fixed SkinPicker in the corner */}
      {/* Phone: one top bar — menu button (GameChrome), score, trump, last trick. */}
      <div className={`absolute z-30 flex items-center gap-2 ${compact ? "top-2 left-[52px]" : "top-14 left-3"}`}>
        <ScoreBoard state={state} localSeat={localSeat} compact={compact} />
        {trump && <TrumpBadge suit={trump} compact={compact} />}
      </div>

      {/* Top-right: last-trick button. devPhaseSwitcher (if any) renders itself fixed
          at top-right too; we leave a margin to avoid stacking exactly atop it. */}
      <div className={`absolute z-30 ${compact ? "top-2 right-2" : "top-3 right-3"}`}>
        <LastTrickButton state={state} localSeat={localSeat} compact={compact} />
      </div>

      {/* Dev phase switcher (host responsibility — we just render it). */}
      {devPhaseSwitcher}

      {/* Partner (top) */}
      <div className={`absolute left-1/2 -translate-x-1/2 z-20 flex flex-col items-center gap-1 ${short ? "top-2.5" : compact ? "top-[52px]" : "top-3"}`}>
        <SeatLabel state={state} seat={seatAt.top} localSeat={localSeat} highlight={active === seatAt.top} />
        {/* A phone held sideways has no room for the partner's card backs. */}
        {!short && <PartnerHand count={handLen(seatAt.top)} />}
      </div>

      {/* Left opponent */}
      <div className={`absolute -translate-y-1/2 z-20 flex flex-col items-center gap-2 ${compact ? "left-1.5 top-[42%]" : "left-3 top-1/2"}`}>
        <SeatLabel state={state} seat={seatAt.left} localSeat={localSeat} highlight={active === seatAt.left} />
        <SideHand count={handLen(seatAt.left)} side="left" compact={compact} />
      </div>

      {/* Right opponent */}
      <div className={`absolute -translate-y-1/2 z-20 flex flex-col items-center gap-2 ${compact ? "right-1.5 top-[42%]" : "right-3 top-1/2"}`}>
        <SeatLabel state={state} seat={seatAt.right} localSeat={localSeat} highlight={active === seatAt.right} />
        <SideHand count={handLen(seatAt.right)} side="right" compact={compact} />
      </div>

      {/* Center: the table — played cards, phase-specific overlays */}
      <div className="absolute inset-0 flex items-center justify-center z-10 pointer-events-none">
        <div
          className={`relative ${short ? "w-[40%] h-[40%]" : compact ? "w-[84%] h-[46%] -mt-[8%]" : "w-[60%] h-[55%]"}`}
          style={short ? { marginTop: -72 } : undefined}
        >
          <PlayedTrick state={state} localSeat={localSeat} />
          {/* Below the trick (not over South's played card). */}
          <div
            className="absolute pointer-events-auto z-20"
            style={
              short
                ? { left: "100%", top: "50%", transform: "translate(12px, -50%)" }
                : { left: "50%", top: "calc(65% + 52px)", transform: "translateX(-50%)" }
            }
          >
            <NextTrickButton state={state} dispatch={dispatch} compact={compact} />
          </div>
        </div>
      </div>

      {/* Center overlays for non-playing phases (lobby/scoring/gameOver) and opening-lead banner */}
      <div className="absolute inset-0 flex items-center justify-center z-20 pointer-events-none">
        <div className="pointer-events-auto flex flex-col items-center gap-3">
          {phase.kind === "lobby" && (
            <LobbyPanel state={state} localSeat={localSeat} dispatch={dispatch} />
          )}
          {phase.kind === "playing" && phase.trump === null && (
            <OpeningLeadBanner state={state} localSeat={localSeat} />
          )}
          {phase.kind === "scoring" && !hideHandResult && (
            <ScoringPanel state={state} localSeat={localSeat} dispatch={dispatch} />
          )}
          {phase.kind === "gameOver" && !hideHandResult && <GameOverPanel state={state} localSeat={localSeat} />}
        </div>
      </div>

      {/* Bottom: local user's hand + (when bidding) the bid panel */}
      <div
        className={`absolute left-0 right-0 z-30 flex flex-col items-center ${compact ? "gap-2" : "gap-3"}`}
        style={{ bottom: compact ? "calc(8px + env(safe-area-inset-bottom, 0px))" : 12 }}
      >
        {phase.kind === "bidding" && (
          <BidPanel state={state} localSeat={localSeat} dispatch={dispatch} compact={compact} />
        )}
        <div className="flex flex-col items-center gap-1">
          <LocalHand state={state} localSeat={localSeat} dispatch={dispatch} vp={vp} />
          <SeatLabel
            state={state}
            seat={localSeat}
            localSeat={localSeat}
            highlight={active === localSeat}
          />
        </div>
      </div>
    </div>
  );
}

// Avoid "imported but unused" diagnostics for symbols we re-export indirectly.
export type { PlayedCard };
