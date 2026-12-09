// Pure helpers that turn (prevState, action, nextState) into human log lines.
// No React, no I/O — the logger (logger.ts) stamps ids/timestamps and stores them.

import type { Action, Card, GameState, Seat, Suit, Team, TrickRecord } from "../engine/types";
import { SEATS, nextSeatCW, teamOf } from "../engine/types";
import { legalPlays, lowestBid, rankValue, standingBid } from "../engine/rules";

export const SUIT_GLYPH: Record<Suit, string> = { C: "♣", D: "♦", H: "♥", S: "♠" };

export type LogKind =
  | "info"
  | "deal"
  | "bid"
  | "play"
  | "trick"
  | "score"
  | "gameOver"
  | "reject";

// A line before it gets an id/timestamp.
export type LogDraft = {
  kind: LogKind;
  hand: number; // 1-based hand number; 0 = before the first deal
  trick: number; // 1-based trick number within the hand; 0 = not in a trick
  seat: Seat | null;
  text: string;
  data?: unknown;
};

// How the log refers to players and teams. The default (seatNamer) uses the
// engine's seat letters; practice and online modes pass name-based namers so
// no compass directions appear in what the user reads.
export type Namer = {
  who: (s: Seat) => string; // subject form, e.g. "Bob(bot)" or "You"
  name: (s: Seat) => string; // plain name, e.g. "Bob" or "You"
  isYou: (s: Seat) => boolean;
  team: (t: Team) => string; // short, e.g. "us"/"them"
  teamSubject: (t: Team) => string; // sentence subject, e.g. "We"/"They"
  teamFull: (t: Team) => string; // e.g. "Alice & You"
};

export const seatNamer: Namer = {
  who: (s) => s,
  name: (s) => s,
  isYou: () => false,
  team: (t) => t,
  teamSubject: (t) => t,
  teamFull: (t) => t,
};

// Hand verdict for the pitcher's team, always phrased as a team:
// "We made it" / "They were set".
export function verdict(n: Namer, pitcherTeam: Team, made: boolean): string {
  return `${n.teamSubject(pitcherTeam)} ${made ? "made it" : "were set"}`;
}

function poss(n: Namer, s: Seat): string {
  return n.isYou(s) ? "your" : `${n.name(s)}'s`;
}
function verb(n: Namer, s: Seat, third: string, second: string): string {
  return n.isYou(s) ? second : third;
}

export function cardStr(c: Card): string {
  return `${c.rank}${SUIT_GLYPH[c.suit]}`;
}

const DISPLAY_ORDER: Record<Suit, number> = { S: 0, H: 1, D: 2, C: 3 };
export function handStr(cards: Card[]): string {
  return [...cards]
    .sort(
      (a, b) =>
        DISPLAY_ORDER[a.suit] - DISPLAY_ORDER[b.suit] || rankValue(b.rank) - rankValue(a.rank),
    )
    .map(cardStr)
    .join(" ");
}

// Hand number the state is currently in (handsPlayed increments on SCORE_HAND).
export function handNo(state: GameState): number {
  if (state.phase.kind === "lobby") return state.handsPlayed;
  if (state.phase.kind === "scoring" && state.phase.applied) return state.handsPlayed;
  if (state.phase.kind === "gameOver") return state.handsPlayed;
  return state.handsPlayed + 1;
}

export function trickNo(state: GameState): number {
  return state.phase.kind === "playing" ? state.phase.handLog.length + 1 : 0;
}

function turnSeatOf(state: GameState): Seat | null {
  if (state.phase.kind === "bidding") return state.phase.turn;
  if (state.phase.kind !== "playing") return null;
  const t = state.phase.trick;
  if (t.cards.length === 4) return null;
  if (t.cards.length === 0) return t.leader;
  return nextSeatCW(t.cards[t.cards.length - 1].seat);
}

// Why would the reducer refuse this action? Mirrors the guards in engine/reducer.ts.
// Returns a short reason; "no-op" when nothing specific applies.
export function rejectionReason(state: GameState, action: Action, n: Namer = seatNamer): string {
  const p = state.phase;
  switch (action.type) {
    case "BID": {
      if (p.kind !== "bidding") return `not bidding (phase ${p.kind})`;
      if (p.turn !== action.seat) return `not ${poss(n, action.seat)} turn to bid (waiting on ${n.name(p.turn)})`;
      const prior = p.bids;
      const allPassed = Object.values(prior).every((b) => b === "pass");
      if (
        action.seat === state.dealerSeat &&
        Object.keys(prior).length === 3 &&
        allPassed &&
        action.bid === "pass"
      )
        return "dealer is stuck and must bid at least 2";
      const lowest = lowestBid(prior, action.seat, state.dealerSeat);
      if (action.bid !== "pass" && action.bid < lowest)
        return `bid ${action.bid} is too low: ${n.name(action.seat)} must bid at least ${lowest}`;
      return "invalid bid";
    }
    case "PLAY_CARD": {
      if (p.kind !== "playing") return `not playing (phase ${p.kind})`;
      if (p.trick.cards.length === 4) return "trick is full, waiting for it to resolve";
      const turn = turnSeatOf(state);
      if (turn !== action.seat) return `not ${poss(n, action.seat)} turn (waiting on ${turn ? n.name(turn) : "nobody"})`;
      const hand = state.hands[action.seat];
      if (!hand.some((c) => c.suit === action.card.suit && c.rank === action.card.rank))
        return `${cardStr(action.card)} is not in ${poss(n, action.seat)} hand`;
      if (p.trump === null) return "only the pitcher may make the opening lead";
      const legal = legalPlays(hand, p.trick.cards, p.trump);
      if (!legal.some((c) => c.suit === action.card.suit && c.rank === action.card.rank)) {
        const lead = p.trick.cards[0].card.suit;
        if (lead === p.trump) return `trump ${SUIT_GLYPH[p.trump]} led, must play trump`;
        return `must follow ${SUIT_GLYPH[lead]} or trump ${SUIT_GLYPH[p.trump]}`;
      }
      return "no-op";
    }
    case "RESOLVE_TRICK":
      if (p.kind !== "playing") return `not playing (phase ${p.kind})`;
      return `trick has ${p.trick.cards.length}/4 cards`;
    case "SCORE_HAND":
      if (p.kind !== "scoring") return `not scoring (phase ${p.kind})`;
      return "score already applied";
    case "START_HAND":
      if (p.kind !== "lobby" && p.kind !== "scoring") return `hand in progress (phase ${p.kind})`;
      if (p.kind === "scoring" && !p.applied) return "score not yet applied";
      return "not all four seats filled";
    case "JOIN_SEAT":
      if (p.kind !== "lobby") return "game already started";
      return "seat taken";
    case "LEAVE_SEAT":
      if (p.kind !== "lobby") return "game already started";
      return "seat not held by that player";
    case "REPLACE_SEAT": {
      const occ = state.players[action.seat];
      if (!occ) return "seat is empty";
      if (occ.uid !== action.fromUid) return `seat is now held by ${occ.nickname}, not the expected player`;
      if (action.uid === action.fromUid) return "replacement is the same player";
      return "that player already holds another seat";
    }
    default:
      return "no-op";
  }
}

function actionStr(a: Action): string {
  switch (a.type) {
    case "BID":
      return `BID ${a.bid}`;
    case "PLAY_CARD":
      return `PLAY_CARD ${cardStr(a.card)}`;
    default:
      return a.type;
  }
}

// ---- scoring breakdown ----------------------------------------------------

const PIPS: Record<string, number> = { "10": 10, A: 4, K: 3, Q: 2, J: 1 };

export type ScoreDetail = {
  high: { card: Card; team: Team } | null;
  low: { card: Card; team: Team } | null;
  jack: { card: Card; team: Team } | null;
  pips: Record<Team, number>;
  game: Team | null;
  tricks: Record<Team, number>;
};

export function scoreDetail(handLog: TrickRecord[], trump: Suit): ScoreDetail {
  let high: ScoreDetail["high"] = null;
  let low: ScoreDetail["low"] = null;
  let jack: ScoreDetail["jack"] = null;
  const pips: Record<Team, number> = { NS: 0, EW: 0 };
  const tricks: Record<Team, number> = { NS: 0, EW: 0 };
  for (const t of handLog) {
    const team = teamOf(t.winner);
    tricks[team]++;
    for (const { card } of t.cards) {
      pips[team] += PIPS[String(card.rank)] ?? 0;
      if (card.suit !== trump) continue;
      const v = rankValue(card.rank);
      if (!high || v > rankValue(high.card.rank)) high = { card, team };
      if (!low || v < rankValue(low.card.rank)) low = { card, team };
      if (card.rank === "J") jack = { card, team };
    }
  }
  const game: Team | null = pips.NS > pips.EW ? "NS" : pips.EW > pips.NS ? "EW" : null;
  return { high, low, jack, pips, game, tricks };
}

function signed(n: number): string {
  return n > 0 ? `+${n}` : n < 0 ? `−${-n}` : "+0";
}

function scoringLine(next: GameState, n: Namer): string {
  if (next.phase.kind !== "scoring") return "";
  const { trump, pitcher, bid, handLog, deltas, pitcherMadeBid } = next.phase;
  const d = scoreDetail(handLog, trump);
  const took = (team: Team): string[] => {
    const out: string[] = [];
    if (d.high?.team === team) out.push(`High ${cardStr(d.high.card)}`);
    if (d.low?.team === team) out.push(`Low ${cardStr(d.low.card)}`);
    if (d.jack?.team === team) out.push(`Jack ${cardStr(d.jack.card)}`);
    if (d.game === team) out.push(`Game ${d.pips[team]}–${d.pips[team === "NS" ? "EW" : "NS"]}`);
    return out;
  };
  const part = (team: Team) => {
    const t = took(team);
    return `${n.team(team)} ${signed(deltas[team])}${t.length ? ` (${t.join(", ")})` : ""}`;
  };
  const notes: string[] = [];
  if (!d.jack) notes.push(`J${SUIT_GLYPH[trump]} not dealt`);
  if (d.game === null) notes.push(`Game tied ${d.pips.NS}–${d.pips.EW}`);
  return (
    `scored: ${part("NS")}, ${part("EW")}; ${verdict(n, teamOf(pitcher), pitcherMadeBid)} ` +
    `(pitcher ${n.name(pitcher)} bid ${bid}); tricks ${n.team("NS")} ${d.tricks.NS}–${n.team("EW")} ${d.tricks.EW}` +
    (notes.length ? `; ${notes.join(", ")}` : "")
  );
}

// ---- main entry ---------------------------------------------------------

export type DescribeOpts = {
  namer?: Namer;
  reason?: string; // bot's reason, if a bot chose this action
  // Online games: the seat reading this log (null = watching, not seated).
  // When set, the log holds only what that seat may know: its own dealt cards,
  // no game seed (the seed reproduces every deal) and no bot reasons.
  // Leave unset for practice, where the log shows everything.
  viewer?: Seat | null;
};

export function describeTransition(
  prev: GameState,
  action: Action,
  next: GameState,
  opts: DescribeOpts = {},
): LogDraft[] {
  const n = opts.namer ?? seatNamer;
  const hidden = opts.viewer !== undefined;
  const why = opts.reason && !hidden ? ` — ${opts.reason}` : "";
  const H = handNo(prev);
  const T = trickNo(prev);
  const score = (st: GameState) => `${n.team("NS")} ${st.score.NS}, ${n.team("EW")} ${st.score.EW}`;

  if (next === prev) {
    const seat = "seat" in action ? action.seat : null;
    return [
      {
        kind: "reject",
        hand: H,
        trick: T,
        seat,
        text: `REJECTED ${actionStr(action)}${seat ? ` by ${n.who(seat)}` : ""} — ${rejectionReason(prev, action, n)}`,
        data: { action },
      },
    ];
  }

  const out: LogDraft[] = [];
  switch (action.type) {
    case "START_HAND": {
      const h = handNo(next);
      const d = next.dealerSeat;
      out.push({
        kind: "deal",
        hand: h,
        trick: 0,
        seat: d,
        text: `deal hand ${h}: ${n.who(d)} ${verb(n, d, "deals", "deal")}, ${hidden ? "" : `game seed ${next.randomSeed}, `}score ${score(next)}`,
        data: hidden ? { dealer: d } : { seed: next.randomSeed, dealer: d },
      });
      // The human's hand first, then everyone else in seat order.
      const order = [...SEATS].sort((a, b) => Number(n.isYou(b)) - Number(n.isYou(a)));
      for (const s of order) {
        if (hidden && s !== opts.viewer) continue;
        out.push({
          kind: "deal",
          hand: h,
          trick: 0,
          seat: s,
          text: `${n.who(s)} ${verb(n, s, "was", "were")} dealt ${handStr(next.hands[s])}`,
          data: { cards: next.hands[s] },
        });
      }
      return out;
    }
    case "BID": {
      const s = action.seat;
      out.push({
        kind: "bid",
        hand: H,
        trick: 0,
        seat: s,
        text: `${n.who(s)} ${
          action.bid === "pass"
            ? verb(n, s, "passes", "pass")
            : prev.phase.kind === "bidding" && action.bid === standingBid(prev.phase.bids)
              ? `${verb(n, s, "takes", "take")} it at ${action.bid} as dealer`
              : `${verb(n, s, "bids", "bid")} ${action.bid}`
        }${why}`,
        data: { bid: action.bid },
      });
      if (next.phase.kind === "playing") {
        const pt = next.phase.pitcher;
        out.push({
          kind: "bid",
          hand: H,
          trick: 0,
          seat: pt,
          text: `bidding closed: ${n.who(pt)} ${verb(n, pt, "pitches", "pitch")} ${next.phase.bid}; ${n.isYou(pt) ? "your" : "their"} first card sets trump`,
        });
      }
      return out;
    }
    case "PLAY_CARD": {
      const s = action.seat;
      const sets =
        prev.phase.kind === "playing" && prev.phase.trump === null
          ? ` (sets trump ${SUIT_GLYPH[action.card.suit]})`
          : "";
      const leads = prev.phase.kind === "playing" && prev.phase.trick.cards.length === 0;
      out.push({
        kind: "play",
        hand: H,
        trick: T,
        seat: s,
        text: `${n.who(s)} ${leads ? verb(n, s, "leads", "lead") : verb(n, s, "plays", "play")} ${cardStr(action.card)}${sets}${why}`,
        data: { card: action.card },
      });
      return out;
    }
    case "RESOLVE_TRICK": {
      if (prev.phase.kind !== "playing" || prev.phase.trump === null) return out;
      const { trick, trump } = prev.phase;
      const winner = trick.winner as Seat;
      const wc = trick.cards.find((p) => p.seat === winner)!.card;
      const anyTrump = trick.cards.some((p) => p.card.suit === trump);
      const how = anyTrump
        ? `highest trump ${SUIT_GLYPH[trump]}`
        : `highest ${SUIT_GLYPH[trick.cards[0].card.suit]}, no trump played`;
      out.push({
        kind: "trick",
        hand: H,
        trick: T,
        seat: winner,
        text: `trick ${T} to ${n.name(winner)} (${n.team(teamOf(winner))}) with ${cardStr(wc)} — ${how}; cards ${trick.cards
          .map((p) => `${n.name(p.seat)} ${cardStr(p.card)}`)
          .join(", ")}`,
        data: { winner, cards: trick.cards },
      });
      if (next.phase.kind === "scoring") {
        out.push({
          kind: "score",
          hand: H,
          trick: 0,
          seat: next.phase.pitcher,
          text: scoringLine(next, n),
          data: { deltas: next.phase.deltas, made: next.phase.pitcherMadeBid },
        });
      }
      return out;
    }
    case "SCORE_HAND": {
      out.push({
        kind: "score",
        hand: H,
        trick: 0,
        seat: null,
        text: `score applied: ${score(next)} (target ${next.targetScore})`,
        data: { score: next.score },
      });
      if (next.phase.kind === "gameOver") {
        const w = next.phase.winner;
        out.push({
          kind: "gameOver",
          hand: H,
          trick: 0,
          seat: null,
          text: `GAME OVER: ${n.teamFull(w)} win ${next.score[w]}–${next.score[w === "NS" ? "EW" : "NS"]} after ${next.handsPlayed} hands`,
          data: { winner: w, score: next.score },
        });
      }
      return out;
    }
    case "JOIN_SEAT":
      return [{ kind: "info", hand: H, trick: 0, seat: action.seat, text: `${action.nickname} sits down` }];
    case "LEAVE_SEAT":
      return [{ kind: "info", hand: H, trick: 0, seat: action.seat, text: `${n.name(action.seat)} left` }];
    case "REPLACE_SEAT": {
      const before = prev.players[action.seat]?.nickname ?? "open seat";
      return [{ kind: "info", hand: H, trick: 0, seat: action.seat, text: `${action.nickname} takes over ${before}'s seat` }];
    }
    case "SET_OPTIONS":
      if (action.botLevel !== undefined && action.targetScore === undefined) {
        return [{ kind: "info", hand: H, trick: 0, seat: null, text: `bots now play at level ${next.botLevel ?? action.botLevel} of 10` }];
      }
      return [
        { kind: "info", hand: H, trick: 0, seat: null, text: `options: target ${next.targetScore}` },
      ];
    default:
      return out;
  }
}
