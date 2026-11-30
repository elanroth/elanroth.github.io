import { useCallback, useEffect, useRef, useState } from "react";
import { FINAL_STEP, REVEAL_TOTAL_MS, stepAt } from "./revealModel";

export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => {
    try {
      return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
      const on = () => setReduced(mq.matches);
      mq.addEventListener("change", on);
      return () => mq.removeEventListener("change", on);
    } catch {
      return;
    }
  }, []);
  return reduced;
}

// Drives the reveal step (0..6) from a timer; restarts when `runKey` changes.
// skip() jumps straight to the fully revealed state.
export function useRevealStep(runKey: string | number, reduced: boolean): [number, () => void] {
  const [step, setStep] = useState(reduced ? FINAL_STEP : 0);
  const skipped = useRef(false);
  useEffect(() => {
    skipped.current = false;
    if (reduced) {
      setStep(FINAL_STEP);
      return;
    }
    setStep(0);
    const start = performance.now();
    let raf = 0;
    const tick = () => {
      if (skipped.current) return;
      const s = stepAt(performance.now() - start);
      setStep(s);
      if (performance.now() - start < REVEAL_TOTAL_MS + 50) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    // Fallback in case rAF is throttled (hidden tab): timers still land the final state.
    const t = setTimeout(() => setStep(FINAL_STEP), REVEAL_TOTAL_MS + 400);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(t);
    };
  }, [runKey, reduced]);
  const skip = useCallback(() => {
    skipped.current = true;
    setStep(FINAL_STEP);
  }, []);
  return [step, skip];
}

// Animated number for "totals count up". Jumps when reduced or inactive.
export function useCountUp(target: number, active: boolean, reduced: boolean, ms = 500): number {
  const [v, setV] = useState(active && !reduced ? 0 : target);
  useEffect(() => {
    if (!active) {
      setV(0);
      return;
    }
    if (reduced) {
      setV(target);
      return;
    }
    const start = performance.now();
    let raf = 0;
    const tick = () => {
      const k = Math.min(1, (performance.now() - start) / ms);
      setV(Math.round(target * k));
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    const t = setTimeout(() => setV(target), ms + 100);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(t);
    };
  }, [target, active, reduced, ms]);
  return v;
}
