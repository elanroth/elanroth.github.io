import type { GameState } from "../engine/types";
import { SEATS } from "../engine/types";
import { botNickname, botUid } from "../bot/heuristics";
import { isBotUid } from "./guard";
import type { SeatCarry } from "./rtdb";

// Who keeps their seat when the table starts a new game: the people who are
// still here, and the bots that were seated as bots. A seat whose player has
// gone (offline, or covered by a stand-in bot such as "Sam (bot)") is left
// open, so whoever turns up next can sit there.
export function carrySeats(
  state: GameState,
  online: ReadonlySet<string>,
  selfUid: string,
  newGameId: string,
): SeatCarry[] {
  const out: SeatCarry[] = [];
  for (const seat of SEATS) {
    const occ = state.players[seat];
    if (!occ) continue;
    if (isBotUid(occ.uid)) {
      const standIn = / \(bot\)$/.test(occ.nickname);
      if (!standIn) out.push({ seat, uid: botUid(newGameId, seat), nickname: botNickname(seat) });
    } else if (occ.uid === selfUid || online.has(occ.uid)) {
      out.push({ seat, uid: occ.uid, nickname: occ.nickname });
    }
  }
  return out;
}
