import { useState, type ReactNode } from "react";
import { CornerBar, SkinPicker, type SkinId } from "./SkinPicker";
import { LogPanel } from "../log/LogPanel";
import type { GameLogger } from "../log/logger";
import type { ClientLog } from "../log/clientLog";
import { cornerMode, useViewport } from "./shared/useViewport";

// Everything around the table that is not the game itself: Settings,
// the mode's own controls (`panel`, e.g. the practice toolbar) and the event log.
//
// Desktop: they float in the corners; top-left is the back arrow and Settings.
// Phone:   they would cover the cards, so they collapse into one ☰ button
//          (beside the back arrow) that opens a bottom sheet.
export function GameChrome({
  skin,
  setSkin,
  logger,
  logFilename,
  panel,
  debug,
  onExit,
}: {
  skin: SkinId;
  setSkin: (id: SkinId) => void;
  logger: GameLogger;
  logFilename: string;
  panel?: ReactNode;
  debug?: ClientLog | null; // online games: structured debug log (LogPanel "Debug" tab)
  onExit?: () => void; // back to the start screen (Single player / Lobby)
}) {
  const { compact, w } = useViewport();
  const corner = cornerMode(w);
  const [menuOpen, setMenuOpen] = useState(false);
  const [logOpen, setLogOpen] = useState(false);

  if (!compact) {
    return (
      <>
        <CornerBar onBack={onExit} />
        {panel && (
          <div
            className="fixed bottom-3 left-3 z-[60] flex flex-col gap-1.5 p-2 rounded-md bg-zinc-900/85 text-white shadow-lg border border-white/15"
            data-testid="hlj-practice-bar"
          >
            {panel}
          </div>
        )}
        <LogPanel logger={logger} filename={logFilename} debug={debug} />
      </>
    );
  }

  return (
    <>
      <CornerBar onBack={corner === "menu" ? undefined : onExit} iconOnly={corner !== "labels"}>
        <button
          type="button"
          aria-label="Menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen(true)}
          data-testid="hlj-menu-button"
          className="hlj-corner-btn hlj-corner-btn--icon"
        >
          <span className="hlj-corner-glyph" aria-hidden>☰</span>
        </button>
      </CornerBar>

      {menuOpen && (
        <div className="fixed inset-0 z-[70]" data-testid="hlj-menu">
          <div className="absolute inset-0 bg-black/55" onClick={() => setMenuOpen(false)} />
          <div
            className="absolute left-0 right-0 bottom-0 max-h-[85%] overflow-y-auto rounded-t-2xl bg-zinc-900 text-white border-t border-white/15 shadow-2xl p-4 flex flex-col gap-4"
            style={{ paddingBottom: "calc(1rem + env(safe-area-inset-bottom, 0px))" }}
          >
            <div className="flex items-center">
              <div className="text-xs uppercase tracking-widest opacity-70">Menu</div>
              <button
                type="button"
                aria-label="Close menu"
                onClick={() => setMenuOpen(false)}
                className="ml-auto w-9 h-9 rounded-md bg-white/10 text-base"
              >
                ✕
              </button>
            </div>
            {onExit && (
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  onExit();
                }}
                data-testid="hlj-exit-sheet"
                className="self-start px-4 py-2.5 rounded-md bg-white text-zinc-900 text-sm font-semibold"
              >
                ← Main page
              </button>
            )}
            {panel && (
              // Buttons marked data-menu-close (New game, Redeal, …) also close
              // the sheet, so the new deal isn't hidden behind it.
              <div
                className="flex flex-col gap-3"
                data-testid="hlj-practice-bar"
                onClick={(e) => {
                  if ((e.target as HTMLElement).closest("[data-menu-close]")) setMenuOpen(false);
                }}
              >
                {panel}
              </div>
            )}
            <SkinPicker value={skin} onChange={setSkin} inline />
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                setLogOpen(true);
              }}
              className="self-start px-3 py-2 rounded-md border border-white/20 bg-white/10 text-sm font-mono"
            >
              Event log
            </button>
          </div>
        </div>
      )}

      <LogPanel logger={logger} filename={logFilename} open={logOpen} onOpenChange={setLogOpen} launcher={false} debug={debug} />
    </>
  );
}
