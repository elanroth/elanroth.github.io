import type { GameState, Seat, Team } from "../../engine/types";
import { SEATS, partnerOf, teamOf } from "../../engine/types";
import { relPos } from "./orientation";

// The UI never shows compass seats. Players are shown by name ("You" for the
// local seat), teams as "Us"/"Them" or by their members ("Alice & You").

export function displayName(state: GameState, seat: Seat, localSeat: Seat): string {
  if (seat === localSeat) return "You";
  return state.players[seat]?.nickname ?? "Open seat";
}

export function teamShort(team: Team, localSeat: Seat): string {
  return teamOf(localSeat) === team ? "Us" : "Them";
}

// "Alice & You" for our team; "Bob & Charlie" (left then right) for theirs.
export function teamMembers(state: GameState, team: Team, localSeat: Seat): string {
  if (teamOf(localSeat) === team) {
    return `${displayName(state, partnerOf(localSeat), localSeat)} & You`;
  }
  const left = SEATS.find((s) => s !== localSeat && relPos(s, localSeat) === "left")!;
  const right = SEATS.find((s) => s !== localSeat && relPos(s, localSeat) === "right")!;
  return `${displayName(state, left, localSeat)} & ${displayName(state, right, localSeat)}`;
}

// Short avatar letter for a seat badge (first letter of the name).
export function initialOf(state: GameState, seat: Seat, localSeat: Seat): string {
  return displayName(state, seat, localSeat).charAt(0).toUpperCase();
}
