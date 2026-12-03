import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { GameLogger, LogEntry } from "./logger";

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

export function useLogEntries(logger: GameLogger): LogEntry[] {
  return useSyncExternalStore(logger.subscribe, logger.getEntries, logger.getEntries);
}

function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

// Collapsible event log. Toggle with the L key or the "Log" button.
// Newest at the bottom, auto-scrolls, filter by hand, Copy (text) / Download (JSON).
export function LogPanel({
  logger,
  filename = "hilojack-log.json",
  defaultOpen = false,
  open: openProp,
  onOpenChange,
  launcher = true,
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
}) {
  const controlled = openProp !== undefined;
  const entries = useLogEntries(logger);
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
  const [hand, setHand] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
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
  }, [shown.length, open]);

  const copy = async () => {
    const text = shown.map((e) => e.line).join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      console.warn("[HLJ] clipboard unavailable");
    }
  };

  const download = () => {
    const blob = new Blob([JSON.stringify(logger.toJSON(), null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const btn =
    "px-2 py-0.5 rounded border border-white/20 bg-white/10 hover:bg-white/20 text-[11px] text-white";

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

  return (
    <div
      className="fixed bottom-3 right-3 z-[60] flex flex-col rounded-lg bg-zinc-950/95 text-zinc-100 shadow-2xl border border-white/15"
      style={{ width: "min(500px, calc(100vw - 24px))", height: controlled ? "min(60vh, 440px)" : "min(40vh, 440px)" }}
      data-testid="hlj-log-panel"
    >
      <div className="flex items-center gap-2 px-2 py-1.5 border-b border-white/10">
        <span className="font-mono text-xs font-bold">Log</span>
        <span className="font-mono text-[11px] opacity-60">{entries.length} events</span>
        <select
          value={hand === null ? "all" : String(hand)}
          onChange={(e) => setHand(e.target.value === "all" ? null : Number(e.target.value))}
          className="ml-auto bg-zinc-800 text-white text-[11px] rounded px-1 py-0.5 border border-white/20"
          aria-label="Filter by hand"
        >
          <option value="all">all hands</option>
          {hands.map((h) => (
            <option key={h} value={h}>
              {h === 0 ? "setup" : `hand ${h}`}
            </option>
          ))}
        </select>
        <button className={btn} onClick={copy}>
          {copied ? "Copied" : "Copy"}
        </button>
        <button className={btn} onClick={download}>
          Download
        </button>
        <button className={btn} onClick={() => setOpen(false)} title="Hide (L)">
          ×
        </button>
      </div>
      <div
        ref={scrollRef}
        className="flex-1 overflow-y-auto px-2 py-1 font-mono text-[11px] leading-[1.45]"
      >
        {shown.map((e) => (
          <div key={e.id} style={{ color: KIND_COLOR[e.kind] }} className="whitespace-pre-wrap">
            {e.line}
          </div>
        ))}
        {shown.length === 0 && <div className="opacity-50">No events yet.</div>}
      </div>
    </div>
  );
}
