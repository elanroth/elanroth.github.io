// The private tab: a lock, and behind it Elan's unlisted links.
// Lazy-loaded by App.tsx, so the vault and the crypto stay out of the main bundle.
// See README.md in this folder for what this does and does not protect.

import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import vaultJson from "./vault.json";
import {
  DEVICE_KEY_PATTERN,
  importVaultKey,
  keyIdOf,
  openData,
  parseVaultFile,
  rawKeyFromText,
  unwrapKeyWithPassphrase,
  type PrivateData,
  type PrivateLink,
  type VaultFile,
} from "./vault";
import { takeDeviceKey } from "./entry";
import { forgetDevice, loadDeviceKey, saveDeviceKey } from "./deviceStore";

type Unlocked = { key: CryptoKey; data: PrivateData };
type Phase = { kind: "checking" } | { kind: "locked"; failed: boolean } | { kind: "unlocked"; data: PrivateData };

// Lives as long as the page: switching tabs does not lock, even when nothing is remembered.
let session: Unlocked | null = null;

let vault: VaultFile | null = null;
try {
  vault = parseVaultFile(vaultJson);
} catch {
  vault = null; // a broken vault simply never opens
}

async function openWithRaw(text: string): Promise<Unlocked | null> {
  if (!vault) return null;
  try {
    const raw = rawKeyFromText(text);
    const id = await keyIdOf(raw);
    const key = await importVaultKey(raw); // non-extractable
    raw.fill(0);
    if (id !== vault.keyId) return null;
    return { key, data: await openData(key, vault.data) };
  } catch {
    return null;
  }
}

async function openWithPassphrase(passphrase: string): Promise<Unlocked | null> {
  if (!vault || passphrase === "") return null;
  for (const wrap of vault.wraps) {
    try {
      const key = await unwrapKeyWithPassphrase(wrap, passphrase);
      return { key, data: await openData(key, vault.data) };
    } catch {
      /* try the next wrap */
    }
  }
  return null;
}

/** Device link first, then a remembered device. Null means show the lock. */
async function autoUnlock(): Promise<{ result: Unlocked | null; linkFailed: boolean }> {
  let linkFailed = false;
  const linkKey = takeDeviceKey();
  if (linkKey !== null) {
    const result = await openWithRaw(linkKey);
    if (result && vault) {
      await saveDeviceKey({ key: result.key, keyId: vault.keyId }); // a device link always remembers
      return { result, linkFailed };
    }
    linkFailed = true;
  }
  const stored = await loadDeviceKey();
  if (stored && vault) {
    if (stored.keyId === vault.keyId) {
      try {
        const data = await openData(stored.key, vault.data);
        await saveDeviceKey(stored); // keeps the nav flag in step with the stored key
        return { result: { key: stored.key, data }, linkFailed: false };
      } catch {
        /* fall through and forget it */
      }
    }
    await forgetDevice();
  }
  return { result: null, linkFailed };
}

export default function PrivateSection({ onUnlockChange }: { onUnlockChange?: (unlocked: boolean) => void }) {
  const [phase, setPhase] = useState<Phase>(session ? { kind: "unlocked", data: session.data } : { kind: "checking" });
  const notify = useRef(onUnlockChange);
  notify.current = onUnlockChange;

  useEffect(() => {
    if (session) {
      notify.current?.(true);
      return;
    }
    let alive = true;
    autoUnlock().then(({ result, linkFailed }) => {
      if (!alive) return;
      if (result) {
        session = result;
        setPhase({ kind: "unlocked", data: result.data });
        notify.current?.(true);
      } else {
        setPhase({ kind: "locked", failed: linkFailed });
      }
    });
    return () => {
      alive = false;
    };
  }, []);

  if (phase.kind === "checking") return <div className="site-priv-wait" aria-busy="true" />;

  if (phase.kind === "locked") {
    return (
      <LockScreen
        initialFailed={phase.failed}
        onUnlocked={(result, remember) => {
          session = result;
          if (remember && vault) void saveDeviceKey({ key: result.key, keyId: vault.keyId });
          setPhase({ kind: "unlocked", data: result.data });
          notify.current?.(true);
        }}
      />
    );
  }

  return (
    <LinkList
      data={phase.data}
      onLock={() => {
        session = null;
        void forgetDevice();
        setPhase({ kind: "locked", failed: false });
        notify.current?.(false);
      }}
    />
  );
}

// ---- lock -------------------------------------------------------------------

function LockScreen({
  initialFailed,
  onUnlocked,
}: {
  initialFailed: boolean;
  onUnlocked: (result: Unlocked, remember: boolean) => void;
}) {
  const [value, setValue] = useState("");
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(initialFailed);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    field.current?.focus();
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setFailed(false);
    const trimmed = value.trim();
    let result: Unlocked | null = null;
    if (DEVICE_KEY_PATTERN.test(trimmed)) result = await openWithRaw(trimmed);
    if (!result) result = await openWithPassphrase(value);
    if (result) {
      setValue("");
      onUnlocked(result, remember);
      return;
    }
    setBusy(false);
    setFailed(true);
    requestAnimationFrame(() => field.current?.select());
  }

  return (
    <div className="site-priv-lock">
      <form className="site-card site-priv-lockcard" onSubmit={submit} autoComplete="on">
        <h2 className="site-priv-head">Private</h2>
        <div className="site-priv-lockbody">
          <input
            className="site-priv-vh"
            type="text"
            name="username"
            autoComplete="username"
            defaultValue="elan"
            tabIndex={-1}
            aria-hidden="true"
          />
          <label className="site-priv-label" htmlFor="site-priv-pass">
            Passphrase
          </label>
          <input
            ref={field}
            id="site-priv-pass"
            className="site-priv-field"
            type="password"
            name="password"
            autoComplete="current-password"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            disabled={busy}
            aria-invalid={failed || undefined}
            aria-describedby={failed ? "site-priv-error" : undefined}
          />
          <label className="site-priv-check">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} disabled={busy} />
            <span>Stay unlocked on this device</span>
          </label>
          {failed && (
            <p id="site-priv-error" className="site-priv-error" role="alert">
              That didn't open it.
            </p>
          )}
          <button type="submit" className="site-btn is-on site-priv-unlock" disabled={busy}>
            {busy ? "Opening…" : "Unlock"}
          </button>
        </div>
      </form>
    </div>
  );
}

// ---- list -------------------------------------------------------------------

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function formatDate(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

function sameSite(url: string): boolean {
  if (url.startsWith("/") || url.startsWith("?")) return true;
  try {
    return new URL(url).origin === window.location.origin;
  } catch {
    return false;
  }
}

/** %20 and the like, shown as plain characters. */
function readable(path: string): string {
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
}

/** Where a link goes, for the right-hand column: the path on this site, the host elsewhere. */
function placeOf(url: string): { text: string; external: boolean } {
  if (url.startsWith("/") || url.startsWith("?")) return { text: readable(url), external: false };
  try {
    const u = new URL(url);
    if (u.origin === window.location.origin) return { text: readable(`${u.pathname}${u.search}`), external: false };
    return { text: u.host.replace(/^www\./, ""), external: true };
  } catch {
    return { text: url, external: true };
  }
}

/** Same-site paths that answer 404 or 410. Skips ?… links (they are this app). */
function useMissing(links: PrivateLink[]): Set<string> {
  const [missing, setMissing] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    const ctrl = new AbortController();
    const targets = links.filter((l) => l.url.startsWith("/") || (sameSite(l.url) && !l.url.startsWith("?")));
    for (const link of targets) {
      fetch(link.url, { method: "HEAD", cache: "no-store", signal: ctrl.signal, redirect: "follow" })
        .then((r) => {
          if (r.status === 404 || r.status === 410) {
            setMissing((prev) => new Set(prev).add(link.id));
          }
        })
        .catch(() => {
          /* offline or blocked: say nothing */
        });
    }
    return () => ctrl.abort();
  }, [links]);
  return missing;
}

function LinkList({ data, onLock }: { data: PrivateData; onLock: () => void }) {
  const [query, setQuery] = useState("");
  const filterRef = useRef<HTMLInputElement>(null);
  const missing = useMissing(data.links);
  const groupTitle = useMemo(() => new Map(data.groups.map((g) => [g.id, g.title])), [data]);

  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (l: PrivateLink) => {
    if (terms.length === 0) return true;
    const hay = [l.title, l.note ?? "", l.url, groupTitle.get(l.group) ?? ""].join(" ").toLowerCase();
    return terms.every((t) => hay.includes(t));
  };

  const shown = data.links.filter(matches);
  const pinned = shown.filter((l) => l.pin);
  const groups = data.groups
    .map((g) => ({ group: g, links: shown.filter((l) => !l.pin && l.group === g.id) }))
    .filter((g) => g.links.length > 0);
  const ordered = [...pinned, ...groups.flatMap((g) => g.links)];

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      e.preventDefault();
      filterRef.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const onFilterKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const first = ordered[0];
      if (first) window.open(first.url, "_blank", "noopener,noreferrer");
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (query) setQuery("");
      else filterRef.current?.blur();
    }
  };

  const count = data.links.length;

  return (
    <section className="site-priv">
      <div className="site-priv-top">
        <input
          ref={filterRef}
          className="site-priv-filter"
          type="search"
          placeholder="Filter"
          aria-label="Filter links"
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="go"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onFilterKey}
        />
        <button type="button" className="site-btn" onClick={onLock}>
          Lock
        </button>
      </div>

      {pinned.length > 0 && (
        <div className="site-priv-pins">
          {pinned.map((l) => {
            const place = placeOf(l.url);
            return (
              <a key={l.id} className="site-priv-pin" href={l.url} target="_blank" rel="noopener noreferrer">
                <span className="site-priv-pin-title">{l.title}</span>
                {l.note && <span className="site-priv-pin-note">{l.note}</span>}
                <span className="site-priv-pin-foot">
                  <span className="site-priv-place">
                    {place.text}
                    {place.external && <span aria-hidden="true"> ↗</span>}
                  </span>
                  {missing.has(l.id) && <span className="site-priv-missing">missing</span>}
                </span>
              </a>
            );
          })}
        </div>
      )}

      {groups.length > 0 && (
        <div className="site-priv-groups">
          {groups.map(({ group, links }) => (
            <section key={group.id} className="site-card site-priv-group" aria-label={group.title}>
              <h2 className="site-priv-head">
                <span>{group.title}</span>
                <span className="site-priv-head-count">{links.length}</span>
              </h2>
              <ul className="site-priv-rows">
                {links.map((l) => {
                  const place = placeOf(l.url);
                  return (
                    <li key={l.id}>
                      <a className="site-priv-row" href={l.url} target="_blank" rel="noopener noreferrer">
                        <span className="site-priv-row-main">
                          <span className="site-priv-row-title">{l.title}</span>
                          {l.note && <span className="site-priv-row-note">{l.note}</span>}
                        </span>
                        <span className="site-priv-row-side">
                          {missing.has(l.id) && <span className="site-priv-missing">missing</span>}
                          <span className="site-priv-place">
                            {place.text}
                            {place.external && <span aria-hidden="true"> ↗</span>}
                          </span>
                        </span>
                      </a>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}

      {ordered.length === 0 && <p className="site-priv-empty">{count === 0 ? "No links yet." : "Nothing matches."}</p>}

      <p className="site-meta site-priv-foot">
        {count} {count === 1 ? "link" : "links"} · updated {formatDate(data.updated)}
      </p>
    </section>
  );
}
