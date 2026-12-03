// Hand reveal — "Flip cards": a centred modal; four card-sized tiles flip over one
// by one to show the winning team's badge and the card; totals count up; the
// verdict stamps in.

import type { CSSProperties } from "react";
import { CardFace } from "../shared/Card";
import { type PointBox, signed } from "./revealModel";
import { RevealShell, type RevealVariantProps, labelStyle, monoStyle, panelStyle, serifStyle, sideColor, sideLabel } from "./shell";
import { useCountUp } from "./useReveal";

function Tile({ box, shown, skin }: { box: PointBox; shown: boolean; skin: "A" | "B" }) {
  const forge = skin === "B";
  const face: CSSProperties = {
    position: "absolute",
    inset: 0,
    backfaceVisibility: "hidden",
    WebkitBackfaceVisibility: "hidden",
    borderRadius: 12,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "space-between",
    padding: "10px 6px",
  };
  const back: CSSProperties = forge
    ? { ...face, background: "repeating-linear-gradient(45deg, var(--accent) 0 6px, var(--accent-dark) 6px 12px)", border: "2px solid var(--card-border)", boxShadow: "4px 4px 0 var(--card-shadow)", justifyContent: "center" }
    : { ...face, background: "linear-gradient(135deg,#4338ca,#1e1b4b)", border: "1px solid rgba(165,180,252,.5)", justifyContent: "center" };
  const dim = box.status !== "won";
  const front: CSSProperties = {
    ...face,
    transform: "rotateY(180deg)",
    background: forge ? "var(--surface)" : "#fff",
    color: forge ? "var(--text)" : "#0f172a",
    border: forge ? "2px solid var(--ink)" : "1px solid #cbd5e1",
    boxShadow: forge ? "4px 4px 0 var(--hard)" : "0 6px 16px rgba(0,0,0,.35)",
    opacity: dim ? 0.55 : 1,
  };
  const badgeColor = box.side ? (forge ? sideColor("B", box.side) : box.side === "us" ? "#047857" : "#be123c") : "#64748b";
  return (
    <div style={{ width: 104, height: 146, perspective: 700 }}>
      <div
        className="hlj-rv-anim"
        style={{ position: "relative", width: "100%", height: "100%", transformStyle: "preserve-3d", transform: shown ? "rotateY(180deg)" : "none" }}
      >
        <div style={back}>
          <span style={{ ...labelStyle(skin), color: "#fff", letterSpacing: ".18em" }}>{box.label}</span>
        </div>
        <div style={front}>
          <span style={{ ...labelStyle(skin), color: forge ? "var(--label)" : "#475569" }}>{box.label}</span>
          {box.card ? (
            <CardFace card={box.card} size="sm" variant={forge ? "forge" : "classic"} />
          ) : (
            <span style={{ ...monoStyle(skin), fontSize: 15, fontWeight: 700 }}>{box.key === "game" ? box.detail.replace("tied ", "") : "—"}</span>
          )}
          <span
            style={{
              fontSize: 12,
              fontWeight: 800,
              padding: "2px 10px",
              borderRadius: 999,
              color: "#fff",
              background: badgeColor,
              letterSpacing: ".06em",
            }}
          >
            {box.side ? sideLabel(box.side) : box.status === "tie" ? "tied" : "not dealt"}
          </span>
        </div>
      </div>
    </div>
  );
}

export default function FlipCardsReveal({ model, step, reduced, skin, theme, onSkip, footer }: RevealVariantProps) {
  const forge = skin === "B";
  const showTotals = step >= 5;
  const us = useCountUp(model.delta.us, showTotals, reduced);
  const them = useCountUp(model.delta.them, showTotals, reduced);
  return (
    <RevealShell skin={skin} theme={theme} reduced={reduced} onSkip={onSkip} style={{ display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,.28)" }}>
      <div className={forge ? "hlj-panel" : ""} style={{ ...panelStyle(skin), width: "min(560px, calc(100% - 24px))", maxHeight: "calc(100% - 16px)", overflowY: "auto" }}>
        <div className={forge ? "hlj-panel-head" : ""} style={forge ? {} : { padding: "12px 18px 0", display: "flex" }}>
          <h3 style={labelStyle(skin)}>Hand {model.hand} · points</h3>
          <span className={forge ? "hlj-count" : ""} style={forge ? {} : { marginLeft: "auto", fontSize: 12, opacity: 0.7 }}>
            {model.pitcherName} bid {model.bid}
          </span>
        </div>
        <div style={{ padding: "16px 18px", display: "flex", flexDirection: "column", alignItems: "center", gap: 16 }}>
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap", justifyContent: "center" }}>
            {model.boxes.map((b, i) => (
              <Tile key={b.key} box={b} shown={step >= i + 1} skin={skin} />
            ))}
          </div>
          <div style={{ display: "flex", gap: 28, alignItems: "flex-end", minHeight: 64, opacity: showTotals ? 1 : 0 }} className="hlj-rv-anim">
            {(["us", "them"] as const).map((side) => (
              <div key={side} style={{ textAlign: "center" }}>
                <div style={labelStyle(skin)}>{sideLabel(side)}</div>
                <div style={{ ...monoStyle(skin), fontSize: 30, fontWeight: 700, color: sideColor(skin, side) }}>
                  {signed(side === "us" ? us : them)}
                </div>
                <div style={{ ...monoStyle(skin), fontSize: 12, opacity: 0.75 }}>
                  score {model.score[side]}
                </div>
              </div>
            ))}
          </div>
          <div style={{ minHeight: 44, display: "flex", flexDirection: "column", alignItems: "center", gap: 4 }}>
            {step >= 6 && (
              <>
                <div
                  className="hlj-rv-stamp"
                  style={{
                    ...serifStyle(skin),
                    fontSize: 26,
                    fontWeight: 800,
                    padding: "2px 14px",
                    border: `3px solid ${sideColor(skin, model.pitcherSide)}`,
                    color: sideColor(skin, model.pitcherSide),
                    borderRadius: 8,
                    textTransform: "uppercase",
                    letterSpacing: ".04em",
                  }}
                >
                  {model.gameOver ?? model.verdict}
                </div>
                <div style={{ fontSize: 12, opacity: 0.75 }}>
                  {model.gameOver ? `${model.verdict} · ` : ""}
                  {model.note ?? `${model.teamNames[model.pitcherSide]} pitched ${model.bid}`}
                </div>
              </>
            )}
          </div>
          <div onClick={(e) => e.stopPropagation()}>{footer}</div>
        </div>
      </div>
    </RevealShell>
  );
}
