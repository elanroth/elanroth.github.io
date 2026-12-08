import { useSyncExternalStore } from "react";

// Forge's purple tone: Light / Medium / Dark. The ids are the original
// "light" | "dusk" | "dark"; "dusk" is the medium purple and is the default
// (Elan, 2026-12-04: "only go with the purple medium … but in settings you
// should be able to change that"). The choice lives in Settings and is
// persisted in localStorage under "hilojack_tone". It no longer follows
// prefers-color-scheme, and the old key ("hilojack_forge_theme", set by the
// former corner toggle) is ignored so everyone starts on medium once.
export type ForgeTheme = "light" | "dusk" | "dark";
export const DEFAULT_FORGE_THEME: ForgeTheme = "dusk";
export const FORGE_THEMES: { id: ForgeTheme; label: string }[] = [
  { id: "light", label: "Light" },
  { id: "dusk", label: "Medium" },
  { id: "dark", label: "Dark" },
];

const KEY = "hilojack_tone";
const listeners = new Set<() => void>();

export function getForgeTheme(): ForgeTheme {
  try {
    const v = localStorage.getItem(KEY);
    if (v === "light" || v === "dusk" || v === "dark") return v;
  } catch {
    /* ignore */
  }
  return DEFAULT_FORGE_THEME;
}

export function setForgeTheme(t: ForgeTheme) {
  try {
    localStorage.setItem(KEY, t);
  } catch {
    /* ignore */
  }
  for (const fn of listeners) fn();
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY) fn();
  };
  window.addEventListener("storage", onStorage); // other tabs
  return () => {
    listeners.delete(fn);
    window.removeEventListener("storage", onStorage);
  };
}

export function useForgeTheme(): [ForgeTheme, (t: ForgeTheme) => void] {
  const theme = useSyncExternalStore(subscribe, getForgeTheme, () => DEFAULT_FORGE_THEME);
  return [theme, setForgeTheme];
}

// Three-segment control (Light · Medium · Dark), shown in Settings.
// `forge`: drawn in the Forge look, for the Settings popover (which sits on the
// purple page). Otherwise the dark look of the phone's menu sheet.
export function ForgeThemeToggle({ large = false, forge = false }: { large?: boolean; forge?: boolean } = {}) {
  const [theme, setTheme] = useForgeTheme();
  if (forge) {
    return (
      <div className="flex items-center gap-1.5" role="radiogroup" aria-label="Purple tone" data-testid="hlj-forge-theme">
        {FORGE_THEMES.map(({ id, label }) => (
          <button
            key={id}
            role="radio"
            aria-checked={theme === id}
            onClick={() => setTheme(id)}
            className={`hlj-btn ${theme === id ? "hlj-btn--solid" : ""}`}
          >
            {label}
          </button>
        ))}
      </div>
    );
  }
  return (
    <div
      className="flex items-center self-start rounded overflow-hidden border border-white/20"
      role="radiogroup"
      aria-label="Purple tone"
      data-testid="hlj-forge-theme"
    >
      {FORGE_THEMES.map(({ id, label }) => (
        <button
          key={id}
          role="radio"
          aria-checked={theme === id}
          onClick={() => setTheme(id)}
          className={`${large ? "px-3 py-2 text-sm" : "px-2 py-0.5 text-[11px]"} ${
            theme === id ? "bg-violet-300 text-slate-900 font-semibold" : "bg-slate-700 hover:bg-slate-600"
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
