import type { CSSProperties, ReactNode } from "react";
import { FORGE_CSS } from "../SkinB_Forge";
import type { ForgeTheme } from "../forgeTheme";
import type { RevealModel, Side } from "./revealModel";

// "A" was the Felt Table skin (removed); its plain dark styling is kept as the non-Forge fallback.
export type RevealSkin = "A" | "B";

// The contract every reveal variant implements.
export type RevealVariantProps = {
  model: RevealModel;
  step: number; // 0..6 (see revealModel.ts)
  reduced: boolean; // prefers-reduced-motion: no animation, just reveal
  skin: RevealSkin;
  theme: ForgeTheme;
  onSkip: () => void; // click anywhere inside the window
  footer: ReactNode; // "Next hand" / "Close" controls, supplied by the host
};

export const REVEAL_CSS = `
.hlj-rv * { box-sizing: border-box; }
.hlj-rv-anim { transition: transform 480ms cubic-bezier(.2,.8,.2,1), opacity 380ms ease, left 560ms cubic-bezier(.2,.8,.2,1), top 560ms cubic-bezier(.2,.8,.2,1); }
.hlj-rv-still, .hlj-rv-still * { transition: none !important; animation: none !important; }
@keyframes hljRvStamp { 0% { transform: scale(1.8) rotate(-10deg); opacity: 0; } 60% { transform: scale(.94) rotate(-4deg); opacity: 1; } 100% { transform: scale(1) rotate(-4deg); opacity: 1; } }
@keyframes hljRvFade { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
.hlj-rv-stamp { animation: hljRvStamp 420ms ease-out both; }
.hlj-rv-fade { animation: hljRvFade 320ms ease-out both; }
`;

// Colours per skin. Forge reads its theme variables, so all three themes work.
export function sideColor(skin: RevealSkin, side: Side): string {
  if (skin === "B") return side === "us" ? "var(--hi)" : "var(--accent-warm)";
  return side === "us" ? "#6ee7b7" : "#fda4af";
}

export function sideLabel(side: Side): string {
  return side === "us" ? "Us" : "Them";
}

// Absolute-fill root. Forge variants get the forge variables (no page background).
export function RevealShell({
  skin,
  theme,
  reduced,
  onSkip,
  children,
  style,
}: {
  skin: RevealSkin;
  theme: ForgeTheme;
  reduced: boolean;
  onSkip: () => void;
  children: ReactNode;
  style?: CSSProperties;
}) {
  return (
    <div
      className={`hlj-rv ${skin === "B" ? "hlj-forge hlj-bare" : ""} ${reduced ? "hlj-rv-still" : ""}`}
      data-theme={skin === "B" ? theme : undefined}
      style={{ position: "absolute", inset: 0, ...style }}
      onClick={onSkip}
      data-testid="hlj-reveal"
    >
      <style>{(skin === "B" ? FORGE_CSS : "") + REVEAL_CSS}</style>
      {children}
    </div>
  );
}

// Panel surface for skin A (felt) vs Forge.
export function panelStyle(skin: RevealSkin): CSSProperties {
  return skin === "B"
    ? {}
    : {
        background: "rgba(5, 20, 15, 0.92)",
        color: "#fff",
        border: "1px solid rgba(252, 211, 77, 0.35)",
        borderRadius: 16,
        boxShadow: "0 24px 60px rgba(0,0,0,.55)",
      };
}

export function labelStyle(skin: RevealSkin): CSSProperties {
  return skin === "B"
    ? { fontFamily: "var(--sans)", fontSize: 11, letterSpacing: ".2em", textTransform: "uppercase", fontWeight: 800, color: "var(--label)" }
    : { fontSize: 11, letterSpacing: ".2em", textTransform: "uppercase", fontWeight: 700, color: "rgba(255,255,255,.7)" };
}

export function monoStyle(skin: RevealSkin): CSSProperties {
  return skin === "B" ? { fontFamily: "var(--mono)" } : { fontFamily: "ui-monospace, Menlo, monospace" };
}

export function serifStyle(skin: RevealSkin): CSSProperties {
  return skin === "B" ? { fontFamily: "var(--serif)" } : { fontWeight: 700 };
}
