import { useEffect, useState } from "react";

// Viewport size plus the two layout switches the skins use:
//   compact — a phone-sized screen (narrow, or a phone held sideways)
//   short   — little vertical room (landscape phone), so the hand stays small
export type Viewport = { w: number; h: number; compact: boolean; short: boolean };

export const COMPACT_MAX_W = 1000;

function read(): Viewport {
  if (typeof window === "undefined") return { w: 1280, h: 800, compact: false, short: false };
  const w = window.innerWidth;
  const h = window.innerHeight;
  // Below ~1000px the desktop corner panel (bottom-left, ~235px wide) covers
  // the first cards of a full hand (measured: 58px of overlap at 880px), so
  // narrow laptop windows and tablets get the phone layout (panel in ☰) too.
  return { w, h, compact: w < COMPACT_MAX_W || h < 500, short: h < 500 };
}

export function useViewport(): Viewport {
  const [vp, setVp] = useState<Viewport>(read);
  useEffect(() => {
    const on = () => setVp(read());
    window.addEventListener("resize", on);
    window.addEventListener("orientationchange", on);
    return () => {
      window.removeEventListener("resize", on);
      window.removeEventListener("orientationchange", on);
    };
  }, []);
  return vp;
}

// Horizontal distance between neighbouring cards in the local hand: the
// natural overlap when there is room, squeezed so `count` cards always fit in
// `avail` px on a phone.
export function handStep(count: number, cardW: number, natural: number, avail: number): number {
  if (count <= 1) return natural;
  return Math.max(18, Math.min(natural, Math.floor((avail - cardW) / (count - 1))));
}
