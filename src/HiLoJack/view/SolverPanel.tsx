import { useState } from "react";
import type { Bid, BotLevel, Card, GameState, Seat, Suit } from "../engine/types";
import { SEATS, teamOf } from "../engine/types";
import type { Advice, BidAdvice, PlayAdvice } from "../bot/solver";
import type { SolverMode, SolverView } from "../practice/useSolver";
import type { Verdict } from "../practice/useSolverReview";
import type { Hint, Hints } from "./shared/SkinProps";
import { displayName } from "./shared/names";
import { relPos } from "./shared/orientation";
import { useViewport } from "./shared/useViewport";

const GLYPH: Record<Suit, string> = { C: "♣", D: "♦", H: "♥", S: "♠" };
const RED: Record<Suit, boolean> = { C: false, D: true, H: true, S: false };

const signed = (x: number) => `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(1)}`;
const pct = (x: number) => `${Math.round(100 * x)}%`;

// How far behind the best option, as a note: "best", "≈" (as good), "−0.6".
function note(behind: number): Hint {
  if (behind < 0.03) return { text: "best", tone: "best" };
  if (behind < 0.05) return { text: "≈", tone: "close" };
  return { text: `−${behind.toFixed(1)}`, tone: behind < 0.4 ? "close" : "worse" };
}

// The notes the table shows on your cards and bid buttons. Only for advice
// about the position on the table now.
export function solverHints(view: SolverView): Hints | undefined {
  const a = view.advice;
  if (!a || !view.current) return undefined;
  if (a.kind === "play") {
    if (a.cards.length < 2) return undefined;
    const top = a.cards[0].value;
    const cards: Record<string, Hint> = {};
    for (const c of a.cards) cards[`${c.card.suit}${c.card.rank}`] = note(top - c.value);
    return { cards };
  }
  if (a.options.length === 0 || a.solved === 0) return undefined;
  const top = Math.max(...a.options.map((o) => o.value));
  const bids: Record<string, Hint> = {};
  for (const o of a.options) {
    bids[String(o.bid)] = { text: signed(o.value), tone: top - o.value < 0.03 ? "best" : top - o.value < 0.4 ? "close" : "worse" };
  }
  return { bids };
}

const TONE: Record<Hint["tone"], string> = { best: "text-emerald-300", close: "text-amber-200", worse: "text-rose-300" };

function CardName({ card }: { card: Card }) {
  return (
    <span className="font-mono font-semibold">
      {card.rank}
      <span className={RED[card.suit] ? "text-rose-400" : ""}>{GLYPH[card.suit]}</span>
    </span>
  );
}

// Your cards. The table already shows each card's note, so this starts as one
// line (the best card and the chance the bid is made) and opens to the list.
// `pick` ("Reveal after"): the card you played, marked in the list, which then
// starts open.
function PlayRows({ a, weMake, pick }: { a: PlayAdvice; weMake: boolean; pick?: Card }) {
  const [all, setAll] = useState(!!pick);
  const top = a.cards[0].value;
  const makes = weMake ? "we make it" : "they make it";
  if (!all) {
    return (
      <div className="flex items-baseline gap-1.5 text-[12px] leading-5" data-testid="hlj-solver-best">
        <span className="opacity-60">Best</span>
        <CardName card={a.cards[0].card} />
        <span className="opacity-60">·</span>
        <span className="font-mono">{pct(a.cards[0].make)}</span>
        <span className="opacity-60">{makes}</span>
        {a.cards.length > 1 && (
          <button type="button" onClick={() => setAll(true)} className="ml-auto text-[10px] underline opacity-60 hover:opacity-100">
            all
          </button>
        )}
      </div>
    );
  }
  return (
    <table className="w-full text-[12px] leading-5" onClick={() => setAll(false)} title="Click to shorten">
      <thead>
        <tr className="text-[10px] uppercase tracking-wider opacity-60 text-left">
          <th className="font-normal">Card</th>
          <th className="font-normal text-right">Worth</th>
          <th className="font-normal text-right" title="Chance the bid is made if you play this card">
            {weMake ? "We make it" : "They make it"}
          </th>
        </tr>
      </thead>
      <tbody>
        {a.cards.map((c) => {
          const h = note(top - c.value);
          const mine = !!pick && pick.suit === c.card.suit && pick.rank === c.card.rank;
          return (
            <tr
              key={`${c.card.suit}${c.card.rank}`}
              data-testid={`hlj-solver-card-${c.card.rank}${c.card.suit}`}
              data-pick={mine ? "1" : undefined}
              className={mine ? "bg-white/10" : undefined}
            >
              <td>
                <CardName card={c.card} />
                {mine && <span className="ml-1.5 text-[10px] opacity-70">you</span>}
              </td>
              <td className={`text-right font-mono ${TONE[h.tone]}`}>{h.text}</td>
              <td className="text-right font-mono">{pct(c.make)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function BidRows({ a, pick }: { a: BidAdvice; pick?: Bid }) {
  const top = Math.max(...a.options.map((o) => o.value));
  return (
    <table className="w-full text-[12px] leading-5">
      <thead>
        <tr className="text-[10px] uppercase tracking-wider opacity-60 text-left">
          <th className="font-normal">Bid</th>
          <th className="font-normal text-right" title="Average points for your side, a game win counted as 6 extra">Worth</th>
          <th className="font-normal text-right" title="Best trump, and the chance of making the bid if it buys the pitch">Make</th>
        </tr>
      </thead>
      <tbody>
        {a.options.map((o) => {
          const behind = top - o.value;
          const tone = behind < 0.03 ? "best" : behind < 0.4 ? "close" : "worse";
          const mine = pick !== undefined && pick === o.bid;
          return (
            <tr
              key={String(o.bid)}
              data-testid={`hlj-solver-bid-${o.bid}`}
              data-pick={mine ? "1" : undefined}
              className={mine ? "bg-white/10" : undefined}
            >
              <td className="font-mono font-semibold">
                {o.bid === "pass" ? "Pass" : o.bid}
                {mine && <span className="ml-1.5 text-[10px] font-normal opacity-70">you</span>}
              </td>
              <td className={`text-right font-mono ${TONE[tone]}`}>{signed(o.value)}</td>
              <td className="text-right font-mono">
                {o.suit && o.make !== null ? (
                  <>
                    <span className={RED[o.suit] ? "text-rose-400" : ""}>{GLYPH[o.suit]}</span> {pct(o.make)}
                  </>
                ) : (
                  <span className="opacity-40">·</span>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

// "Who holds what": the chance each other player has each card that matters.
function Ranges({ a, state, localSeat }: { a: PlayAdvice; state: GameState; localSeat: Seat }) {
  if (a.ranges.length === 0) return null;
  const order = (["left", "top", "right"] as const)
    .map((pos) => SEATS.find((s) => s !== localSeat && relPos(s, localSeat) === pos))
    .filter((s): s is Seat => !!s);
  const cell = (p: number | undefined, key: string) => (
    <td
      key={key}
      className="text-right font-mono px-1"
      style={{ background: p ? `rgba(251, 191, 36, ${Math.min(0.55, p * 0.55)})` : undefined, opacity: p === undefined ? 0.3 : 1 }}
    >
      {p === undefined ? "" : p < 0.005 ? "–" : pct(p)}
    </td>
  );
  return (
    <table className="w-full text-[11px] leading-5 border-separate" style={{ borderSpacing: "2px 1px" }} data-testid="hlj-solver-ranges">
      <thead>
        <tr className="text-[10px] opacity-70">
          <th />
          {order.map((s) => (
            <th key={s} className="font-normal text-right px-1">{displayName(state, s, localSeat)}</th>
          ))}
          <th className="font-normal text-right px-1" title="Among the 28 cards that were not dealt">Not dealt</th>
        </tr>
      </thead>
      <tbody>
        {a.ranges.map((r) => (
          <tr key={r.label}>
            <td className="font-mono whitespace-nowrap">
              {r.card ? <CardName card={r.card} /> : <span className="opacity-80">{r.label}</span>}
            </td>
            {order.map((s) => cell(r.seats[s], s))}
            {r.card ? cell(r.undealt, "u") : <td />}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function status(a: Advice | null, view: SolverView): string {
  if (!a) return view.thinking ? "thinking…" : "";
  if (view.thinking) return a.solved ? `${a.solved} deals…` : "thinking…";
  return a.solved ? `${a.solved} deals` : "";
}

// The solver's read-out beside the table. `view.advice` may be for an earlier
// position while a new answer is on its way: the options are then hidden and
// the card odds greyed.
export function SolverPanel({
  view,
  state,
  localSeat,
  level,
  compact,
  mode = "before",
  verdict = null,
  checking = false,
}: {
  view: SolverView;
  state: GameState;
  localSeat: Seat;
  level: BotLevel;
  compact: boolean;
  // "after": nothing but the header until you have moved, then the verdict on
  // that move and the options it was judged on (`verdict`, from useSolverReview).
  mode?: SolverMode;
  verdict?: Verdict | null;
  checking?: boolean;
}) {
  const [open, setOpen] = useState(!compact);
  const [about, setAbout] = useState(false);
  const { short } = useViewport();
  const a = view.advice;
  const ph = state.phase;
  if (ph.kind !== "bidding" && ph.kind !== "playing") return null;
  const weMake = ph.kind === "playing" && teamOf(ph.pitcher) === teamOf(localSeat);
  const options = a && view.current && (a.kind === "bid" ? a.options.length > 0 && a.solved > 0 : a.cards.length > 0);
  const after = mode === "after";
  const judged = after ? verdict : null;
  const statusText = after ? (checking ? "checking…" : judged?.advice.solved ? `${judged.advice.solved} deals` : "") : status(a, view);
  const hasBody = !after || checking || !!judged;

  return (
    <div
      className={`fixed z-[58] rounded-md bg-zinc-900/95 text-white shadow-lg border border-white/15 ${
        compact ? "right-2 max-w-[calc(100vw-16px)]" : "right-3"
      }`}
      // Desktop: under "Last trick". Phone: in the gap between your partner's
      // cards and the player on the right (held sideways there is no partner
      // hand, so it goes under the top bar).
      style={{ width: open ? 248 : undefined, top: !compact ? 60 : short ? 52 : 158 }}
      data-testid="hlj-solver"
    >
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-2.5 py-1.5 text-[10px] uppercase tracking-widest"
      >
        <span className="opacity-80">Solver</span>
        <span className="ml-auto font-mono normal-case tracking-normal opacity-60" data-testid="hlj-solver-status">
          {statusText}
        </span>
        <span aria-hidden className="opacity-60">{open ? "▾" : "▸"}</span>
      </button>
      {open && hasBody && (
        // Short enough to stay clear of the player on the right; scrolls if it must.
        <div
          className="px-2.5 pb-2 flex flex-col gap-2 overflow-y-auto"
          style={{ maxHeight: compact ? "60vh" : "max(120px, calc(50vh - 190px))" }}
        >
          {after && checking && <div className="text-[11px] opacity-60">Checking your move…</div>}
          {judged && (
            <>
              <div
                className={`text-[12px] font-semibold ${judged.review.right ? "text-emerald-300" : "text-rose-300"}`}
                data-testid="hlj-solver-panel-verdict"
                data-verdict={judged.review.right ? "right" : "wrong"}
              >
                {judged.late ? `Last move: ${judged.review.text}` : judged.review.text}
              </div>
              {judged.advice.kind === "bid" && judged.review.kind === "bid" ? (
                <BidRows a={judged.advice} pick={judged.review.pick} />
              ) : judged.advice.kind === "play" && judged.review.kind === "play" ? (
                <PlayRows a={judged.advice} weMake={weMake} pick={judged.review.pick} />
              ) : null}
            </>
          )}
          {!after && options && a && (a.kind === "bid" ? <BidRows a={a} /> : <PlayRows a={a} weMake={weMake} />)}
          {!after && !options && ph.kind === "bidding" && ph.turn !== localSeat && (
            <div className="text-[11px] opacity-60">Bid values appear on your turn.</div>
          )}
          {!after && !options && ph.kind === "playing" && ph.trump === null && ph.pitcher !== localSeat && (
            <div className="text-[11px] opacity-60">Card odds appear once trump is set.</div>
          )}
          {!after && a && a.kind === "play" && ph.kind === "playing" && a.ranges.length > 0 && (
            <div style={{ opacity: view.current ? 1 : 0.5 }}>
              <div className="text-[10px] uppercase tracking-wider opacity-60 mb-0.5">Who holds what</div>
              <Ranges a={a} state={state} localSeat={localSeat} />
            </div>
          )}
          <button type="button" onClick={() => setAbout((x) => !x)} className="self-start text-[10px] underline opacity-60 hover:opacity-100">
            {about ? "Hide" : "What do these numbers mean?"}
          </button>
          {about && (
            <div className="text-[11px] leading-4 opacity-80 flex flex-col gap-1.5">
              <p>
                <b>Worth</b> is points for your side minus points for theirs, on average, with a game win counted as 6 extra.
                Cards show how far behind the best card they are: <b>best</b>, <b>≈</b> for a card that is as good as the
                best (less than a twentieth of a point behind, a wash), or the points it gives up, such as −0.6.
              </p>
              <p>
                It deals the hidden cards thousands of ways and gives more weight to the deals that fit how the others
                bid and played, assuming they play the way the level {level} bots do. <b>Who holds what</b> is
                read off those weighted deals.
              </p>
              <p>
                For a <b>bid</b>, it plays each likely deal out with everyone following the bots' habits. For a{" "}
                <b>card</b>, it works out every card exactly in the likeliest deals, as if all four players then saw each
                other's cards and played perfectly: good for ranking your cards, a little harsh on the chance of making
                it, and blind to bluffs.
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
