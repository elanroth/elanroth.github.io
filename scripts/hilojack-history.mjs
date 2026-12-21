#!/usr/bin/env node
// Saved Hi-Lo-Jack games, read from the Realtime Database (read-only: this
// script never writes or deletes anything).
//
//   npm run hilojack:history -- --prod                 # every device's games, newest first
//   npm run hilojack:history -- --prod --uid g-…       # one device's games
//   npm run hilojack:history -- --prod solo-…          # one game: its full log
//   npm run hilojack:history -- --prod solo-… --json   # one game as JSON (head, events, log)
//   npm run hilojack:history -- --prod --out games/    # download games as JSON files
//                                                      #  (all listed, or the one named)
//   options: --limit N (list), --hand N (log of one hand), --db URL, --ns NAME (emulator namespace)
//
// Choosing the database is the same as scripts/hilojack-log.mjs: the local
// emulator by default (npm run hilojack:dev); --prod for the live database
// (URL from HILOJACK_DB_URL / VITE_FIREBASE_DATABASE_URL in the environment or
// .env.local, else the public production URL); --db URL for any other.
//
// Layout (written by src/HiLoJack/history/):
//   /hilojackMeta/_history/<uid>/<game id>   one line per game: date, score, hands, levels, result
//   /hilojack/<solo id>/info                 head: uid, nickname, seed, times, build, summary
//   /hilojack/<solo id>/events/<n>           the journal: reducer actions, {reseed}, {cut} (Redeal / Replay hand)
//   /hilojack/<solo id>/log/<id>             the game log, bots' reasons included
// Lobby games are listed by their table id; their moves are under /hilojack/<table>/actions.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PROD_URL = "https://banagrams-66c81-default-rtdb.firebaseio.com";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const VALUE_OPTS = ["--db", "--uid", "--out", "--limit", "--hand", "--ns"];
const gameId = args.find((a, i) => !a.startsWith("--") && !VALUE_OPTS.includes(args[i - 1]));

function readEnvFile() {
  const out = {};
  for (const f of [".env.local", ".env"]) {
    const p = path.join(root, f);
    if (!fs.existsSync(p)) continue;
    for (const line of fs.readFileSync(p, "utf8").split("\n")) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && !(m[1] in out)) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
  return out;
}

const env = { ...readEnvFile(), ...process.env };
const dbUrlEnv = (env.HILOJACK_DB_URL || env.VITE_FIREBASE_DATABASE_URL || env.VITE_FB_DATABASE_URL || "").replace(/\/$/, "");
let base;
let query = "";
if (opt("--db")) {
  base = opt("--db").replace(/\/$/, "");
} else if (flag("--prod")) {
  base = dbUrlEnv || PROD_URL;
} else {
  const host = env.VITE_FB_EMULATOR_HOST || env.VITE_FIREBASE_EMULATOR_HOST || "127.0.0.1";
  const port = env.VITE_FB_EMULATOR_PORT || env.VITE_FIREBASE_EMULATOR_PORT || "9000";
  base = `http://${host}:${port}`;
  // The emulator keys data by namespace = the first label of the app's
  // databaseURL. Without one the dev app (src/Banagrams/engine/firebase) uses
  // <project id>-default-rtdb, project id "demo-bananagrams" unless set.
  let ns = opt("--ns") ?? "";
  if (!ns) {
    try {
      ns = new URL(dbUrlEnv).hostname.split(".")[0];
    } catch {
      /* fall through */
    }
  }
  if (!ns) ns = `${env.VITE_FIREBASE_PROJECT_ID || env.VITE_FB_PROJECT_ID || "demo-bananagrams"}-default-rtdb`;
  query = `?ns=${encodeURIComponent(ns)}`;
}

// GET only.
async function getJson(p) {
  const url = `${base}/${p}.json${query}`;
  let res;
  try {
    res = await fetch(url);
  } catch (e) {
    throw new Error(`cannot reach ${base} (${e.cause?.code ?? e.message})${query ? " — is the emulator running? npm run hilojack:dev" : ""}`);
  }
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  return res.json();
}

// Keyed children (an object, or an array when the keys are dense integers) in key order.
function ordered(node) {
  if (!node) return [];
  return Object.entries(node)
    .filter(([, v]) => v !== null && v !== undefined)
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .map(([, v]) => v);
}

const pad = (n) => String(n).padStart(2, "0");
const when = (ts) => {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const result = (s) => (s.finished ? (s.winner === "us" ? "won" : "lost") : "unfinished");
const levels = (s) => (s.botLevels?.length ? `L${s.botLevels.join(",")}` : "no bots");

async function listLines() {
  const uid = opt("--uid");
  const all = uid ? { [uid]: (await getJson(`hilojackMeta/_history/${uid}`)) ?? {} } : (await getJson("hilojackMeta/_history")) ?? {};
  const lines = [];
  for (const [u, games] of Object.entries(all)) {
    for (const [id, s] of Object.entries(games ?? {})) lines.push({ uid: u, ...s, id });
  }
  lines.sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0));
  return lines;
}

async function readGame(id) {
  const node = await getJson(`hilojack/${id}`);
  if (!node) return null;
  if (node.info?.kind === "solo") {
    // The database does not store nulls: put back the log's `seat: null`.
    return { id, info: node.info, events: ordered(node.events), log: ordered(node.log).map((e) => ({ seat: null, ...e })) };
  }
  // A lobby table: its head and shared action log.
  return { id, kind: "online", meta: node.meta ?? null, actions: ordered(node.actions) };
}

const outDir = opt("--out");

if (gameId && !outDir) {
  const g = await readGame(gameId);
  if (!g) {
    console.error(`No game ${gameId} at ${base}.`);
    process.exit(1);
  }
  if (flag("--json")) {
    console.log(JSON.stringify(g, null, 2));
    process.exit(0);
  }
  if (g.kind === "online") {
    console.log(`lobby table ${gameId} · ${g.actions.length} actions · for its debug log: npm run hilojack:log -- ${gameId}${flag("--prod") ? " --prod" : ""} --actions`);
    process.exit(0);
  }
  const i = g.info;
  const s = i.summary ?? {};
  console.log(`${gameId} · ${base}`);
  console.log(`  ${i.nickname || "?"} (uid ${i.uid}) · started ${when(i.startedAt)} · last ${when(i.updatedAt)} · build ${i.build}`);
  console.log(`  seed ${i.seed} · ${result(s)} · us ${s.us} them ${s.them} to ${s.target} · ${s.hands} hands · ${levels(s)} · your moves ${s.moves}`);
  const cuts = g.events.filter((e) => e && "cut" in e).length;
  console.log(`  ${g.events.length}/${i.nEvents} events uploaded (${cuts} redeal/replay), ${g.log.length} log lines (last #${i.lastLogId})`);
  console.log("");
  const hand = opt("--hand");
  for (const e of g.log) {
    if (hand !== undefined && String(e.hand) !== hand) continue;
    console.log(e.line);
  }
  process.exit(0);
}

let lines = await listLines();
if (gameId) lines = lines.filter((l) => l.id === gameId);
if (!lines.length && !gameId) {
  console.error(`No saved games at ${base}${opt("--uid") ? ` for ${opt("--uid")}` : ""}.`);
  process.exit(1);
}

if (outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const ids = gameId ? [gameId] : lines.map((l) => l.id);
  for (const id of ids) {
    const g = await readGame(id);
    if (!g) {
      console.error(`  ${id}: not in the database`);
      continue;
    }
    const line = lines.find((l) => l.id === id) ?? null;
    const file = path.join(outDir, `hilojack-${id}.json`);
    fs.writeFileSync(file, JSON.stringify({ source: base, line, ...g }, null, 2));
    console.log(`  ${file}`);
  }
  process.exit(0);
}

const limit = Number(opt("--limit") || 0);
console.log(`${lines.length} saved game(s) · ${base}`);
for (const l of limit ? lines.slice(0, limit) : lines) {
  const kind = l.kind === "online" ? `lobby@${l.seat ?? "?"}` : "solo";
  console.log(
    `${when(l.startedAt)}  ${String(result(l)).padEnd(10)} us ${String(l.us).padStart(3)} them ${String(l.them).padStart(3)} to ${l.target}  ` +
      `${String(l.hands).padStart(2)} hands  ${levels(l).padEnd(8)} ${kind.padEnd(8)} ${l.id}  ${l.nickname || "?"} ${l.uid}`,
  );
}
