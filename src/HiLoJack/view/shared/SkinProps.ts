import type { Action, GameState, Seat } from "../../engine/types";

// The contract every skin implements. Locked in M1; future skins must consume only this.
export type SkinProps = {
  state: GameState;
  localSeat: Seat;            // which seat the local user is rendered as "south" of
  dispatch: (a: Action) => void;
  // Dev-only: when present, the skin should render a phase switcher overlay so the human
  // can flip between fixture phases without having to play a full hand.
  devPhaseSwitcher?: React.ReactNode;
  // When the host shows the hand-reveal window, the skin hides its own
  // scoring / game-over panels so the two don't stack.
  hideHandResult?: boolean;
  // When present, the game-over panel offers a "New game" button.
  onNewGame?: () => void;
  // Single player with the solver switched on: a short note on each of your
  // options. Cards are keyed suit then rank ("HJ", "S10"), bids "pass" / "2".."5".
  hints?: Hints;
};

export type Hint = { text: string; tone: "best" | "close" | "worse" };
export type Hints = { cards?: Record<string, Hint>; bids?: Record<string, Hint> };
