// Envelope encryption for the private link list.
//
// A random 256-bit "vault key" encrypts the list (AES-256-GCM). The vault key can
// also be wrapped by a passphrase (PBKDF2-SHA-256 -> AES-GCM). Pure WebCrypto, no
// DOM and no Node APIs, so the browser and the CLI (scripts/private.ts) share it.

export type PrivateGroup = { id: string; title: string };
export type PrivateLink = {
  id: string;
  title: string;
  url: string;
  note?: string;
  group: string;
  pin?: boolean;
  added: string; // YYYY-MM-DD
};
export type PrivateData = {
  version: 1;
  updated: string; // YYYY-MM-DD
  groups: PrivateGroup[];
  links: PrivateLink[];
};

export type Sealed = { iv: string; ct: string };
export type PassphraseWrap = {
  kind: "passphrase";
  kdf: "PBKDF2-SHA-256";
  iterations: number;
  salt: string;
  iv: string;
  ct: string;
};
export type VaultWrap = PassphraseWrap;
export type VaultFile = { v: 1; keyId: string; data: Sealed; wraps: VaultWrap[] };

export const DEFAULT_ITERATIONS = 600_000;
export const KEY_BYTES = 32;
/** A device key as text: base64url of the 32 raw key bytes, no padding. */
export const DEVICE_KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;

type Bytes = Uint8Array<ArrayBuffer>;

function subtle(): SubtleCrypto {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new Error("WebCrypto is not available here.");
  return s;
}

// ---- encoding ---------------------------------------------------------------

export function utf8(text: string): Bytes {
  return new TextEncoder().encode(text) as Bytes;
}

export function b64encode(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

export function b64decode(text: string): Bytes {
  if (typeof text !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4 !== 0) {
    throw new Error("Not valid base64.");
  }
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function b64urlEncode(bytes: Uint8Array): string {
  return b64encode(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64urlDecode(text: string): Bytes {
  if (typeof text !== "string" || !/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) {
    throw new Error("Not valid base64url.");
  }
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/");
  return b64decode(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
}

export function randomBytes(n: number): Bytes {
  const out = new Uint8Array(n);
  globalThis.crypto.getRandomValues(out);
  return out;
}

// ---- keys -------------------------------------------------------------------

export function newRawKey(): Bytes {
  return randomBytes(KEY_BYTES);
}

/** Parse a device key (base64url, 32 bytes). Throws on anything else. */
export function rawKeyFromText(text: string): Bytes {
  if (!DEVICE_KEY_PATTERN.test(text)) throw new Error("Not a device key.");
  const raw = b64urlDecode(text);
  if (raw.length !== KEY_BYTES) throw new Error("Not a device key.");
  return raw;
}

/** First 8 hex digits of SHA-256(raw key). Identifies a key without revealing it. */
export async function keyIdOf(raw: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await subtle().digest("SHA-256", raw as Bytes));
  return Array.from(digest.subarray(0, 4), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Import raw key bytes as an AES-GCM key. Non-extractable unless asked. */
export function importVaultKey(raw: Uint8Array, extractable = false): Promise<CryptoKey> {
  if (raw.length !== KEY_BYTES) throw new Error("A vault key is 32 bytes.");
  return subtle().importKey("raw", raw as Bytes, { name: "AES-GCM" }, extractable, ["encrypt", "decrypt"]);
}

// ---- data -------------------------------------------------------------------

export async function sealData(key: CryptoKey, data: PrivateData): Promise<Sealed> {
  const clean = validateData(data);
  const iv = randomBytes(12);
  const ct = await subtle().encrypt({ name: "AES-GCM", iv }, key, utf8(JSON.stringify(clean)));
  return { iv: b64encode(iv), ct: b64encode(new Uint8Array(ct)) };
}

export async function openData(key: CryptoKey, sealed: Sealed): Promise<PrivateData> {
  const plain = await subtle().decrypt({ name: "AES-GCM", iv: b64decode(sealed.iv) }, key, b64decode(sealed.ct));
  return validateData(JSON.parse(new TextDecoder().decode(plain)));
}

/** Build a whole vault file from a raw key, the list and any wraps to keep. */
export async function buildVault(raw: Uint8Array, data: PrivateData, wraps: VaultWrap[] = []): Promise<VaultFile> {
  const key = await importVaultKey(raw);
  return { v: 1, keyId: await keyIdOf(raw), data: await sealData(key, data), wraps };
}

// ---- passphrase wrap --------------------------------------------------------

async function passphraseKey(passphrase: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const base = await subtle().importKey("raw", utf8(passphrase), "PBKDF2", false, ["deriveKey"]);
  return subtle().deriveKey(
    { name: "PBKDF2", salt: salt as Bytes, iterations, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt", "unwrapKey"],
  );
}

export async function wrapWithPassphrase(
  raw: Uint8Array,
  passphrase: string,
  iterations: number = DEFAULT_ITERATIONS,
): Promise<PassphraseWrap> {
  if (!Number.isInteger(iterations) || iterations < 1) throw new Error("Bad iteration count.");
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const kek = await passphraseKey(passphrase, salt, iterations);
  const ct = await subtle().encrypt({ name: "AES-GCM", iv }, kek, raw as Bytes);
  return {
    kind: "passphrase",
    kdf: "PBKDF2-SHA-256",
    iterations,
    salt: b64encode(salt),
    iv: b64encode(iv),
    ct: b64encode(new Uint8Array(ct)),
  };
}

/** Unwrap to raw bytes (the CLI needs them to store in the Keychain). */
export async function unwrapRawWithPassphrase(wrap: PassphraseWrap, passphrase: string): Promise<Bytes> {
  const kek = await passphraseKey(passphrase, b64decode(wrap.salt), wrap.iterations);
  const raw = await subtle().decrypt({ name: "AES-GCM", iv: b64decode(wrap.iv) }, kek, b64decode(wrap.ct));
  return new Uint8Array(raw);
}

/** Unwrap straight into a non-extractable key (the browser never holds the raw bytes). */
export async function unwrapKeyWithPassphrase(wrap: PassphraseWrap, passphrase: string): Promise<CryptoKey> {
  const kek = await passphraseKey(passphrase, b64decode(wrap.salt), wrap.iterations);
  return subtle().unwrapKey(
    "raw",
    b64decode(wrap.ct),
    kek,
    { name: "AES-GCM", iv: b64decode(wrap.iv) },
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"],
  );
}

// ---- validation -------------------------------------------------------------

const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

function fail(msg: string): never {
  throw new Error(msg);
}

function isObject(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function onlyKeys(o: Record<string, unknown>, allowed: string[], where: string) {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) fail(`${where}: unknown field "${k}".`);
}

function text(x: unknown, where: string, max = 300): string {
  if (typeof x !== "string" || x.trim() === "") fail(`${where} must be a non-empty string.`);
  if (x.length > max) fail(`${where} is too long (max ${max}).`);
  if (/[\u0000-\u001f\u007f]/.test(x)) fail(`${where} has control characters.`);
  return x;
}

export function isValidDate(x: unknown): x is string {
  if (typeof x !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(x)) return false;
  const [y, m, d] = x.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Absolute https://… or a site-relative path starting with "/" or "?". Nothing else. */
export function isAllowedUrl(url: unknown): url is string {
  if (typeof url !== "string" || url.length === 0 || url.length > 2000) return false;
  if (/[\s\\\u0000-\u001f\u007f]/.test(url)) return false;
  if (url.startsWith("?")) return true;
  if (url.startsWith("/")) return !url.startsWith("//");
  if (!url.startsWith("https://")) return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.hostname.length > 0 && u.username === "" && u.password === "";
  } catch {
    return false;
  }
}

export function validateData(x: unknown): PrivateData {
  if (!isObject(x)) fail("The list must be an object.");
  onlyKeys(x, ["version", "updated", "groups", "links"], "list");
  if (x.version !== 1) fail("list.version must be 1.");
  if (!isValidDate(x.updated)) fail("list.updated must be a YYYY-MM-DD date.");
  if (!Array.isArray(x.groups)) fail("list.groups must be an array.");
  if (!Array.isArray(x.links)) fail("list.links must be an array.");

  const groupIds = new Set<string>();
  const groups: PrivateGroup[] = x.groups.map((g, i) => {
    const where = `groups[${i}]`;
    if (!isObject(g)) fail(`${where} must be an object.`);
    onlyKeys(g, ["id", "title"], where);
    if (typeof g.id !== "string" || !ID_RE.test(g.id)) fail(`${where}.id must be lowercase letters, digits and dashes.`);
    if (groupIds.has(g.id)) fail(`Duplicate group id "${g.id}".`);
    groupIds.add(g.id);
    return { id: g.id, title: text(g.title, `${where}.title`, 80) };
  });

  const linkIds = new Set<string>();
  const urls = new Set<string>();
  const links: PrivateLink[] = x.links.map((l, i) => {
    const where = `links[${i}]`;
    if (!isObject(l)) fail(`${where} must be an object.`);
    onlyKeys(l, ["id", "title", "url", "note", "group", "pin", "added"], where);
    if (typeof l.id !== "string" || !ID_RE.test(l.id)) fail(`${where}.id must be lowercase letters, digits and dashes.`);
    if (linkIds.has(l.id)) fail(`Duplicate link id "${l.id}".`);
    linkIds.add(l.id);
    if (!isAllowedUrl(l.url)) fail(`${where}.url must start with https://, / or ? (got something else).`);
    if (urls.has(l.url)) fail(`Duplicate url in "${l.id}".`);
    urls.add(l.url);
    if (typeof l.group !== "string" || !groupIds.has(l.group)) fail(`${where}.group "${String(l.group)}" is not a group.`);
    if (l.pin !== undefined && typeof l.pin !== "boolean") fail(`${where}.pin must be true or false.`);
    if (!isValidDate(l.added)) fail(`${where}.added must be a YYYY-MM-DD date.`);
    const link: PrivateLink = { id: l.id, title: text(l.title, `${where}.title`, 120), url: l.url, group: l.group, added: l.added };
    if (l.note !== undefined) link.note = text(l.note, `${where}.note`, 300);
    if (l.pin === true) link.pin = true;
    return link;
  });

  return { version: 1, updated: x.updated, groups, links };
}

export function parseVaultFile(x: unknown): VaultFile {
  if (!isObject(x)) fail("Vault file must be an object.");
  onlyKeys(x, ["v", "keyId", "data", "wraps"], "vault");
  if (x.v !== 1) fail("vault.v must be 1.");
  if (typeof x.keyId !== "string" || !/^[0-9a-f]{8}$/.test(x.keyId)) fail("vault.keyId must be 8 hex digits.");
  const sealed = (s: unknown, where: string): Sealed => {
    if (!isObject(s)) fail(`${where} must be an object.`);
    if (typeof s.iv !== "string" || !B64_RE.test(s.iv)) fail(`${where}.iv must be base64.`);
    if (typeof s.ct !== "string" || !B64_RE.test(s.ct)) fail(`${where}.ct must be base64.`);
    return { iv: s.iv, ct: s.ct };
  };
  const data = sealed(x.data, "vault.data");
  if (!Array.isArray(x.wraps)) fail("vault.wraps must be an array.");
  const wraps: VaultWrap[] = x.wraps.map((w, i) => {
    const where = `vault.wraps[${i}]`;
    if (!isObject(w) || w.kind !== "passphrase" || w.kdf !== "PBKDF2-SHA-256") fail(`${where} is not a known wrap.`);
    const it = w.iterations;
    if (typeof it !== "number" || !Number.isInteger(it) || it < 1 || it > 10_000_000) fail(`${where}.iterations is out of range.`);
    if (typeof w.salt !== "string" || !B64_RE.test(w.salt)) fail(`${where}.salt must be base64.`);
    const s = sealed(w, where);
    return { kind: "passphrase", kdf: "PBKDF2-SHA-256", iterations: it, salt: w.salt, iv: s.iv, ct: s.ct };
  });
  return { v: 1, keyId: x.keyId, data, wraps };
}

export function emptyData(updated: string): PrivateData {
  return {
    version: 1,
    updated,
    groups: [
      { id: "read", title: "Read" },
      { id: "play", title: "Play and tools" },
      { id: "people", title: "For other people" },
      { id: "backstage", title: "Behind the scenes" },
    ],
    links: [],
  };
}
