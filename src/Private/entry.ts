// The eager part of the private section: tiny, no crypto, no vault.
//
// At module load (App.tsx imports this before it reads the URL) it captures a device
// link's key from the fragment (#k=…), strips the fragment from the address bar at
// once, and turns /private, /private/ and device links into /?tab=private, which
// App.tsx's initialNav then reads like any other ?tab=.

export const PRIVATE_DEVICE_FLAG = "elan.private.device";

let pendingDeviceKey: string | null = null;

try {
  const { pathname, hash } = window.location;
  const fragment = hash.replace(/^#/, "");
  const hasKey = /(^|&)k=/.test(fragment);
  if (hasKey) {
    const m = /(?:^|&)k=([^&]*)/.exec(fragment);
    pendingDeviceKey = m ? m[1] : "";
  }
  const onPath = pathname === "/private" || pathname === "/private/";
  if (hasKey || onPath) {
    window.history.replaceState(window.history.state, "", "/?tab=private");
  }
} catch {
  /* no window (tests) or a locked-down history: ignore */
}

/** The key from a device link, once. Later calls return null. */
export function takeDeviceKey(): string | null {
  const k = pendingDeviceKey;
  pendingDeviceKey = null;
  return k;
}

/** Whether this device has stayed unlocked before (drives the nav button). */
export function privateDeviceRemembered(): boolean {
  try {
    return window.localStorage.getItem(PRIVATE_DEVICE_FLAG) === "1";
  } catch {
    return false;
  }
}
