// MODEL — types only, no React, no Firebase, no I/O.
// Read EXECPLAN.md §4.2 for the design contract these types implement.

export type Suit = "C" | "D" | "H" | "S";
export type Rank = 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | "J" | "Q" | "K" | "A";
export type Card = { suit: Suit; rank: Rank };
export type Seat = "N" | "E" | "S" | "W";
export type Team = "NS" | "EW";

export const SUITS: readonly Suit[] = ["C", "D", "H", "S"] as const;
export const RANKS: readonly Rank[] = [2, 3, 4, 5, 6, 7, 8, 9, 10, "J", "Q", "K", "A"] as const;
export const SEATS: readonly Seat[] = ["N", "E", "S", "W"] as const;

export type Bid = "pass" | 2 | 3 | 4 | 5;

// How strong the computer players are, 1 (weakest) to 10. One setting for the
// whole table. What each level does is in bot/skill.ts.
export type BotLevel = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;
export const BOT_LEVELS: readonly BotLevel[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;
// Before the scale there were three named levels. Tables, saved games and
// settings from then still hold the names; each maps to the level that plays
// the same way (Hard: to the nearest, which is a little stronger).
export type LegacyBotLevel = "easy" | "medium" | "hard";
export const LEGACY_BOT_LEVEL: Record<LegacyBotLevel, BotLevel> = { easy: 1, medium: 7, hard: 10 };
// A table that never picked a level gets the strongest bots. (It was 7 until
// the look-ahead bot was fast enough on a phone; see bot/hard.ts.) Saved games
// replay their stored actions, so changing this never changes a replay.
export const DEFAULT_BOT_LEVEL: BotLevel = 10;
// A level from anything stored or received: a number 1..10, or an old name.
export function asBotLevel(x: unknown): BotLevel | null {
  if (typeof x === "number") return (BOT_LEVELS as readonly number[]).includes(x) ? (x as BotLevel) : null;
  if (typeof x === "string") {
    if (x in LEGACY_BOT_LEVEL) return LEGACY_BOT_LEVEL[x as LegacyBotLevel];
    return /^\d+$/.test(x) ? asBotLevel(Number(x)) : null;
  }
  return null;
}
export function botLevelOf(state: { botLevel?: unknown }): BotLevel {
  return asBotLevel(state.botLevel) ?? DEFAULT_BOT_LEVEL;
}
export type BidAmount = 2 | 3 | 4 | 5;

export type PlayedCard = { seat: Seat; card: Card };
export type TrickRecord = { cards: PlayedCard[]; winner: Seat };

export type Phase =
  | { kind: "lobby" }
  | { kind: "bidding"; turn: Seat; bids: Partial<Record<Seat, Bid>> }
  | {
      kind: "playing";
      trick: { cards: PlayedCard[]; leader: Seat; winner: Seat | null };
      // Per Elan's house rule: the pitcher's first card of the first trick
      // BECOMES trump. So trump is `null` until that card is played, then
      // locked for the rest of the hand. See §3 of EXECPLAN.
      trump: Suit | null;
      pitcher: Seat;
      bid: BidAmount;
      handLog: TrickRecord[];
    }
  | {
      kind: "scoring";
      trump: Suit;
      pitcher: Seat;
      bid: BidAmount;
      handLog: TrickRecord[];
      deltas: Record<Team, number>;
      pitcherMadeBid: boolean;
      applied: boolean;
    }
  | { kind: "gameOver"; winner: Team };

export type GameState = {
  gameId: string;
  players: Record<Seat, { uid: string; nickname: string } | null>;
  hands: Record<Seat, Card[]>;
  wonTricks: Record<Team, Card[]>;
  lastTrick: TrickRecord | null;   // only the immediately previous trick — see EXECPLAN cases 40–43
  score: Record<Team, number>;
  targetScore: 7 | 11 | 21;
  botLevel?: BotLevel;             // unset = DEFAULT_BOT_LEVEL (rooms made before levels existed)
                                   // read it with botLevelOf(): a saved state may still hold an old name
  phase: Phase;
  dealerSeat: Seat;
  randomSeed: number;
  handsPlayed: number;
};

export type Action =
  | { type: "JOIN_SEAT"; seat: Seat; uid: string; nickname: string }
  | { type: "START_HAND" }
  | { type: "BID"; seat: Seat; bid: Bid }
  | { type: "PLAY_CARD"; seat: Seat; card: Card }
  | { type: "RESOLVE_TRICK" }
  | { type: "SCORE_HAND" }
  | { type: "SET_OPTIONS"; targetScore?: 7 | 11 | 21; botLevel?: BotLevel | LegacyBotLevel } // old logs hold the names
  | { type: "LEAVE_SEAT"; seat: Seat; uid: string }
  // Hand a seat to someone else at any point in the game (online play: a bot
  // takes over a disconnected player's seat, or the player takes it back).
  // Compare-and-swap: applies only while the seat is held by `fromUid`, so two
  // clients racing to take the same seat resolve to whichever lands first.
  | { type: "REPLACE_SEAT"; seat: Seat; fromUid: string; uid: string; nickname: string };

export function teamOf(seat: Seat): Team {
  return seat === "N" || seat === "S" ? "NS" : "EW";
}

export function partnerOf(seat: Seat): Seat {
  return ({ N: "S", S: "N", E: "W", W: "E" } as Record<Seat, Seat>)[seat];
}

export function nextSeatCW(seat: Seat): Seat {
  return ({ N: "E", E: "S", S: "W", W: "N" } as Record<Seat, Seat>)[seat];
}

export function otherTeam(t: Team): Team {
  return t === "NS" ? "EW" : "NS";
}

export function cardEq(a: Card, b: Card): boolean {
  return a.suit === b.suit && a.rank === b.rank;
}
