import { BOT_LEVELS, type BotLevel } from "../engine/types";

export const BOT_LEVEL_LABEL: Record<BotLevel, string> = { easy: "Easy", medium: "Medium", hard: "Hard" };

// One line per level, shown under the picker.
export const BOT_LEVEL_BLURB: Record<BotLevel, string> = {
  easy: "Plays by a few fixed rules and doesn't watch the points.",
  medium: "Counts cards, protects the Jack and Low, feeds tens to its partner.",
  hard: "Imagines the hidden hands and plays each option ahead before choosing.",
};

const PREF_KEY = "hilojack_bot_level";

export function loadBotLevelPref(): BotLevel | null {
  try {
    const v = localStorage.getItem(PREF_KEY);
    return v && (BOT_LEVELS as readonly string[]).includes(v) ? (v as BotLevel) : null;
  } catch {
    return null;
  }
}

export function saveBotLevelPref(level: BotLevel) {
  try {
    localStorage.setItem(PREF_KEY, level);
  } catch {
    /* ignore */
  }
}

// Easy / Medium / Hard. `variant` picks the look: "dark" for the in-game
// panels (white on dark), "lobby" for the purple lobby card.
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
  return (
    <div className="flex flex-col gap-1" data-testid="hlj-bot-level" data-level={value}>
      <div className="flex items-center gap-2">
        <span className={lobby ? "hlj-label" : `${large ? "text-xs" : "text-[10px]"} uppercase tracking-widest opacity-70`}>
          Bots
        </span>
        <div
          className={lobby ? "flex flex-wrap gap-1" : "flex items-center rounded overflow-hidden border border-white/20"}
          role="radiogroup"
          aria-label="Bot difficulty"
        >
          {BOT_LEVELS.map((id) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={value === id}
              disabled={disabled}
              onClick={() => value !== id && onChange(id)}
              title={BOT_LEVEL_BLURB[id]}
              data-testid={`hlj-bot-level-${id}`}
              className={
                lobby
                  ? `hlj-btn ${value === id ? "hlj-btn--solid" : ""}`
                  : `${large ? "px-3 py-2 text-sm" : "px-2 py-0.5 text-[11px]"} ${
                      value === id ? "bg-violet-300 text-slate-900 font-semibold" : "bg-slate-700 hover:bg-slate-600 text-white"
                    }`
              }
            >
              {BOT_LEVEL_LABEL[id]}
            </button>
          ))}
        </div>
      </div>
      {/* The desktop corner panel sits beside the cards, so it stays small: the
          description is the buttons' tooltip there. */}
      {(lobby || large) && (
        <div className={lobby ? "text-xs" : "text-xs opacity-70"} style={lobby ? { color: "var(--muted)" } : undefined}>
          {BOT_LEVEL_BLURB[value]}
        </div>
      )}
    </div>
  );
}
