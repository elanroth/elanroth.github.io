import { useSyncExternalStore } from "react";

// Forge theme: Light / Dusk / Dark. Persisted in localStorage
// ("hilojack_forge_theme" = "light" | "dusk" | "dark"); with nothing stored it
// follows prefers-color-scheme (dark → Dark, otherwise Light).
export type ForgeTheme = "light" | "dusk" | "dark";
export const FORGE_THEMES: { id: ForgeTheme; label: string }[] = [
  { id: "light", label: "Light" },
  { id: "dusk", label: "Dusk" },
  { id: "dark", label: "Dark" },
];

const KEY = "hilojack_forge_theme";
const listeners = new Set<() => void>();

function systemTheme(): ForgeTheme {
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  } catch {
    return "light";
  }
}

export function getForgeTheme(): ForgeTheme {
  try {
    const v = localStorage.getItem(KEY);
    if (v === "light" || v === "dusk" || v === "dark") return v;
  } catch {
    /* ignore */
  }
  return typeof window === "undefined" ? "light" : systemTheme();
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
  let mq: MediaQueryList | null = null;
  try {
    mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", fn);
  } catch {
    /* ignore */
  }
  return () => {
    listeners.delete(fn);
    mq?.removeEventListener("change", fn);
  };
}

export function useForgeTheme(): [ForgeTheme, (t: ForgeTheme) => void] {
  const theme = useSyncExternalStore(subscribe, getForgeTheme, () => "light" as ForgeTheme);
  return [theme, setForgeTheme];
}

// Three-segment control (Light · Dusk · Dark), shown next to the skin picker
// while Forge is active.
export function ForgeThemeToggle({ large = false }: { large?: boolean } = {}) {
  const [theme, setTheme] = useForgeTheme();
  return (
    <div
      className={`${large ? "" : "ml-2 "}flex items-center rounded overflow-hidden border border-white/20`}
      role="radiogroup"
      aria-label="Forge theme"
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
