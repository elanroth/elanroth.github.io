import { ForgeThemeToggle } from "./forgeTheme";

// Forge (the purple design) is the only skin. The Felt Table skin was removed
// on 2026-12-03 at Elan's request; the id type and hook stay so the skin
// registry and the hand reveal keep their shape if another skin is ever added.
export type SkinId = "B";

export function useSkin(): [SkinId, (id: SkinId) => void] {
  return ["B", () => {}];
}

// What is left to pick is Forge's colour theme: Light / Dusk / Dark.
export function SkinPicker({
  inline = false,
}: {
  value?: SkinId;
  onChange?: (id: SkinId) => void;
  // inline: laid out in normal flow with touch-sized buttons (phone menu)
  // instead of floating in the top-left corner.
  inline?: boolean;
}) {
  return (
    <div
      className={
        inline
          ? "flex flex-wrap items-center gap-2 text-sm text-white"
          : "fixed top-2 left-2 z-50 p-2 rounded bg-black/70 text-white text-[11px] flex items-center gap-1 backdrop-blur-sm"
      }
    >
      <span className="opacity-60 mr-1">theme:</span>
      <ForgeThemeToggle large={inline} />
    </div>
  );
}
