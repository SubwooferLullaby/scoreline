/**
 * Setting type on a theater's canvas: tracking, and what the browser's
 * context can do. A module of its own, so the baseball theater and the name
 * tags take it without the football and soccer kit (theaterKit.ts).
 */
type Ctx = CanvasRenderingContext2D;

const HAS_LETTER_SPACING = typeof CanvasRenderingContext2D !== "undefined" && "letterSpacing" in CanvasRenderingContext2D.prototype;
/** Whether the context can condense type itself. */
export const HAS_FONT_STRETCH = typeof CanvasRenderingContext2D !== "undefined" && "fontStretch" in CanvasRenderingContext2D.prototype;

/** Letter-spaced text: the context's `letterSpacing` where the browser has it, else character by character. */
export function fillTracked(ctx: Ctx, text: string, x: number, y: number, tracking: number): void {
  if (tracking === 0) {
    ctx.fillText(text, x, y);
    return;
  }
  if (HAS_LETTER_SPACING) {
    ctx.letterSpacing = `${tracking}px`;
    ctx.fillText(text, x, y);
    ctx.letterSpacing = "0px";
    return;
  }
  let cursor = x;
  for (const ch of text) {
    ctx.fillText(ch, cursor, y);
    cursor += ctx.measureText(ch).width + tracking;
  }
}

/** Its width, tracking included. */
export function measureTracked(ctx: Ctx, text: string, tracking: number): number {
  return ctx.measureText(text).width + tracking * [...text].length;
}
