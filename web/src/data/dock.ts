/**
 * A hero docking into the header's bar as it scrolls under it
 * (PageGeometry.swift, DockedScorebar.swift `DockRules`): the game pages',
 * the profiles' and the season pages'. Pure.
 */

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
}

/**
 * The dock's progress for a scroll offset, in steps of 1/64
 * (PageGeometry.dockStep): 0 until a quarter of the hero has slid under the
 * header, 64 three quarters of its height later. Quantized, so the bar
 * re-renders at most 64 times across the whole tuck, never per scroll event.
 */
export function dockStep(heroTop: number, heroHeight: number, offset: number): number {
  const start = heroTop + 0.25 * heroHeight;
  const travel = Math.max(0.75 * heroHeight - 4, 24);
  const p = Math.min(Math.max((offset - start) / travel, 0), 1);
  return Math.round(p * 64);
}

/** The hero tucking under the header, from its top in the viewport: shrinks 6% toward its top edge and fades (DockRules.heroTuck). */
export function heroTuck(minY: number, height: number): { readonly scale: number; readonly opacity: number } {
  if (height <= 0) return { scale: 1, opacity: 1 };
  const t = Math.min(Math.max(-minY / (0.75 * height), 0), 1);
  const s = Math.min(Math.max((t - 0.35) / 0.45, 0), 1);
  return { scale: 1 - 0.06 * t, opacity: 1 - s * s * (3 - 2 * s) };
}

/**
 * The bar at dock progress p: from 96% and 6pt up, taking clicks from half
 * docked. It fades in over 0.35…0.9: the hero has faded out by p ≈ 0.45, and
 * a later ramp left a stretch where neither showed.
 */
export function barMotion(p: number): { readonly opacity: number; readonly scale: number; readonly offset: number; readonly interactive: boolean } {
  const c = Math.min(Math.max(p, 0), 1);
  return { opacity: p <= 0 ? 0 : smoothstep(0.35, 0.9, p), scale: 0.96 + 0.04 * c, offset: 6 * (c - 1), interactive: p >= 0.5 };
}
