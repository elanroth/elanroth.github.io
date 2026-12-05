import type { Card as CardT } from "../../engine/types";

const SUIT_GLYPH: Record<string, string> = { C: "♣", D: "♦", H: "♥", S: "♠" };
const SUIT_COLOR: Record<string, string> = {
  C: "text-slate-900",
  S: "text-slate-900",
  D: "text-rose-600",
  H: "text-rose-600",
};
const FORGE_SUIT_COLOR: Record<string, string> = {
  C: "#0d0d0d",
  S: "#0d0d0d",
  D: "#b4232a",
  H: "#b4232a",
};

type Size = "xs" | "sm" | "md" | "lg";
const DIMS: Record<Size, string> = {
  xs: "w-8 h-11 text-[10px]",
  sm: "w-10 h-14 text-xs",
  md: "w-14 h-20 text-sm",
  lg: "w-20 h-28 text-lg",
};
// Forge cards are a touch larger so the 2px ink border + serif index breathe.
const FORGE_DIMS: Record<Size, { w: number; h: number; font: number; pip: number; radius: number; shadow: number }> = {
  xs: { w: 34, h: 48, font: 11, pip: 14, radius: 8, shadow: 2 },
  sm: { w: 44, h: 62, font: 13, pip: 18, radius: 10, shadow: 3 },
  md: { w: 62, h: 88, font: 16, pip: 28, radius: 12, shadow: 4 },
  lg: { w: 84, h: 118, font: 20, pip: 38, radius: 16, shadow: 5 },
};

export type CardVariant = "classic" | "forge";

// 6 and 9 get an underline so they stay distinct at any rotation.
function RankText({ rank }: { rank: CardT["rank"] }) {
  const ambiguous = rank === 6 || rank === 9;
  return (
    <span style={ambiguous ? { textDecoration: "underline", textUnderlineOffset: "1px" } : undefined}>
      {rank}
    </span>
  );
}

// Corner index. Like a real playing card, the bottom-right index is printed
// upside down (rotated 180°). That way, when the whole card is rotated 180°
// (e.g. the partner's played card at the top of the table), the corner that
// lands top-left reads upright — previously a 9♣ rotated 180° read as "6♣".
function CornerIndex({
  card,
  flipped,
  className,
  style,
}: {
  card: CardT;
  flipped: boolean;
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <div
      data-corner={flipped ? "bottom" : "top"}
      className={`font-bold leading-none flex flex-col items-center ${className ?? ""}`}
      style={{ ...(flipped ? { transform: "rotate(180deg)" } : {}), ...style }}
    >
      <RankText rank={card.rank} />
      <span>{SUIT_GLYPH[card.suit]}</span>
    </div>
  );
}

export function CardFace({
  card,
  size = "md",
  faceDown = false,
  onClick,
  disabled,
  highlight,
  className = "",
  variant = "classic",
}: {
  card?: CardT;
  size?: Size;
  faceDown?: boolean;
  onClick?: () => void;
  disabled?: boolean;
  highlight?: boolean;
  className?: string;
  variant?: CardVariant;
}) {
  const clickable = !!onClick && !disabled;
  if (variant === "forge") return <ForgeCard {...{ card, size, faceDown, onClick, disabled, highlight, className }} />;

  const base = `${DIMS[size]} rounded-md select-none shadow ${className}`;
  if (faceDown || !card) {
    return (
      <div
        onClick={!disabled ? onClick : undefined}
        className={`${base} bg-gradient-to-br from-indigo-700 to-indigo-950 border border-indigo-300/40 ${
          clickable ? "cursor-pointer hover:-translate-y-0.5 transition" : ""
        }`}
      />
    );
  }
  const color = SUIT_COLOR[card.suit];
  return (
    <div
      onClick={!disabled ? onClick : undefined}
      data-card={`${card.rank}${card.suit}`}
      className={`${base} bg-white border ${
        highlight ? "border-amber-400 ring-2 ring-amber-300" : "border-slate-300"
      } flex flex-col justify-between p-1 ${
        clickable ? "cursor-pointer hover:-translate-y-0.5 transition" : ""
      } ${disabled ? "opacity-40" : ""}`}
    >
      <CornerIndex card={card} flipped={false} className={`self-start ${color}`} />
      <CornerIndex card={card} flipped className={`self-end ${color}`} />
    </div>
  );
}

// ---- Forge variant: white surface, 2px ink border, offset purple hard shadow ----

function ForgeCard({
  card,
  size = "md",
  faceDown,
  onClick,
  disabled,
  highlight,
  className = "",
}: {
  card?: CardT;
  size?: Size;
  faceDown?: boolean;
  onClick?: () => void;
  disabled?: boolean;
  highlight?: boolean;
  className?: string;
}) {
  const d = FORGE_DIMS[size];
  const clickable = !!onClick && !disabled;
  const base: React.CSSProperties = {
    width: d.w,
    height: d.h,
    borderRadius: d.radius,
    // Card faces stay white with an ink border in both Forge themes; only the
    // hard shadow and legal ring follow the theme variables.
    border: "2px solid var(--card-border, #0d0d0d)",
    boxShadow: highlight
      ? `0 0 0 3px var(--legal, #4a3590), ${d.shadow}px ${d.shadow}px 0 var(--card-shadow, #4a3590), 6px 8px 18px -8px var(--shadow-amb, rgba(41,29,95,.2))`
      : `${d.shadow}px ${d.shadow}px 0 var(--card-shadow, #4a3590), 6px 8px 18px -8px var(--shadow-amb, rgba(41,29,95,.2))`,
    position: "relative",
    userSelect: "none",
    flex: "0 0 auto",
    transition: "transform 140ms ease, box-shadow 140ms ease",
    cursor: clickable ? "pointer" : undefined,
    opacity: disabled ? 0.42 : 1,
  };
  if (faceDown || !card) {
    return (
      <div
        onClick={!disabled ? onClick : undefined}
        className={`hlj-forge-back ${className}`}
        style={{
          ...base,
          background:
            "repeating-linear-gradient(45deg, var(--accent, #4a3590) 0 6px, var(--accent-dark, #291d5f) 6px 12px)",
        }}
      >
        <div
          style={{
            position: "absolute",
            inset: Math.max(3, d.w * 0.09),
            borderRadius: Math.max(4, d.radius - 4),
            border: "1.5px solid var(--accent-hi, #b9a8ec)",
          }}
        />
      </div>
    );
  }
  const color = FORGE_SUIT_COLOR[card.suit];
  const pad = Math.max(3, Math.round(d.w * 0.07));
  return (
    <div
      onClick={!disabled ? onClick : undefined}
      data-card={`${card.rank}${card.suit}`}
      className={`hlj-forge-card ${clickable ? "hlj-forge-card--click" : ""} ${className}`}
      // Unplayable faces are dimmed, not made see-through: in an overlapped
      // phone hand a translucent card shows the card beneath it through itself.
      style={{
        ...base,
        background: "var(--card-face, #fff)",
        color,
        opacity: 1,
        filter: disabled ? "grayscale(0.6) brightness(0.78)" : undefined,
      }}
    >
      <CornerIndex
        card={card}
        flipped={false}
        style={{ position: "absolute", top: pad, left: pad, fontFamily: "var(--serif)", fontSize: d.font, fontWeight: 700 }}
      />
      <div
        style={{
          position: "absolute",
          inset: 0,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: d.pip,
          lineHeight: 1,
        }}
      >
        {SUIT_GLYPH[card.suit]}
      </div>
      <CornerIndex
        card={card}
        flipped
        style={{ position: "absolute", bottom: pad, right: pad, fontFamily: "var(--serif)", fontSize: d.font, fontWeight: 700 }}
      />
    </div>
  );
}
