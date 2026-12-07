// Who is this browser? A uid persisted in localStorage, so a refresh (or a
// phone coming back from sleep) rejoins the same seat.
//
// Testing several players in ONE browser: tabs share localStorage and would
// all be the same player. Add `&hjuser=NAME` to a tab's URL to give that tab
// its own identity. The override lives in sessionStorage (per tab, survives
// refresh in that tab) and never touches the browser's real uid. Separate
// browser profiles / incognito windows / Playwright contexts also work.

const UID_KEY = "hilojack_uid";
const NICK_KEY = "hilojack_nick";
const OVERRIDE_UID = "hilojack_uid_override";

function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

function cleanId(raw: string): string {
  // RTDB keys may not contain . # $ [ ] /
  return raw.trim().replace(/[.#$[\]/\s]+/g, "-").slice(0, 40);
}

// The per-tab override, if this tab has one.
export function identityOverride(): string | null {
  if (typeof window === "undefined") return null;
  const url = new URL(window.location.href);
  const fromQuery = url.searchParams.get("hjuser");
  if (fromQuery && cleanId(fromQuery)) {
    const id = `t-${cleanId(fromQuery)}`;
    safe(() => sessionStorage.setItem(OVERRIDE_UID, id), undefined);
    return id;
  }
  return safe(() => sessionStorage.getItem(OVERRIDE_UID), null);
}

export function getOrCreateUid(): string {
  if (typeof window === "undefined") return "ssr-uid";
  const override = identityOverride();
  if (override) return override;
  const existing = safe(() => localStorage.getItem(UID_KEY), null);
  if (existing) return existing;

  const id = `g-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  safe(() => localStorage.setItem(UID_KEY, id), undefined);
  return id;
}

// Nicknames follow the identity: an overridden tab keeps its own nickname in
// sessionStorage (defaulting to the hjuser name) so it doesn't overwrite the
// browser's real one.
export function getStoredNickname(): string {
  if (typeof window === "undefined") return "";
  const override = identityOverride();
  if (override) {
    return safe(() => sessionStorage.getItem(NICK_KEY), null) ?? override.slice(2);
  }
  return safe(() => localStorage.getItem(NICK_KEY), null) ?? "";
}

export function storeNickname(nick: string): void {
  if (typeof window === "undefined") return;
  if (identityOverride()) safe(() => sessionStorage.setItem(NICK_KEY, nick), undefined);
  else safe(() => localStorage.setItem(NICK_KEY, nick), undefined);
}

// Which seat this uid last held in a room, so a returning player can take
// their seat back from the bot that covered for them.
export function rememberSeat(room: string, seat: string | null): void {
  if (typeof window === "undefined") return;
  const key = `hilojack_seat_${room}`;
  const store = identityOverride() ? sessionStorage : localStorage;
  safe(() => (seat ? store.setItem(key, seat) : store.removeItem(key)), undefined);
}

export function rememberedSeat(room: string): string | null {
  if (typeof window === "undefined") return null;
  const store = identityOverride() ? sessionStorage : localStorage;
  return safe(() => store.getItem(`hilojack_seat_${room}`), null);
}
