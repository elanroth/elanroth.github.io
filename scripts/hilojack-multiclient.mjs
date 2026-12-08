#!/usr/bin/env node
// Multi-client end-to-end test for online Hi-Lo-Jack.
//
// Opens several independent browser contexts (separate localStorage = separate
// players, like separate devices), sends them all to the lobby (a lobby of its
// own, ?hjlobby=e2e-…, never the one real people use), takes seats, fills the
// rest with bots, and plays real hands by clicking the UI. Along the way it checks that every client converges on the
// same state, that each client only renders its own hand, that only the
// player whose turn it is gets enabled controls, and (with chaos on) that a
// refreshed client rejoins its seat, that a departed player's seat is covered
// by a bot (with driver hand-off when the departed player was the driver),
// that the player gets the seat back when they return, and that "New game"
// moves every client to one fresh table with the seats kept.
//
// Needs the dev stack running:   npm run hilojack:dev
// Then:                          npm run hilojack:e2e -- [options]
//   --url URL        app origin (default http://localhost:5173)
//   --humans N       human clients, 2–4 (default 4; the rest are bots)
//   --hands N        hands to complete (default 1)
//   --no-chaos       skip the refresh / leave / return checks
//   --headed         show the browsers
//   --keep           keep the test tables in the database afterwards (default: delete them)
// Uses the system Google Chrome via playwright-core (no browser download).

import { chromium } from "playwright-core";

const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : d;
};
const flag = (n) => args.includes(n);
const URL_BASE = opt("--url", "http://localhost:5173").replace(/\/$/, "");
const HUMANS = Math.max(2, Math.min(4, Number(opt("--humans", 4))));
const HANDS = Math.max(1, Number(opt("--hands", 1)));
const CHAOS = !flag("--no-chaos");
const HEADED = flag("--headed");
const KEEP = flag("--keep");
const SEATS = ["N", "E", "S", "W"];
const NAMES = ["Ann", "Ben", "Cat", "Dov"];
const t0 = Date.now();
const elapsed = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
const say = (...m) => console.log(`[${elapsed()}]`, ...m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const problems = [];
const fail = (msg) => {
  problems.push(msg);
  say("PROBLEM:", msg);
};

async function reachable() {
  try {
    const r = await fetch(URL_BASE);
    return r.ok;
  } catch {
    return false;
  }
}

if (!(await reachable())) {
  console.error(`App not reachable at ${URL_BASE}. Start it first:  npm run hilojack:dev`);
  process.exit(2);
}

let browser;
try {
  browser = await chromium.launch({ channel: "chrome", headless: !HEADED });
} catch {
  browser = await chromium.launch({ headless: !HEADED });
}

// ---- clients ----
const clients = [];
async function openClient(i, url) {
  const c = clients[i] ?? {};
  if (!c.context) {
    // Client 3 is phone-sized to exercise the compact layout.
    const phone = i === 3;
    c.context = await browser.newContext(
      phone
        ? { viewport: { width: 390, height: 664 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }
        : { viewport: { width: 1180, height: 820 } },
    );
    c.name = NAMES[i];
    c.seat = SEATS[i];
    c.phone = phone;
    c.errors = [];
  }
  c.page = await c.context.newPage();
  c.page.on("pageerror", (e) => c.errors.push(String(e)));
  c.page.on("console", (m) => {
    if (m.type() === "error" && !/favicon|fonts\.g/.test(m.text())) c.errors.push(m.text());
  });
  await c.page.goto(url);
  clients[i] = c;
  return c;
}

async function snap(c) {
  return c.page.evaluate(() => {
    const o = window.__hljOnline;
    if (!o) return null;
    const s = o.state;
    return {
      seat: o.localSeat,
      version: o.version,
      conn: o.conn,
      isDriver: o.isDriver,
      phase: s.phase,
      handsPlayed: s.handsPlayed,
      score: s.score,
      players: s.players,
      myHand: o.localSeat ? s.hands[o.localSeat] : [],
      json: JSON.stringify(s),
    };
  });
}

function turnOf(phase) {
  if (phase.kind === "bidding") return phase.turn;
  if (phase.kind === "playing") {
    const t = phase.trick;
    if (t.cards.length === 4) return null;
    if (t.cards.length === 0) return t.leader;
    const cw = { N: "E", E: "S", S: "W", W: "N" };
    return cw[t.cards[t.cards.length - 1].seat];
  }
  return null;
}

// ---- smoke: the start screen offers both ways in, and single player renders ----
{
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 } });
  const pg = await ctx.newPage();
  const errs = [];
  pg.on("pageerror", (e) => errs.push(String(e)));
  await pg.goto(`${URL_BASE}/?tab=hilojack&full=1`);
  const solo = await pg.getByTestId("hlj-menu-solo").isVisible({ timeout: 10000 }).catch(() => false);
  const lobby = await pg.getByTestId("hlj-menu-lobby").isVisible().catch(() => false);
  if (!solo || !lobby) fail(`start screen: single player visible=${solo}, lobby visible=${lobby}`);
  else say("start screen shows Single player and Lobby");
  await pg.getByTestId("hlj-menu-solo").click();
  await pg.waitForURL(/solo=1/, { timeout: 10000 }).catch(() => {});
  // The table (not the start screen, which has a Settings button too) is up once cards are dealt.
  const ok = await pg.locator("[data-testid^='hlj-card-']").first().waitFor({ state: "visible", timeout: 10000 }).then(() => true).catch(() => false);
  await sleep(1500);
  const cards = await pg.locator("[data-testid^='hlj-card-']").count();
  if (!ok || !/solo=1/.test(pg.url()) || errs.length) fail(`single player: table visible=${ok}, url ${pg.url()}, cards ${cards}, errors: ${errs.slice(0, 2).join(" | ")}`);
  else say("single player renders cleanly");
  // The back arrow (top-left) returns to the main page.
  await pg.getByTestId("hlj-exit").click().catch(() => {});
  const back = await pg.getByTestId("hlj-menu-solo").waitFor({ state: "visible", timeout: 10000 }).then(() => true).catch(() => false);
  if (!back) fail(`single player: the back arrow did not return to the main page (url ${pg.url()})`);
  else say("back arrow returns to the main page");
  await ctx.close();
}

// ---- lobby ----
// Every client opens the same address; there is no code to pass around.
const LOBBY = `e2e-${Date.now().toString(36)}`;
const lobbyUrl = `${URL_BASE}/?tab=hilojack&full=1&lobby=1&hjlobby=${LOBBY}`;
const inviteUrl = lobbyUrl;
const roomOf = (c) => c.page.evaluate(() => window.__hljOnline?.room ?? null);
const host = await openClient(0, lobbyUrl);
await host.page.getByTestId("hlj-nick").fill(host.name, { timeout: 15000 });
const room = await roomOf(host);
say(`lobby ${LOBBY}: ${host.name} arrived first, table ${room}`);
const rooms = new Set([room]);

await host.page.getByTestId("hlj-take-N").click();
for (let i = 1; i < HUMANS; i++) {
  const c = await openClient(i, lobbyUrl);
  await c.page.getByTestId("hlj-nick").fill(c.name, { timeout: 15000 });
  const r = await roomOf(c);
  if (r !== room) fail(`${c.name} landed at table ${r}, not ${room}: the lobby must have one table`);
  await c.page.getByTestId(`hlj-take-${c.seat}`).click();
}
{
  const here = (await host.page.getByTestId("hlj-here").textContent().catch(() => "")) ?? "";
  if (!here.startsWith(`${HUMANS} `)) fail(`lobby shows "${here.trim()}", expected ${HUMANS} here`);
}
if (HUMANS < 4) await host.page.getByTestId("hlj-fill-bots").click();
await host.page.getByTestId("hlj-start").click({ timeout: 15000 });
say(`${HUMANS} humans seated (${clients.map((c) => `${c.name}@${c.seat}${c.phone ? "/phone" : ""}`).join(", ")}), ${4 - HUMANS} bot(s); first hand dealt`);

// ---- play ----
const live = () => clients.filter((c) => c.page && !c.page.isClosed());
let actionsClicked = 0;
let clickFallbacks = 0;
let lastProgress = Date.now();
let lastVersion = -1;
let chaosStage = CHAOS ? 0 : 99;
let reloadDone = false;
let departed = null;
let departedAt = 0;
let checks = { privacy: 0, controls: 0, converged: 0 };
const deadline = Date.now() + 9 * 60_000;

async function clickCard(c, cardId) {
  const loc = c.page.getByTestId(`hlj-card-${cardId}`);
  try {
    await loc.click({ position: { x: 12, y: 30 }, timeout: 1500 });
  } catch {
    clickFallbacks++;
    await loc.locator(":scope > *").first().dispatchEvent("click");
  }
}

// Reads the rendered state and the DOM in one step, so the check never
// compares a fresh state against a DOM that hasn't re-rendered yet.
async function checkPrivacyAndControls(c) {
  const r = await c.page.evaluate(() => {
    const o = window.__hljOnline;
    const s = o?.renderedState;
    if (!s || !o.localSeat) return null;
    const cw = { N: "E", E: "S", S: "W", W: "N" };
    const p = s.phase;
    let turn = null;
    if (p.kind === "bidding") turn = p.turn;
    if (p.kind === "playing" && p.trick.cards.length < 4)
      turn = p.trick.cards.length === 0 ? p.trick.leader : cw[p.trick.cards[p.trick.cards.length - 1].seat];
    return {
      seat: o.localSeat,
      phase: p.kind,
      turn,
      hand: s.hands[o.localSeat].map((k) => `${k.rank}${k.suit}`).sort(),
      shown: [...document.querySelectorAll("[data-testid^='hlj-card-']")].map((e) => e.getAttribute("data-testid").slice(9)).sort(),
      playable: document.querySelectorAll("[data-playable='1']").length,
      bidsEnabled: [...document.querySelectorAll("[data-testid^='hlj-bid-']")].filter((e) => !e.disabled).length,
    };
  });
  if (!r) return;
  // Only my own cards are rendered face-up, and exactly my hand.
  if (JSON.stringify(r.shown) !== JSON.stringify(r.hand)) fail(`${c.name}: rendered cards ${r.shown} != own hand ${r.hand}`);
  checks.privacy++;
  // Controls: bid buttons / playable cards only for the seat whose turn it is.
  if (r.phase === "playing") {
    if (r.turn !== r.seat && r.playable > 0) fail(`${c.name}: ${r.playable} playable cards on ${r.turn}'s turn`);
    if (r.turn === r.seat && r.playable === 0 && r.hand.length) fail(`${c.name}: no playable card on own turn`);
  }
  if (r.phase === "bidding" && r.turn !== r.seat && r.bidsEnabled > 0) fail(`${c.name}: ${r.bidsEnabled} bid buttons enabled on ${r.turn}'s turn`);
  checks.controls++;
}

while (Date.now() < deadline) {
  const snaps = [];
  for (const c of live()) {
    try {
      snaps.push([c, await snap(c)]);
    } catch {
      /* page navigating */
    }
  }
  const ready = snaps.filter(([, s]) => s && s.seat);
  if (!ready.length) {
    await sleep(300);
    continue;
  }
  const maxV = Math.max(...ready.map(([, s]) => s.version));
  if (maxV !== lastVersion) {
    lastVersion = maxV;
    lastProgress = Date.now();
  }
  const ref = ready.find(([, s]) => s.version === maxV)[1];

  // Convergence: whenever all live clients are at the same version, states must be identical.
  const versions = new Set(ready.map(([, s]) => s.version));
  if (versions.size === 1 && ready.length > 1) {
    const jsons = new Set(ready.map(([, s]) => s.json));
    if (jsons.size > 1) fail(`clients at v${maxV} disagree on the state`);
    checks.converged++;
  }

  if (ref.phase.kind === "gameOver" || ref.handsPlayed >= HANDS) break;

  // Chaos, during hand 1 once trick play has started.
  if (CHAOS && ref.phase.kind === "playing" && ref.handsPlayed === 0) {
    if (chaosStage === 0 && HUMANS < 3) {
      // The refresh check uses the third client; with two humans go straight
      // to the leave / cover / return checks instead of stalling at stage 0.
      say("chaos: refresh check skipped (needs 3+ humans)");
      chaosStage = 1;
    }
    if (chaosStage === 0 && !reloadDone && HUMANS >= 3) {
      const c = clients[2];
      say(`chaos: ${c.name} refreshes the page`);
      await c.page.reload();
      await c.page.waitForFunction(() => window.__hljOnline?.localSeat, null, { timeout: 15000 }).catch(() => {});
      const s = await snap(c);
      if (s?.seat !== c.seat) fail(`${c.name} came back from refresh at seat ${s?.seat}, expected ${c.seat}`);
      else say(`chaos: ${c.name} is back at ${s.seat} after refresh (v${s.version})`);
      reloadDone = true;
      chaosStage = 1;
      continue;
    }
    if (chaosStage === 1) {
      // The host (seat N, and the bot/table driver) closes the tab.
      departed = clients[0];
      say(`chaos: ${departed.name} (host, driver) closes the tab; another client should take over driving, and a bot should cover ${departed.seat} on its turn`);
      await departed.page.close();
      departedAt = Date.now();
      chaosStage = 2;
      continue;
    }
    if (chaosStage === 2) {
      const covered = ref.players[departed.seat]?.uid?.startsWith("bot-");
      const someoneDrives = ready.some(([, s]) => s.isDriver);
      if (covered && !departed.coveredAt) {
        departed.coveredAt = Date.now();
        departed.handBefore = JSON.parse(ref.json).hands[departed.seat].length;
        say(`chaos: ${departed.seat} is now played by "${ref.players[departed.seat].nickname}" after ${((departed.coveredAt - departedAt) / 1000).toFixed(0)}s; driver present: ${someoneDrives}`);
      }
      if (covered && departed.coveredAt) {
        const nowCards = JSON.parse(ref.json).hands[departed.seat].length;
        if (nowCards < departed.handBefore || Date.now() - departed.coveredAt > 15000) {
          if (nowCards < departed.handBefore) say(`chaos: the stand-in bot played a card for ${departed.seat}`);
          else fail(`stand-in bot did not move for ${departed.seat} within 15s`);
          chaosStage = 3;
        }
      }
    }
    if (chaosStage === 3) {
      say(`chaos: ${departed.name} reopens the room in the same browser`);
      await openClient(0, inviteUrl);
      const ok = await departed.page
        .waitForFunction((seat) => window.__hljOnline?.localSeat === seat, departed.seat, { timeout: 20000 })
        .then(() => true)
        .catch(() => false);
      if (!ok) fail(`${departed.name} did not get seat ${departed.seat} back`);
      else say(`chaos: ${departed.name} took seat ${departed.seat} back from the bot`);
      chaosStage = 4;
      continue;
    }
  }

  // Each client: verify, and act if it's their move.
  for (const [c, s] of ready) {
    if (s.version !== maxV) continue; // let it catch up first
    await checkPrivacyAndControls(c);
    const turn = turnOf(s.phase);
    if (turn === s.seat) {
      if (s.phase.kind === "bidding") {
        const buttons = await c.page.$$("[data-testid^='hlj-bid-']:not([disabled])");
        const ids = await Promise.all(buttons.map((b) => b.getAttribute("data-testid")));
        const pass = ids.indexOf("hlj-bid-pass");
        const numeric = ids.map((id, i) => [id, i]).filter(([id]) => id !== "hlj-bid-pass");
        const pick = pass >= 0 && Math.random() < 0.55 ? pass : numeric.length ? numeric[0][1] : pass;
        await buttons[pick].click();
        actionsClicked++;
      } else if (s.phase.kind === "playing") {
        const playable = await c.page.$$eval("[data-playable='1']", (els) => els.map((e) => e.getAttribute("data-testid").slice(9)));
        if (playable.length) {
          await clickCard(c, playable[Math.floor(Math.random() * playable.length)]);
          actionsClicked++;
        }
      }
    }
  }

  // End of hand: someone presses "Next hand" on the reveal.
  if (ref.phase.kind === "scoring") {
    const c = ready[Math.floor(Math.random() * ready.length)][0];
    const btn = c.page.getByTestId("hlj-reveal-next");
    if (await btn.isVisible().catch(() => false)) {
      say(`hand ${ref.handsPlayed + 1} done; ${c.name} presses Next hand`);
      await btn.click().catch(() => {});
    }
  }

  if (Date.now() - lastProgress > 60_000) {
    fail(`no progress for 60s at v${maxV} (phase ${ref.phase.kind}, turn ${turnOf(ref.phase)})`);
    break;
  }
  await sleep(250);
}

// ---- wrap up ----
await sleep(2500);
const finals = [];
for (const c of live()) finals.push([c, await snap(c)]);
const hashes = new Set(finals.map(([, s]) => s?.json));
const vset = new Set(finals.map(([, s]) => s?.version));
if (hashes.size > 1) fail(`final states differ across clients (versions ${[...vset]})`);
const f = finals[0][1];
say(`final: v${f.version}, hands played ${f.handsPlayed}, phase ${f.phase.kind}, score NS ${f.score.NS} / EW ${f.score.EW}`);
say(`clicked ${actionsClicked} bids/cards through the UI (${clickFallbacks} card clicks needed the dispatchEvent fallback)`);
say(`checks: ${checks.privacy} privacy, ${checks.controls} turn-control, ${checks.converged} convergence`);
for (const c of clients) if (c.errors?.length) fail(`${c.name} page errors: ${c.errors.slice(0, 3).join(" | ")}`);
if (f.handsPlayed < HANDS && f.phase.kind !== "gameOver") fail(`only ${f.handsPlayed}/${HANDS} hands completed`);
if (CHAOS && chaosStage < 4) fail(`chaos sequence stopped at stage ${chaosStage} (hand ended first?)`);

// ---- new game: one press moves the whole lobby to a fresh table ----
{
  const before = f;
  const problemsBefore = problems.length;
  const c = finals.find(([cl]) => !cl.phone)?.[0] ?? finals[0][0];
  say(`${c.name} presses New game`);
  c.page.once("dialog", (d) => d.accept());
  await c.page.getByTestId("hlj-online-panel").getByRole("button", { name: "New game" }).click();
  const dl = Date.now() + 20000;
  let after = [];
  while (Date.now() < dl) {
    after = [];
    for (const [cl] of finals) after.push([cl, await roomOf(cl), await snap(cl)]);
    const moved = after.every(([, r, s]) => r && r !== room && s?.phase.kind === "lobby" && s.seat);
    if (moved && new Set(after.map(([, , s]) => s.json)).size === 1) break;
    await sleep(300);
  }
  const newRooms = new Set(after.map(([, r]) => r));
  for (const r of newRooms) if (r) rooms.add(r);
  if (newRooms.size !== 1 || newRooms.has(room)) fail(`after New game the clients are at tables ${[...newRooms]} (old table ${room})`);
  for (const [cl, , s] of after) {
    if (s?.phase.kind !== "lobby") fail(`${cl.name}: new table is in phase ${s?.phase.kind}, expected lobby`);
    if (s?.seat !== cl.seat) fail(`${cl.name}: seat ${s?.seat} at the new table, expected ${cl.seat}`);
  }
  const s0 = after[0]?.[2];
  if (s0) {
    const bots = SEATS.filter((x) => before.players[x]?.uid?.startsWith("bot-") && !/ \(bot\)$/.test(before.players[x].nickname));
    for (const x of bots) if (!s0.players[x]?.uid?.startsWith("bot-")) fail(`bot seat ${x} was not carried to the new table`);
    if (s0.score.NS !== 0 || s0.score.EW !== 0 || s0.handsPlayed !== 0) fail("new table did not start from zero");
    if (problems.length === problemsBefore) say(`all ${after.length} clients moved to table ${[...newRooms][0]}, seats kept, score 0–0`);
    // and it is playable: deal the first hand of the new game
    await c.page.getByTestId("hlj-start").click({ timeout: 15000 }).catch(() => fail("could not deal at the new table"));
    const dealt = await c.page.waitForFunction(() => window.__hljOnline?.state.phase.kind === "bidding", null, { timeout: 10000 }).then(() => true).catch(() => false);
    if (!dealt) fail("the new table did not reach bidding after Deal");
    else say("first hand of the new game dealt");
  }
}

// Make sure every client has uploaded its debug log, then check the server copy.
for (const [c] of finals) await c.page.evaluate(() => window.__hljOnline?.flushLog?.()).catch(() => {});
await sleep(1500);
say(`table log: node scripts/hilojack-log.mjs ${room}${KEEP ? "" : "  (tables deleted after this run; use --keep to inspect)"}`);
const { execFileSync } = await import("node:child_process");
try {
  const out = execFileSync(process.execPath, ["scripts/hilojack-log.mjs", room], { encoding: "utf8" });
  const tailLines = out.trim().split("\n").slice(-2);
  say(`server log check: ${tailLines.join(" · ")}`);
  if (/DIVERGENCE/.test(out)) fail("server-side log shows state divergence");
} catch (e) {
  fail(`could not pull the room log: ${e.message}`);
}
if (!KEEP) {
  for (const r of rooms) {
    try {
      execFileSync(process.execPath, ["scripts/hilojack-log.mjs", r, "--delete", "--lobby", LOBBY], { encoding: "utf8" });
    } catch {
      /* ignore */
    }
  }
}

await browser.close();
if (problems.length) {
  console.log(`\nFAILED (${problems.length}):\n - ${problems.join("\n - ")}`);
  process.exit(1);
}
console.log(`\nPASSED in ${elapsed()}`);
