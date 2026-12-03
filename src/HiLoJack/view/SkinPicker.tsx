import { useEffect, useState } from "react";
import { ForgeThemeToggle } from "./forgeTheme";

export type SkinId = "A" | "B";

const STORAGE_KEY = "hilojack_skin";

export function useSkin(): [SkinId, (id: SkinId) => void] {
  const [skin, setSkin] = useState<SkinId>(() => {
    if (typeof window === "undefined") return "A";
    try {
      // "C" (the retired Suit Radar skin) and anything unknown migrate to A.
      const stored = localStorage.getItem(STORAGE_KEY);
      return stored === "B" ? "B" : "A";
    } catch {
      return "A";
    }
  });
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      localStorage.setItem(STORAGE_KEY, skin);
    } catch {
      /* ignore */
    }
  }, [skin]);
  return [skin, setSkin];
}

const LABELS: Record<SkinId, string> = {
  A: "Felt Table",
  B: "Forge",
};

export function SkinPicker({
  value,
  onChange,
  inline = false,
}: {
  value: SkinId;
  onChange: (id: SkinId) => void;
  // inline: laid out in normal flow with touch-sized buttons (phone menu)
  // instead of floating in the top-left corner.
  inline?: boolean;
}) {
  return (
    <div
      className={
        inline
          ? "hlj-skinpicker-inline flex flex-wrap items-center gap-2 text-sm text-white"
          : "fixed top-2 left-2 z-50 p-2 rounded bg-black/70 text-white text-[11px] flex items-center gap-1 backdrop-blur-sm"
      }
    >
      <span className="opacity-60 mr-1">skin:</span>
      {(["A", "B"] as SkinId[]).map((id) => (
        <button
          key={id}
          onClick={() => onChange(id)}
          title={LABELS[id]}
          className={`${inline ? "px-3 py-2" : "px-2 py-0.5"} rounded ${
            value === id ? "bg-amber-400 text-slate-900 font-semibold" : "bg-slate-700 hover:bg-slate-600"
          }`}
        >
          {id} <span className="opacity-70">{LABELS[id]}</span>
        </button>
      ))}
      {value === "B" && <ForgeThemeToggle large={inline} />}
    </div>
  );
}
