/**
 * A directed theater's frames (TheaterView.swift `TheaterFrames`;
 * CHOREOGRAPHY §5.6.7, §5.7, §13): one canvas, drawn imperatively, at the
 * display's own rate (requestAnimationFrame) while anything on screen moves
 * and the theater is seen, and not at all when nothing does, or when it's
 * scrolled away or the tab is hidden (the clock and the plan carry on).
 * Between the two is one wake, a timer to the moment the plan's next tier
 * begins on the theater's time (TheaterFrameGate), across a hold of the clock
 * as well as any other stretch of it. Each frame reads the theater's time
 * from the presentation clock, samples the chain into a scratch the stage
 * holds (no allocation), and hands it to the sport's painter; React never
 * renders per frame.
 *
 * Reduce Motion: the same clock and the same plan, shown as key states (each
 * clip's decisive moment and its end), each crossfading into the next over a
 * quarter second on the house ease-out: no travel, no camera moves. (The
 * Mac's view pauses its TimelineView and redraws on each change; the web
 * draws the key states the design names.)
 *
 * Instant replays (instantReplay.ts): with a sport's rules, the stage shows
 * a big play again while the ball is dead, wiping to the same painter reading
 * the plans that drew it, and wiping back to the live world, which ran on
 * underneath. Never with Reduce Motion.
 *
 * What it tells the director: whether it's seen (plan always, bake when
 * seen: §8.4). What it hears: every splice and every change of the clock.
 */
import type { TheaterClip } from "../../../../data/theater/theaterClips";
import { InstantReplays, ReplayPace, stingerSweep, type FrameView, type ReplayRules, type RunningReplay } from "../../../../data/theater/instantReplay";
import type { TheaterTime } from "../../../../data/theater/theaterDirector";
import type { PTime } from "../../../../data/theater/theaterEngine";
import type { FrameTier, PlanChain } from "../../../../data/theater/theaterPlanChain";
import type { TheaterClock } from "../../../../data/theater/theaterSource";
import { TheaterFrameGate, TheaterKeyStates } from "../../../../data/theater/theaterView";
import { drawLayers, drawWipe } from "./layers";
import { StageCanvas } from "./StageCanvas";
import type { Ctx, Size } from "./theaterKit";

/** What the stage reads of the director. */
export interface DirectedSource<Clip extends TheaterClip> {
  readonly chain: PlanChain<Clip>;
  readonly timing: { time: TheaterTime; clock: TheaterClock } | null;
  time(wall: PTime): PTime | null;
  nextLive(wall: PTime): PTime | null;
  now: () => PTime;
  subscribe(listener: () => void): () => void;
  setVisible(seen: boolean): void;
}

/**
 * One frame at a theater's time T, sampled from `view` (sampleView): the live
 * chain, or an instant replay's plans and angle (then no type, no names, and
 * the tag says it's a replay). `primary`: false for a frame on its way out
 * (draw only: no tag, no hit test, no report).
 */
export type DirectedPaint<Clip extends TheaterClip> = (ctx: Ctx, size: Size, pt: number, view: FrameView<Clip>, T: PTime, primary?: boolean) => void;

export class DirectedStage<Clip extends TheaterClip> extends StageCanvas {
  private frame = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private paintFrame: DirectedPaint<Clip> | null = null;
  private reduceMotion = false;
  /** A name tag fading in or out: frames until then (performance.now(), ms). */
  private awakeUntil = 0;
  /** The gate's answer and the wall time it next changes. */
  private moving = false;
  private recheck = -Infinity;
  /** The chain's tiers end to end, built once per splice. */
  private tiers: { revision: number; value: readonly FrameTier[] } | null = null;
  private keys: { revision: number; value: readonly PTime[] } | null = null;
  private readonly unsubscribe: () => void;
  private readonly replays: InstantReplays<Clip> | null;
  /** The theater's time the replays asked to look again at. */
  private replayWake: PTime | null = null;

  constructor(
    canvas: HTMLCanvasElement,
    private readonly director: DirectedSource<Clip>,
    rules: ReplayRules<Clip> | null = null,
  ) {
    super(canvas);
    this.replays = rules ? new InstantReplays(rules) : null;
    // A new plan or a new clock looks again; otherwise it sleeps until the tier changes.
    this.unsubscribe = director.subscribe(() => {
      this.replayWake = -Infinity;
      this.schedule(true);
    });
  }

  override dispose(): void {
    super.dispose();
    this.unsubscribe();
    this.stop();
  }

  /** New drawing inputs from React (the teams, the theme, the names): redraws now. */
  update(paint: DirectedPaint<Clip>, reduceMotion: boolean): void {
    this.paintFrame = paint;
    this.reduceMotion = reduceMotion;
    if (reduceMotion) this.dropReplay();
    this.schedule(true);
  }

  /** Draws the frame on screen again now, and keeps drawing until `until` (a name tag fading in or out over a still). */
  animate(until: number): void {
    this.awakeUntil = Math.max(this.awakeUntil, until);
    this.schedule(true);
  }

  /** From inside a frame: keep the frames coming until `until` (performance.now(), ms: a burst playing out past its clip). */
  keepAwake(until: number): void {
    this.awakeUntil = Math.max(this.awakeUntil, until);
  }

  protected sizeChanged(): void {
    this.schedule(true);
  }

  /** Out of sight nothing runs (the plan is still made; only its bake waits to be seen). */
  protected visibilityChanged(): void {
    this.director.setVisible(this.visible);
    if (this.visible) this.schedule(true);
    else {
      this.stop();
      this.dropReplay();
    }
  }

  private dropReplay(): void {
    this.replays?.hide();
    this.replayWake = -Infinity;
    this.mark(false);
  }

  /** The heartbeat and the turn control stand aside while a replay's on (TheaterStatus.module.css). */
  private mark(on: boolean): void {
    const well = this.canvas.parentElement;
    if (!well || ("replaying" in well.dataset) === on) return;
    if (on) well.dataset.replaying = "";
    else delete well.dataset.replaying;
  }

  /** The replay on screen at `wall`, one begun or ended if it's time. */
  private replay(wall: PTime): RunningReplay<Clip> | null {
    const replays = this.replays;
    if (!replays || this.reduceMotion || !this.visible) return null;
    if (replays.running && wall >= replays.running.ends + ReplayPace.stinger) {
      replays.finish();
      this.replayWake = -Infinity;
    }
    const T = this.director.time(wall);
    if (T != null && this.replayWake != null && T >= this.replayWake) this.replayWake = replays.update(this.director, T, wall);
    this.mark(replays.running != null);
    return replays.running;
  }

  private stop(): void {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private chainTiers(): readonly FrameTier[] {
    const chain = this.director.chain;
    if (this.tiers?.revision !== chain.revision) this.tiers = { revision: chain.revision, value: chain.tiers };
    return this.tiers.value;
  }

  /** The gate's answer now (re-read only once the wall passes when it said it would change). */
  private gate(wall: PTime): boolean {
    if (wall < this.recheck) return this.moving;
    const timing = this.director.timing;
    if (!timing) {
      this.moving = false;
      this.recheck = Infinity;
      return false;
    }
    const state = TheaterFrameGate.state(this.chainTiers(), timing.time, timing.clock, wall);
    this.moving = state.moving;
    this.recheck = state.wake ?? Infinity;
    return state.moving;
  }

  /**
   * Draws now (`immediate`) and keeps frames coming at the display's rate
   * while the plan moves and the stage is seen; otherwise sleeps on one timer
   * to when it next moves.
   */
  private schedule(immediate = false): void {
    if (immediate) this.recheck = -Infinity;
    if (!this.visible) {
      this.stop();
      return;
    }
    if (immediate) {
      cancelAnimationFrame(this.frame);
      this.frame = 0;
      this.draw(this.director.now());
    }
    if (this.frame) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const wall = this.director.now();
    if (this.reduceMotion) {
      this.scheduleKeys(wall);
      return;
    }
    const moving = this.replay(wall) != null || this.gate(wall) || performance.now() < this.awakeUntil;
    if (moving) {
      this.frame = requestAnimationFrame(() => this.tick());
      return;
    }
    this.rest(wall);
  }

  /** At rest: one wake, to the next tier that moves or the next look for a replay. */
  private rest(wall: PTime): void {
    let at = this.recheck;
    const timing = this.director.timing;
    if (this.replayWake != null && Number.isFinite(this.replayWake) && timing) at = Math.min(at, timing.time.wallReaching(this.replayWake, timing.clock, wall) ?? wall);
    if (Number.isFinite(at)) this.sleep(at - wall);
  }

  private tick(): void {
    this.frame = 0;
    const wall = this.director.now();
    this.timed(() => this.draw(wall));
    if (!this.visible) return;
    if (this.replay(wall) != null || this.gate(wall) || performance.now() < this.awakeUntil) {
      this.frame = requestAnimationFrame(() => this.tick());
      return;
    }
    // Come to rest: the last frame drawn is the still.
    this.rest(wall);
  }

  private sleep(seconds: number): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(
      () => {
        this.timer = null;
        this.recheck = -Infinity;
        this.schedule(false);
      },
      Math.max(seconds, 1 / 240) * 1000,
    );
  }

  /** Reduce Motion: a crossfade's frames while one runs, else a timer to the next key state. */
  private scheduleKeys(wall: PTime): void {
    const T = this.director.time(wall);
    const timing = this.director.timing;
    if (T == null || !timing) return;
    const keys = this.keyStates();
    const shown = TheaterKeyStates.shown(keys, T);
    if (shown.fade < 1 || performance.now() < this.awakeUntil) {
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.draw(this.director.now());
        this.schedule(false);
      });
      return;
    }
    const next = keys.find((k) => k > T);
    if (next == null) return;
    const at = timing.time.wallReaching(next, timing.clock, wall);
    if (at != null) this.sleep(at - wall);
  }

  private keyStates(): readonly PTime[] {
    const chain = this.director.chain;
    if (this.keys?.revision !== chain.revision) {
      const out: PTime[] = [];
      for (const baked of chain.plans) out.push(...TheaterKeyStates.keys(baked.plan));
      this.keys = { revision: chain.revision, value: out.sort((a, b) => a - b) };
    }
    return this.keys.value;
  }

  private draw(wall: PTime): void {
    const paint = this.paintFrame;
    const { ctx, size } = this;
    if (!paint || size.width === 0 || size.height === 0) return;
    const T = this.director.time(wall);
    this.clear();
    if (T == null) return;
    const live: FrameView<Clip> = { chain: this.director.chain, replay: null };
    if (!this.reduceMotion) {
      const running = this.replays?.running;
      if (running) this.drawReplay(paint, live, running, wall, T);
      else paint(ctx, size, this.pt, live, T);
      return;
    }
    // The key state at T, crossfading in from the one before.
    const shown = TheaterKeyStates.shown(this.keyStates(), T);
    if (shown.before == null || !(shown.fade < 1)) {
      paint(ctx, size, this.pt, live, shown.now);
      return;
    }
    const before = shown.before;
    drawLayers(ctx, [
      [1 - shown.fade, (c) => paint(c, size, this.pt, live, before, false)],
      [shown.fade, (c) => paint(c, size, this.pt, live, shown.now)],
    ]);
  }

  /** The replay, wiped in over the live world and out to it. */
  private drawReplay(paint: DirectedPaint<Clip>, live: FrameView<Clip>, replay: RunningReplay<Clip>, wall: PTime, T: PTime): void {
    const { ctx, size, pt } = this;
    const elapsed = Math.max(wall - replay.began, 0);
    const view: FrameView<Clip> = { chain: replay.chain, replay };
    const again = (c: Ctx, primary: boolean) => paint(c, size, pt, view, replay.moment + ReplayPace.at(elapsed), primary);
    const now = (c: Ctx, primary: boolean) => paint(c, size, pt, live, T, primary);
    const out = (wall - replay.ends) / ReplayPace.stinger;
    if (out >= 1) now(ctx, true);
    else if (out > 0) drawWipe(ctx, size, stingerSweep(out), (c) => again(c, false), (c) => now(c, true));
    else if (elapsed < ReplayPace.stinger) drawWipe(ctx, size, stingerSweep(elapsed / ReplayPace.stinger), (c) => now(c, false), (c) => again(c, true));
    else again(ctx, true);
  }
}
