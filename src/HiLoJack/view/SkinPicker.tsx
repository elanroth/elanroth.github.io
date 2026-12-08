import { useEffect, useRef, useState, type ReactNode } from "react";
import { ForgeThemeToggle, useForgeTheme } from "./forgeTheme";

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

// The Settings button and its popover, in the Forge look. (Phones at the
// table get the same section inside the ☰ menu instead.)
function SettingsPopover() {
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
    <div ref={box} className="relative">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        data-testid="hlj-settings-button"
        className="hlj-corner-btn"
        title="Settings"
      >
        <span className="hlj-corner-glyph" aria-hidden>⚙</span>
        Settings
      </button>
      {open && (
        <div className="hlj-panel absolute left-0" style={{ top: "calc(100% + 8px)", minWidth: 230 }} data-testid="hlj-settings">
          <div className="hlj-panel-head">
            <h3>Settings</h3>
          </div>
          <div className="hlj-panel-body flex flex-col gap-2">
            <span className="hlj-label">Purple tone</span>
            <ForgeThemeToggle forge />
          </div>
        </div>
      )}
    </div>
  );
}

// The top-left corner of every Hi-Lo-Jack screen: a back arrow to the main
// page (wherever there is one to go back to), then Settings, or whatever the
// screen puts there instead (the phone table puts its ☰ menu button).
// It carries the Forge palette itself, so it can sit outside the page's own
// .hlj-forge element; the Forge stylesheet is on every screen that shows it.
export function CornerBar({
  onBack,
  iconOnly = false,
  children,
}: {
  onBack?: () => void;
  iconOnly?: boolean; // phone table: just the arrow, the top bar is full
  children?: ReactNode;
}) {
  const [theme] = useForgeTheme();
  return (
    <div className="hlj-forge hlj-bare fixed top-2 left-2 z-[60] flex items-start gap-1.5" data-theme={theme}>
      {onBack && (
        <button
          type="button"
          onClick={onBack}
          data-testid="hlj-exit"
          className={`hlj-corner-btn ${iconOnly ? "hlj-corner-btn--icon" : ""}`}
          title="Back to the main page"
          aria-label="Back to the main page"
        >
          <span className="hlj-corner-glyph" aria-hidden>←</span>
          {!iconOnly && "Main page"}
        </button>
      )}
      {children ?? <SettingsPopover />}
    </div>
  );
}

export function SettingsButton() {
  return <CornerBar />;
}

// Back-compat name for callers that still render "the picker".
export function SkinPicker({ inline = false }: { value?: SkinId; onChange?: (id: SkinId) => void; inline?: boolean }) {
  return inline ? <SettingsSection large /> : <SettingsButton />;
}
