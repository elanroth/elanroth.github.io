import { useEffect, useRef, useState } from "react";
import { BOT_LEVELS, type BotLevel, asBotLevel } from "../engine/types";
import { describeLevel } from "../bot/skill";

// "Level 7", for a line of text.
export function botLevelLabel(level: BotLevel): string {
  return `Level ${level}`;
}

const PREF_KEY = "hilojack_bot_level";

// The level last chosen for single player. Before the scale this held "easy",
// "medium" or "hard"; asBotLevel turns those into their numbers.
export function loadBotLevelPref(): BotLevel | null {
  try {
    return asBotLevel(localStorage.getItem(PREF_KEY));
  } catch {
    return null;
  }
}

export function saveBotLevelPref(level: BotLevel) {
  try {
    localStorage.setItem(PREF_KEY, String(level));
  } catch {
    /* ignore */
  }
}

const MIN = BOT_LEVELS[0];
const MAX = BOT_LEVELS[BOT_LEVELS.length - 1];

// How strong the bots are, 1 to 10, on a slider. `variant` picks the look:
// "dark" for the in-game panels (white on dark), "lobby" for the purple lobby
// card. The table's level changes when the slider is let go, not on every
// step it passes over: each change is an action in the game's record.
export function BotLevelPicker({
  value,
  onChange,
  variant = "dark",
  large = false,
  disabled = false,
}: {
  value: BotLevel;
  onChange: (level: BotLevel) => void;
  variant?: "dark" | "lobby";
  large?: boolean;
  disabled?: boolean;
}) {
  const lobby = variant === "lobby";
  // Where the thumb is while it is being moved, until the table catches up.
  const [draft, setDraft] = useState<BotLevel | null>(null);
  const draftRef = useRef<BotLevel | null>(null);
  draftRef.current = draft;
  useEffect(() => setDraft(null), [value]);
  // If the change never lands (offline, or refused), fall back to the truth.
  useEffect(() => {
    if (draft === null) return;
    const t = setTimeout(() => setDraft(null), 4000);
    return () => clearTimeout(t);
  }, [draft]);
  const shown = draft ?? value;
  const commit = () => {
    if (keyTimer.current) clearTimeout(keyTimer.current);
    keyTimer.current = null;
    const d = draftRef.current;
    if (d !== null && d !== value) onChange(d);
    else if (d !== null) setDraft(null);
  };
  // Arrow keys step one level at a time: wait for the last press.
  const keyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const commitSoon = () => {
    if (keyTimer.current) clearTimeout(keyTimer.current);
    keyTimer.current = setTimeout(commit, 500);
  };
  useEffect(() => () => {
    if (keyTimer.current) clearTimeout(keyTimer.current);
  }, []);
  const small = large ? "text-xs" : "text-[10px]";
  return (
    <div className="flex flex-col gap-1" data-testid="hlj-bot-level" data-level={value}>
      <div className="flex items-center gap-2">
        <span className={lobby ? "hlj-label" : `${small} uppercase tracking-widest opacity-70`}>Bots</span>
        <input
          type="range"
          min={MIN}
          max={MAX}
          step={1}
          value={shown}
          disabled={disabled}
          onChange={(e) => setDraft(asBotLevel(Number(e.target.value)))}
          onPointerUp={commit}
          onKeyUp={commitSoon}
          onBlur={commit}
          aria-label="Bot difficulty, 1 to 10"
          aria-valuetext={`${botLevelLabel(shown)} of ${MAX}`}
          title={describeLevel(shown)}
          data-testid="hlj-bot-level-slider"
          className="flex-1 min-w-0 cursor-pointer"
          style={{ accentColor: lobby ? "var(--accent, #4c2f9e)" : "#c4b5fd", height: large || lobby ? 28 : 16 }}
        />
        <span
          className={lobby ? "font-semibold tabular-nums" : `${large ? "text-sm" : "text-[11px]"} font-semibold tabular-nums`}
          style={{ minWidth: lobby || large ? 40 : 30, textAlign: "right" }}
          data-testid="hlj-bot-level-value"
        >
          {shown}
          <span className="opacity-60 font-normal">/{MAX}</span>
        </span>
      </div>
      <div
        className={lobby ? "text-xs" : `${large ? "text-xs" : "text-[10px] leading-snug"} opacity-70`}
        // In the small corner panel the line wraps to the panel's width
        // (width 0 + min-width 100%) so it never makes the panel wider.
        style={lobby ? { color: "var(--muted)" } : large ? undefined : { width: 0, minWidth: "100%" }}
        data-testid="hlj-bot-level-blurb"
      >
        {describeLevel(shown)}
      </div>
    </div>
  );
}
