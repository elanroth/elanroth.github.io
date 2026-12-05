import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { GameLogger, LogEntry } from "./logger";
import { formatEntry, type ClientLog, type ClientLogEntry } from "./clientLog";

const KIND_COLOR: Record<LogEntry["kind"], string> = {
  info: "#a1a1aa",
  deal: "#93c5fd",
  bid: "#c4b5fd",
  play: "#e4e4e7",
  trick: "#fcd34d",
  score: "#86efac",
  gameOver: "#f0abfc",
  reject: "#fca5a5",
};

const DEBUG_COLOR: Record<ClientLogEntry["kind"], string> = {
  session: "#a1a1aa",
  conn: "#67e8f9",
  presence: "#93c5fd",
  seat: "#c4b5fd",
  send: "#fcd34d",
  apply: "#e4e4e7",
  reject: "#fca5a5",
  rebuild: "#fdba74",
  driver: "#86efac",
  bot: "#a7f3d0",
  ui: "#a1a1aa",
  error: "#f87171",
};

export function useLogEntries(logger: GameLogger): LogEntry[] {
  return useSyncExternalStore(logger.subscribe, logger.getEntries, logger.getEntries);
}

const NO_ENTRIES: ClientLogEntry[] = []; // stable: useSyncExternalStore needs the same snapshot each call
const NO_DEBUG = { subscribe: () => () => {}, get: () => NO_ENTRIES };
function useDebugEntries(debug: ClientLog | null | undefined): ClientLogEntry[] {
  return useSyncExternalStore(
    debug ? debug.subscribe : NO_DEBUG.subscribe,
    debug ? debug.getEntries : NO_DEBUG.get,
    debug ? debug.getEntries : NO_DEBUG.get,
  );
}

function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

// Copy that also works on a phone. navigator.clipboard needs a secure context
// (https or localhost), which a LAN dev URL like http://192.168.1.5:5173 is
// not, so fall back to the old execCommand path, and report failure so the
// caller can show the text for a manual long-press copy.
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through */
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "0";
    ta.style.left = "0";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

// Collapsible event log. Toggle with the L key or the "Log" button.
// Tabs: "Game" (what happened at the table) and, in online games, "Debug"
// (the structured per-client log that is also mirrored to the backend).
// Newest at the bottom, auto-scrolls, Copy / Share / Download.
export function LogPanel({
  logger,
  filename = "hilojack-log.json",
  defaultOpen = false,
  open: openProp,
  onOpenChange,
  launcher = true,
  debug,
}: {
  logger: GameLogger;
  filename?: string;
  defaultOpen?: boolean;
  // Controlled mode (used by the phone menu): the caller owns open/closed and
  // nothing is read from or written to localStorage.
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  // false hides the floating "Log" button shown while closed.
  launcher?: boolean;
  debug?: ClientLog | null;
}) {
  const controlled = openProp !== undefined;
  const entries = useLogEntries(logger);
  const debugEntries = useDebugEntries(debug);
  const [openState, setOpenState] = useState<boolean>(() => {
    try {
      const v = localStorage.getItem("hilojack_log_open");
      return v === null ? defaultOpen : v === "1";
    } catch {
      return defaultOpen;
    }
  });
  const open = controlled ? !!openProp : openState;
  const setOpen = (next: boolean | ((o: boolean) => boolean)) => {
    if (controlled) onOpenChange?.(typeof next === "function" ? next(!!openProp) : next);
    else setOpenState(next);
  };
  const [tab, setTab] = useState<"game" | "debug">("game");
  const showDebug = tab === "debug" && !!debug;
  const [hand, setHand] = useState<number | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [manualText, setManualText] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (controlled) return;
    try {
      localStorage.setItem("hilojack_log_open", open ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, [open, controlled]);

  useEffect(() => {
    if (controlled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTypingTarget(e.target)) return;
      if (e.key === "l" || e.key === "L") setOpenState((o) => !o);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [controlled]);

  const hands = useMemo(() => {
    const s = new Set<number>();
    for (const e of entries) s.add(e.hand);
    return [...s].sort((a, b) => a - b);
  }, [entries]);

  const shown = useMemo(
    () => (hand === null ? entries : entries.filter((e) => e.hand === hand)),
    [entries, hand],
  );

  // Auto-scroll to newest when new lines arrive.
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [shown.length, debugEntries.length, open, tab]);

  const flash = (msg: string) => {
    setNote(msg);
    setTimeout(() => setNote(null), 1600);
  };

  const currentText = () =>
    showDebug ? debug!.toText() : shown.map((e) => e.line).join("\n");

  const copy = async () => {
    const text = currentText();
    if (await copyText(text)) flash("Copied");
    else setManualText(text); // let the user long-press → Copy
  };

  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";
  const share = async () => {
    try {
      await navigator.share({ title: "Hi-Lo-Jack log", text: currentText() });
    } catch {
      /* cancelled */
    }
  };

  const download = () => {
    const payload = showDebug ? debug!.toJSON() : logger.toJSON();
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = showDebug ? filename.replace(/\.json$/, "-debug.json") : filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const upload = async () => {
    if (!debug) return;
    debug.log("ui", "log upload requested from the log panel");
    const n = await debug.flush();
    const st = debug.status();
    flash(st.queued ? `Upload pending (${st.queued} queued)` : `Uploaded (${n} new, ${st.sent} total)`);
  };

  const btn =
    "px-2 py-0.5 rounded border border-white/20 bg-white/10 hover:bg-white/20 text-[11px] text-white";
  const tabBtn = (on: boolean) =>
    `px-2 py-0.5 rounded text-[11px] font-mono ${on ? "bg-white/25 text-white" : "text-white/60 hover:text-white"}`;

  if (!open) {
    if (!launcher) return null;
    return (
      <button
        onClick={() => setOpen(true)}
        title="Show log (L)"
        className="fixed bottom-3 right-3 z-[60] px-3 py-1.5 rounded-md bg-zinc-900/85 text-white text-xs font-mono shadow-lg border border-white/20 hover:bg-zinc-800"
      >
        Log <span className="opacity-60">({entries.length})</span>
      </button>
    );
  }

  const status = debug?.status();

  return (
    <div
      className="fixed bottom-3 right-3 z-[60] flex flex-col rounded-lg bg-zinc-950/95 text-zinc-100 shadow-2xl border border-white/15"
      style={{ width: "min(560px, calc(100vw - 24px))", height: controlled ? "min(70vh, 520px)" : "min(45vh, 480px)" }}
      data-testid="hlj-log-panel"
    >
      <div className="flex flex-wrap items-center gap-1.5 px-2 py-1.5 border-b border-white/10">
        <span className="font-mono text-xs font-bold">Log</span>
        {debug ? (
          <>
            <button className={tabBtn(!showDebug)} onClick={() => setTab("game")}>
              Game ({entries.length})
            </button>
            <button className={tabBtn(showDebug)} onClick={() => setTab("debug")} data-testid="hlj-log-debug-tab">
              Debug ({debugEntries.length})
            </button>
          </>
        ) : (
          <span className="font-mono text-[11px] opacity-60">{entries.length} events</span>
        )}
        {!showDebug && (
          <select
            value={hand === null ? "all" : String(hand)}
            onChange={(e) => setHand(e.target.value === "all" ? null : Number(e.target.value))}
            className="bg-zinc-800 text-white text-[11px] rounded px-1 py-0.5 border border-white/20"
            aria-label="Filter by hand"
          >
            <option value="all">all hands</option>
            {hands.map((h) => (
              <option key={h} value={h}>
                {h === 0 ? "setup" : `hand ${h}`}
              </option>
            ))}
          </select>
        )}
        <div className="ml-auto flex items-center gap-1">
          <button className={btn} onClick={copy} data-testid="hlj-log-copy">
            Copy
          </button>
          {canShare && (
            <button className={btn} onClick={share}>
              Share
            </button>
          )}
          {showDebug && (
            <button className={btn} onClick={upload} title="Send this client's log to the server now">
              Upload
            </button>
          )}
          <button className={btn} onClick={download}>
            Save
          </button>
          <button className={btn} onClick={() => setOpen(false)} title="Hide (L)">
            ×
          </button>
        </div>
      </div>
      {showDebug && status && (
        <div className="px-2 py-1 border-b border-white/10 font-mono text-[10px] opacity-75" data-testid="hlj-log-status">
          room <b>{status.room}</b> · client <b>{status.client}</b> · uploaded {status.sent}/{status.total}
          {status.queued ? ` (${status.queued} queued)` : ""} · pull on the computer:{" "}
          <span className="select-all">node scripts/hilojack-log.mjs {status.room}</span>
        </div>
      )}
      {note && <div className="px-2 py-0.5 text-[11px] bg-emerald-700/60">{note}</div>}
      {manualText !== null && (
        <div className="p-2 border-b border-white/10 flex flex-col gap-1">
          <div className="text-[11px]">Copy didn't work here: long-press the text, Select All, Copy.</div>
          <textarea
            readOnly
            value={manualText}
            className="w-full h-28 bg-zinc-900 text-[10px] font-mono p-1 rounded"
            onFocus={(e) => e.currentTarget.select()}
          />
          <button className={btn + " self-start"} onClick={() => setManualText(null)}>
            Done
          </button>
        </div>
      )}
      <div
        ref={scrollRef}
        className="flex-1 overflow-y-auto px-2 py-1 font-mono text-[11px] leading-[1.45]"
      >
        {showDebug
          ? debugEntries.map((e) => (
              <div key={e.n} style={{ color: DEBUG_COLOR[e.kind] }} className="whitespace-pre-wrap break-words">
                {formatEntry(e)}
              </div>
            ))
          : shown.map((e) => (
              <div key={e.id} style={{ color: KIND_COLOR[e.kind] }} className="whitespace-pre-wrap">
                {e.line}
              </div>
            ))}
        {(showDebug ? debugEntries.length === 0 : shown.length === 0) && (
          <div className="opacity-50">No events yet.</div>
        )}
      </div>
    </div>
  );
}
