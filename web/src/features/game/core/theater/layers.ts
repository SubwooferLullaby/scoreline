/**
 * A crossfade between two frames of a theater on its one canvas (a replay
 * taking over from the field between plays: theaterBridge.ts), shared by
 * every theater and small, so the baseball theater's chunk takes it without
 * the football and soccer kit (theaterKit.ts).
 */
type Ctx = CanvasRenderingContext2D;

/** The canvases a crossfade's frames are drawn on first (kept between frames). */
const layers: HTMLCanvasElement[] = [];

/**
 * Frames laid over each other, each at its own opacity as one layer, in
 * order (a crossfade: SwiftUI's `.opacity` on each frame of a ZStack, so
 * where a frame leaves its well bare, the other never shows through it
 * alone): each is drawn on a canvas of its own first, through `ctx`'s
 * transform, then laid down.
 */
export function drawLayers(ctx: Ctx, frames: readonly (readonly [opacity: number, draw: (c: Ctx) => void])[]): void {
  const { width, height } = ctx.canvas;
  const m = ctx.getTransform();
  frames.forEach(([opacity, draw], k) => {
    if (!(opacity > 0.001)) return;
    const layer = (layers[k] ??= document.createElement("canvas"));
    if (layer.width !== width || layer.height !== height) {
      layer.width = width;
      layer.height = height;
    }
    const c = layer.getContext("2d");
    if (!c) return;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, width, height);
    c.setTransform(m);
    draw(c);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = Math.min(opacity, 1);
    ctx.drawImage(layer, 0, 0);
    ctx.restore();
  });
}

/** The type's lean (12°), as the status tag and the scoring slide cut theirs. */
const LEAN = 0.2126;

/**
 * A broadcast wipe from one frame to another, `u` of the way (0…1): a leaning
 * bar crosses the well, `under` ahead of it and `over` behind, both softened
 * by a 2 px blur as they go (an instant replay's way in and out).
 */
export function drawWipe(ctx: Ctx, size: { readonly width: number; readonly height: number }, u: number, under: (c: Ctx) => void, over: (c: Ctx) => void): void {
  const { width, height } = size;
  const lean = height * LEAN;
  const bar = Math.max(width * 0.09, 24);
  // The bar's leading foot: from just off the left to just off the right.
  const x = -lean + (width + bar + 2 * lean) * u;
  const slab = (from: number, to: number) => {
    ctx.beginPath();
    ctx.moveTo(from + lean, 0);
    ctx.lineTo(to + lean, 0);
    ctx.lineTo(to, height);
    ctx.lineTo(from, height);
    ctx.closePath();
  };
  const half = (from: number, to: number, draw: (c: Ctx) => void) => {
    ctx.save();
    slab(from, to);
    ctx.clip();
    ctx.filter = "blur(2px)";
    drawLayers(ctx, [[1, draw]]);
    ctx.restore();
  };
  half(x - bar / 2, width + lean, under);
  half(-2 * lean - bar, x - bar / 2, over);
  slab(x - bar, x);
  ctx.fillStyle = "rgb(15 15 15)";
  ctx.fill();
  slab(x - bar * 0.24, x - bar * 0.12);
  ctx.fillStyle = "rgb(255 255 255)";
  ctx.fill();
}
