/**
 * The canvas under every theater's stage: its 2D context, its size in CSS
 * pixels and the screen's, and whether anyone can see it (scrolled into view,
 * in a visible tab). What to draw and when is the stage's own: TheaterStage.ts
 * (a replay's clock) and directedStage.ts (the plan's).
 */
import { pointSize } from "../useMedia";
import type { Size } from "./theaterKit";

/** Development and tests: the theaters' frame times in ms (draw only), read from `window.__theaterFrames`. */
declare global {
  interface Window {
    __theaterFrames?: number[];
  }
}

export abstract class StageCanvas {
  protected readonly ctx: CanvasRenderingContext2D;
  protected size: Size = { width: 0, height: 0 };
  /** One Mac point in CSS pixels. */
  protected pt = 1;
  private dpr = 1;
  private onScreen = true;
  private readonly resize: ResizeObserver;
  private readonly intersection: IntersectionObserver | null;
  private readonly onVisibility = () => this.visibilityChanged();

  constructor(protected readonly canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext("2d", { alpha: true });
    if (!ctx) throw new Error("No 2D canvas");
    this.ctx = ctx;
    this.resize = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect;
      if (box) this.resized(box.width, box.height);
    });
    this.resize.observe(canvas);
    this.intersection =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(
            (entries) => {
              const entry = entries[entries.length - 1];
              if (!entry) return;
              this.onScreen = entry.isIntersecting;
              this.visibilityChanged();
            },
            { rootMargin: "64px" },
          );
    this.intersection?.observe(canvas);
    document.addEventListener("visibilitychange", this.onVisibility);
  }

  dispose(): void {
    this.resize.disconnect();
    this.intersection?.disconnect();
    document.removeEventListener("visibilitychange", this.onVisibility);
  }

  protected get visible(): boolean {
    return this.onScreen && document.visibilityState !== "hidden";
  }

  /** It came into view, or went out of it. */
  protected abstract visibilityChanged(): void;

  /** It has a new size (and so is blank): draw again. */
  protected abstract sizeChanged(): void;

  /** An empty frame, drawn in CSS pixels. */
  protected clear(): void {
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.ctx.clearRect(0, 0, this.size.width, this.size.height);
  }

  /** Draws a frame, timed for the tests when they ask. */
  protected timed(draw: () => void): void {
    const begin = performance.now();
    draw();
    window.__theaterFrames?.push(performance.now() - begin);
  }

  private resized(width: number, height: number): void {
    this.dpr = Math.min(window.devicePixelRatio || 1, 3);
    this.pt = pointSize();
    this.size = { width, height };
    this.canvas.width = Math.max(Math.round(width * this.dpr), 1);
    this.canvas.height = Math.max(Math.round(height * this.dpr), 1);
    this.sizeChanged();
  }
}
