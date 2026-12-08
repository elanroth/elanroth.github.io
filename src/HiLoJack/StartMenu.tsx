import { useEffect, useState, type CSSProperties } from "react";
import { HLJ_HREF } from "./links";
import { MAIN_LOBBY, subscribeLobbyCount } from "./controller/rtdb";
import { FORGE_CSS, useForgeFonts } from "./view/SkinB_Forge";
import { useForgeTheme } from "./view/forgeTheme";
import { SettingsButton } from "./view/SkinPicker";

const choice: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 4,
  padding: "14px 16px",
  borderRadius: 14,
  border: "2px solid var(--ink)",
  background: "var(--surface)",
  color: "var(--text)",
  textDecoration: "none",
  boxShadow: "4px 4px 0 var(--hard)",
};
const choiceTitle: CSSProperties = { fontFamily: "var(--serif)", fontWeight: 700, fontSize: 22, lineHeight: 1.15 };
const choiceText: CSSProperties = { fontFamily: "var(--serif)", fontSize: 15, color: "var(--muted)" };

// The front door: play alone against bots, or sit down at the shared table.
export function StartMenu() {
  const [theme] = useForgeTheme();
  useForgeFonts();
  // undefined: still asking · null: could not reach the server
  const [here, setHere] = useState<number | null | undefined>(undefined);
  useEffect(() => subscribeLobbyCount(MAIN_LOBBY, setHere), []);

  const hereLine =
    here === undefined
      ? "…"
      : here === null
        ? ""
        : here === 0
          ? "Nobody is there right now"
          : here === 1
            ? "● 1 person there now"
            : `● ${here} people there now`;

  return (
    <div className="hlj-forge fixed inset-0 overflow-y-auto" data-theme={theme} data-testid="hlj-menu">
      <style>{FORGE_CSS}</style>
      <SettingsButton />
      <div className="min-h-full flex items-center justify-center px-3 pb-16 pt-12 sm:p-12">
        <div className="w-full max-w-md flex flex-col gap-4">
          <div className="hlj-panel">
            <div className="hlj-panel-head">
              <h3>Hi-Lo-Jack</h3>
            </div>
            <div className="hlj-panel-body flex flex-col gap-4" style={{ padding: "16px" }}>
              <a href={HLJ_HREF.solo} style={choice} data-testid="hlj-menu-solo">
                <span style={choiceTitle}>Single player</span>
                <span style={choiceText}>You and three bots. Starts right away.</span>
              </a>
              <a href={HLJ_HREF.lobby} style={choice} data-testid="hlj-menu-lobby">
                <span style={choiceTitle}>Lobby</span>
                <span style={choiceText}>One table for everyone. Sit down with whoever is there; bots fill the empty seats.</span>
                {hereLine && (
                  <span
                    data-testid="hlj-menu-here"
                    style={{ fontFamily: "var(--mono)", fontSize: 12, marginTop: 4, color: here ? "var(--label)" : "var(--muted)" }}
                  >
                    {hereLine}
                  </span>
                )}
              </a>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
