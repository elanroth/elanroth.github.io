#!/usr/bin/env node
// Pull a Hi-Lo-Jack room's debug log (every client's, merged by time) from
// the Realtime Database, e.g. to see what happened on someone's phone.
//
//   node scripts/hilojack-log.mjs lobby --prod         # the table the lobby is at right now
//   node scripts/hilojack-log.mjs ROOM                 # local emulator (npm run hilojack:dev)
//   node scripts/hilojack-log.mjs ROOM --prod          # the live database (URL from .env.local / env)
//   node scripts/hilojack-log.mjs ROOM --db https://<name>.firebaseio.com
//   options: --json (raw), --client <id> (one client only), --tail N (last N lines),
//            --actions (also print the shared action log), --delete (remove the room; asks no questions,
//            use for test rooms only), --lobby NAME (which lobby "lobby" means, default main;
//            with --delete, also removes that lobby's pointer)
//
// Reads /hilojack/ROOM/logs/{client}/{info,e/*}. Each line:
//   time  client(nick@seat)  v<state version>  KIND  message  {data}
// and at the end a divergence check: for every state version that several
// clients applied, do their state hashes agree?

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
let room = args.find((a, i) => !a.startsWith("--") && !["--db", "--client", "--tail", "--lobby"].includes(args[i - 1]));
if (!room) {
  console.error("usage: node scripts/hilojack-log.mjs ROOM [--prod | --db URL] [--json] [--client ID] [--tail N] [--actions]");
  process.exit(2);
}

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
  if (!dbUrlEnv) {
    console.error("No database URL: set HILOJACK_DB_URL or pass --db https://<name>.firebaseio.com");
    process.exit(2);
  }
  base = dbUrlEnv;
} else {
  const host = env.VITE_FB_EMULATOR_HOST || env.VITE_FIREBASE_EMULATOR_HOST || "127.0.0.1";
  const port = env.VITE_FB_EMULATOR_PORT || env.VITE_FIREBASE_EMULATOR_PORT || "9000";
  base = `http://${host}:${port}`;
  // The emulator keys data by namespace = the first label of the app's databaseURL.
  let ns = "";
  try {
    ns = new URL(dbUrlEnv).hostname.split(".")[0];
  } catch {
    /* fall through */
  }
  if (!ns) {
    try {
      const rc = JSON.parse(fs.readFileSync(path.join(root, ".firebaserc"), "utf8"));
      ns = `${rc.projects.default}-default-rtdb`;
    } catch {
      ns = "demo-bananagrams-default-rtdb";
    }
  }
  query = `?ns=${encodeURIComponent(ns)}`;
}

async function getJson(p) {
  const url = `${base}/${p}.json${query}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  return res.json();
}

// There are no room codes in the app any more: "lobby" means whichever table
// the lobby points at now.
const lobbyName = (opt("--lobby") ?? "main").toLowerCase().replace(/[^a-z0-9-]/g, "") || "main";
if (room === "lobby") {
  const ptr = await getJson(`hilojackMeta/_lobby/${lobbyName}`).catch(() => null);
  if (!ptr?.gameId) {
    console.error(`Lobby "${lobbyName}" has no table yet at ${base}.`);
    process.exit(1);
  }
  room = ptr.gameId;
  console.error(`lobby "${lobbyName}" is at table ${room} (since ${new Date(ptr.since).toLocaleString()})`);
}

if (flag("--delete")) {
  const url = `${base}/hilojack/${room}.json${query}`;
  const res = await fetch(url, { method: "DELETE" });
  const res2 = await fetch(`${base}/hilojackMeta/${room}.json${query}`, { method: "DELETE" });
  console.log(`deleted room ${room}: ${res.status} / meta ${res2.status}`);
  if (opt("--lobby") && lobbyName !== "main") {
    const res3 = await fetch(`${base}/hilojackMeta/_lobby/${lobbyName}.json${query}`, { method: "DELETE" });
    console.log(`deleted lobby pointer ${lobbyName}: ${res3.status}`);
  }
  process.exit(0);
}

const logs = (await getJson(`hilojack/${room}/logs`)) ?? {};
const meta = await getJson(`hilojack/${room}/meta`).catch(() => null);
if (!meta && !Object.keys(logs).length) {
  console.error(`No room ${room} at ${base} (or it has no logs yet).`);
  process.exit(1);
}

const rows = [];
const clients = {};
for (const [client, node] of Object.entries(logs)) {
  if (opt("--client") && client !== opt("--client")) continue;
  const info = node.info ?? {};
  clients[client] = info;
  for (const e of Object.values(node.e ?? {})) rows.push({ client, nick: info.nickname ?? "?", ...e });
}
rows.sort((a, b) => a.ts - b.ts || a.client.localeCompare(b.client) || a.n - b.n);

if (flag("--json")) {
  console.log(JSON.stringify({ room, meta, clients, entries: rows }, null, 2));
  process.exit(0);
}

const pad = (n, w = 2) => String(n).padStart(w, "0");
const clock = (ts) => {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
};

console.log(`room ${room} · ${base}${meta ? ` · seed ${meta.randomSeed} · target ${meta.targetScore} · host ${meta.hostUid}` : ""}`);
for (const [client, info] of Object.entries(clients)) {
  console.log(`  client ${client}: ${info.nickname ?? "?"} uid=${info.uid ?? "?"} ${info.viewport ?? ""} ${(info.ua ?? "").slice(0, 90)}`);
}
console.log("");
const tail = Number(opt("--tail") || 0);
for (const r of tail ? rows.slice(-tail) : rows) {
  const data = r.data === undefined ? "" : ` ${JSON.stringify(r.data)}`;
  console.log(`${clock(r.ts)} ${r.client}(${r.nick}@${r.seat ?? "-"}) v${r.v} ${String(r.kind).toUpperCase()} ${r.msg}${data}`);
}

// Divergence check.
const byVersion = new Map();
for (const r of rows) {
  if (r.kind !== "apply" || !r.data?.h) continue;
  const m = byVersion.get(r.v) ?? new Map();
  m.set(r.client, r.data.h);
  byVersion.set(r.v, m);
}
let compared = 0;
const diverged = [];
for (const [v, m] of byVersion) {
  if (m.size < 2) continue;
  compared++;
  if (new Set(m.values()).size > 1) diverged.push([v, Object.fromEntries(m)]);
}
console.log("");
console.log(
  diverged.length
    ? `DIVERGENCE at ${diverged.length} version(s): ${diverged.slice(0, 5).map(([v, m]) => `v${v} ${JSON.stringify(m)}`).join("; ")}`
    : `state hashes agree across clients at all ${compared} versions seen by 2+ clients`,
);
const errors = rows.filter((r) => r.kind === "error").length;
const rejects = rows.filter((r) => r.kind === "reject").length;
console.log(`${rows.length} entries from ${Object.keys(clients).length} client(s); ${errors} error(s), ${rejects} rejection(s)`);

if (flag("--actions")) {
  const actions = (await getJson(`hilojack/${room}/actions`)) ?? {};
  console.log(`\nshared action log (${Object.keys(actions).length}):`);
  Object.keys(actions)
    .sort()
    .forEach((k, i) => console.log(`  v${i + 1} ${k} ${JSON.stringify(actions[k].action)}`));
}
