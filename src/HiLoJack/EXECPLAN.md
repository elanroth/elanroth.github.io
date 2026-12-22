# Hi-Lo-Jack — Execution Plan (ExecPlan)

> A living document that guides one or more coding agents (and the human author, Elan) through building a 4-player, 2-versus-2 partnership trick-taking card game called **Hi-Lo-Jack** (also known as Pitch / Setback). The doc is self-contained — no external links are required to follow it. Update the **Progress**, **Surprises & Discoveries**, **Decision Log**, and **Outcomes & Retrospective** sections in-place as work happens; do not delete prior entries, only append.

---

## 1. Purpose / Big Picture

We are adding a new online multiplayer card game, **Hi-Lo-Jack**, to the existing personal site repo at `/Users/elanroth/Desktop/Life/elanroth.github.io`. The game lives at `src/HiLoJack/` and reuses the same Firebase Realtime Database (RTDB) backbone that the **Bananagrams** game (`src/Banagrams/`) already uses.

When this plan is complete, a user will be able to:

1. Visit a route (`/hilojack`) on the site, type a nickname, and either create a new lobby code or join one their friends shared.
2. Wait in a lobby for exactly four humans to join. The lobby UI assigns them into two partnerships of two (seats N, E, S, W; N–S vs E–W).
3. Play hand after hand of Hi-Lo-Jack until one team reaches the target score (default **11**). The game runs in real time across four browsers, synced via Firebase RTDB, the same way Bananagrams syncs tile placements.
4. View the game through **one of three selectable visual designs** (a "skin" picker). Each design is a different way of arranging a foreground "your hand" plus three other players around a virtual table. The user can switch skins from a menu at any time without leaving the game.

The visual goal: from the seated player's point of view, **their own cards are in the foreground**, the **partner sits across and is rendered angled or rotated**, and the **opposing team sits perpendicular** (left and right), with their cards rotated 90° / 270° relative to the viewer. We deliberately want to iterate on three quite different aesthetics — including more abstract ones — before picking a final look.

The architectural goal: cleanly separate **Model** (game state and rules), **View** (rendering / skins), and **Controller** (user input + Firebase sync), in the style described in the University of Pennsylvania CIS 120 lecture notes on the MVC pattern. The three layers are decoupled enough that the three visual designs can be built in parallel against the same Model, and the rules engine can be unit-tested without any UI at all.

---

## 2. Glossary (read this once; the rest of the doc uses these terms)

- **Hand**: One deal of cards, played out as a sequence of tricks, ending with point scoring.
- **Trick**: One round where each of the four players plays one card in clockwise order. The highest card according to trick-taking rules wins all four cards and leads the next trick.
- **Trump**: The suit chosen by the high bidder for the current hand. Trump cards beat any card of a non-trump suit.
- **Pitcher**: The player who won the bidding and therefore chose trump. The pitcher leads the first trick.
- **Bid**: A promise by a single player to win at least N of the four available scoring points (see §3) for their team during this hand. Legal bids are 2, 3, 4, or 5.
- **5 bid** (Elan's house terminology — we never call it "Smudge" anywhere in the codebase or UI): The maximum bid. The bidder's team promises to *take all 4 scoring points AND win every trick of the hand*. If made, +5 to the team's score. If failed, **−4 to the team's score** — the game never ends just because a 5 bid failed; negative scores are fine.
- **Last-trick affordance**: at any point during a hand, a player may tap a small "last trick" button to see the **immediately preceding** completed trick — and only that one. The trick before that one is never visible. Once a new trick is completed, the previously-stored "last trick" is overwritten and gone forever.
- **Game point** (lowercase): The count of card-value "pips" used to determine who gets the **Game** scoring point. Each 10 = 10 pips, A = 4, K = 3, Q = 2, J = 1; everything else = 0. The team with the most pips in its won tricks gets the Game scoring point. Tie = no one gets it.
- **Scoring point** (uppercase, four of them): **High**, **Low**, **Jack**, **Game**. See §3.
- **Seat**: One of N, E, S, W. Partnerships are fixed: N–S vs E–W. Seat is independent of which physical screen a player sits at; the View rotates the table so the local user is always "S" visually.
- **Skin**: One of three visual designs (Skin A / B / C). Choosing a skin only changes the View layer.

---

## 3. Rules of Hi-Lo-Jack as we will implement them

We will implement the **4-player partnership variant** as documented at highlowjack.com, with one small modification at the end (noted). Embedding the rules here so no external lookup is needed.

### 3.1 Deck and deal

- Standard 52-card deck. No jokers.
- One player is the **dealer**. After each hand the dealer rotates one seat clockwise.
- The dealer shuffles and deals **six cards per player**, in two passes of three cards each, starting with the player to the dealer's left, going clockwise. (The single-player "nine-card throwaway" rule from the source site is replaced by this simpler partnership deal because in a 4-player partnership game each player can hold a full hand of 6 cards without overdrawing the deck: 4 × 6 = 24 ≤ 52.)

### 3.2 Bidding

- Starting with the player to the dealer's left, going clockwise, each player gets exactly one chance to bid.
- Legal bids are **Pass, 2, 3, 4, or 5**. Each new bid must be strictly higher than all previous non-pass bids in that round, or Pass. 5 is the maximum.
- **The dealer may take it.** The dealer bids last and, instead of bidding higher, may take the pitch at the number the bid stands at (Elan's table rule, added 2026-12-08). Only the dealer; everyone else must still bid more. A dealer who takes it is the pitcher at that number.
- If the first three players all Pass, the **dealer is "stuck"** and must bid at least 2.
- The high bidder becomes the **pitcher** for this hand. We refer to this in conversation as "your team is bidding" or "your team pitched this hand" — it matters for the winning condition in §3.9.

### 3.3 Choosing trump and the first lead (Elan's house rule)

- The pitcher does **not** announce a trump suit separately.
- The pitcher **leads** the first trick by playing any card from their hand to the center, and **the suit of that card IS trump for the rest of the hand.** There is no in-between "choose trump" step.

### 3.4 Following suit (Elan's house rule)

- The suit led is the "lead suit". Each subsequent player, in clockwise order, must play one card according to these rules:
  - **If the lead card is a trump:** you must play a trump if you have one. If you have no trump, you may play any card.
  - **If the lead card is a non-trump AND you hold the lead suit:** you may either follow suit OR play a trump card (trumping in is always legal).
  - **If the lead card is a non-trump AND you do NOT hold the lead suit:** you may play **any card** — you are NOT forced to play trump. This is the house-rule variant point. (In some Pitch rulebooks trump is mandatory here; we don't enforce that.)

### 3.5 Winning a trick

- If any trump cards were played to the trick, the highest trump wins.
- Otherwise the highest card of the lead suit wins.
- Standard rank order, high to low: **A, K, Q, J, 10, 9, 8, 7, 6, 5, 4, 3, 2**.
- The winning player collects all four cards into their team's won-tricks pile, and leads the next trick.

### 3.6 The four scoring points

After all six tricks are played, the hand scores up to four points, distributed between the two teams:

- **High**: 1 point to the team that captured the highest trump card *that was actually played* during the hand. (If no trump was played at all, no High point is awarded.)
- **Low**: 1 point to the team that captured the lowest trump card *that was actually played*. (Same caveat.)
- **Jack**: 1 point to the team that captured the **Jack of trump** in any trick. If the Jack of trump was not dealt out (i.e. it stayed in the undealt portion of the deck), this point is simply not awarded.
- **Game**: 1 point to the team with the most "game pips" in its won tricks. Pips: 10→10, A→4, K→3, Q→2, J→1, all others 0. Tie = no Game point awarded.

### 3.7 Did the pitcher's team "make their bid"?

- After the four scoring points are tallied:
  - If the pitcher's team captured **at least as many** scoring points as the bid amount, both teams simply add what they earned to their running score.
  - If the pitcher's team captured **fewer** scoring points than the bid amount, the pitcher's team is "set" — they **subtract** the bid amount from their running score (scores can go negative). The opposing team still adds whatever points they earned.

### 3.8 The 5 bid (never call it "Smudge")

- A **successful 5 bid** — the pitcher's team wins all six tricks AND all 4 scoring points — scores **+5** for that team for the hand. This does not auto-win the game; it just adds 5 to the score like any other made bid would add its number.
- A **failed 5 bid** — the pitcher's team missed any of: a trick, the High point, the Low point, the Jack point (if Jack was in play), or the Game point — scores **−4** for that team for the hand. The game does **not** end on a failed 5. Negative scores are fine and persist.
- Edge case for §3.10: if the Jack of trump was never dealt, only 3 scoring points exist that hand. A 5 bid in that hand still requires "all tricks AND every scoring point that exists" — which is 3 points and 6 tricks. If achieved, it still scores +5. If missed, still −4. (This avoids the "5 bid is mathematically unwinnable" trap of requiring an undealt Jack.)

### 3.9 Winning the overall game ("you must be pitching to win")

This is Elan's house rule and it is load-bearing for the engine: **a team can only win the game on a hand in which their own team was the pitcher** (i.e. someone on their team won the bidding for that hand).

- Default target is **21 points**. (Configurable in lobby: 7, 11, or 21.)
- At the end of each hand, after the four scoring points are distributed and the bid is settled:
  - If the **pitcher's team** has a score ≥ target AND they **made their bid**, the pitcher's team wins. Game over.
  - If the pitcher's team has a score ≥ target but **failed their bid** (so their score may even have moved away from the target due to the −bid penalty), no one wins this hand; continue dealing.
  - If the **non-pitching team** has a score ≥ target, **they do not win**, no matter how far above the target they are. They simply keep accumulating. They must wait for a hand where someone on their team bids and that bid is made (with their team at or crossing the target on that hand) before they can close out the game.
- A team's score can grow arbitrarily high while they wait for a hand to pitch in. Likewise it can go arbitrarily negative. Neither triggers the game ending.

### 3.10 Edge cases we will explicitly test

These are written in **two passes**. The first pass is the foundation set; M1a implements the engine well enough to pass them. The second pass is the rigor pass; M1b adds cases that stress-test the rules from every direction we can think of, and we iterate until the engine survives all of them. The intent is "make this great" — over-test on purpose.

#### First pass (M1a) — foundation cases

1. A trick where every non-leader player sluffs because they hold neither the lead suit nor any trump.
2. A hand where the Jack of trump is never dealt to any player (so the Jack point is simply not awarded).
3. A hand where only one trump card is played in total — so High and Low both attach to the same card, and the same team scores both points.
4. A **successful 5 bid** from a 0–0 start: +5, but game continues because target (21) not reached.
5. A failed regular bid that drops a team's score **below zero** — score is allowed to go and stay negative.
6. The pitcher's team **makes more than the bid** (e.g. bids 3, captures all 4 points) — they score the actual points captured (4), not just the bid amount.
7. Both teams score points on a hand but the pitcher's team fails to make their bid — pitcher's team subtracts the bid amount; opponents add what they earned.
8. The opposing (non-pitching) team's score crosses 21 on a hand where they were *not* pitching — the game does **not** end; their score keeps climbing on subsequent hands.
9. The pitcher's team is below 21, bids and makes it, lands at exactly 21 — game ends, pitcher's team wins.
10. The pitcher's team is at 22 (already above target from prior non-pitching hands? — actually impossible by rule §3.9 unless they previously pitched; this case verifies the engine doesn't think "already over target" means anything until the closing-out hand happens). More cleanly: a team is at 25 having last pitched at 18, never bid since; next time they bid and make it, game ends.
11. Both teams are at ≥21 going into a hand. The pitcher's team makes their bid — pitcher's team wins regardless of the other team's score.
12. Both teams are at ≥21 going into a hand. The pitcher's team fails their bid — neither team wins; continue.
13. Dealer is "stuck": first three players all Pass, dealer is forced to bid 2.
14. The pitcher leads the first trick of the hand with a **non-trump** card. Other players must follow that suit or trump in.
15. The pitcher leads the first trick of the hand with a **trump**. Other players must play trump if they hold any.

#### Second pass (M1b) — rigor cases

16. Full bid escalation 2 → 3 → 4 → 5 in one bidding round; pitcher is whoever bid 5.
17. A player holds only trumps — every card they could play is legal at any time.
18. A player holds no trumps at all and the trump suit is led — they may sluff anything.
19. A player holds the lead suit AND trump on a non-trump lead — they may either follow suit or trump in; both are legal; both options appear in `legalPlays`.
20. A player holds the lead suit AND trump on a non-trump lead, chooses to trump in even though following would also be legal — engine accepts.
21. A player holds the lead suit AND trump on a non-trump lead, chooses to follow suit — engine accepts.
22. A player holds neither the lead suit nor trump on a non-trump lead — engine permits any card (sluff).
23. The Jack of trump is captured in the **last** trick of the hand and that decides the Jack point.
24. The highest trump played is captured in the **first** trick.
25. Pitcher bids 2 and overperforms, capturing all 4 points — score +4.
26. Pitcher bids 4 and exactly makes 4.
27. Pitcher bids **5** and succeeds (all 6 tricks, all 4 points) — score +5.
28. Pitcher bids **5** but the Jack of trump was not dealt that hand. The 5 bid still requires all available points (3) and all 6 tricks. If they get all 3 points and all 6 tricks, **score +5**. If they miss any, **−4**.
29. Pitcher bids **5**, takes 5 of 6 tricks — failed, **−4**.
30. Pitcher bids **5**, takes all 6 tricks but loses the Game point because the opposing team had higher pips counted from cards captured *before* the 5-bid sweep — actually impossible if they took all 6 tricks (all cards end up in their pile), so this case verifies the engine doesn't pretend the opponents have any cards captured.
31. Game-point tie on pip count → Game point is not awarded to anyone; pitcher's bid of 3 falls 1 short → −3.
32. Pitcher bids 3, captures High and Low and Game but no Jack (Jack was dealt to opponents and they captured the trick containing it) → +3 made, opponents +1 (Jack).
33. Pitcher tries to play a card not in their hand — engine refuses, state unchanged.
34. Pitcher tries to play an illegal card (didn't follow suit when they could have, didn't play trump when trump was led and they had it) — engine refuses, state unchanged.
35. A `PLAY_CARD` is dispatched when it isn't that seat's turn — engine refuses, state unchanged.
36. A `BID` is dispatched when it isn't that seat's bid turn — engine refuses.
37. Two players race to `PLAY_CARD` simultaneously; RTDB serializes; the loser's action gets applied to a state where it's no longer their turn — engine refuses the second one cleanly.
38. A `BID` is dispatched with a non-pass value not strictly higher than the current high non-pass bid — engine refuses. (Except from the dealer, who may bid the same number and so take the pitch; lower is still refused.)
39. A `BID` of "pass" is always legal on a player's bid turn.
40. **lastTrick visibility**: at the start of a hand, `lastTrick` is `null`. During the first trick of the hand, `lastTrick` is still `null` (there's no prior trick yet this hand).
41. **lastTrick visibility**: after the first trick of a hand resolves, `lastTrick` holds those 4 cards plus the winner.
42. **lastTrick visibility**: after the second trick of a hand resolves, `lastTrick` is **replaced** by the second trick's cards. The first trick is no longer accessible anywhere in state — gone forever.
43. **lastTrick visibility**: on a new hand (`START_HAND`), `lastTrick` is reset to `null`.
44. The pitcher's team's score is at 20, they bid 2, they capture only 1 point — failed, −2 → land at 18, game continues.
45. The pitcher's team's score is at 19, they bid 2, they capture exactly 2 → land at 21, game ends.
46. The pitcher's team's score is at 18, they bid 2, they capture 4 (overperform) → land at 22, game ends (≥ target).
47. Non-pitching team is at 30, pitching team is at 5. Pitching team bids 3, makes it, lands at 8. Game continues. Non-pitching team still cannot win until they bid and make.
48. Non-pitching team is at 30, then they win the bid on the next hand, bid 2, fail, lose 2, land at 28. Game continues — they're above 21 but they failed their bid.
49. Non-pitching team at 30, wins next bid, bids 2, captures 2 — game ends, they win.
50. Two consecutive failed bids drop a team from +1 to −5. Negative scores carry and are displayed as negatives in the UI.
51. The dealer rotates one seat clockwise after each hand (N → E → S → W → N).
52. Replay determinism: given a `randomSeed` and the same sequence of `Action`s, the reducer produces the same final `GameState` byte-for-byte (used by the action log replay validation in M3).
53. A trick is fully complete (4 cards played) and is sitting on the table awaiting `RESOLVE_TRICK` (so the UI can show it) — no other action moves the game forward until `RESOLVE_TRICK` fires.
54. Calling `RESOLVE_TRICK` on an incomplete trick is a no-op.
55. Calling `CHOOSE_TRUMP` outside the `selectingTrump` phase is a no-op.

---

## 4. The MVC architecture we will follow

We are following the Model–View–Controller separation as taught in University of Pennsylvania's CIS 120 course notes (paraphrasing them here so this doc stays self-contained):

- **Model**: all game state and the pure functions that mutate it in response to abstract events. The Model knows nothing about pixels, animations, mouse positions, or Firebase. It is testable with plain function calls.
- **View**: a function from Model → pixels. Multiple Views can exist for the same Model. A View reads the Model and renders it; it does not own state besides ephemeral animation/UI state.
- **Controller**: bridges the user and the network into Model events. The Controller is the only layer that talks to Firebase, listens to keyboard/mouse, and decides which Model action to dispatch.

This separation is what unlocks parallel work: once we agree on the Model's public types and action shapes, three skin developers can build three Views in parallel against a shared in-memory Model fixture, while a fourth track builds the Controller wiring against the same Model.

### 4.1 File layout

```
src/HiLoJack/
├── EXECPLAN.md                   # this file
├── engine/                       # MODEL — pure, no React, no Firebase
│   ├── types.ts                  # Card, Suit, Rank, Seat, Bid, HandState, GameState, Action
│   ├── deck.ts                   # newDeck(), shuffle(seed), deal(state)
│   ├── rules.ts                  # legalPlays(state, seat), winnerOfTrick(trick, trumpSuit)
│   ├── scoring.ts                # scoreHand(handState): { high, low, jack, game } → team deltas
│   ├── reducer.ts                # pure reducer(state, action) → state
│   └── reducer.test.ts           # vitest unit tests covering §3.10 edge cases
├── controller/
│   ├── firebase.ts               # re-uses the same firebase init as Bananagrams
│   ├── rtdb.ts                   # subscribe(gameId), dispatchRemote(gameId, action)
│   ├── useGame.ts                # React hook: returns [state, dispatch] backed by RTDB
│   └── input.ts                  # turns clicks/keys into engine Actions
├── view/
│   ├── shared/
│   │   ├── Card.tsx              # renders a single card; takes orientation prop
│   │   ├── SeatLabel.tsx
│   │   ├── BidPanel.tsx
│   │   ├── ScoreBoard.tsx
│   │   └── TrickArea.tsx         # the 4-card center region
│   ├── SkinA_Realistic.tsx       # see §5
│   ├── SkinB_TopDownMinimal.tsx  # see §5
│   ├── SkinC_AbstractSuitRadar.tsx
│   └── SkinPicker.tsx            # toggle between A / B / C; persists choice to localStorage
├── App.tsx                       # mounts Lobby → Game, picks Skin, wires Controller
├── Lobby.tsx                     # join/create, nickname, seating, ready-up
└── routes.tsx                    # adds "/hilojack" to the site's top-level router
```

### 4.2 Stable public interfaces (the contract that lets parallel work happen)

The Model exposes exactly these types (full TS shapes will be filled in during Milestone L1; this is the locked-in shape):

```
type Suit = "C" | "D" | "H" | "S";
type Rank = 2|3|4|5|6|7|8|9|10|"J"|"Q"|"K"|"A";
type Card = { suit: Suit; rank: Rank };
type Seat = "N" | "E" | "S" | "W";
type Team = "NS" | "EW";

type Bid = "pass" | 2 | 3 | 4 | 5;   // 5 replaces what other variants call "Smudge"
type PlayedCard = { seat: Seat; card: Card };

type TrickRecord = { cards: PlayedCard[]; winner: Seat };

type Phase =
  | { kind: "lobby" }
  | { kind: "bidding"; turn: Seat; bids: Partial<Record<Seat, Bid>> }
  | { kind: "selectingTrump"; pitcher: Seat; bid: 2|3|4|5 }
  | { kind: "playing"; trick: { cards: PlayedCard[]; leader: Seat; winner: Seat | null };
      trump: Suit; pitcher: Seat; bid: 2|3|4|5; handLog: TrickRecord[] }
  | { kind: "scoring"; trump: Suit; pitcher: Seat; bid: 2|3|4|5; handLog: TrickRecord[];
      deltas: Record<Team, number>; pitcherMadeBid: boolean }
  | { kind: "gameOver"; winner: Team };

type GameState = {
  gameId: string;
  players: Record<Seat, { uid: string; nickname: string } | null>;
  hands: Record<Seat, Card[]>;            // private; redacted per-uid on the wire
  wonTricks: Record<Team, Card[]>;        // flat pile of every card the team captured this hand
  lastTrick: TrickRecord | null;          // ONLY the immediately previous trick — see edge cases 40–43
  score: Record<Team, number>;            // can go negative; can exceed targetScore without winning
  targetScore: 7 | 11 | 21;               // default 21
  phase: Phase;
  dealerSeat: Seat;
  randomSeed: number;
};

type Action =
  | { type: "JOIN_SEAT"; seat: Seat; uid: string; nickname: string }
  | { type: "START_HAND" }
  | { type: "BID"; seat: Seat; bid: Bid }
  | { type: "CHOOSE_TRUMP"; suit: Suit }
  | { type: "PLAY_CARD"; seat: Seat; card: Card }
  | { type: "RESOLVE_TRICK" }   // fired by Controller after the 4th card has been on screen long enough
  | { type: "SCORE_HAND" }
  | { type: "SET_OPTIONS"; targetScore?: 7|11|21 };
```

Note the absence of `softSmudge`: per §3.8, a failed 5 bid is always −4 and never ends the game, so there's no toggle. Note also that `lastTrick` lives at the top level of `GameState` (not inside the playing phase) so the View can always read it during a hand and the controller doesn't need to special-case "we're between tricks".

Views consume `GameState` and a `dispatch(action)` function. **Views never construct an `Action` that the engine doesn't define.** Adding a new visual flourish never requires changing engine types.

### 4.3 Firebase shape (mirrors Bananagrams' RTDB style)

```
/hilojack/{gameId}/
  meta/         { createdAt, status, targetScore, softSmudge }
  players/      { N: {uid,nick,lastSeen}, E: ..., S: ..., W: ... }
  state/        the redacted shared GameState (no opponent hands)
  hands/{uid}/  that uid's private hand (RTDB rules restrict read to that uid)
  actions/      append-only log of Actions for spectator replay & debugging
```

We will extend `database.rules.json` to add a `/hilojack/{gameId}` branch that mirrors the `/games/{gameId}` permissions but adds the per-uid `hands` privacy.

---

## 5. The three visual designs (Skins A, B, C)

We will build all three. They share the Card, BidPanel, and ScoreBoard primitives in `view/shared/` but lay them out radically differently. Each skin is a single React component that takes `(state, dispatch)` and renders the whole table.

In all three skins, the local player's hand is always displayed at the **bottom (south)** of the screen regardless of their actual logical seat. We rotate the rendered layout so that local seat ↦ S, partner ↦ N, left opponent ↦ W, right opponent ↦ E.

Every skin must also implement the **last-trick affordance**: a small unobtrusive control (a button, a peeled-corner card on the table, a glowing dot — skin-specific) that, when held or hovered, reveals the immediately previous trick (the four cards plus an arrow indicating who won them). Release / un-hover hides it again. Only the previous trick is ever visible — never further back — because the engine only stores `lastTrick` and discards older history. At the very start of a hand (and during the first trick of a hand) the affordance is disabled or hidden, because `lastTrick` is `null`.

### Skin A — "Felt Table" (skeuomorphic 3D)

A warm-green felt poker-table background fills the viewport. The viewer's hand is fanned across the bottom edge, slightly angled outward as if held in two hands. The partner's cards across the top are drawn face-down at smaller scale and tilted ~12° backwards using CSS `perspective` + `rotateX(35deg)` to suggest they're physically on the far side of the table. The two opponents on the left and right have their cards drawn as a vertical strip rotated 90° / 270° so the card backs face inward toward the table center. The center of the table is a darker oval; played cards land there with a brief CSS transition tracking from each seat toward center, settling at the seat's compass angle. Suit colors are classic: hearts/diamonds red, clubs/spades black. Animations are physical and subtle. This is the "looks like a real table" option.

### Skin B — "Top-Down Minimal" (flat schematic)

Pure top-down, zero perspective. The viewport is a 3×3 CSS grid; the four corners and edges hold the four seats; the center cell is the current trick. Cards are flat rectangles with thin borders, large rank glyphs, and a small suit pip. Partner's cards (top row) are drawn rotated 180° so their rank reads "into" the table. Left/right opponents' cards are rotated 90° / 270°. The whole thing looks like a tabletop game manual diagram — no shadows, no felt, no animation beyond simple slide-in. This is the "information first" option, optimized for readability and accessibility.

### Skin C — "Suit Radar" (abstract)

The most experimental. The screen is a dark background with a circle in the center. Each of the four seats is represented as a wedge of the circle (think pie chart with four quarters). A player's hand is rendered as a small fan of cards floating just inside their wedge, but rather than showing cards as rectangles, each card is a glowing dot whose **angle** in the wedge encodes its suit and whose **radial distance** from center encodes its rank — high cards float toward the rim, low cards toward the center. Played cards travel from each wedge toward the absolute center, forming the current trick as a small constellation at the bullseye. The viewer's own dots are slightly larger and labeled. Trump suit is highlighted with a colored arc around the perimeter. This is the "art piece" option; it intentionally trades realism for a synoptic view of who holds what kind of card.

We can also try later iterations (Skin D and beyond) once one of these proves promising; nothing about the architecture forces three forever.

---

## 6. Parallel work tracks (how multiple coding agents can collaborate)

Once Milestone **M1** is merged (it locks in the Model's types and a working pure reducer with passing unit tests), the following four tracks can run **fully in parallel** because they share no files and each consumes only the Model's public interface:

- **Track L (Logic)** — owns `engine/`. After M1 this track refines edge-case handling, adds property-based tests, and is the canonical source of truth on rules.
- **Track V-A (Skin A)** — owns `view/SkinA_Realistic.tsx` and contributes shared primitives in `view/shared/`.
- **Track V-B (Skin B)** — owns `view/SkinB_TopDownMinimal.tsx`.
- **Track V-C (Skin C)** — owns `view/SkinC_AbstractSuitRadar.tsx`.
- **Track C (Controller)** — owns `controller/` and `Lobby.tsx`. Wires Firebase, presence, action broadcasting, and turns user input into `Action`s. Track C also owns the redaction logic that strips opponents' hands out of the shared state before writing it to RTDB.
- **Track I (Integration)** — owns `App.tsx`, `SkinPicker.tsx`, `routes.tsx`, and end-to-end manual playtesting. Becomes active in M3.

Conflict avoidance:
- Shared primitives in `view/shared/` are touched first by Track V-A (which sets their props/contracts in M2); V-B and V-C consume them. If V-B or V-C need a new prop, they add it in a backward-compatible way and post a one-line note to **Surprises & Discoveries** below.
- Only Track L may modify `engine/types.ts`. Any other track that thinks the Model needs a new field must file an entry in **Decision Log** describing why, and wait for Track L to make the change.

---

## 7. Milestones (the canonical ordering)

We use milestone codes (M1, M2, ...) so progress entries can refer to them tersely.

### M1 — Model spike (sequential, blocks everything else). Done in two passes.

#### M1a — First-pass engine + first-pass tests

Implement `engine/types.ts`, `engine/deck.ts`, `engine/rules.ts`, `engine/scoring.ts`, `engine/reducer.ts`. Write `engine/reducer.test.ts` covering every edge case **1–15** from §3.10's first-pass list. No React. No Firebase. The reducer must be pure: `reducer(state, action)` returns a new state, mutating nothing.

The point of M1a is to get a believable end-to-end skeleton: lobby → bid → trump → play 6 tricks → score → next hand. Cleanliness matters more than completeness; the second pass will expose what we got wrong.

**Concrete commands** (run from repo root, which is `/Users/elanroth/Desktop/Life/elanroth.github.io`):

```
mkdir -p src/HiLoJack/engine
# author types.ts, deck.ts, rules.ts, scoring.ts, reducer.ts, reducer.test.ts
npx vitest run src/HiLoJack/engine
```

**Validation:** Vitest reports `Tests  15 passed (15)` minimum, one named test per case 1–15. No `.skip` or `.todo`. The full M1a engine compiles with `npx tsc --noEmit`.

#### M1b — Rigor pass: cases 16–55 + iterate engine until they all pass

Add tests for every case 16–55 in §3.10's second-pass list. Expected outcome: a meaningful fraction of these will *fail* against the M1a engine and surface bugs. Iterate the engine until they pass. Any rule ambiguities discovered during this pass get written into **Decision Log** with the chosen resolution. Any genuinely surprising findings get written into **Surprises & Discoveries**.

The "make it great" target: by the end of M1b the engine plays a full hand correctly against random sequences of legal actions, refuses illegal actions cleanly, and the replay determinism property (case 52) holds.

**Concrete commands:**

```
# append cases 16–55 to reducer.test.ts (or split into rules.test.ts / scoring.test.ts for legibility)
npx vitest run src/HiLoJack/engine
# iterate: when a test fails, fix the engine, re-run
npx tsc --noEmit
```

**Validation:** Vitest reports `Tests  55 passed (55)` minimum. A short property test using a seeded RNG runs 100 random hands and finds no rule violations. `npx tsc --noEmit` is clean.

### M2 — Three skins in parallel against a mock Model

With M1's types locked, spawn three parallel agents (one per skin). Each agent imports the engine types but uses a hand-written `mockGameState` fixture from `view/shared/__fixtures__/midHand.ts` — no Firebase yet. Each skin must render: (a) the lobby seating screen, (b) the bidding phase with a bid panel, (c) an in-progress trick with one card already played from each of three seats, (d) the scoring screen between hands, (e) the game-over screen. Each agent commits its skin in its own file; merges to the same branch should not conflict because they touch disjoint files plus the shared/ primitives that Track V-A established first.

**Concrete commands:**
```
mkdir -p src/HiLoJack/view/shared/__fixtures__
# author midHand.ts with a deterministic fixture
npm run dev
# in three browser tabs at http://localhost:5173/hilojack?skin=A , ?skin=B , ?skin=C
```

**Validation:** Each of the three URLs renders without console errors and shows the five required screens (lobby / bidding / playing / scoring / gameOver) when a dev-only "next phase" button is clicked. We capture one screenshot of each skin in each phase (15 screenshots total) and link them in **Surprises & Discoveries** for design review.

### M3 — Controller + Firebase wiring (sequential, depends on M1)

Implement `controller/firebase.ts` (re-export the same Firebase app instance Bananagrams uses; do not init twice), `controller/rtdb.ts` (subscribe + dispatch), `controller/useGame.ts`, `Lobby.tsx`, and the redaction layer that ensures only `state` and the per-uid `hands/{uid}` get written to RTDB. Extend `database.rules.json` to add the `/hilojack/{gameId}` branch.

Crucially, this track also adds **server-trusted action validation** in the client: before any client dispatches `PLAY_CARD`, the client checks `rules.legalPlays(state, seat).includes(card)`. If false, it refuses. (We have no server; security is by client honesty plus an audit log in `/hilojack/{gameId}/actions/`.)

**Concrete commands:**
```
# edit database.rules.json — add /hilojack branch mirroring /games with per-uid hand privacy
firebase emulators:start --only database  # local sanity check
npm run dev  # then open 4 tabs at /hilojack and run a full hand
```

**Validation:** Four browser tabs in incognito (so each gets a distinct uid) can complete one full hand from lobby through scoring. Each tab can see its own hand but not the other three. The `/hilojack/{gameId}/actions/` log lists every action in order, and replaying the log through the pure reducer reproduces the final state exactly.

### M4 — Integration, skin switching, polish

Wire `App.tsx`, `SkinPicker.tsx`, and add `/hilojack` to the site router. Add a "Switch skin" menu item that re-renders without dropping the connection. Add small touches: a turn indicator (glowing border on the current player's seat), a bid history strip, a "rules" overlay that paraphrases §3, and a "leave game" affordance. Run an end-to-end playtest from a clean Firebase state, with four real humans (Elan plus three friends or three private tabs) playing one full game to 11.

**Validation:** One full game completes without console errors. Switching skin mid-game preserves state. The winning team's seats glow.

### M5 — Decision point: which skin wins?

Not a build step — a review meeting. After M4, Elan picks which of A/B/C is the default. The losers stay in the codebase as opt-in skins. Decision is recorded in **Decision Log** below. If "more iteration needed", we spec Skin D here.

---

## 8. Progress

Append entries with an ISO date and the milestone code. Do not edit prior entries — only append.

- [x] **2026-05-29** — ExecPlan authored and saved at `src/HiLoJack/EXECPLAN.md`.
- [x] **2026-05-30** — ExecPlan revised with Elan's house rules: 5-bid replaces Smudge, target 21, must-pitch-to-win, lastTrick visibility, M1 split into M1a/M1b, edge cases tripled to 55.
- [x] **2026-05-30** — M1a complete. `engine/{types,deck,rules,scoring,reducer}.ts` authored. `reducer.test.ts` covers cases 1–15 + a smoke end-to-end hand. `npx vitest run src/HiLoJack/engine` → 16/16 green.
- [x] **2026-05-30** — M1b complete. Added cases 16–55 (skipping 51 numbering in the second pass since the doc lists 55 cases, not 56) plus a 100-hand seeded property test. `npx vitest run src/HiLoJack/engine` → 57/57 green. `npx tsc --noEmit` → zero errors in HiLoJack files (one pre-existing error in `strategy-lab/StrategyLabApp.tsx` unrelated to this work).
- [x] **2026-05-30** — M2 foundation: `view/shared/{SkinProps,orientation,Card,BidPanel,ScoreBoard,LastTrickButton,PhaseSwitcher}.tsx` and `view/shared/__fixtures__/midHand.ts` (deterministic fixtures for all six phases). The locked SkinProps contract: `{ state, localSeat, dispatch, devPhaseSwitcher? }`.
- [x] **2026-05-30** — M2 skins built in parallel via three independent subagents. Each produced a working `view/Skin{A,B,C}_*.tsx` that compiles clean. Reports captured below in Surprises.
- [x] **2026-05-30** — M3 complete. `controller/{firebase,rtdb,useGame,identity}.ts` and `Lobby.tsx` written. `database.rules.json` extended with `/hilojack/{gameId}/{meta,players,actions}` and a `/hilojackMeta` index. Each client subscribes to the action log and replays via the pure reducer — the same event-sourcing pattern Bananagrams uses for grants/state.
- [x] **2026-05-30** — M4 complete. `HiLoJackApp.tsx` (lobby ↔ live skin switching) and `view/SkinPicker.tsx` (localStorage-persisted A/B/C). Wired into `App.tsx`: route `?tab=hilojack&full=1` lands on the lobby. Dev fixture mode at `?tab=hilojack&full=1&hjdev=1` lets each skin be visually iterated against the fixture without joining a real game. `npx tsc --noEmit` shows only the pre-existing `strategy-lab` error; `npx vitest run src/HiLoJack/engine` still 57/57.
- [x] **2026-05-30** — M5 recommendation logged in Decision Log (see below). Default skin = **A (Felt Table)** because it most closely matches the user's initial brief ("fun foreground scene … partner across angled down … other team perpendicular"). Skin B is the accessibility fallback; Skin C is the "signature" experimental option featured in the picker.
- [x] **2026-05-30** — Elan confirmed Skin A is the keeper after viewing it live. No code changes needed (A was already the localStorage default); plan updated to reflect "user-confirmed" rather than "recommended".
- [x] **2026-05-30** — User-requested: lobby audit + fix (see Surprises). Now creates lobbies reliably; "Start hand" gates on engine state; "leave" releases the seat.
- [x] **2026-05-30** — User-requested: bots + mobile pass. Added `bot/heuristics.ts` (pickBid / pickTrump / pickCard / pickAction / nextBotAction) and `bot/useBotDriver.ts` (host-only React hook that auto-dispatches bot actions with a 700ms delay). Added `LEAVE_SEAT` engine action so bots can be removed/replaced. Lobby UI now has per-seat "Take it" / "+ Bot" / "Remove" buttons and a "Fill remaining seats with bots" shortcut. `identity.ts` switched to localStorage so the host's uid (and therefore host status, and therefore bot ownership) survives refresh. Mobile-friendly padding/sizing on the Lobby. Tests: 20 new bot tests including a full 4-bot hand simulation and 5-consecutive-hand dealer-rotation simulation. Total now 96 tests across engine + controller + bot.
- [x] **2026-05-30** — User-requested **rule change**: trump-by-first-lead. Pitcher's first card sets trump; there is no separate "choose trump" step. Engine: removed the `selectingTrump` phase and the `CHOOSE_TRUMP` action; `playing.trump` is now `Suit | null` (null until the first card lands). Reducer transitions `bidding → playing(trump=null)` directly; `PLAY_CARD` on an empty trick with `trump=null` sets trump to the card's suit (only the pitcher can make that opening play). `legalPlays` accepts `Suit | null`. Bot: `pickCard` now picks the highest card of its strongest suit on the opening lead (which sets trump in the bot's best suit), and the new lead heuristic is "highest trump first" on every later lead. Fixture `selectingTrump` renamed `openingLead` (still a `playing` phase, just with `trump=null`). All three skins replaced their trump-picker UI with a small "playing the opening lead sets trump" banner. Test deltas: removed CHOOSE_TRUMP-based tests, added explicit tests for the first-card-sets-trump path and for refusing non-pitcher first leads. 99 tests passing across engine + controller + bot.

- [x] **2026-11-30** — User-requested: **practice mode, event log, skins B/C → Forge.**
  - **Practice mode is now the default entry.** `?tab=hilojack&full=1` lands in a fully local game: you sit South, N/E/W are bots, no Firebase, no lobby. `practice/driver.ts` is pure (`setupPractice`, `practiceStep`, `replayPractice`, `runPracticeGame`); `practice/usePracticeGame.ts` drives the reducer in React state with timers (bots 700ms, trick resolve 1.3s, score 0.9s, next hand 3.5s), persists `{seed, events}` in localStorage so a refresh resumes the exact game, and exposes `window.__hlj = { state, log, dispatch, logText(hand?), seed, newGame, redeal, replayHand }`. `practice/PracticeApp.tsx` adds a toolbar: seed, hand number, New game / Redeal (fresh shuffle of the current hand) / Replay hand (same cards from the deal), and a "Play online →" link. `?seed=N` seeds the RNG (otherwise random); the seed is written into the URL and the log. Routing in `HiLoJackApp.tsx`: `&lobby=1` → online lobby (Firebase, unchanged), `&hjdev=1` → fixture view, else practice. The lobby has a "← Practice vs bots" link back.
  - **Event log** (`log/describe.ts`, `log/logger.ts`, `log/LogPanel.tsx`). Every event gets `#id`, timestamp, hand `H#`, trick `T#`, seat and a one-line text: deal (seed, dealer, all four hands), each bid and card with the bot's reason (`bot/heuristics.ts` gained `pickBidWithReason` / `pickCardWithReason` / `pickActionWithReason`; the old functions delegate, and `nextBotAction` now also returns `reason`), trick resolution (winner + why), scoring breakdown naming the High/Low/Jack/Game cards and pip totals, score applied, game over, and every rejected action with the reducer's reason (`rejectionReason` mirrors the reducer guards). Panel: L key or "Log" button, newest at bottom, auto-scroll, monospace, filter by hand, Copy (text) / Download (JSON). Practice log persists in localStorage (cap 2000) and mirrors to `console.debug("[HLJ] …")`. Online games log too: `useGame` feeds a logger from the replayed action stream (`game.logger`), shown in the same panel (no bot reasons online).
  - **Skins.** Deleted `SkinB_TopDownMinimal.tsx` and `SkinC_AbstractSuitRadar.tsx`. New **Skin B "Forge"** (`view/SkinB_Forge.tsx`): forge tokens scoped under `.hlj-forge` (paper + radial purple glow, white surfaces with 2px ink border and 5px offset `--accent` hard shadow, accent-soft section heads with 11px uppercase Inter labels, Fraunces names, JetBrains Mono scores/bids, purple active seat and legal-card ring, `--accent-warm` trump badge); Google Fonts are injected on mount. Same geometry as A. Shared components gained a `variant="forge"` prop (Card, BidPanel, ScoreBoard, LastTrickButton) rather than being forked. `view/skins.ts` is the registry; SkinPicker offers A/B only and migrates a stored "C" to "A".
  - **Skin A 9♣ → "6♣" bug.** Cause: `CardFace` printed the bottom-right index upright, so the partner's played card (rotated 180°) showed that corner upside down at the top-left, and an inverted 9 reads as 6. Fix: like a real card, the bottom-right index is now itself rotated 180°, so after any 180° rotation the top-left corner reads upright; 6 and 9 are also underlined. Also moved Skin A's scoreboard below the fixed SkinPicker and moved "Next trick" below the trick so it no longer covers South's card (both skins).
  - Tests: +7 logger tests, +7 practice-driver tests (4 seeded full games vs bots with zero rejections and replay determinism, plus a random-legal human). `npx vitest run src/HiLoJack` → 145/145. `npx tsc --noEmit` → clean for HiLoJack (one error in `src/Banagrams/engine/tests/Fixes/fixes.test.ts`, from separate in-progress Banagrams work). Played several tricks in the built-in browser across both skins; refresh-resume, rejection logging and hand-2 auto-deal were confirmed.

- [x] **2026-11-30 (later)** — User-requested follow-ups after Elan played practice mode:
  - **No compass seats in the UI or log.** Players are named: across (engine N) = **Alice**, left (W) = **Bob**, right (E) = **Charlie**, human = **You** (`BOT_NAMES` in `bot/heuristics.ts`; online bots at S are "Dana"). Teams show as **Us / Them** in score panels, and as "Alice & You" / "Bob & Charlie" on game over. `view/shared/names.ts` (`displayName`, `teamShort`, `teamMembers`, `initialOf`) is used by both skins, BidPanel, ScoreBoard (now takes `localSeat`) and LastTrickButton. Seats stay internal to the engine, tests and the online lobby. The log uses a `Namer` (`log/describe.ts`): `practiceNamer()` gives "Bob(bot) plays …", "You were dealt …", "trick 1 to You (us) …", "GAME OVER: Alice & You win …". Online games name players by nickname. The default `seatNamer` (letters) is kept for engine-level tests. The fixture players are now Alice/Bob/Charlie/You.
  - **Forge theme: Light / Dusk / Dark.** A three-segment control appears next to the skin picker while Forge is active (`view/forgeTheme.tsx`, a `useSyncExternalStore` store). It is persisted as `localStorage.hilojack_forge_theme` and, until a choice is stored, follows `prefers-color-scheme` (dark → Dark, else Light). `FORGE_CSS` defines one palette block per theme (`.hlj-forge`, `[data-theme="dusk"]`, `[data-theme="dark"]`) over semantic variables (`--paper`, `--surface`, `--ink`, `--text`, `--hard`, `--label`, `--hi`, `--legal`, `--card-*` …). Card faces stay white with black/red pips in every theme.
  - **Auto-finish tricks** toggle in the practice toolbar: off by default, persisted as `localStorage.hilojack_practice_autofinish` ("1"/"0"). When off, `practiceStep` returns null on a full trick and on an applied scoring phase, so the four cards stay put (bots wait) until "Next trick" / "Next hand" or Space/Enter (`continueAction`, `continueGame`). When on, a full trick resolves after 2.0s (was 1.3s) and the next hand deals after 3.5s. The setting is logged at game start and whenever it changes. The skins' scoring button now reads "Next hand →".
  - Tests: practice driver tests updated for names, plus two new ones (auto-finish gating; names-only log with a regex guard against seat letters and NS/EW). `npx vitest run src/HiLoJack` → 147/147. `tsc` clean for HiLoJack. Browser: played a hand in Forge (Dark, Dusk, Light) and Skin A. Verified that a full trick waits with auto-finish off, Space resolves it, auto-finish on resolves after ~2s, the scored hand waits, and Enter deals the next hand.

- [x] **2026-11-30 (later still)** — Two tweaks. (a) **Last trick reveals on hover** in both skins (`view/shared/LastTrickButton.tsx`): mouse pointer-enter shows it, pointer-leave hides it, and clicks change nothing. A touch/pen tap toggles it, since touch has no hover. The popover hangs from a `top-full pt-2` wrapper so the gap under the button stays inside the hover area. (b) **Hand verdicts are team-phrased**: "We made it" / "We were set" / "They made it" / "They were set" in both skins' scoring panels. The game-over screen already says "We win" / "They win". The log scoring line likewise reads "…; They made it (pitcher Bob bid 2); …" via a new `Namer.teamSubject` and `verdict()` in `log/describe.ts`. 147/147 tests pass, tsc is clean for HiLoJack, and both behaviours were checked in the browser.

- [x] **2026-11-30 (hand reveal)** — End-of-hand reveal window, built as **three variants** for Elan to choose between (`view/reveal/`). A pure `revealModel.ts` turns a scoring-phase state into a model:
  - four boxes in order High / Low / Jack / Game, each with Us or Them, the card that took it, and the pips us–them for Game; the Jack greys out as "not dealt", and a tied Game shows "tied";
  - points taken, the hand delta (−bid / −4 when set), and the running score;
  - the verdict "We made it" / "They were set", plus "We win" / "They win" when the hand ends the game;
  - a timing schedule: boxes at 0.3 / 0.9 / 1.5 / 2.1s, totals at 2.8s, verdict at 3.5s. With prefers-reduced-motion everything shows at once.

  The variants:
  - `Variant1_FlipCards` — a modal of flipping tiles, totals counting up, a stamped verdict.
  - `Variant2_Ledger` — a Forge-style table where checks slide into the Us / Them columns, with a running tally and a verdict band.
  - `Variant3_TableSlide` — point-cards slide across the table into Us / Them piles, with a totals strip and the verdict.

  All three take the same `RevealVariantProps` and work in Skin A and Forge Light / Dusk / Dark. A click inside skips to the end.

  The host (`HandReveal.tsx`) keeps the scoring snapshot, so a game-ending hand is still revealed after the phase becomes gameOver. Skins hide their own result panels via the new optional `SkinProps.hideHandResult`. With auto-finish off the window waits for "Next hand" or Space/Enter, which now applies the score and deals in one go. With it on, the next hand deals 6s after the score is applied (reveal + ~3s).

  Picker: `?tab=hilojack&full=1&reveal=1` shows all three variants with Replay, a skin and theme switch, and three fixture hands (Jack dealt / not dealt / game-winning) found by seeded simulation in `fixtures.ts`. Practice mode uses `&revealVariant=1|2|3`, persisted as `localStorage.hilojack_reveal_variant` (default 1), plus a dropdown in the toolbar. Online games also show the window.

  +8 tests (`revealModel.test.ts`): 155/155. tsc is clean for HiLoJack.

- [x] **2026-11-30 (reveal chosen)** — Elan picked **Flip cards**, which is now the only hand reveal (`view/reveal/FlipCardsReveal.tsx`, renamed from `Variant1_FlipCards.tsx`).
  - Deleted the Ledger and Table-slide variants, the `&reveal=1` picker (`RevealPicker.tsx`) and its seeded fixtures (`fixtures.ts`).
  - Removed `&revealVariant`, the `hilojack_reveal_variant` localStorage setting, and the toolbar's "Hand reveal" dropdown and compare link.
  - `HandReveal.tsx` now always renders the flip cards; `shell.tsx`, `useReveal.ts` and `revealModel.ts` are kept.
  - The fixture test was dropped. 154/154 HiLoJack tests pass and tsc is clean.

- [x] **2026-12-03** — User-requested: **phone layout** (practice and online, both skins).
  - `view/shared/useViewport.ts`: `compact` (width < 640 or height < 500) and `short` (height < 500, a phone held sideways), plus `handStep`, which overlaps the local hand just enough to fit the screen width.
  - `view/GameChrome.tsx` owns everything around the table. Desktop is unchanged (skin picker top-left, practice toolbar bottom-left, Log bottom-right). On a phone those three covered the hand, so they collapse into one ☰ button that opens a bottom sheet (practice controls, skin and Forge theme, Event log). `LogPanel` gained optional controlled `open` / `onOpenChange` and `launcher={false}`; `SkinPicker` gained `inline`.
  - Skins when `compact`: one top bar (☰, a one-row score, trump, last trick), partner below it, narrower side hands, a wider trick area, large hand cards, 44px bid buttons. When `short`: no partner card backs, medium hand cards, "Next trick" beside the trick instead of under it. Forge rules live under `.hlj-forge.hlj-compact`.
  - The game containers are `fixed inset-0` (was `h-screen`, which is taller than the visible area under a phone's URL bar). The hand-result window scrolls when it is taller than the screen. Keyboard hints are hidden on phones.
  - Checked by playing a full hand by touch in an emulated iPhone 13 (390×664), iPhone SE (320×568) and iPhone 13 landscape (750×342), both skins; desktop at 1280×800 is pixel-for-pixel the old layout. Not yet tried on a physical phone. 154/154 tests, tsc clean.

- [x] **2026-12-03 (later)** — Elan: "I only want the purple version." **Forge is now the only skin.** Deleted `view/SkinA_Realistic.tsx`; `SkinId` is `"B"`, `useSkin` is constant (a stored `hilojack_skin = "A"` is ignored), and `SkinPicker` only offers the Forge theme (Light / Dusk / Dark). The `classic` variants in `view/shared/*` and the non-Forge branch of the hand reveal are now unused and can be deleted in a later cleanup. `HiLoJackApp` also sets the page title and the `apple-mobile-web-app-*` meta tags while mounted, so "Add to Home Screen" gives an icon named Hi-Lo-Jack that opens full-screen (not yet tried on a physical phone).

- [x] **2026-12-04** — User-requested: **multiplayer that works, purple medium by default, debuggable from a phone.**
  - Found: the action-log sync, lobby and host-only bots worked for one happy path, but the room lived only in React state (a refresh lost it), seats were frozen once a hand started (a player who left stalled the table; if the host left, bots stopped), "leave" freed `/players` but not the engine seat, any client could act for any seat, and clients folded actions in arrival order, which can differ between clients.
  - **Ordering** (`controller/actionLog.ts`): every client keeps the log sorted by push key and refolds when an action arrives out of order or is removed. Keys are causally ordered: a new action's key always sorts after the last key its sender had folded (`nextActionKey`). The first multi-client run showed why: "Deal" pressed right after the 4th JOIN got an earlier key (clock skew) and became a no-op for everyone.
  - **Seats mid-game**: new engine action `REPLACE_SEAT {seat, fromUid, uid, nickname}`, compare-and-swap on `fromUid`, allowed in any phase, refuses seating one uid twice. Used for: a bot covering a player who is offline on their turn for 30s (`OFFLINE_GRACE_MS`), "Bot plays for them", "Leave game" mid-hand, and the returning player taking the seat back (automatic via the remembered seat, or "Take this seat").
  - **Guard** (`controller/guard.ts`): before writing, a client may only act for its own seat (the driver also for bot seats); seating only yourself or bots; no-op actions are refused locally with the reducer's reason.
  - **Driver** (`electDriver`): the first seated human who is online (then host, then any online uid) plays the bots, resolves full tricks after 2s and hands offline seats to bots. Presence is `/hilojack/{room}/presence/{uid}/{clientId}`, removed by `onDisconnect`.
  - **Room in the URL** (`&room=CODE`), invite link button, per-tab identity override `&hjuser=NAME` (sessionStorage) for testing several players in one browser. Lobby restyled in Forge.
  - **Look**: Forge "Dusk" is now the default tone and is labelled **Medium** ("purple medium"); the theme moved off the screen into **Settings** (⚙ top-left on desktop, ☰ menu on phones), persisted as `localStorage.hilojack_tone` (the old `hilojack_forge_theme` key is ignored, so everyone starts on Medium once). No longer follows prefers-color-scheme.
  - **Debug log** (`log/clientLog.ts`): per-client structured entries {n, ts, room, uid, client, seat, v, kind, msg, data}; kinds session / conn / presence / seat / send / apply (with a state hash) / reject / rebuild / driver / bot / ui / error. Shown in LogPanel's Debug tab (Copy with a non-secure-context fallback, Share, Upload, Save); mirrored to `/hilojack/{room}/logs/{clientId}`; pulled with `node scripts/hilojack-log.mjs ROOM` (merges clients by time and checks hashes for divergence).
  - Tooling: `npm run hilojack:dev` (emulator + Vite; `-- --host` for the LAN; the emulator host follows the page's host so a phone reaches it), `npm run hilojack:e2e` (Playwright, separate browser contexts, real UI clicks; refresh / host leaves / bot covers / host returns).
  - Tests: +27 (`controller/multiplayer.test.ts`) → 181/181. tsc clean. e2e: 4 humans × 2 hands with chaos, 2 humans + 2 bots × 3 hands, 3 humans + 1 bot with chaos, all passing with zero divergence.

- [x] **2026-12-05** — User-requested: **three bot levels** (Easy / Medium / Hard), chosen per table.
  - **Setting.** `GameState.botLevel?: "easy" | "medium" | "hard"` (unset = medium), changed with `SET_OPTIONS { botLevel }` in any phase; it takes effect on the bots' next move. It lives in the game state so it is replayed in practice and shared through the action log online. `view/BotLevelPicker.tsx` shows it in the practice panel, the online panel (when the table has bots) and the lobby room card; the last choice is remembered in `localStorage.hilojack_bot_level` for new practice games.
  - **Easy** = the original v0 rules (`pickBid` / `pickCard` in `bot/heuristics.ts`, unchanged).
  - **Medium** (`bot/medium.ts`) counts cards. For each legal card it scores (chance our side takes the trick) × (what the trick is worth) − (what the card is worth later), in game points: Jack of trump 1, a trump that may be Low up to 1, each Game pip 0.035. Chances come from the unseen cards, the suits each player has shown out of, and the 28 undealt cards. That yields the usual expert habits without separate rules: lead the boss trump, feed tens / the Jack / the low trump to partner's safe trick, bank them by trumping in last seat, keep them off the opponents' tricks. Bids from an expected-points estimate per suit (`estimateSuit`); thresholds in `TUNE` were set by self-play. (Bidding was replaced on 2026-12-08, see below.)
  - **Hard** (`bot/hard.ts`) looks ahead: 80 random deals of the unseen cards consistent with what has been shown (`sampleWorld`), each option played forward with Medium for all seats, exact search once 13 or fewer cards remain. Bids the same way over 96 deals, modelling the rest of the auction and conditioning earlier bidders' hands on what they bid. Value = score difference, plus 6 for winning the game on that hand, so it fights for the pitch near the target ("bidder goes out"). Seeded from the position, so the same position gives the same answer.
  - **No peeking.** Medium and Hard go through `bot/observe.ts`, which copies only the acting seat's hand and the public record. `levels.test.ts` swaps all hidden cards and checks the choice does not change. `bot/sim.ts` is a fast copy of the rules for the look-ahead; the same test file checks it against the reducer on 150 random hands.
  - **Measured** with `npm run hilojack:botlab -- --a hard --b medium --games 20` (real reducer, every deal played twice with seats swapped, games to 21): Medium beat Easy 3530–470 (88%), Hard beat Medium 131–29 (82%), Hard beat Easy 80–0. Hard thinks about 5 ms per decision on a laptop browser, 82 ms at worst.
  - **Found on the way.** Bids are far more aggressive than the old bot's: against each other Medium and Hard pitch at about 3 on average and make it roughly two times in three. Because only the pitching side can win the game, giving up the pitch costs more than the occasional set; a more cautious Hard (more deals, wider margin) lost 53–67 to the plain one. Doubling Hard's deals from 40 to 100 won 58–42, so most of its strength is not from sample count.
  - Strategy sources read for this: pagat.com (Pitch), umeshshankar.com/setback, John-Schreiber/setback-sim and brianberns/Setback on GitHub, pitch.ac. Tests: +15 (`bot/levels.test.ts`) → 237 in the repo. tsc clean.

- [x] **2026-12-08** — User-reported: a bot holding the ace and jack of a suit led the jack; and the bots' bidding did not look thought through. **Lead fix and new bidding** (Medium and Hard; Easy unchanged).
  - **What was wrong with leads.** Medium scores each card on its own (win this trick now, minus what the card is worth later), so it has no idea that ace-then-jack is a sequence. Measured over 6,000 hands: with A and J of a *side* suit and the K or Q unseen it led the jack 21 times in 65; Hard, whose look-ahead plays hands out with Medium, 5 in 17. From A-J of trump on the opening lead neither did (the only jack leads were from A-K-Q-J). Other leads of the same kind: the 10 from A-K-J-10, the jack from Q-J or K-Q-J.
  - **Fix: `dominatedLead` (`bot/medium.ts`).** On lead, two kinds of card are never offered, in Medium's choice and among Hard's candidates. (1) From under my own winner: I hold the top card left in the suit and this card can still be beaten by one I can't see. (2) The wrong one of touching cards (nothing unseen between them, so they win the same tricks): keep the jack of trump, then a ten, else lead the highest (Q from Q-J, K from K-Q-J, A from A-K). `TUNE.topFirst=0` switches it off for comparisons. Still open: Medium opens the 10 from K-J-10 and a low trump from J-x-x-x; those are judgement calls, not dominated plays.
  - **What was wrong with bids.** `estimateSuit` ran about half a point low (a hand it called 2.2 took 2.7 on average), and the thresholds had been tuned by self-play to make up for it, so Medium bid 3 on 84% of the hands it pitched. Ace and one small trump opened 3 and made it 58% of the time; ace and deuce, 44%. Tighter thresholds scored more points per hand but lost more games, because only the pitching side can win.
  - **New bidding (`makeChances`, `mediumBid`).** The chance that the pitching side takes at least 1, 2, 3, 4 points with a given trump is now measured, not guessed: `scripts/hilojack-bidfit.ts` deals random hands, has one seat pitch a chosen suit, plays it out with four Medium bots, and fits a logistic curve per level to 20 facts about the hand (`bidFeatures`; weights in `BID_W`). On hands it was not fitted on, predicted and actual agree to within a few points across the range (`--check`). From those chances `bidValue` works out what pitching at each level is worth in points (make it and score what we took, miss and lose the bid, less what the other side takes). The bot bids when the cheapest open bid beats passing, bids 3 over a possible 2 only if it is 70% to make, and jumps to 4 only if 90%. It knows the score: the pitch is worth more when it could take us out or would keep it from opponents who could go out (`TUNE.goOut`, `TUNE.block`); taking those two out costs about 3 points of win rate. The opening lead's suit now comes from the same chances (`trumpFor`), so the bot leads the suit it bid on. Hard uses the new Medium bid for the other seats in its imagined auctions and for what an earlier bidder's hand must have looked like. The log line reads "♥ as trump: 74% to make 3".
  - **Measured** (`npm run hilojack:botlab`, games to 21, every deal played both ways). New Medium beat old Medium 5678–4322 (56.8%), +0.12 points a hand, making 79% of its bids against 71%, average bid 2.76 against 2.84. The lead fix alone: 4104–3896 (51.3%). Medium against Easy 968–32. New Hard beat new Medium 94–26 (78%). New Hard against old Hard: 107–93 over 200 games, which is inside the noise, so Hard is tidier but not measurably stronger; that run was on the build just before two last small changes (`trumpFor`, the 90% bar for a jump to 4). Hard against Hard still bids high (3.1 on average, 61% made): its bids come from its own look-ahead, which was not changed here.
  - **Checked against the guide.** The hands from the report: A♥ 6♥ first to speak now bids 2 (88% to make it; 3 would be 53%), and Q-J-2 of clubs bids 2. That matches Shankar's table (a 3 wants A or K, the jack and two more trumps). Of hands pitched, 38% are now bid at 2, 59% at 3, 3% at 4.
  - Tests: +7 in `bot/levels.test.ts` (the reported lead for both levels, the touching-card rule, the chances being ordered and sensible, A-x bids 2, the score changing a pass into a bid) → 211 in HiLoJack. tsc clean.
- [x] (2026-12-08) **The solver: what each bid and card is worth, and who holds what (single player).** Asked for after the lead/bid fixes: "Build the solver". A Solver switch in the single-player panel (off by default, remembered in `hilojack_solver`) puts a value under each bid button, a note on each playable card ("best", "−0.6"), and a small panel with the chance each other player holds each trump that matters.
  - **How it works (`bot/solver.ts`).** (1) Imagine: deal the unseen cards at random 3,000 times, never contradicting a shown void. (2) Weigh, by Bayes' rule: for each deal, replay every bid and card of the other three seats and ask the Medium rules "with this hand, would you have done that?"; a yes multiplies the deal's weight by `agree`, a no by the rest spread over the other legal options. `agree` per bot level is measured, not guessed (`--mode agree`): Easy plays the Medium card 62% of the time and makes the Medium bid 68%, Hard 71% and 84%, Medium 100% (0.97 is used, so one surprise never rules a deal out). (3) Value: cards by exact search of the likeliest 160 deals, bids by playing 800 of them out.
  - **Random walks when few deals fit.** After a trick or two almost no random deal fits what was played (the weighted 3,000 were often worth 1 or 2 deals), and the odds came out too bold. Fix: when the weighted set is worth fewer than 600 equal deals, take 8 deals that fit and walk each one (swap two hidden cards, keep the swap if the result is as believable, or by chance in proportion if less: Metropolis sampling), noting the deal every 100 swaps. Many short walks did not help; a few long ones did.
  - **Exact play of a known deal (`bot/exact.ts`).** Alpha-beta over the whole hand with every card face up. No transposition table; fast enough because the value is a small whole number (points won minus lost, 6 extra for winning the game), interchangeable small cards are tried once, and likely-good cards first. 24 ms a deal on the opening lead, under 3 ms after the first trick, 0 mismatches against plain brute force on 1,007 late positions. High needs no search: the top trump in play always wins its own trick.
  - **Bids are NOT valued by exact search.** First version did, and it was wrong in a useful way: with all cards face up the pitcher's partner never wastes a trump, so Q-J-6 of trump was rated 68% to make 4 and 43% to make 5 (the fitted Medium chances for that hand: 41% for 4). Bids are now valued by playing each weighted deal out with the Medium rules in every seat, once per pitcher and trump suit (the cards fall the same whatever the bid). It also made bid advice 40 times faster (about 0.13 s).
  - **Measured** (`npm run hilojack:solverlab -- --mode …`). *Who holds what*, South watching Medium bots, 420 hands, 63,612 claims: claimed 14 / 24 / 35 / 45 / 55 / 65 / 75 / 84 / 98% came true 14 / 24 / 35 / 42 / 58 / 61 / 79 / 86 / 99%; error score (Brier) 0.049 against 0.076 with the weighing switched off, where a 94% claim came true 64% of the time. Easy table (100 hands): 0.059 against 0.074. Hard table (60 hands): 0.066 against 0.079. *Bids*, 600 hands at a Medium table, South making each bid in turn: predicted to make 2 / 3 / 4 / 5: 84 / 53 / 20 / 7%, actual 85 / 51 / 21 / 6%; values within 0.3 of the points actually scored. At a Hard table (150 hands) it is a little cautious: 52% predicted for a 3, 58% made. *Cards*: North/South playing the solver's top card against Medium bots, same deals and bids as Medium bots in those seats, 240 deals: +0.33 a hand against −0.19, better on all four sets of 60. The "bid is made" figure beside a card is right at the ends (96% claimed, 97% actual) and low in the middle (70% claimed, 86% actual), because it assumes perfect defence.
  - **Limits, said in the panel too.** Card values assume everyone sees all the cards once you have chosen (the standard method for hidden-card trick games; it cannot value a bluff or a play made to find something out). The model of the others is the Medium bot whatever the table, trusted less at Easy and Hard. Single player only: nothing reads another hand (`noPeek`-style test), but an online table would need everyone's agreement first.
  - **Wiring.** `bot/solver.worker.ts` runs it off the main thread; `practice/useSolver.ts` asks once per position (a position is the seed, hand number, bids and cards so far, so clearing a finished trick does not ask again and "Replay hand" does) and replaces a worker still busy with an old one; `view/SolverPanel.tsx` is the panel and builds the notes; `SkinProps.hints` carries the notes to the bid buttons and cards. `usePracticeGame` now exposes the hand's bids, which the game state forgets once play starts.
  - Tests: +13 in `bot/solver.test.ts` (exact search against brute force, the true deal is fully believable at a Medium table and an altered one is not, a shown void means 0%, hidden hands never change the answer, take the trick that is there, strong hand bids and junk passes, legal options only, the position key) → 224 in HiLoJack. tsc clean; production build emits the worker.
- [x] (2026-12-08) **Bot strength is a scale from 1 to 10** (asked for after the solver: "Build the scale"). A slider replaces Easy / Medium / Hard in single player, the online panel and the lobby card. `GameState.botLevel` is now a number; the old names still load (`asBotLevel`: easy = 1, medium = 7, hard = 10), so saved games, the remembered setting and old online logs keep working. Default 7, which plays exactly as Medium did.
  - **The dials (`bot/skill.ts`).** A bot chooses in one of three ways: the simple fixed rules, counting cards (`medium.ts`), or looking ahead (`hard.ts`). A `Skill` says how often it uses the first (`slip`) and the third (`look`); the rest of the time it counts cards. Which way decides a given choice comes from the position's seed, so replays are stable. Levels 1 to 7 are `slip` = 1, 5/6, 4/6, 3/6, 2/6, 1/6, 0; levels 8 to 10 are `look` = 1/3, 2/3, 1, reading the table when they look.
  - **Why a mix, and not "think a little".** The obvious dial for the top half is the number of imagined deals. Measured against Medium on 4,000 hands: 4 deals −0.88 points a hand, 10 deals −0.33, 20 deals −0.04, 40 deals +0.17, 80 deals +0.28, 160 deals +0.37. A look-ahead over too few deals is worse than not looking, so a level between Medium and Hard looks ahead properly on some choices instead of badly on all. For the bottom half the mix turned out exactly even: each tenth less lapsing wins 55 to 56% of games against the tenth before it, all the way from 1.0 to 0.
  - **Level 10 reads the table.** `solver.ts likelyDeals` hands the look-ahead the solver's weighted deals (the ones that fit what the others bid and played) in place of plain random ones; `hard.ts hardCard` takes them as an argument and is otherwise unchanged. Same deals and bids, 4,200 hands, points a hand over Medium: old Hard 0.35; exact search from the second trick in random deals 0.31 (no better, and slow); the same search in weighted deals 0.42; Hard's own look-ahead in weighted deals 0.47 / 0.53 / 0.53 at trust 0.5 / 0.7 / 0.85. So the gain is the reading, not deeper search; trust 0.7 is used. If the record does not replay to the position on the table (a hand-built position), it reads nothing and falls back on random deals.
  - **The ladder, measured** (`npm run hilojack:botlab -- --a 5 --b 4 --games 1500`, games to 21, every deal played both ways). Each level against the one below: 2 beats 1 59.7%, 3–2 59.5%, 4–3 59.0%, 5–4 59.6%, 6–5 58.5%, 7–6 58.0% (3,000 games each); 8–7 58.1%, 9–8 61.9%, 10–9 60.0% (420 games each, so ±2.4). Level 10 beats level 7 in 78.6% of 420 games (old Hard beat Medium in 73.5% of 600) and beats the old Hard itself in 52.9% of 420, which at that sample is not distinguishable from even; the evidence that it is stronger is the 0.18 points a hand on identical deals above. Level 1 wins 3.3% of games against level 7. Strength is not one number: level 1 loses to level 7 far more often than six 59% steps would suggest, because the simple rules rarely bid and only the pitching side can win.
  - **Cost.** Level 10 thinks about 20 ms a move in the browser, 147 ms at worst (dev build, machine busy); the reading step is under 80 ms. The exact search that was dropped took up to 1.5 s on the first trick.
  - **Solver.** It assumes the others follow the Medium rules as often as the table's level really does (`agreeFor`, a mix of the three measured figures). Checked with `hilojack:solverlab -- --mode agree` for all ten levels: assumed and measured agree within 4 points (level 4: 81.0% assumed, 80.6% measured; level 10: 71.0%, 71.6%).
  - **Picker.** The level changes when the slider is let go (or half a second after the last arrow key), not on every step it passes, because each change is an action in the game's record. Under it, one line says what the level does ("Counts cards on 50% of its choices; the rest it plays by simple rules.").
  - Lab: `hilojack:botlab` takes a level or a setting of the dials for each side (`--a "look=1,read=0.5"`), and `--hands 1 --games N` now plays N separate deals from 0–0.
  - Tests: +7 in `bot/levels.test.ts` (dials move one way, old names and junk, a mid level uses both ways of choosing in about the right share, same position same answer at every level, level 10 reads once trump is set, the solver's trust per level, 4 beats 1 and 7 beats 4) → 231 in HiLoJack. tsc clean.

- [x] **(2026-12-08) The dealer may take the bid; the solver can wait until after your move.** Two requests from Elan.
  - **Rule.** The dealer bids last and may take the pitch at the number the bid stands at instead of bidding more (§3.2). `engine/rules.ts` gained `standingBid` and `lowestBid(bids, seat, dealer)`; the reducer, the bid panel and the log's rejection reasons all ask `lowestBid`, so they cannot disagree. A tie for the highest bid can only be the dealer's, and the dealer pitches. The bid panel tells a dealer "You deal, so you may take it at 3"; the log says "takes it at 3 as dealer".
  - **Bots.** Simple rules: a dealer whose hand is worth the standing number takes it there. Counting cards (`mediumBid`): the dealer judges the hand at the standing number, with its own bar for taking (`TUNE.takeOpp`, `TUNE.takePartner`; `TUNE.dealerTake=0` plays as if the rule did not exist, for the lab). Looking ahead (`hardBid`) and the solver (`solveBid`) offer the dealer the standing number, and already played the rest of the auction through `mediumBid`, so they now expect a dealer to take.
  - **Measured** (`hilojack:botlab`, level 7 both sides, games to 21, every deal played both ways, 10,000 games each). A side that uses the rule against one that bids as before: 65.3% of games, +0.27 points a hand. The bar for taking from an opponent: 0.0 (the same as overcalling) is beaten 51.9% by −0.75, 52.0% by −1, 52.2% by −1.5 but for fewer points a hand (0.031, 0.028, 0.018), so −0.75: a thin pitch of ours beats their sound one. The bar for taking from partner made no difference between 0 and 1.6 (all within 0.1% of even); it stays at 1.2. The other bidding bars, tried one at a time under the new rule (`passNone` ±0.3, `passOpp` ±0.3, `passPartner` 0.8 / 1.6, `jumpMake` 0.6 / 0.8, `jumpEdge` 0.5 / 1.5, `jumpMake4` 0.8): nothing better than 50.6%, so no retune. The ladder still holds: 7 beats 4 in 74.4% of 3,000 games, 4 beats 1 in 77.4%.
  - **What the rule does to bidding.** A 2 is now easy to lose: when South opened 2 at a table of level 7 bots it pitched only 29 hands in 200. The look-ahead bot has noticed: with an opponent dealing it sometimes opens 3 on ace and one small trump (53% to make) where it used to open 2, and with partner dealing it still opens 2. The counting bot's opening bids do not know this.
  - **Solver.** Its live work needed only the new options. Its two assumed bid-agreement figures were measured again (`hilojack:solverlab -- --mode agree`): simple rules make the Medium bid 63% of the time (was 68%), the look-ahead 73% (was 84%); with those, assumed and measured agree within 2 points at every level (level 7 is held at 97% on purpose). Its bid predictions at a level 7 table (`--mode bids`, 200 hands): chance of making 2 / 3 / 4 / 5 predicted 83 / 52 / 20 / 7%, actual 79 / 53 / 23 / 10%. The fitted chance-of-making table (`makeChances`) was left as it is: it depends on the cards, not on the auction.
  - **Solver setting.** Off / Before / After (`practice/useSolver.ts`, stored in `hilojack_solver`; the old "1" reads as Before). Before is the solver as it was. After shows nothing until you have bid or played; then the card you played flashes green if it was within 0.05 of the best, red if not, and the card that was right is ringed green in your hand with a "best" tag, with one line of words ("Best play", "9♦ was better, by 2.4", "Passing was better, by 4.3"; bids count as right within 0.1). `practice/solverReview.ts` judges the move (plain functions, 16 tests); `practice/useSolverReview.ts` notes each move as it is dispatched and holds the verdict until your next turn; the worker is left running on a position you have already left, so a quick move still gets its verdict ("checking…" meanwhile). In this setting the solver works only on your own turns and the side panel shows the verdict and that decision's table, nothing beforehand. Seen in the browser at desktop size, phone upright and phone sideways.
  - Tests: +5 engine, +1 bots, the solver's bidding test extended, +16 review. 253 in `src/HiLoJack` pass.

- [x] **(2026-12-09) The counting bot bids out of an opposing dealer's reach.** Follow-up to the dealer rule, asked for by Elan.
  - **Why.** Measured at a table of level 7 bots (20,000 deals): a dealer on the other side takes a standing 2 at 2 in 82% of hands, a standing 3 in 43%, a 4 in 3%. The side that lost the pitch then nets about −0.9 (a 2) or −0.4 (a 3) a hand, against +1.8 when it keeps it. A 2 opened against an opposing dealer is nearly worthless.
  - **What.** `mediumBid` now knows who deals (`BidCtx.dealer`, set by `dealerFor`). When it is about to bid, an opponent deals, and the bid is not its partner's to overcall, it weighs each number it could bid by the chance the dealer leaves it alone: `(1 − steal) × value of pitching + steal × TUNE.stolen`, and bids the best number that is at least `TUNE.guardMake` (40%) likely to be made. `TUNE.guard=0` switches it off. With partner dealing, or dealing itself, it bids as before.
  - **In hands.** A-Q-2 of trump (71% to make 3) opens 3 against an opposing dealer, 2 otherwise. A-K-J-3 opens 4 instead of 3. Ace and one small trump (53% to make 3) opens 3 against an opposing dealer: this is the hand whose opening 3 was fixed down to 2 earlier, and with partner dealing it still opens 2. The log says "… and the dealer could take a lower bid".
  - **Measured** (level 7 both sides, games to 21, every deal played both ways, 10,000 games each). Guarding against not guarding: 55.6% of games, +0.08 points a hand. With the dealer's take as well, against bots that bid as they did before the rule: 67.0%. The numbers one at a time against the measured ones: `guard` 0.6 / 0.8 / 1.2 gave 46.2 / 47.6 / 50.8%; `steal2` 0.65 / 0.95 gave 46.8 / 50.7%; `steal3` 0.3 / 0.6 gave 49.6 / 49.0%; `guardMake` 0.3 / 0.5 / 0.6 gave 49.9 / 49.7 / 48.5%. Only `stolen` wanted moving, lower than measured (−1.8 against −0.7: 51.3% of 20,000 games), so it is −1.5. The dealer's take rates measured again with guarding on: 82%, 46%, 4%, so the figures stand. The ladder: 7 beats 4 in 74.2% of 3,000 games, 4 beats 1 in 76.0%.
  - **Not settled.** With bidders guarding, the dealer's bar for taking from an opponent (`takeOpp`, −0.75) is no longer clearly best: 0 and −0.4 win the same share of games (50.1%, 50.3% of 10,000) for 0.02 to 0.03 more points a hand, and −1.2 is worse (48.9%). The two settings depend on each other; fitting them together is a longer run and was not done.
  - **Solver.** Assumed bid agreement measured again (`solverlab --mode agree`): simple rules make the counting bot's bid 58% of the time, the look-ahead 75% (were 63% and 73%). Bid predictions at a level 7 table (200 hands): making 3 predicted 55.0%, actual 55.8%.
  - **Solver panel.** "What do these numbers mean?" now says what ≈ is: a card as good as the best, less than a twentieth of a point behind.
  - Tests: +1 (the guard, by who deals; switched off it bids as before), and the ace-and-small test now states who deals. 254 in `src/HiLoJack` pass.
- [x] **(2026-12-14) A new game asks about the solver; "After" shows no box.** Asked for by Elan.
  - **The question.** Single player asks at the start of every game, "Should the solver tell you the right choice after each move?", with two answers only: "Tell me afterwards" (After) and "Don't tell me" (Off). It comes up over a game that has just been dealt (`PracticeGame.startedFresh`), on a first visit with no stored answer (`hasSolverChoice`), and from every "New game" button (the toolbar, game over, the hand reveal), where the answer deals the new game and Esc or a click outside keeps the game in progress. `view/SolverPrompt.tsx`.
  - **The setting.** The Solver control in the menu still offers all three (Off / After / Before). Before is unchanged: a note on every bid and card, and the read-out box with "Who holds what".
  - **The box.** `SolverPanel` now shows only in Before. In After the dark box beside the table is gone, header and all; the verdict is the line on the table, the ring on the card you played and the "best" tag in your hand, as before.
- [x] **(2026-12-21) The bots stop throwing trumps on lost tricks; a blunder audit; level 10 is the default.** Reported by Elan. Diamonds trump, East led a club, West trumped with the 10♦, and North (Alice, last to play, unable to win) threw the 8♦ instead of a plain card.
  - **Cause.** The counting bot priced keeping a non-boss trump at 0.08 + 0.012 × rank (about 0.15 for an 8), less than a king's 3 pips plus its own worth. A lowest trump that might be Low lost even that. The simple rules threw the lowest rank of any suit, so a small trump or a ten went before a king.
  - **Fixes.** Simple rules throw a plain card before a trump and keep tens (and the Jack of trump) for last. Counting bot (`TUNE`, each measured at level 7, 16,000 games against the setting before): `wasteTrump` 0.3 (+0.02 a hand); `lowRuff` (no measurable effect, kept because 0 is wrong); `tenHold` 0 (+0.01); `lowSave` 0.35 → 0.6, which stops it leading its likely Low into a trick it may lose (52.3% of games, +0.05); `jackSave` 0.45; `bossTrump` 0.4. A "trump stands in for a later discard" term measured worse and was dropped.
  - **Exact search** (`exact.ts`) has a transposition table at trick starts: 3–8× faster, values unchanged (tested from the opening lead on).
  - **Look-ahead** (`hard.ts`). From 20 cards left a card's worth is half play-forward and half exact search of the same deals. Exact search is capped by a node count, so replays stay identical. Blend against no blend: +0.035 ± 0.03 a hand (4,000 deals). No better: `rolloutExact` 12, `exactAt` 16, 160 deals, `bidWorlds` 200/256, `prior` 0.08, blend 0.8.
  - **Audit.** `npm run hilojack:blunders -- --level 7 --hands 200`: 24 imagined deals per decision, each solved exactly; flags dominated and costly choices by kind. Per 1,000 choices, dominated old → new: level 10 51 → 47, level 7 72 → 64, level 4 83 → 81, level 1 82 → 84. Mean loss against the oracle at level 7: 0.102 → 0.084. Not near zero: with hidden cards the oracle also flags judgment calls.
  - **Measured.** Level 7 new beat old in 53.6% ± 0.7 of 20,000 games (+0.08 a hand). Level 10 new against old: 49.8% ± 4.0 of 600 games, +0.025 ± 0.074 a hand over 2,000 deals, so no measurable difference. Ladder (each level against the one below): 58–59.5% for 2–7 (3,000 games each), 8–7 60.0%, 9–8 57.0%, 10–9 62.2% (300 games each, ± 5.5); 10–7 71.3% ± 5.1.
  - **Speed** (`npm run hilojack:timing -- --level 10`, Node on a Mac). Cards mean 32 ms, p95 80, worst 205 (was 30 / 85 / 219, with trick 3's p95 at 134). Bids 12 / 18 / 49. A phone is perhaps 2–3× slower; moving the bots to a web worker is the next step if play stutters.
  - **Default level 10.** Saved games replay their stored actions, so nothing changes for them. A device that already picked a level in the menu keeps its pick.
  - **A small trump is not always wrong to throw.** In the reported position (last to play, trick lost to the 10♦), each choice played out 1,500 times with look-ahead bots in every seat: holding 8♦ 6♦ K♥ A♠ K♠ the king is better than the 6♦ by 0.25 ± 0.08; holding 8♦ 6♦ 4♦ K♥ A♠ the 4♦ is better than the king by 0.11 ± 0.08; holding 8♦ 7♦ 6♦ 4♦ K♥ the 4♦ is better by 0.36 ± 0.07. So with three or more trumps, giving up the smallest beats handing over a king's pips, and level 10 does that.
  - **Known.** In the two-trump hand above level 10 rates the 6♦ and the king about even and picks the 6♦ in some deals (one of eight random seeds). A flat charge of 0.1 on every such trump at level 10 was tried and dropped: it did not settle that hand, and the three-trump result shows it would be wrong elsewhere.
  - **Tests.** +31 in `bot/blunders.test.ts` (the reported hand and its variants at levels 1, 7, 10; the overtakes in the repro; never leading the likely Low), +1 in `solver.test.ts`.
- [x] **(2026-12-21) Every single-player game is kept.** Elan: "I've played so many games and none of them are saved." Single player is now an ordinary game that is never thrown away.
  - **Record** (`history/record.ts`): id `solo-<uid6>-<start base36>`, seed, uid, nickname, build (`__HLJ_BUILD__`), an append-only journal (the old events plus `{cut:n}` for Redeal / Replay hand, so dropped hands stay in the record), the full log with the bots' reasons, and a summary.
  - **On the device**: the game in progress still lives in `hilojack_practice_v1` (now with id and journal, written every move, so resume is unchanged and it doubles as crash recovery). Every game is archived in IndexedDB `hilojack_history` (records + list lines), with localStorage and then memory as fallbacks. The game in the old slot is adopted on first load; earlier games were already gone.
  - **In the database** (existing open paths, rules unchanged): `/hilojack/<id>/{info,events,log}` and a per-device list at `/hilojackMeta/_history/<uid>/<id>`. Uploads are batched multi-path updates past an acknowledged mark, flushed on pagehide and visibilitychange, and re-sent on later visits until acknowledged. Lobby games the device sat in get a list line too. The uploaded log holds the bots' dealt hands, as the on-device log always did, and the database is world-readable.
  - **UI**: "Past games" on the start screen and in the in-game menu (log with Copy / Share / Download; Resume for the game in progress). "Start new game" now uses `&new=1` and deletes nothing. "practice" is gone from player-facing text.
  - **Mac**: `npm run hilojack:history -- --prod [--uid U] [ID] [--out DIR]`, read-only.
  - **Checked.** Tests in `history/history.test.ts`. Against the database emulator at phone width, on the merged build with level 10 bots: a game played two hands in, reloaded to the identical state, listed under Past games, and read back with `hilojack:history`. Not yet tried on a real iPhone or against the production database.
  - 304 tests in `src/HiLoJack` pass on the merged branch.

---

## 9. Surprises & Discoveries

Append narrative notes (one short paragraph each) when something unexpected comes up — a rule ambiguity, a Firebase quirk, a CSS perspective gotcha, a design instinct that turned out wrong. Future-you will thank present-you.

- **2026-05-30 (M1a)** — Only one of the 16 first-pass tests failed on first run: case 2 had a wrong author expectation (I expected the team that *played* the 2 of trump to score Low, forgetting that Low attaches to whoever *captured* the trick containing it). Fixed the test, not the engine. The lesson is real and worth restating in code review: in trick-taking scoring, attribution always follows trick-capture, never card-play.
- **2026-05-30 (M1b)** — The rigor pass surfaced zero engine bugs. All 40 of cases 16–55 plus a 100-hand seeded property test passed on first run. Two reasons this is suspicious-in-a-good-way: (a) the engine was designed with phase-kind guards on every action and an explicit `applied: boolean` flag on the scoring phase, which preemptively defended against most "wrong-time action" cases; (b) the must-pitch-to-win rule was implemented directly in the win check (`pitcherMadeBid && newScore[pitcherTeam] >= target`) rather than as a layered afterthought. If a future engine change relaxes either of those defenses, expect cases 53–55 and 47–48 to start failing first.
- **2026-05-30 (M1b)** — Cards in `legalPlays` are returned in the original hand order, not sorted. This affects fixture authorship: when constructing test hands, the order of cards in the array determines which card a naive `legal[0]` strategy will pick. Documenting here so future test authors don't trip on it.
- **2026-05-30 (M2 Skin A agent report)** — Used `perspective(800px) rotateX(35deg) scale(0.9)` for partner, +/-90° rotations for side opponents, per-card 6° fan curve with a tiny vertical droop on outer cards. Played cards animate to 35/65% anchor positions inside a centered inner box. Two rough edges noted: (1) the dev `PhaseSwitcher` is fixed-positioned at top-right and overlaps the `LastTrickButton` — fine in dev but the harness should nudge one of them; (2) `LastTrickButton` doesn't gracefully close on touch (no tap-outside-to-close). Both deferred.
- **2026-05-30 (M2 Skin B agent report)** — Pure `grid-cols-3 grid-rows-3` viewport. No shadows. Black borders on a `bg-stone-50` background. Trick cards land in the center cell with a simple `fadeIn` slide-in keyframe. Manual-diagram aesthetic delivered.
- **2026-05-30 (M2 Skin C agent report)** — SVG-heavy: 1000×1000 viewBox, four 90° wedges, suit bands at ±33.75°/±11.25° within each wedge, rank→radius lerp from r=110 (2) to r=405 (A). Stacked SVG circles for glow per suit (emerald/sky/rose/violet). Trump highlighted with four perimeter arcs. Rough edge: cards don't actually *animate* from wedge to bullseye — they just appear in the center as the hand-dot disappears. Worth revisiting if Skin C becomes the default later. Long nicknames may collide with the radar rim — known.
- **2026-05-30 (M3)** — Chose append-only `/hilojack/{gameId}/actions` event log over a snapshot-based state sync. Reason: every client reconstructs `GameState` deterministically from `initialState(gameId, randomSeed)` plus the replayed action stream, so no central authority is needed. Trade-off: no built-in cheating prevention against a malicious client that inspects opponent hands in their own JS — this is documented in the plan §4.3 as acceptable for friend-group play. The `/players/{seat}` branch is kept as an atomic-claim helper (RTDB transaction); the canonical seat assignment also lands in the action log via `JOIN_SEAT`.
- **2026-05-30 (M4)** — Added a `?hjdev=1` query-string flag to `HiLoJackApp` that swaps real Firebase state for the fixture and overlays the `PhaseSwitcher`. This means the three skins can be visually compared side-by-side (open three tabs, pick A/B/C in each) without needing four real players in a lobby. Implemented for iteration speed during M2/M5.
- **2026-05-30 (lobby audit)** — User reported "lobby not working." Audit surfaced three bugs:
  1. **Critical**: `createGame` was building its meta object with `lobbyName: opts.lobbyName` even when `opts.lobbyName` was `undefined`. Firebase RTDB rejects writes containing any `undefined` value with a runtime error, so every "Create lobby" click silently failed. Fix: build the object with a conditional spread (`...(opts.lobbyName ? { lobbyName: opts.lobbyName } : {})`).
  2. **Architecture**: Both `HiLoJackApp` and `Lobby` were calling `useGame(gameId, uid)` — two independent Firebase subscriptions, two reducer replays, two `state` copies for one user. Functionally OK but wasteful and a latent source of subtle inconsistency. Fix: `HiLoJackApp` is now the single owner of the `useGame` instance; it passes the full `game` result to `Lobby` as a prop.
  3. **Race**: `Lobby`'s "Start hand" gating was based on the `/players` RTDB subscription, which updates the instant a seat is claimed. But the reducer's `START_HAND` requires four entries in `state.players`, which only land via the corresponding `JOIN_SEAT` action being replayed. A race window let the button appear before the engine was ready, so the first click could be silently ignored. Fix: `Lobby` now reads `game.state.players` everywhere — the same authority the reducer uses.
  4. **Bonus**: clicking "leave" used to abandon the seat in `/players` (so a friend could not claim it). Now releases the seat via the existing `releaseSeat` transaction on the way out.
  Tests: built an in-memory Firebase mock at `controller/controller.test.ts` with a strict `detectUndefined` check that catches bug #1 the way real RTDB does. The mock supports `set` / `push` / `get` / `runTransaction` / `onValue` / `onChildAdded`. The suite now covers: createGame (incl. undefined regression), claimSeat (atomic claim + re-claim + reject), subscribeActions (replay + live), 4-client lobby convergence, late-joiner replay, duplicate JOIN_SEAT no-op, START_HAND-before-seated no-op, releaseSeat, full 6-trick hand → scoring, multi-hand dealer rotation, malformed-action no-op, and the meta/players subscribers. 19 controller tests, all green. Total HiLoJack tests now 76 (57 engine + 19 controller).

---

## 10. Decision Log

Append one entry per non-trivial choice. Format: **date — decision — reason — alternatives considered.**

- **2026-05-29** — Use the partnership variant of Hi-Lo-Jack with 6 cards dealt per player (not the 9-card throwaway form). — Reason: the source site's 9-card throwaway is built around solo play; for 4-player teams a clean 6-card deal is the most common partnership form and the rule §3.5 wording stays uniform. — Alternative: deal 9, discard non-trump, redeal up to 6 (closer to the source). Rejected for first pass because the throwaway phase complicates the Phase machine and isn't essential to the partnership feel.
- **2026-05-29** — Three visual skins built in parallel, decision deferred to M5. — Reason: Elan wants to "iterate on three different designs … feel free to get more abstract". Building three before committing reduces sunk-cost bias. — Alternative: pick one upfront. Rejected per user instruction.
- **2026-05-29** — Mirror Bananagrams' Firebase RTDB architecture (per-game node, append-only actions log, per-uid private branch for hidden state). — Reason: Bananagrams' approach is already proven in this repo at `src/Banagrams/engine/firebase/`. Reusing it minimizes new infrastructure and keeps `database.rules.json` coherent. — Alternative: Firestore. Rejected because the existing app has zero Firestore wiring and RTDB latency is better for turn-based UI snapshots.
- **2026-05-30** — The maximum bid is **5**, never called "Smudge" anywhere in code, UI, or docs. — Reason: Elan's house terminology; "5 bid" is the term he and his friends use, and using "Smudge" anywhere would create vocabulary drift between the rules surface and the actual play vocabulary. — Alternative: keep "Smudge" as the technical term and translate in the UI. Rejected — too much room for the wrong word to leak through.
- **2026-05-30** — Failed 5 bid is **always −4**, never a game-ending loss. The `softSmudge` flag is removed from `GameState`. — Reason: Elan's preference; negative points are fine and the game-ending failed-Smudge rule is too punitive for a casual table. — Alternative: keep softSmudge as a toggle. Rejected — one less knob to explain.
- **2026-05-30** — A team can only **win** the game on a hand in which their team was the pitcher (won the bidding). Scores can exceed the target without winning. — Reason: explicit user requirement; this is the single most important rule for end-game pacing and creates the bidding tension at the end of a game. — Alternative: first team to cross the target wins regardless of pitching status. Rejected — explicitly contradicted by user.
- **2026-05-30** — Default target score is **21**, not 11. — Reason: explicit user requirement; matches how Elan and his friends actually play. — Alternative: 11. Rejected.
- **2026-05-30** — The engine stores exactly one `lastTrick: TrickRecord | null` at the top level of `GameState`. No deeper trick history is retained. — Reason: explicit user requirement ("see the last trick always, but never further back from that"). Keeping it at the top level of `GameState` rather than inside the `playing` phase means the View can read it during the `scoring` phase too (looking back at the trick that just ended the hand), without phase-juggling. — Alternative: store the full per-hand log and let the View show only the previous trick. Rejected — the engine's job is to enforce information visibility, not the View's; making the data simply not exist is the cleanest enforcement.
- **2026-05-30** — A 5 bid succeeds if the pitching team captures **every scoring point that exists this hand AND all six tricks**, even when the Jack of trump was not dealt (so only 3 scoring points exist). — Reason: avoids the unwinnable-5-bid paradox where the bidder is doomed at deal-time without knowing it. — Alternative: void the deal if 5 is bid and Jack wasn't dealt. Rejected — too complicated and the pitcher doesn't have hidden information about the un-dealt Jack to act on.
- **2026-05-30** — M1 is split into M1a (first pass, cases 1–15) and M1b (rigor pass, cases 16–55) per user instruction "do it as a first pass, then another whole pass of writing cases and testing and iterate so make it great". — Reason: explicit user direction. Two-pass also exposes engine bugs that single-pass authoring tends to miss — the second pass acts as an adversarial review of the first.
- **2026-05-30 (M5)** — Default skin = **A (Felt Table)**, *confirmed by Elan* after side-by-side viewing in the live dev environment. The localStorage-persisted SkinPicker still ships with B and C selectable so future iteration can revisit. Reason for A: most closely matches the original brief — "fun foreground scene of your cards and angles working out so that your partner (person across) is angled down and other team is across perp to you and your partner." Skin A literally implements that geometry with CSS perspective on the partner row and 90°/270° rotations on the opponents.
- **2026-05-30 (M3 architecture)** — Use append-only `/hilojack/{gameId}/actions` event log (one push per dispatched `Action`) as the canonical game-history source. State is reconstructed by each client via `initialState + reducer-replay`. — Reason: pure reducer + deterministic seed → trivially replayable across clients, late-joiners, and reconnects; no central authority required; mirrors the cleanest event-sourcing pattern. — Alternative: write a `/state` snapshot from a "host" client after each action. Rejected — designating one client as host introduces a single point of failure and would require leader-election logic on disconnect.

- **2026-12-04** — Online seat changes after the deal go through a new `REPLACE_SEAT` engine action (Track C change to `engine/types.ts`, logged here per §6). — Reason: without it a departed player froze the table forever. Compare-and-swap on the previous uid makes concurrent takeovers resolve by log order. — Alternatives: allow `JOIN_SEAT`/`LEAVE_SEAT` mid-game (would leave a seat empty mid-trick); client-side "virtual" bots without an engine record (clients would disagree on who plays a seat).
- **2026-12-04** — Keep the event-sourced log but fold it in key order with causal keys, rather than a host-written snapshot. — Reason: keeps the replay/audit properties and needs no leader for correctness; the elected "driver" is only for liveness (bots, trick resolution), so two drivers for a moment cost at most a refused duplicate.
- **2026-12-08** — The ten bot levels are mixes of three ways of choosing (simple rules, counting cards, looking ahead), in equal steps, with Medium at 7. — Reason: measured, each step then beats the one below in 58 to 60% of games, and the old default keeps its exact behaviour. — Alternatives: the number of imagined deals as the dial (rejected: below about 20 deals the look-ahead is worse than counting cards); Medium at 5 (rejected: the gap from the simple rules up to Medium is about twice the gap from Medium up to the best bot, so the top steps would have been half the size of the bottom ones).- **2026-12-08** — The dealer may take the bid at the number it stands at. — Reason: Elan's table plays it that way. Only the dealer, only at the standing number or above; a dealer who takes it pitches. — Consequence accepted: a client still running the old code refuses such a bid and falls out of step with the table until it is reloaded.
- **2026-12-08** — "Reveal after" judges a card as right within 0.05 of the best and a bid within 0.1, and marks nothing in your hand before you move. — Reason: card values come from the same deals for every card, so small gaps are real; bid values come from simulated play and are noisier. Showing nothing beforehand is the point of the setting. — Alternative: one tolerance for both. Rejected: it either calls sound bids wrong or lets small card mistakes pass.
- **2026-12-09** — Ace and one small trump opens 3 again, but only with an opponent dealing. — Reason: under the dealer rule a 2 opened there is taken four times in five; measured, bidding up wins 55.6% of games against not doing so, and holding back hands under 50% to make it (`guardMake` 0.5) is no better (49.7%). — Alternative: keep every such hand at 2 because the 3 was once a bug. Rejected: that fix was made when nobody could take a 2 away, and it still holds wherever that is true.

---

## 11. Outcomes & Retrospective

**What shipped (vs. scoped):** Everything M1 → M5 from the original scope. Engine + 57 tests; three working skins (A/B/C) with a SkinPicker; Firebase action-log sync; lobby; route mounted at `?tab=hilojack&full=1`; dev fixture mode at `?hjdev=1`. The only intentionally deferred items are listed at the bottom of this section.

**Which skin won:** Skin A (Felt Table) as default — matches the user's original geometric brief most directly. Skins B (Top-Down Minimal) and C (Suit Radar) remain selectable from the picker without losing state, per §6.

**Rules edge cases we got wrong on first pass:** Exactly one — the case-2 test author expectation was wrong (attributed "Low" to the seat that *played* the lowest trump instead of the team that *captured* the trick that contained it). The engine itself was right; the test was the bug. No engine bugs surfaced in the 40-case rigor pass or the 100-hand property test.

**Things to copy back into Bananagrams (if doing it over):**
- The append-only `/actions` log + pure-reducer replay pattern (cleaner than Bananagrams' per-uid board snapshots, especially for reconnect and spectator scenarios).
- The locked `Phase` discriminated union with `kind` switches in the reducer. Bananagrams' `status: { phase: ... }` is looser and harder to typecheck exhaustively.
- The `applied: boolean` flag on the `scoring` phase as a finite-state-machine "I have committed this output" marker. Useful any time a phase has both display and commit responsibilities.

**Things we'd refactor if starting over:**
- The `view/shared/__fixtures__/midHand.ts` exports both individual `FIXTURE_*` constants and a `FIXTURES` map. Pick one. The individual exports were a holdover from an earlier draft.
- The `lastTrick` could be encoded as a `Card[]` plus a `winnerSeat` field rather than a nested object, slightly simpler for the View to destructure. Low priority.
- Skin C's "card flies from wedge to bullseye" animation wasn't actually implemented (cards just appear at center as the source dot disappears). If Skin C becomes the default later this is the first thing to fix.

**Deferred (not scoped, listed for future-you):**
- Server-side trust (currently any client can write any action; the audit log lets you detect cheating after the fact).
- Mobile-first responsiveness pass — Tailwind classes assume desktop-ish viewports.
- Sound design.
- Spectator mode (would be a small addition because the action log already supports it).
- AI opponents — would need a "choose action given visible state" function but the engine surface is clean enough that this is achievable.

---

## 12. How to resume this plan in a future chat

If a future agent or human picks this up cold:

1. Read this file top to bottom — it is the source of truth.
2. Run `npx vitest run src/HiLoJack/engine` to confirm the Model still passes.
3. Run `npm run dev` and open `http://localhost:5173/hilojack` to see the current state.
4. Look at the **last** entry in §8 Progress to find the active milestone.
5. Read any new entries in §9 Surprises & Discoveries — they often contain the load-bearing context.
6. Continue from the next unchecked milestone in §7.
