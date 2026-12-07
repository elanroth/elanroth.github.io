import { useEffect, useRef, useState } from "react";
import { ForgeThemeToggle } from "./forgeTheme";

// Forge (the purple design) is the only skin. The Felt Table skin was removed
// on 2026-12-03 at Elan's request; the id type and hook stay so the skin
// registry and the hand reveal keep their shape if another skin is ever added.
export type SkinId = "B";

export function useSkin(): [SkinId, (id: SkinId) => void] {
  return ["B", () => {}];
}

// Settings content. Today that is the purple tone (Light / Medium / Dark,
// default Medium); it is shown only inside Settings, never up front.
export function SettingsSection({ large = false }: { large?: boolean }) {
  return (
    <div className="flex flex-col gap-1.5" data-testid="hlj-settings">
      <div className={`${large ? "text-xs" : "text-[10px]"} uppercase tracking-widest opacity-70`}>Purple tone</div>
      <ForgeThemeToggle large={large} />
    </div>
  );
}

// Desktop: a small "Settings" button in the top-left corner that opens a
// popover with SettingsSection. (Phones get the same section in the ☰ menu.)
export function SettingsButton() {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div ref={box} className="fixed top-2 left-2 z-50 text-white text-[11px]">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        data-testid="hlj-settings-button"
        className="px-2 py-1 max-sm:px-3 max-sm:py-2 max-sm:text-xs rounded bg-black/70 hover:bg-black/80 backdrop-blur-sm"
        title="Settings"
      >
        ⚙ Settings
      </button>
      {open && (
        <div className="mt-1 p-3 rounded-md bg-zinc-900/95 border border-white/15 shadow-xl">
          <SettingsSection />
        </div>
      )}
    </div>
  );
}

// Back-compat name for callers that still render "the picker".
export function SkinPicker({ inline = false }: { value?: SkinId; onChange?: (id: SkinId) => void; inline?: boolean }) {
  return inline ? <SettingsSection large /> : <SettingsButton />;
}
