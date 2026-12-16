// Manage the encrypted private link list (src/Private/vault.json).
//
//   npm run private -- <command> [options]      (npm run private -- --help)
//
// Never prints the vault key or a passphrase, in any command or error.
// Key source: env PRIVATE_KEY (base64url, for tests) or this Mac's Keychain
// (service elanroth-site-private, account vault-key). Vault path: env PRIVATE_VAULT,
// default src/Private/vault.json. See src/Private/README.md.

import { execFile } from "node:child_process";
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  b64urlEncode,
  buildVault,
  emptyData,
  importVaultKey,
  isAllowedUrl,
  keyIdOf,
  newRawKey,
  openData,
  parseVaultFile,
  rawKeyFromText,
  unwrapRawWithPassphrase,
  validateData,
  wrapWithPassphrase,
  type PrivateData,
  type PrivateLink,
  type VaultFile,
  type VaultWrap,
} from "../src/Private/vault";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const VAULT_PATH = resolve(process.env.PRIVATE_VAULT || resolve(ROOT, "src/Private/vault.json"));
const KC_SERVICE = "elanroth-site-private";
const KC_ACCOUNT = "vault-key";
const KC_PREVIOUS = "vault-key-previous";
const DEFAULT_BASE = "https://elanroth.github.io";

// Every secret this process sees is registered here, and every line of output is
// scrubbed of them before it is written. A belt over the braces of never printing them.
const secrets = new Set<string>();
function secret(s: string): string {
  if (s.length >= 8) secrets.add(s);
  return s;
}
function scrub(s: string): string {
  let out = s;
  for (const v of secrets) out = out.split(v).join("[hidden]");
  return out;
}
const say = (s = "") => process.stdout.write(scrub(s) + "\n");
const warn = (s: string) => process.stderr.write(scrub(s) + "\n");

class CliError extends Error {}
const die = (msg: string): never => {
  throw new CliError(msg);
};

// ---- args -------------------------------------------------------------------

type Args = { pos: string[]; opts: Map<string, string | true> };
const VALUE_OPTS = new Set(["title", "url", "group", "note", "id", "before", "o", "base"]);

function parseArgs(argv: string[]): Args {
  const pos: string[] = [];
  const opts = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") continue;
    const m = /^--?([a-z][a-z-]*)(?:=(.*))?$/i.exec(a);
    if (!m) {
      pos.push(a);
      continue;
    }
    const name = m[1];
    if (m[2] !== undefined) opts.set(name, m[2]);
    else if (VALUE_OPTS.has(name)) {
      if (i + 1 >= argv.length) die(`--${name} needs a value.`);
      opts.set(name, argv[++i]);
    } else opts.set(name, true);
  }
  return { pos, opts };
}

function str(a: Args, name: string): string | undefined {
  const v = a.opts.get(name);
  if (v === undefined) return undefined;
  if (v === true) die(`--${name} needs a value.`);
  return v as string;
}

function allowOnly(a: Args, names: string[]) {
  for (const k of a.opts.keys()) if (!names.includes(k)) die(`Unknown option --${k}. See --help.`);
}

// ---- dates ------------------------------------------------------------------

function today(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// ---- keychain ---------------------------------------------------------------

function keychainAllowed() {
  if (process.env.PRIVATE_KEY || process.env.PRIVATE_NO_KEYCHAIN) {
    die("This command uses the Keychain, which is off while PRIVATE_KEY or PRIVATE_NO_KEYCHAIN is set.");
  }
  if (process.platform !== "darwin") die("The Keychain is only on macOS. Set PRIVATE_KEY instead.");
}

function run(cmd: string, args: string[]): Promise<{ code: number; stdout: string }> {
  return new Promise((res) => {
    // No shell. Errors are reduced to an exit code: Node's error text repeats the
    // arguments, and those can hold the key.
    execFile(cmd, args, { encoding: "utf8" }, (err, stdout) => {
      const code = err ? (typeof (err as { code?: unknown }).code === "number" ? ((err as { code: number }).code) : 1) : 0;
      res({ code, stdout: stdout ?? "" });
    });
  });
}

async function keychainGet(account = KC_ACCOUNT): Promise<Uint8Array | null> {
  keychainAllowed();
  const { code, stdout } = await run("security", ["find-generic-password", "-s", KC_SERVICE, "-a", account, "-w"]);
  if (code !== 0) return null;
  const text = secret(stdout.trim());
  try {
    return rawKeyFromText(text);
  } catch {
    die(`The Keychain item ${KC_SERVICE}/${account} is not a valid key.`);
  }
  return null;
}

async function keychainSet(raw: Uint8Array, account = KC_ACCOUNT): Promise<void> {
  keychainAllowed();
  const text = secret(b64urlEncode(raw));
  const { code } = await run("security", ["add-generic-password", "-U", "-s", KC_SERVICE, "-a", account, "-w", text]);
  if (code !== 0) die(`Could not store the key in the Keychain (security exited ${code}).`);
}

/** The vault key: PRIVATE_KEY, else the Keychain. Null if there is none. */
async function findKey(): Promise<{ raw: Uint8Array; source: string } | null> {
  const env = process.env.PRIVATE_KEY;
  if (env) {
    secret(env);
    try {
      return { raw: rawKeyFromText(env.trim()), source: "PRIVATE_KEY" };
    } catch {
      die("PRIVATE_KEY is not a valid key (43 characters of base64url).");
    }
  }
  if (process.env.PRIVATE_NO_KEYCHAIN || process.platform !== "darwin") return null;
  const raw = await keychainGet();
  return raw ? { raw, source: "Keychain" } : null;
}

async function needKey(): Promise<Uint8Array> {
  const k = await findKey();
  if (!k) die("No vault key on this Mac. Run `npm run private -- login` (needs the passphrase).");
  return k!.raw;
}

// ---- vault io ---------------------------------------------------------------

function readVault(): VaultFile {
  if (!existsSync(VAULT_PATH)) die(`No vault at ${VAULT_PATH}. Run \`npm run private -- init\`.`);
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(VAULT_PATH, "utf8"));
  } catch {
    die(`${VAULT_PATH} is not valid JSON.`);
  }
  return parseVaultFile(json);
}

function writeVault(v: VaultFile) {
  const tmp = `${VAULT_PATH}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(v, null, 2) + "\n");
  renameSync(tmp, VAULT_PATH);
}

async function openVault(): Promise<{ vault: VaultFile; raw: Uint8Array; data: PrivateData }> {
  const vault = readVault();
  const raw = await needKey();
  if ((await keyIdOf(raw)) !== vault.keyId) {
    die(`This key does not match the vault (vault keyId ${vault.keyId}). Run \`npm run private -- login\`.`);
  }
  try {
    const data = await openData(await importVaultKey(raw), vault.data);
    return { vault, raw, data };
  } catch {
    return die("The vault did not decrypt with this key. It may be damaged.");
  }
}

/** Validate, bump `updated`, re-encrypt with a fresh IV, keep the wraps. */
async function saveData(raw: Uint8Array, data: PrivateData, wraps: VaultWrap[]) {
  const next = validateData({ ...data, updated: today() });
  writeVault(await buildVault(raw, next, wraps));
}

// ---- prompts ----------------------------------------------------------------

function askHidden(prompt: string): Promise<string> {
  const env = process.env.PRIVATE_PASSPHRASE;
  if (env !== undefined) return Promise.resolve(secret(env));
  if (!process.stdin.isTTY) die("No terminal to ask for the passphrase (set PRIVATE_PASSPHRASE for scripts).");
  return new Promise((res, rej) => {
    const stdin = process.stdin;
    process.stderr.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let buf = "";
    const done = (err?: Error) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener("data", onData);
      process.stderr.write("\n");
      if (err) rej(err);
      else res(secret(buf));
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") return done();
        if (ch === "\u0003") return done(new CliError("Cancelled."));
        if (ch === "\u007f" || ch === "\b") buf = buf.slice(0, -1);
        else if (ch >= " ") buf += ch;
      }
    };
    stdin.on("data", onData);
  });
}

async function askNewPassphrase(): Promise<string> {
  const a = await askHidden("New passphrase (12 characters or more): ");
  if (a.length < 12) die("The passphrase must be at least 12 characters.");
  const b = await askHidden("Again: ");
  if (a !== b) die("The two passphrases differ. Nothing changed.");
  return a;
}

// ---- helpers ----------------------------------------------------------------

function slug(title: string): string {
  return title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
}

function moveBefore<T extends { id: string }>(list: T[], item: T, beforeId: string | undefined): T[] {
  const rest = list.filter((x) => x !== item);
  if (beforeId === undefined) return [...rest, item];
  const at = rest.findIndex((x) => x.id === beforeId);
  if (at < 0) die(`No "${beforeId}" to put it before.`);
  return [...rest.slice(0, at), item, ...rest.slice(at)];
}

function checkUrl(url: string) {
  if (!isAllowedUrl(url)) die("The url must start with https://, / or ?.");
}

function fullUrl(url: string, base: string): string {
  return /^https:\/\//.test(url) ? url : new URL(url, base.replace(/\/?$/, "/")).toString();
}

function baseOpt(a: Args): string {
  const base = (str(a, "base") ?? DEFAULT_BASE).replace(/\/+$/, "");
  if (!/^https?:\/\/[^/]+$/.test(base)) die("--base must look like https://host (no path).");
  return base;
}

async function deviceLink(a: Args): Promise<string> {
  const { raw } = await openVault(); // only ever hand out a key that opens the vault
  return secret(`${baseOpt(a)}/private#k=${secret(b64urlEncode(raw))}`);
}

// ---- commands ---------------------------------------------------------------

const HELP = `npm run private -- <command>

  init [--force]               new vault with the four default groups (reuses the Keychain key)
  status                       what is there, and whether this Mac's key opens it
  list                         one link per line: id, group, pin, title, url
  add --title T --url U [--group G] [--note N] [--pin] [--id ID] [--before ID]
  set ID [--title T] [--url U] [--group G] [--note N] [--pin|--no-pin] [--before ID]
  remove ID
  group add ID --title T [--before ID]
  group remove ID              only when it has no links
  group rename ID --title T
  export [-o FILE]             the plain list as JSON
  apply FILE                   replace the whole list with FILE (validated first)
  check [--base URL]           fetch every link; exit 1 if any is dead
  passphrase [--remove]        set (or drop) the passphrase that also opens the vault
  login                        passphrase -> this Mac's Keychain (for a second Mac)
  open [--base URL]            open the device link in this Mac's default browser
  qr [--base URL]              show the device link as a QR code for a phone
  rotate [--drop-passphrase]   new key; every device must be enrolled again

Env: PRIVATE_VAULT (vault path), PRIVATE_KEY and PRIVATE_PASSPHRASE (tests only).`;

async function cmdInit(a: Args) {
  allowOnly(a, ["force"]);
  if (existsSync(VAULT_PATH) && !a.opts.has("force")) die(`${VAULT_PATH} already exists. Use --force to start over (keeps nothing).`);
  let found = await findKey();
  if (!found) {
    const raw = newRawKey();
    await keychainSet(raw);
    found = { raw, source: "Keychain (new)" };
  }
  writeVault(await buildVault(found.raw, emptyData(today()), []));
  say(`Wrote an empty vault to ${VAULT_PATH} (keyId ${await keyIdOf(found.raw)}, key from ${found.source}).`);
  say("Next: set a passphrase with `npm run private -- passphrase`.");
}

async function cmdStatus(a: Args) {
  allowOnly(a, []);
  if (!existsSync(VAULT_PATH)) {
    say(`Vault: none at ${VAULT_PATH}`);
    return;
  }
  const vault = readVault();
  say(`Vault: ${VAULT_PATH}`);
  say(`keyId: ${vault.keyId}`);
  say(`Passphrase: ${vault.wraps.some((w) => w.kind === "passphrase") ? "set" : "not set"}`);
  const found = await findKey();
  if (!found) {
    say("Key on this Mac: none (run login)");
    return;
  }
  const id = await keyIdOf(found.raw);
  if (id !== vault.keyId) {
    say(`Key on this Mac (${found.source}): does NOT match (its keyId is ${id})`);
    return;
  }
  say(`Key on this Mac (${found.source}): matches`);
  const data = await openData(await importVaultKey(found.raw), vault.data);
  say(`Groups: ${data.groups.length}  Links: ${data.links.length}  Pinned: ${data.links.filter((l) => l.pin).length}  Updated: ${data.updated}`);
}

async function cmdList(a: Args) {
  allowOnly(a, []);
  const { data } = await openVault();
  if (data.links.length === 0) say("(no links)");
  const w = Math.max(2, ...data.links.map((l) => l.id.length));
  const g = Math.max(5, ...data.links.map((l) => l.group.length));
  for (const l of data.links) {
    say(`${l.id.padEnd(w)}  ${l.group.padEnd(g)}  ${l.pin ? "pin" : "   "}  ${l.title}  ${l.url}`);
  }
}

async function cmdAdd(a: Args) {
  allowOnly(a, ["title", "url", "group", "note", "pin", "id", "before"]);
  const { vault, raw, data } = await openVault();
  const title = str(a, "title") ?? die("add needs --title.");
  const url = str(a, "url") ?? die("add needs --url.");
  checkUrl(url);
  const id = str(a, "id") ?? slug(title);
  if (!id) die("Could not make an id from the title. Give --id.");
  const group = str(a, "group") ?? "read";
  if (!data.groups.some((x) => x.id === group)) die(`No group "${group}". Groups: ${data.groups.map((x) => x.id).join(", ")}.`);
  if (data.links.some((l) => l.id === id)) die(`A link with id "${id}" already exists. Give --id.`);
  const sameUrl = data.links.find((l) => l.url === url);
  if (sameUrl) die(`That url is already in the list as "${sameUrl.id}".`);
  const link: PrivateLink = { id, title, url, group, added: today() };
  const note = str(a, "note");
  if (note) link.note = note;
  if (a.opts.has("pin")) link.pin = true;
  const links = moveBefore([...data.links, link], link, str(a, "before"));
  await saveData(raw, { ...data, links }, vault.wraps);
  say(`Added "${id}" to ${group}.`);
}

async function cmdSet(a: Args) {
  allowOnly(a, ["title", "url", "group", "note", "pin", "no-pin", "before"]);
  const id = a.pos[1] ?? die("set needs a link id.");
  const { vault, raw, data } = await openVault();
  const old = data.links.find((l) => l.id === id) ?? die(`No link "${id}".`);
  const link: PrivateLink = { ...old };
  const title = str(a, "title");
  if (title !== undefined) link.title = title;
  const url = str(a, "url");
  if (url !== undefined) {
    checkUrl(url);
    const other = data.links.find((l) => l.url === url && l.id !== id);
    if (other) die(`That url is already in the list as "${other.id}".`);
    link.url = url;
  }
  const group = str(a, "group");
  if (group !== undefined) {
    if (!data.groups.some((x) => x.id === group)) die(`No group "${group}".`);
    link.group = group;
  }
  const note = str(a, "note");
  if (note !== undefined) {
    if (note === "") delete link.note;
    else link.note = note;
  }
  if (a.opts.has("pin") && a.opts.has("no-pin")) die("Give --pin or --no-pin, not both.");
  if (a.opts.has("pin")) link.pin = true;
  if (a.opts.has("no-pin")) delete link.pin;
  let links = data.links.map((l) => (l.id === id ? link : l));
  const before = str(a, "before");
  if (before !== undefined) links = moveBefore(links, link, before);
  await saveData(raw, { ...data, links }, vault.wraps);
  say(`Updated "${id}".`);
}

async function cmdRemove(a: Args) {
  allowOnly(a, []);
  const id = a.pos[1] ?? die("remove needs a link id.");
  const { vault, raw, data } = await openVault();
  if (!data.links.some((l) => l.id === id)) die(`No link "${id}".`);
  await saveData(raw, { ...data, links: data.links.filter((l) => l.id !== id) }, vault.wraps);
  say(`Removed "${id}".`);
}

async function cmdGroup(a: Args) {
  const sub = a.pos[1];
  const id = a.pos[2] ?? die("Usage: group add|remove|rename ID ...");
  const { vault, raw, data } = await openVault();
  const existing = data.groups.find((g) => g.id === id);
  if (sub === "add") {
    allowOnly(a, ["title", "before"]);
    if (existing) die(`Group "${id}" already exists.`);
    const g = { id, title: str(a, "title") ?? die("group add needs --title.") };
    const groups = moveBefore([...data.groups, g], g, str(a, "before"));
    await saveData(raw, { ...data, groups }, vault.wraps);
    say(`Added group "${id}".`);
  } else if (sub === "remove") {
    allowOnly(a, []);
    if (!existing) die(`No group "${id}".`);
    const n = data.links.filter((l) => l.group === id).length;
    if (n > 0) die(`Group "${id}" still has ${n} link${n === 1 ? "" : "s"}. Move or remove them first.`);
    await saveData(raw, { ...data, groups: data.groups.filter((g) => g.id !== id) }, vault.wraps);
    say(`Removed group "${id}".`);
  } else if (sub === "rename") {
    allowOnly(a, ["title"]);
    if (!existing) die(`No group "${id}".`);
    const title = str(a, "title") ?? die("group rename needs --title.");
    await saveData(raw, { ...data, groups: data.groups.map((g) => (g.id === id ? { ...g, title } : g)) }, vault.wraps);
    say(`Renamed group "${id}" to "${title}".`);
  } else die("Usage: group add|remove|rename ID ...");
}

async function cmdExport(a: Args) {
  allowOnly(a, ["o"]);
  const { data } = await openVault();
  const json = JSON.stringify(data, null, 2) + "\n";
  const out = str(a, "o");
  if (out) {
    writeFileSync(out, json, { mode: 0o600 });
    warn(`Wrote the plain list to ${out}. It is not encrypted: delete it when done, and never commit it.`);
  } else process.stdout.write(json);
}

async function cmdApply(a: Args) {
  allowOnly(a, []);
  const file = a.pos[1] ?? die("apply needs a file.");
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    die(`${file} is not readable JSON.`);
  }
  if (json && typeof json === "object" && !("updated" in json)) (json as Record<string, unknown>).updated = today();
  let next: PrivateData;
  try {
    next = validateData(json);
  } catch (e) {
    return die(`${file}: ${(e as Error).message}`);
  }
  const { vault, raw } = await openVault();
  await saveData(raw, next, vault.wraps);
  say(`Applied ${file}: ${next.groups.length} groups, ${next.links.length} links.`);
}

async function cmdCheck(a: Args) {
  allowOnly(a, ["base"]);
  const base = baseOpt(a);
  const { data } = await openVault();
  let dead = 0;
  for (const l of data.links) {
    const url = fullUrl(l.url, base);
    let verdict: string;
    try {
      const r = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(20_000) });
      void r.body?.cancel();
      if (r.status === 401 || r.status === 403) verdict = `${r.status} needs sign-in`;
      // GitHub answers 404 for a private repo, so signed out we can't tell it from a deleted one.
      else if (r.status === 404 && new URL(url).hostname === "github.com") verdict = "404 private or gone";
      else if (r.status === 404 || r.status === 410 || r.status >= 500) {
        verdict = `${r.status} DEAD`;
        dead++;
      } else verdict = `${r.status} ok`;
    } catch {
      verdict = "network error DEAD";
      dead++;
    }
    say(`${verdict.padEnd(20)} ${l.id}  ${url}`);
  }
  say(dead ? `${dead} dead of ${data.links.length}.` : `All ${data.links.length} reachable.`);
  if (dead) process.exitCode = 1;
}

async function cmdPassphrase(a: Args) {
  allowOnly(a, ["remove"]);
  const { vault, raw } = await openVault();
  const others = vault.wraps.filter((w) => w.kind !== "passphrase");
  if (a.opts.has("remove")) {
    writeVault({ ...vault, wraps: others });
    say("Removed the passphrase. Only this Mac's key and enrolled devices open the vault now.");
    return;
  }
  const pass = await askNewPassphrase();
  const wrap = await wrapWithPassphrase(raw, pass);
  writeVault({ ...vault, wraps: [...others, wrap] });
  say("Set the passphrase. Commit src/Private/vault.json to ship it.");
}

async function cmdLogin(a: Args) {
  allowOnly(a, []);
  keychainAllowed();
  const vault = readVault();
  const wraps = vault.wraps.filter((w) => w.kind === "passphrase");
  if (wraps.length === 0) die("This vault has no passphrase, so login cannot work. Copy the key from the first Mac's Keychain instead.");
  const pass = await askHidden("Passphrase: ");
  for (const w of wraps) {
    try {
      const raw = await unwrapRawWithPassphrase(w, pass);
      if ((await keyIdOf(raw)) !== vault.keyId) continue;
      await openData(await importVaultKey(raw), vault.data);
      await keychainSet(raw);
      say(`Stored the vault key (keyId ${vault.keyId}) in this Mac's Keychain.`);
      return;
    } catch (e) {
      if (e instanceof CliError) throw e;
    }
  }
  die("That passphrase did not open the vault.");
}

async function cmdOpen(a: Args) {
  allowOnly(a, ["base"]);
  if (process.platform !== "darwin") die("open uses macOS `open`. Use qr instead.");
  const link = await deviceLink(a);
  const { code } = await run("open", [link]);
  if (code !== 0) die(`Could not open the browser (open exited ${code}).`);
  say("Opened the device link in the default browser.");
}

async function cmdQr(a: Args) {
  allowOnly(a, ["base"]);
  const link = await deviceLink(a);
  // @ts-ignore qrcode-terminal ships no types
  const qr = (await import("qrcode-terminal")).default as { generate: (t: string, o: { small: boolean }, cb: (s: string) => void) => void };
  // The QR code is the one place the key leaves this process, on purpose.
  await new Promise<void>((res) => qr.generate(link, { small: true }, (s) => {
    process.stdout.write(s + "\n");
    res();
  }));
  say("Whoever scans this code can open the private section. Clear the terminal when done.");
}

async function cmdRotate(a: Args) {
  allowOnly(a, ["drop-passphrase"]);
  keychainAllowed();
  const { vault, raw: oldRaw, data } = await openVault();
  const hadPass = vault.wraps.some((w) => w.kind === "passphrase");
  let wraps: VaultWrap[] = [];
  const newRaw = newRawKey();
  if (hadPass && !a.opts.has("drop-passphrase")) {
    const pass = await askHidden("Passphrase (the current one, to re-wrap the new key): ");
    let ok = false;
    for (const w of vault.wraps) {
      try {
        const r = await unwrapRawWithPassphrase(w, pass);
        if ((await keyIdOf(r)) === vault.keyId) ok = true;
      } catch {
        /* next */
      }
    }
    if (!ok) die("That is not the current passphrase. Nothing changed. (Use --drop-passphrase to rotate without one.)");
    wraps = [await wrapWithPassphrase(newRaw, pass)];
  }
  const next = await buildVault(newRaw, validateData({ ...data, updated: today() }), wraps);
  // Keep the old key one step back, then store the new one, then swap the file.
  await keychainSet(oldRaw, KC_PREVIOUS);
  await keychainSet(newRaw);
  writeVault(next);
  say(`Rotated: new keyId ${next.keyId}. The old key is kept in the Keychain as ${KC_SERVICE}/${KC_PREVIOUS}.`);
  say("Every phone and browser must be enrolled again (open / qr / passphrase). Commit and ship src/Private/vault.json.");
  if (!wraps.length) say("The vault has no passphrase now. Set one with `npm run private -- passphrase`.");
}

// ---- main -------------------------------------------------------------------

// `npm run private -- list | head` closes the pipe early; that is not an error.
process.stdout.on("error", (e: NodeJS.ErrnoException) => {
  if (e.code === "EPIPE") process.exit(0);
  throw e;
});

async function main() {
  const a = parseArgs(process.argv.slice(2));
  const cmd = a.pos[0];
  if (!cmd || a.opts.has("help") || a.opts.has("h") || cmd === "help") {
    say(HELP);
    return;
  }
  const table: Record<string, (a: Args) => Promise<void>> = {
    init: cmdInit,
    status: cmdStatus,
    list: cmdList,
    add: cmdAdd,
    set: cmdSet,
    remove: cmdRemove,
    group: cmdGroup,
    export: cmdExport,
    apply: cmdApply,
    check: cmdCheck,
    passphrase: cmdPassphrase,
    login: cmdLogin,
    open: cmdOpen,
    qr: cmdQr,
    rotate: cmdRotate,
  };
  const fn = table[cmd] ?? die(`Unknown command "${cmd}". See --help.`);
  await fn(a);
}

main().catch((e: unknown) => {
  // Our own messages are written to be safe; anything else is reduced to its first line and scrubbed.
  const msg = e instanceof Error ? e.message.split("\n")[0] : "Something went wrong.";
  warn(`Error: ${msg}`);
  process.exitCode = 1;
});

// Clean up a stray temp file if a write was interrupted.
process.on("exit", () => {
  const tmp = `${VAULT_PATH}.tmp-${process.pid}`;
  if (existsSync(tmp)) unlinkSync(tmp);
});
