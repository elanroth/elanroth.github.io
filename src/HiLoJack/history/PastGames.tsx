import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import { HLJ_HREF, historyGame } from "../links";
import { FORGE_CSS, useForgeFonts } from "../view/SkinB_Forge";
import { useForgeTheme } from "../view/forgeTheme";
import { CornerBar } from "../view/SkinPicker";
import { KIND_COLOR, copyText } from "../log/LogPanel";
import { savedPractice } from "../practice/usePracticeGame";
import type { GameRecord, GameSummary } from "./record";
import { openHistoryStore } from "./store";

// Past games: every game played on this device, newest first. Single-player
// games open to their full log (Copy / Share / Download); the game in progress
// can be resumed from here. Lobby games are listed with their table and score.

const row: CSSProperties = {
  all: "unset",
  boxSizing: "border-box",
  cursor: "pointer",
  display: "flex",
  flexDirection: "column",
  gap: 3,
  width: "100%",
  minHeight: 56,
  padding: "12px 14px",
  borderRadius: 12,
  border: "2px solid var(--ink)",
  background: "var(--surface)",
  color: "var(--text)",
  boxShadow: "3px 3px 0 var(--hard)",
};
const rowTitle: CSSProperties = { fontFamily: "var(--serif)", fontWeight: 700, fontSize: 18, lineHeight: 1.2 };
const mono: CSSProperties = { fontFamily: "var(--mono)", fontSize: 12, color: "var(--muted)" };
const big = { padding: "10px 16px", minHeight: 44 } as const;

export function whenText(ts: number): string {
  try {
    return new Date(ts).toLocaleString(undefined, {
      weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
    });
  } catch {
    return new Date(ts).toISOString();
  }
}

// "−3 – 5": a real minus, a spaced dash, so a negative score reads clearly.
export function scoreText(s: Pick<GameSummary, "us" | "them">): string {
  const n = (x: number) => (x < 0 ? `\u2212${-x}` : String(x));
  return `${n(s.us)} \u2013 ${n(s.them)}`;
}

export function resultText(s: GameSummary, currentId: string | null): string {
  if (s.finished) return s.winner === "us" ? "Won" : "Lost";
  return s.id === currentId ? "In progress" : "Not finished";
}

function levelsText(s: GameSummary): string {
  if (!s.botLevels.length) return "no bots";
  const l = s.botLevels;
  return l.length === 1 ? `level ${l[0]} bots` : `levels ${l.join(", ")} bots`;
}

function detailLine(s: GameSummary): string {
  return `us ${s.us} · them ${s.them} · to ${s.target} · ${s.hands} hand${s.hands === 1 ? "" : "s"} · ${levelsText(s)}`;
}

function gameFromUrl(): string | null {
  try {
    return new URLSearchParams(window.location.search).get("game");
  } catch {
    return null;
  }
}

export function PastGames() {
  const [theme] = useForgeTheme();
  useForgeFonts();
  const [openId, setOpenId] = useState<string | null>(gameFromUrl);
  useEffect(() => {
    const onPop = () => setOpenId(gameFromUrl());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const open = useCallback((id: string | null) => {
    window.history.pushState(null, "", id ? historyGame(id) : HLJ_HREF.history);
    setOpenId(id);
    window.scrollTo?.(0, 0);
  }, []);

  const [lines, setLines] = useState<GameSummary[] | null>(null);
  const [storeKind, setStoreKind] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    openHistoryStore()
      .then(async (st) => {
        const all = await st.list();
        if (!live) return;
        setStoreKind(st.kind);
        // A single-player game you never made a move in is not a game.
        setLines(all.filter((s) => s.kind === "online" || s.moves > 0));
      })
      .catch((e) => live && setError(String(e)));
    return () => {
      live = false;
    };
  }, [openId]);

  const current = useMemo(() => savedPractice(), []);
  const currentId = current?.id ?? null;
  const shown = openId ? lines?.find((l) => l.id === openId) ?? null : null;

  return (
    <div className="hlj-forge fixed inset-0 overflow-y-auto" data-theme={theme} data-testid="hlj-history">
      <style>{FORGE_CSS}</style>
      <CornerBar onBack={() => window.location.assign(HLJ_HREF.menu)} />
      <div className="min-h-full flex justify-center px-3 pb-16 pt-16 sm:px-12">
        <div className="w-full max-w-xl flex flex-col gap-4">
          {openId ? (
            <>
              <button
                type="button"
                className="hlj-btn self-start"
                style={big}
                onClick={() => open(null)}
                data-testid="hlj-history-back"
              >
                ← All past games
              </button>
              <GameView id={openId} line={shown} currentId={currentId} loading={lines === null} />
            </>
          ) : (
            <div className="hlj-panel">
              <div className="hlj-panel-head">
                <h3>Past games</h3>
                {lines && <span className="hlj-count">{lines.length}</span>}
              </div>
              <div className="hlj-panel-body flex flex-col gap-3" style={{ padding: 14 }}>
                {error && <div style={mono}>Could not open this device's saved games: {error}</div>}
                {!error && lines === null && <div style={mono}>Loading…</div>}
                {lines && lines.length === 0 && (
                  <div style={{ fontFamily: "var(--serif)", fontSize: 15, color: "var(--muted)" }}>
                    No saved games yet. Every game from now on is kept here. Games played before saving was added
                    were not kept.
                  </div>
                )}
                {lines?.map((s) => (
                  <button key={s.id} type="button" style={row} onClick={() => open(s.id)} data-testid="hlj-history-row">
                    <span style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
                      <span style={rowTitle}>{resultText(s, currentId)}</span>
                      <span style={{ fontFamily: "var(--serif)", fontSize: 18 }}>{scoreText(s)}</span>
                      <span style={{ ...mono, marginLeft: "auto" }}>{s.kind === "online" ? `Lobby · ${s.id}` : "Single player"}</span>
                    </span>
                    <span style={{ fontFamily: "var(--serif)", fontSize: 14, color: "var(--muted)" }}>{whenText(s.startedAt)}</span>
                    <span style={mono}>
                      {detailLine(s)}
                      {s.dirty ? " · not uploaded yet" : ""}
                    </span>
                  </button>
                ))}
                {lines && lines.length > 0 && storeKind && storeKind !== "idb" && (
                  <div style={mono}>
                    {storeKind === "local"
                      ? "This browser keeps saved games in its small storage; the oldest uploaded ones may be trimmed."
                      : "This browser will not keep games after you leave; they are uploaded instead."}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function GameView({ id, line, currentId, loading }: { id: string; line: GameSummary | null; currentId: string | null; loading: boolean }) {
  const [rec, setRec] = useState<GameRecord | null | undefined>(undefined);
  const [hand, setHand] = useState<number | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [manual, setManual] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setRec(undefined);
    openHistoryStore()
      .then((st) => st.get(id))
      .then((r) => live && setRec(r))
      .catch(() => live && setRec(null));
    return () => {
      live = false;
    };
  }, [id]);

  const log = useMemo(() => rec?.log ?? [], [rec]);
  const hands = useMemo(() => [...new Set(log.map((e) => e.hand))].sort((a, b) => a - b), [log]);
  const shown = useMemo(() => (hand === null ? log : log.filter((e) => e.hand === hand)), [log, hand]);

  const flash = (m: string) => {
    setNote(m);
    setTimeout(() => setNote(null), 1600);
  };
  const text = () => shown.map((e) => e.line).join("\n");
  const copy = async () => {
    const t = text();
    if (await copyText(t)) flash("Copied");
    else setManual(t);
  };
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";
  const share = async () => {
    try {
      await navigator.share({ title: "Hi-Lo-Jack game log", text: text() });
    } catch {
      /* cancelled */
    }
  };
  const download = () => {
    if (!rec) return;
    const payload = { exportedAt: new Date().toISOString(), summary: line, record: rec };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `hilojack-${id}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  if (!line) {
    return (
      <div className="hlj-panel">
        <div className="hlj-panel-head">
          <h3>Game</h3>
        </div>
        <div className="hlj-panel-body" style={mono}>
          {loading ? "Loading…" : `No saved game ${id} on this device.`}
        </div>
      </div>
    );
  }

  const resumable = line.kind === "solo" && !line.finished && line.id === currentId;
  return (
    <div className="hlj-panel" data-testid="hlj-history-game">
      <div className="hlj-panel-head">
        <h3>{line.kind === "online" ? "Lobby game" : "Single player"}</h3>
        <span className="hlj-count">{resultText(line, currentId)}</span>
      </div>
      <div className="hlj-panel-body flex flex-col gap-3" style={{ padding: 14 }}>
        <div style={{ fontFamily: "var(--serif)", fontSize: 22, fontWeight: 700 }}>
          {scoreText(line)}
          <span style={{ fontWeight: 400, fontSize: 15, color: "var(--muted)" }}> · {whenText(line.startedAt)}</span>
        </div>
        <div style={mono}>{detailLine(line)}</div>
        <div style={{ ...mono, wordBreak: "break-all" }}>
          {line.kind === "solo" ? `seed ${line.seed} · ` : `seat ${line.seat} · `}
          {rec?.build ? `build ${rec.build} · ` : ""}
          {line.dirty ? "not uploaded yet" : "uploaded"} · {id}
        </div>

        {resumable && (
          <a href={HLJ_HREF.solo} className="hlj-btn hlj-btn--solid self-start" style={{ ...big, textDecoration: "none" }} data-testid="hlj-history-resume">
            Resume game
          </a>
        )}

        {line.kind === "online" ? (
          <div style={{ fontFamily: "var(--serif)", fontSize: 15, color: "var(--muted)" }}>
            A lobby game at table {id}. Its moves are kept with the table online; on a computer:{" "}
            <span style={{ fontFamily: "var(--mono)", fontSize: 12 }} className="select-all">
              npm run hilojack:log -- {id} --prod --actions
            </span>
          </div>
        ) : rec === undefined ? (
          <div style={mono}>Loading the log…</div>
        ) : rec === null ? (
          <div style={mono}>Only the summary of this game is on this device{line.dirty ? "." : "; the full game was uploaded."}</div>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="hlj-btn" style={big} onClick={copy} data-testid="hlj-history-copy">
                Copy log
              </button>
              {canShare && (
                <button type="button" className="hlj-btn" style={big} onClick={share}>
                  Share
                </button>
              )}
              <button type="button" className="hlj-btn" style={big} onClick={download} data-testid="hlj-history-download">
                Download
              </button>
              <select
                value={hand === null ? "all" : String(hand)}
                onChange={(e) => setHand(e.target.value === "all" ? null : Number(e.target.value))}
                aria-label="Filter by hand"
                style={{ ...big, fontFamily: "var(--mono)", fontSize: 13, borderRadius: 999, border: "1.5px solid var(--ink)", background: "var(--surface)", color: "var(--text)" }}
              >
                <option value="all">all hands</option>
                {hands.map((h) => (
                  <option key={h} value={h}>
                    {h === 0 ? "setup" : `hand ${h}`}
                  </option>
                ))}
              </select>
            </div>
            {note && <div style={mono}>{note}</div>}
            {manual !== null && (
              <div className="flex flex-col gap-1">
                <div style={mono}>Copy didn't work here: long-press the text, Select All, Copy.</div>
                <textarea readOnly value={manual} className="w-full h-28 font-mono p-1 rounded" style={{ fontSize: 11 }} onFocus={(e) => e.currentTarget.select()} />
                <button type="button" className="hlj-btn self-start" style={big} onClick={() => setManual(null)}>
                  Done
                </button>
              </div>
            )}
            <div
              className="rounded-lg bg-zinc-950 text-zinc-100 px-2 py-1.5 font-mono text-[11px] leading-[1.45]"
              style={{ maxHeight: "60vh", overflowY: "auto" }}
              data-testid="hlj-history-log"
            >
              {shown.map((e) => (
                <div key={e.id} style={{ color: KIND_COLOR[e.kind] }} className="whitespace-pre-wrap break-words">
                  {e.line}
                </div>
              ))}
              {shown.length === 0 && <div className="opacity-50">No log lines.</div>}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
