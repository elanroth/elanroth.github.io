// A saved game: everything needed to replay a single-player game exactly and
// to read what happened in it. Pure data + pure helpers; no I/O.
//
// The journal is append-only. It holds the same events the game has always
// stored (reducer actions and `{reseed}`), plus `{cut: n}` markers: "Redeal"
// and "Replay hand" throw away the hand in progress, which used to delete
// those events; now a cut says "from here on, the game continues from the
// first n events" and the abandoned moves stay in the record. Because nothing
// is ever removed, the record can be uploaded by appending.

import type { GameState, Seat, Team } from "../engine/types";
import { botLevelOf, teamOf } from "../engine/types";
import type { LogEntry } from "../log/logger";
import { HUMAN_SEAT, type PracticeEvent, applyEvent, setupPractice } from "../practice/driver";

export type JournalEntry = PracticeEvent | { cut: number };

export type GameKind = "solo" | "online";

// One line in the Past games list. Small: the list never loads whole records.
export type GameSummary = {
  id: string;
  kind: GameKind;
  startedAt: number;
  updatedAt: number;
  nickname: string;
  hands: number; // hands scored
  us: number; // your team's score
  them: number;
  target: number;
  botLevels: number[]; // levels the bots played at (solo: every level in effect for a bot move)
  finished: boolean;
  winner: "us" | "them" | null;
  moves: number; // your own bids and cards (solo); 0 = you never played
  seed?: number; // solo
  seat?: Seat; // online: where you sat
  dirty: boolean; // not yet (fully) uploaded
};

// How much of a record the database has acknowledged.
export type SyncMark = {
  events: number; // journal entries 0..events-1 are uploaded
  logId: number; // log entries with id <= logId are uploaded
  at: number; // updatedAt of the last uploaded head
};

export const NO_SYNC: SyncMark = { events: 0, logId: 0, at: 0 };

export type GameRecord = {
  v: 1;
  id: string;
  kind: "solo";
  uid: string;
  nickname: string;
  seed: number;
  startedAt: number;
  updatedAt: number;
  build: string;
  journal: JournalEntry[];
  log: LogEntry[];
  sync: SyncMark;
};

// RTDB keys may not contain . # $ [ ] / (or control characters).
export function keySafe(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[.#$[\]/\u0000-\u001f\u007f]+/g, "-").slice(0, 80) || "anon";
}

// solo-<6 chars of the device uid>-<start time in base 36>. Lowercase letters,
// digits and hyphens: a valid database key, and never a lobby table id (those
// are 6 upper-case characters).
export function makeRecordId(uid: string, startedAt: number): string {
  const tag = (uid.replace(/[^a-zA-Z0-9]/g, "").slice(-6) || "anon").toLowerCase();
  return `solo-${tag}-${Math.max(0, Math.floor(startedAt)).toString(36)}`;
}

export function isSoloRecordId(id: string): boolean {
  return /^solo-[a-z0-9]+-[a-z0-9]+$/.test(id);
}

export function buildStamp(): string {
  try {
    return typeof __HLJ_BUILD__ === "string" ? __HLJ_BUILD__ : "dev";
  } catch {
    return "dev";
  }
}

// The events in effect after applying the journal's cuts.
export function eventsFromJournal(journal: readonly JournalEntry[]): PracticeEvent[] {
  const out: PracticeEvent[] = [];
  for (const j of journal) {
    if ("cut" in j) out.length = Math.max(0, Math.min(out.length, j.cut));
    else out.push(j);
  }
  return out;
}

export function replayRecord(r: Pick<GameRecord, "seed" | "journal">): GameState {
  return eventsFromJournal(r.journal).reduce(applyEvent, setupPractice(r.seed));
}

// The game a list line describes, from the record alone (replays it).
export function summarize(r: GameRecord, state: GameState = replayRecord(r)): GameSummary {
  const us: Team = teamOf(HUMAN_SEAT);
  const them: Team = us === "NS" ? "EW" : "NS";
  // Bot levels: the level in effect at each bot move, cuts included (a
  // rewind keeps the level that was set, so the running value stays right).
  let level: number = botLevelOf(setupPractice(r.seed));
  const levels = new Set<number>();
  let moves = 0;
  for (const j of r.journal) {
    if (!("action" in j)) continue;
    const a = j.action;
    if (a.type === "SET_OPTIONS" && a.botLevel !== undefined) level = botLevelOf({ botLevel: a.botLevel });
    if (a.type === "BID" || a.type === "PLAY_CARD") {
      if (a.seat === HUMAN_SEAT) moves++;
      else levels.add(level);
    }
  }
  if (levels.size === 0) levels.add(botLevelOf(state));
  const over = state.phase.kind === "gameOver";
  return {
    id: r.id,
    kind: "solo",
    startedAt: r.startedAt,
    updatedAt: r.updatedAt,
    nickname: r.nickname,
    hands: state.handsPlayed,
    us: state.score[us],
    them: state.score[them],
    target: state.targetScore,
    botLevels: [...levels].sort((a, b) => a - b),
    finished: over,
    winner: state.phase.kind === "gameOver" ? (state.phase.winner === us ? "us" : "them") : null,
    moves,
    seed: r.seed,
    dirty: isDirty(r),
  };
}

export function lastLogId(r: Pick<GameRecord, "log">): number {
  return r.log.length ? r.log[r.log.length - 1].id : 0;
}

export function isDirty(r: GameRecord): boolean {
  return r.journal.length > r.sync.events || lastLogId(r) > r.sync.logId || r.updatedAt > r.sync.at;
}

// Two copies of one game (the device store's and the one in memory / in the
// current-game slot): the journal only grows (see extends_); the log
// in memory may have lost its oldest lines to the logger's cap, so the store's
// older lines are kept in front of it.
export function mergeRecords(stored: GameRecord | null, fresh: GameRecord): GameRecord {
  if (!stored) return fresh;
  const firstFresh = fresh.log.length ? fresh.log[0].id : Infinity;
  const lastFresh = lastLogId(fresh);
  const before = stored.log.filter((e) => e.id < firstFresh);
  const after = stored.log.filter((e) => e.id > lastFresh);
  return {
    ...fresh,
    startedAt: Math.min(stored.startedAt, fresh.startedAt),
    updatedAt: Math.max(stored.updatedAt, fresh.updatedAt),
    journal: extends_(stored.journal, fresh.journal) ? stored.journal : fresh.journal,
    log: before.length || after.length ? before.concat(fresh.log, after) : fresh.log,
    sync: stored.sync, // only the uploader moves this
  };
}

// Is `longer` the journal `shorter` grew into? (The copy in memory / the slot
// is the truth about the game in progress; an older, longer copy wins only if
// the newer one is a prefix of it, e.g. a slot written without its journal.)
function extends_(longer: readonly JournalEntry[], shorter: readonly JournalEntry[]): boolean {
  if (longer.length <= shorter.length) return false;
  for (let i = 0; i < shorter.length; i++) if (JSON.stringify(longer[i]) !== JSON.stringify(shorter[i])) return false;
  return true;
}

// RTDB rejects undefined; a JSON round trip removes it.
export function clean<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

export function pad6(n: number): string {
  return String(n).padStart(6, "0");
}

// What the database holds for a record, as one multi-path update.
//   /hilojack/<id>/info              head: who, seed, times, build, summary, counts
//   /hilojack/<id>/events/<000000>   journal entries, in order
//   /hilojack/<id>/log/<000001>      log entries, keyed by their id
//   /hilojackMeta/_history/<uid>/<id>  the device's list line
// Sends at most `max` events + log lines; returns the mark it reaches.
export function buildPatch(
  r: GameRecord,
  summary: GameSummary,
  from: SyncMark,
  max = 400,
): { patch: Record<string, unknown>; mark: SyncMark; done: boolean } {
  const base = `hilojack/${r.id}`;
  const patch: Record<string, unknown> = {};
  let budget = max;
  let events = from.events;
  while (events < r.journal.length && budget > 0) {
    patch[`${base}/events/${pad6(events)}`] = clean(r.journal[events]);
    events++;
    budget--;
  }
  let logId = from.logId;
  for (const e of r.log) {
    if (budget <= 0) break;
    if (e.id <= from.logId) continue;
    patch[`${base}/log/${pad6(e.id)}`] = clean(e);
    logId = e.id;
    budget--;
  }
  const done = events >= r.journal.length && logId >= lastLogId(r);
  const { dirty: _dirty, ...line } = summary;
  patch[`${base}/info`] = clean({
    id: r.id,
    kind: "solo",
    v: r.v,
    uid: r.uid,
    nickname: r.nickname,
    seed: r.seed,
    startedAt: r.startedAt,
    updatedAt: r.updatedAt,
    build: r.build,
    nEvents: r.journal.length,
    lastLogId: lastLogId(r),
    summary: line,
  });
  patch[indexPath(r.uid, r.id)] = clean(line);
  return { patch, mark: { events, logId, at: done ? r.updatedAt : from.at }, done };
}

export function indexPath(uid: string, id: string): string {
  return `hilojackMeta/_history/${keySafe(uid)}/${keySafe(id)}`;
}
