// The ways into Hi-Lo-Jack, as same-page links.
//   menu     the start screen: Single player, Lobby, Past games
//   solo     you and three bots (resumes the game in progress, if any)
//   soloNew  the same, dealing a new game (the old one stays in Past games)
//   lobby    the one shared online table
//   history  Past games; historyGame(id) opens one
export const HLJ_HREF = {
  menu: "?tab=hilojack&full=1",
  solo: "?tab=hilojack&full=1&solo=1",
  soloNew: "?tab=hilojack&full=1&solo=1&new=1",
  lobby: "?tab=hilojack&full=1&lobby=1",
  history: "?tab=hilojack&full=1&history=1",
} as const;

export function historyGame(id: string): string {
  return `${HLJ_HREF.history}&game=${encodeURIComponent(id)}`;
}

// Full address of the lobby, for sending to someone.
export function lobbyLink(): string {
  const u = new URL(window.location.href);
  u.hash = "";
  u.search = HLJ_HREF.lobby;
  return u.toString();
}
