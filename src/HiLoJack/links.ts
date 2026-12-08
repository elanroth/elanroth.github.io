// The three ways into Hi-Lo-Jack, as same-page links.
//   menu   the start screen: Single player or Lobby
//   solo   you and three bots, on this device only
//   lobby  the one shared online table
export const HLJ_HREF = {
  menu: "?tab=hilojack&full=1",
  solo: "?tab=hilojack&full=1&solo=1",
  lobby: "?tab=hilojack&full=1&lobby=1",
} as const;

// Full address of the lobby, for sending to someone.
export function lobbyLink(): string {
  const u = new URL(window.location.href);
  u.hash = "";
  u.search = HLJ_HREF.lobby;
  return u.toString();
}
