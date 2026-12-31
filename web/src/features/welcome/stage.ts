/**
 * The welcome's stage: a slab of turf in the theaters' dimetric view, and
 * the theaters' own figures on it (rigFigure.ts), cast by what the visitor
 * picks. A sport picked sends its player out of the tunnel at the back to a
 * spot of its own, with its ball; a team followed sends one out in that
 * team's colors, its crest over its head, and confetti in them when it gets
 * there. Unpicked, a player jogs back in. The camera eases between each
 * step's framing.
 *
 * Round the turf is a small stadium: two stands whose crowd fills as the
 * setup goes on and wears the colors of what's picked (a wave carries a new
 * color round), boards along the wall naming the competitions, and three
 * floodlights that come on one by one as the page opens while the camera
 * comes down from the stands. One light follows the pointer. The players
 * answer it too: they look toward it, wave under it (with a name), jump and
 * spin when clicked, and the nearest runs to a click on the turf.
 *
 * The cast is data (`StageMember`); the engine diffs it, moves each player
 * toward its spot (a jog, turning as it goes, then facing the camera), and
 * draws one canvas a frame while the page is on screen. With Reduce Motion
 * there's no running, no camera move and no confetti: players fade in and
 * out where they stand, and a frame is drawn only when something changes.
 */
import type { Point } from "../../data/mlb/theaterField";
import type { Uniform } from "../../data/mlb/theaterTeams";
import { Rig, RigGait, RigPoses, gait, mix, rigArm, rigPose, vec, type RigPose } from "../../data/theater/rig";
import { RigLens, drawFigure, figureInks, rigFigure, shift } from "../game/core/theater/rigFigure";
import { drawBaseball, drawBasketball } from "../game/core/theater/balls";
import { chalk, drawBall, drawShadow, shadow, turf, FONT } from "../game/core/theater/theaterKit";
import { hexRGB, theaterInk, type TheaterInk } from "../game/mlb/theater/theaterInk";

type Ctx = CanvasRenderingContext2D;

/** What a player carries, and the pose it stands in when it gets to its spot. */
export type Prop = "soccer" | "juggle" | "football" | "baseball" | "basketball" | "esports" | "climbing" | null;

export interface StageMember {
  readonly id: string;
  readonly kit: Uniform;
  /** Its spot on the turf, in figure units (the slab is `SLAB.w` by `SLAB.d` either side of the middle). */
  readonly spot: Point;
  readonly prop: Prop;
  readonly label?: string | null;
  readonly crest?: string | null;
  /** Arms up and jumping (the last step; Celebrations, Full or Subtle). */
  readonly cheer?: boolean;
  /** Its name, shown under the pointer when it has no label. */
  readonly name?: string | null;
  /** A preview of a pick not made yet: faint, and it fades in and out where it stands. */
  readonly ghost?: boolean;
}

export interface StageCamera {
  /** The world point at the stage's focus. */
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

/** The turf's half width and half depth, in figure units. */
export const SLAB = { w: 6.5, d: 3.6 } as const;
/** The stands: back from the turf's far edges, in rows that climb. */
const STAND = { gap: 0.55, rows: 6, row: 0.42, rise: 0.3, wall: 0.36 } as const;
/** The tunnel's mouth in the back stand (its first rows), where players come out from and go back to. */
const MOUTH = { x0: -1.95, x1: -0.45, rows: 3 } as const;
const TUNNEL: Point = { x: -1.2, y: SLAB.d + STAND.gap + 0.5 };
/** The floodlights: behind the stands' corners. The middle one follows the pointer. */
const TOWERS: readonly { x: number; y: number; aim: Point | null }[] = [
  { x: -SLAB.w - 0.2, y: SLAB.d + 3.3, aim: { x: -3, y: 0.6 } },
  { x: SLAB.w + 1.7, y: SLAB.d + 1.7, aim: null },
  { x: SLAB.w + 3.3, y: -SLAB.d - 0.2, aim: { x: 3, y: -0.8 } },
];
const TOWER_HEIGHT = 3.9;
const YAW = -0.42;
const COS = Math.cos(YAW);
const SIN = Math.sin(YAW);
/** Facing the camera (the view's ground direction, reversed). */
const FACING = Math.atan2(-COS, SIN);
const JOG = 3.4;
/** Keepy-ups' tempo: a touch every π / JUGGLE seconds. */
const JUGGLE = 3.3;
const SPRINT = 5.2;

interface Actor {
  member: StageMember;
  x: number;
  y: number;
  heading: number;
  phase: number;
  speed: number;
  opacity: number;
  leaving: boolean;
  arrived: boolean;
  seed: number;
  crest: HTMLImageElement | null;
  /** Under the pointer (or its row in the panel is): eased, 0 to 1. */
  wave: number;
  /** A jump and a spin, clicked: seconds left of `TRICK`. */
  trick: number;
  /** A click on the turf it's running to (and the seconds it stays). */
  roam: Point | null;
  stay: number;
}

/** One of the crowd: a seat, and what decides when it's taken and whose colors it wears. */
interface Fan {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Along the stands, 0 to 1: the order a wave reaches it. */
  readonly u: number;
  readonly seed: number;
  readonly join: number;
  readonly pick: number;
  readonly tone: number;
  color: string | null;
}

const TRICK = 0.7;
const FAN_TONES = {
  light: ["#c5c9d1", "#aab0bc", "#8e96a4", "#d6d9df", "#737b89"],
  dark: ["#474a54", "#585d6c", "#3a3d46", "#676d7d", "#2e3037"],
} as const;

function buildFans(): Fan[] {
  const fans: Fan[] = [];
  const rand = (() => {
    let n = 7;
    return () => ((n = (n * 16807) % 2147483647) - 1) / 2147483646;
  })();
  const add = (x: number, y: number, k: number, u: number) =>
    fans.push({ x, y, z: STAND.wall + k * STAND.rise, u, seed: rand() * Math.PI * 2, join: rand(), pick: rand(), tone: Math.floor(rand() * 5), color: null });
  for (let k = 0; k < STAND.rows; k++) {
    const y = SLAB.d + STAND.gap + k * STAND.row + 0.2;
    for (let x = -SLAB.w + 0.22; x < SLAB.w - 0.1; x += 0.37) {
      if (k < MOUTH.rows && x > MOUTH.x0 - 0.12 && x < MOUTH.x1 + 0.12) continue;
      add(x + (rand() - 0.5) * 0.08, y, k, ((x + SLAB.w) / (2 * SLAB.w)) * 0.62);
    }
    const sx = SLAB.w + STAND.gap + k * STAND.row + 0.2;
    for (let sy = SLAB.d - 0.22; sy > -SLAB.d + 0.1; sy -= 0.37) add(sx, sy + (rand() - 0.5) * 0.08, k, 0.66 + ((SLAB.d - sy) / (2 * SLAB.d)) * 0.34);
  }
  // Further from the camera first.
  return fans.sort((a, b) => -SIN * b.x + COS * b.y - (-SIN * a.x + COS * a.y));
}

interface Bit {
  x: number;
  y: number;
  vx: number;
  vy: number;
  spin: number;
  angle: number;
  color: string;
  life: number;
  size: number;
}

const crests = new Map<string, HTMLImageElement>();
function crestImage(url: string | null | undefined, onLoad: () => void): HTMLImageElement | null {
  if (!url) return null;
  let image = crests.get(url);
  if (!image) {
    image = new Image();
    image.decoding = "async";
    image.src = url;
    crests.set(url, image);
  }
  if (!image.complete) image.addEventListener("load", onLoad, { once: true });
  return image;
}

/** Each prop's resting pose: the theaters' own where one fits. */
const POSES: Record<Exclude<Prop, null> | "none", RigPose> = {
  none: RigPoses.stand,
  soccer: rigPose({ left: vec(0.02, 0.07, 0), right: vec(0.1, -0.07, 0.04), lean: 0.08, leftArm: rigArm({ swing: 0.15, spread: 0.25 }), rightArm: rigArm({ swing: -0.1, spread: 0.25 }) }),
  juggle: RigPoses.stand,
  football: RigPoses.glove,
  baseball: RigPoses.cock,
  basketball: rigPose({ hip: vec(0, 0, 0.45), lean: 0.2, knees: 0.3, left: vec(0.05, 0.1, 0), right: vec(-0.04, -0.1, 0), rightArm: rigArm({ swing: 0.55, spread: 0.3, bend: 0.9 }), leftArm: rigArm({ swing: 0.2, spread: 0.2 }) }),
  esports: RigPoses.ready,
  climbing: RigPoses.catchHigh,
};

const CHEER: RigPose = rigPose({
  hip: vec(0, 0, 0.49),
  lean: -0.1,
  nod: -0.2,
  // Raised past the head, a spread rolls an arm inward: negative splays them into a V.
  leftArm: rigArm({ swing: 2.75, spread: -0.55, bend: 0.12 }),
  rightArm: rigArm({ swing: 2.75, spread: -0.55, bend: 0.12 }),
});

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const turnToward = (from: number, to: number, by: number) => {
  let d = to - from;
  d = Math.atan2(Math.sin(d), Math.cos(d));
  return from + clamp(d, -by, by);
};

export class Stage {
  private readonly ctx: Ctx;
  private actors = new Map<string, Actor>();
  private bits: Bit[] = [];
  private camera = { x: 0, y: 0, zoom: 1 };
  private target: StageCamera = { x: 0, y: 0, zoom: 1 };
  /** The part of the canvas the panel leaves clear, in fractions: the camera frames that. */
  private view = { left: 0, top: 0, right: 1, bottom: 1 };
  private viewTarget = { left: 0, top: 0, right: 1, bottom: 1 };
  private placed = false;
  private ink: TheaterInk;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private frame = 0;
  private last = 0;
  private time = 0;
  private running = false;
  private dirty = true;
  private opening = true;
  private readonly still: boolean;
  private readonly fans = buildFans();
  /** How full the stands are (0 to 1), eased toward `fillTarget`. */
  private fill = 0;
  private fillTarget = 0.3;
  /** The colors the crowd wears, and the share of it that wears them. */
  private fanColors: readonly string[] = [];
  private fanShare = 0;
  /** A wave going round the stands: when it started (`time`), or null. */
  private wave: number | null = null;
  /** The crowd on its feet: 1 at a roar, dying away. */
  private excite = 0;
  /** A color the crowd holds up (a team under the pointer in the panel). */
  private tint: string | null = null;
  private tintLevel = 0;
  /** The boards along the stands' wall: words, and each one's width at 100px. */
  private boards: { word: string; width: number }[] = [];
  /** Seconds since the page opened: the lights come on and the camera comes down over the first few. */
  private age = 0;
  private pull = 1;
  private pointer: Point | null = null;
  private hover: string | null = null;
  private highlight: string | null = null;
  /** Where the following light falls on the turf. */
  private beam: Point = { x: 0, y: 0 };
  private ripples: { x: number; y: number; age: number }[] = [];
  private flashes: { fan: number; life: number }[] = [];
  /** Everyone celebrating for a moment (Celebrations, tried in the panel): until `time` passes it. */
  private cheerUntil = 0;
  /** A player got to its spot (the page bursts confetti for a team just followed). */
  onArrive: ((id: string) => void) | null = null;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    scheme: "light" | "dark",
    reduceMotion: boolean,
  ) {
    this.ctx = canvas.getContext("2d")!;
    this.ink = theaterInk(scheme);
    this.still = reduceMotion;
    if (reduceMotion) {
      this.age = 10;
      this.pull = 0;
      this.fill = this.fillTarget;
    }
    this.setBoards([]);
  }

  /** How full the stands are, 0 to 1: they fill as the setup goes on. */
  setFill(fill: number): void {
    this.fillTarget = fill;
    if (this.still) this.fill = fill;
    this.invalidate();
  }

  /** The colors the crowd wears (what's picked), and the share of it wearing them. A wave carries a change round. */
  setFanColors(colors: readonly string[], share: number): void {
    if (colors.join() === this.fanColors.join() && share === this.fanShare) return;
    this.fanColors = colors;
    this.fanShare = share;
    if (this.still || this.age < 0.5) for (const f of this.fans) f.color = this.fanColor(f);
    else this.wave = this.time;
    this.invalidate();
  }

  /** A color the crowd holds up for as long as it's set (a team under the pointer). */
  setTint(color: string | null): void {
    if (color) this.tint = color;
    else if (this.still) this.tintLevel = 0;
    this.tintOn = color !== null;
    if (this.still && color) this.tintLevel = 1;
    this.invalidate();
  }
  private tintOn = false;

  /** The words on the boards along the wall (the competitions picked). */
  setBoards(words: readonly string[]): void {
    const all = words.length > 0 ? words : ["SCORELINE"];
    this.ctx.font = `700 100px ${FONT}`;
    this.boards = all.map((word) => ({ word, width: this.ctx.measureText(word).width }));
    this.invalidate();
  }

  /** A player picked out from the panel (its row under the pointer): it waves in the light. */
  setHighlight(id: string | null): void {
    this.highlight = id;
    this.invalidate();
  }

  /** Everyone celebrates for a moment, the crowd with them: Celebrations, tried. */
  cheer(full: boolean): void {
    if (this.still) return;
    this.cheerUntil = this.time + (full ? 2.2 : 1.2);
    this.excite = Math.max(this.excite, full ? 1 : 0.45);
    if (full) {
      this.wave = this.time;
      for (const a of this.actors.values()) if (!a.member.ghost) this.burst(a.member.id, [a.member.kit.jersey, a.member.kit.accent ?? "#ffffff", "#ffffff"], 14);
    }
  }

  /** The pointer over the stage, in the canvas's points (null when it leaves). */
  pointerMove(at: Point | null): void {
    this.pointer = at;
    const hit = at ? this.hit(at) : null;
    if (hit !== this.hover) {
      this.hover = hit;
      this.canvas.style.cursor = hit ? "pointer" : "";
    }
    this.invalidate();
  }

  /** A click or a tap: a player jumps and spins; the turf sends the nearest player there. */
  pointerDown(at: Point): void {
    this.pointerMove(at);
    if (this.still) return;
    const id = this.hit(at);
    const actor = id ? this.actors.get(id) : null;
    if (actor) {
      if (actor.trick <= 0) actor.trick = TRICK;
      this.excite = Math.max(this.excite, 0.55);
      return;
    }
    const g = this.ground(at);
    if (Math.abs(g.x) > SLAB.w - 0.3 || Math.abs(g.y) > SLAB.d - 0.3) return;
    this.ripples.push({ x: g.x, y: g.y, age: 0 });
    let nearest: Actor | null = null;
    for (const a of this.actors.values()) {
      if (a.leaving || a.member.ghost || !a.arrived) continue;
      if (!nearest || Math.hypot(a.x - g.x, a.y - g.y) < Math.hypot(nearest.x - g.x, nearest.y - g.y)) nearest = a;
    }
    if (nearest) {
      nearest.roam = g;
      nearest.stay = 1.6;
    }
  }

  private fanColor(f: Fan): string | null {
    const n = this.fanColors.length;
    return n > 0 && f.pick < this.fanShare ? this.fanColors[Math.floor((f.pick / this.fanShare) * n) % n]! : null;
  }

  /** The player under a point of the canvas, nearest the camera first. */
  private hit(at: Point): string | null {
    const s = this.scale();
    let best: Actor | null = null;
    for (const a of this.actors.values()) {
      if (a.leaving || a.member.ghost || a.opacity < 0.5) continue;
      const p = this.point(a.x, a.y);
      if (Math.abs(at.x - p.x) > 0.3 * s || at.y > p.y + 0.14 * s || at.y < p.y - 1.3 * s) continue;
      if (!best || -SIN * a.x + COS * a.y < -SIN * best.x + COS * best.y) best = a;
    }
    return best?.member.id ?? null;
  }

  /** The turf under a point of the canvas. */
  private ground(at: Point): Point {
    const s = this.scale();
    const u = (at.x - (this.width * (this.view.left + this.view.right)) / 2) / s;
    const v = (at.y - (this.height * (this.view.top + this.view.bottom)) / 2) / s;
    return { x: u * COS + 2 * v * SIN + this.eye().x, y: u * SIN - 2 * v * COS + this.eye().y };
  }

  /** Where the camera looks: the step's point, from up in the stands as the page opens. */
  private eye(): Point {
    return { x: this.camera.x + 1.2 * this.pull, y: this.camera.y + 2.6 * this.pull };
  }

  setScheme(scheme: "light" | "dark"): void {
    this.ink = theaterInk(scheme);
    this.invalidate();
  }

  /** The part of the canvas the panel leaves clear (fractions): beside it on a wide window, above it on a phone. */
  setView(left: number, top: number, right: number, bottom: number): void {
    this.viewTarget = { left, top, right, bottom };
    // The first placing, and with Reduce Motion, at once; after that the framing eases with the camera.
    if (!this.placed || this.still) this.view = { ...this.viewTarget };
    this.placed = true;
    this.invalidate();
  }

  resize(width: number, height: number, dpr: number): void {
    this.width = width;
    this.height = height;
    this.dpr = dpr;
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    this.invalidate();
  }

  setCamera(camera: StageCamera, instant = false): void {
    this.target = camera;
    if (instant || this.still) this.camera = { ...camera };
    this.invalidate();
  }

  /** The cast: newcomers come out of the tunnel (or fade in where they stand), the rest take their new spots, the missing go back. */
  setCast(members: readonly StageMember[]): void {
    const ids = new Set(members.map((m) => m.id));
    for (const actor of this.actors.values()) {
      if (!ids.has(actor.member.id) && !actor.leaving) {
        actor.leaving = true;
        actor.arrived = false;
      }
    }
    members.forEach((member, i) => {
      const actor = this.actors.get(member.id);
      if (actor) {
        if (actor.member.spot.x !== member.spot.x || actor.member.spot.y !== member.spot.y) actor.arrived = false;
        actor.roam = null;
        actor.member = member;
        actor.leaving = false;
        actor.crest = crestImage(member.crest, () => this.invalidate());
        return;
      }
      // A newcomer: from the tunnel, a little apart from anyone else coming out with it. The opening cast is
      // already in place, so the first frame is alive.
      const here = this.still || this.opening || member.ghost === true;
      const from = here ? member.spot : { x: TUNNEL.x + (i % 3) * 0.5, y: TUNNEL.y + Math.floor(i / 3) * 0.4 };
      this.actors.set(member.id, {
        member,
        x: from.x,
        y: from.y,
        heading: here ? FACING : Math.atan2(member.spot.y - from.y, member.spot.x - from.x),
        phase: Math.random(),
        speed: 0,
        opacity: 0,
        leaving: false,
        arrived: here,
        seed: Math.random() * Math.PI * 2,
        crest: crestImage(member.crest, () => this.invalidate()),
        wave: 0,
        trick: 0,
        roam: null,
        stay: 0,
      });
    });
    this.opening = false;
    this.invalidate();
  }

  /** Confetti in these colors over a player (a team followed, the last step). */
  burst(id: string, colors: readonly string[], count = 36): void {
    if (this.still) return;
    const actor = this.actors.get(id);
    if (!actor || colors.length === 0) return;
    const head = this.lens(actor.x, actor.y).point(vec(0, 0, 1.3));
    const s = this.scale();
    if (count >= 36) {
      // The crowd's up for it.
      this.excite = 1;
      this.wave ??= this.time;
    }
    for (let i = 0; i < count; i++) {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.2;
      const v = (2.2 + Math.random() * 3.2) * s;
      this.bits.push({ x: head.x, y: head.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, spin: (Math.random() - 0.5) * 14, angle: Math.random() * 6, color: colors[i % colors.length]!, life: 1.1 + Math.random() * 0.6, size: (0.07 + Math.random() * 0.05) * s });
    }
    this.invalidate();
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    this.frame = requestAnimationFrame(this.tick);
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.frame);
  }

  private invalidate() {
    this.dirty = true;
    if (this.running && this.frame === 0) this.frame = requestAnimationFrame(this.tick);
  }

  private tick = (now: number) => {
    this.frame = 0;
    if (!this.running) return;
    const dt = Math.min((now - this.last) / 1000, 1 / 20);
    this.last = now;
    const moving = this.step(dt);
    if (moving || this.dirty) this.draw();
    this.dirty = false;
    // Still and settled: no frames until something changes (invalidate asks for one).
    if (!this.still || moving) this.frame = requestAnimationFrame(this.tick);
  };

  /** Advances everyone by `dt`; whether anything still moves. */
  private step(dt: number): boolean {
    this.time += dt;
    let moving = false;
    this.stepStadium(dt);
    if (!this.still) {
      const k = 1 - Math.exp(-dt * 3.2);
      this.camera.x += (this.target.x - this.camera.x) * k;
      this.camera.y += (this.target.y - this.camera.y) * k;
      this.camera.zoom += (this.target.zoom - this.camera.zoom) * k;
      const v = this.view;
      const t = this.viewTarget;
      this.view = { left: v.left + (t.left - v.left) * k, top: v.top + (t.top - v.top) * k, right: v.right + (t.right - v.right) * k, bottom: v.bottom + (t.bottom - v.bottom) * k };
    }
    for (const [id, a] of this.actors) {
      const picked = !a.leaving && (this.hover === id || this.highlight === id);
      if (this.still) {
        a.wave = picked ? 1 : 0;
        const goal = a.leaving ? 0 : a.member.ghost ? 0.38 : 1;
        if (a.opacity !== goal) {
          a.opacity = clamp(a.opacity + (goal > a.opacity ? dt : -dt) / 0.2, 0, 1);
          moving = true;
        }
        if (a.leaving && a.opacity === 0) this.actors.delete(id);
        continue;
      }
      a.wave += ((picked ? 1 : 0) - a.wave) * (1 - Math.exp(-dt * 12));
      if (a.member.ghost) {
        // A preview: in and out where it stands.
        const to = a.leaving ? 0 : 0.38;
        a.opacity = clamp(a.opacity + (to > a.opacity ? dt : -dt) / 0.4, 0, Math.max(to, a.opacity));
        if (a.leaving && a.opacity === 0) this.actors.delete(id);
        moving = true;
        continue;
      }
      if (a.trick > 0) {
        a.trick -= dt;
        if (a.trick <= 0) {
          a.trick = 0;
          this.burst(id, [a.member.kit.jersey, a.member.kit.accent ?? "#ffffff", "#ffffff"], 12);
        }
      }
      if (a.roam && !a.leaving && Math.hypot(a.roam.x - a.x, a.roam.y - a.y) < 0.03) {
        // There: a moment, then back (the one with the ball to himself stays).
        a.stay -= dt;
        if (a.stay <= 0 && a.member.prop !== "juggle") a.roam = null;
      }
      const goal = a.leaving ? TUNNEL : (a.roam ?? a.member.spot);
      const dx = goal.x - a.x;
      const dy = goal.y - a.y;
      const dist = Math.hypot(dx, dy);
      const wanted = dist < 0.02 ? 0 : Math.min(dist > 3 ? SPRINT : JOG, 0.4 + dist * 4);
      a.speed += clamp(wanted - a.speed, -9 * dt, 7 * dt);
      if (dist > 0.02) {
        const step = Math.min(a.speed * dt, dist);
        a.x += (dx / dist) * step;
        a.y += (dy / dist) * step;
        a.heading = turnToward(a.heading, Math.atan2(dy, dx), dt * 9);
      } else if (a.leaving) {
        this.actors.delete(id);
        continue;
      } else {
        a.speed = 0;
        // Toward the camera, or part of the way toward the pointer.
        let face = FACING + (a.member.prop === "baseball" ? 1.1 : 0);
        if (this.pointer && this.hover !== id && a.member.prop !== "climbing") {
          const g = this.ground(this.pointer);
          const to = Math.atan2(g.y - a.y, g.x - a.x) - FACING;
          face += clamp(Math.atan2(Math.sin(to), Math.cos(to)), -0.9, 0.9);
        }
        a.heading = turnToward(a.heading, face, dt * 5);
      }
      a.phase += RigGait.cadence(a.speed / 1.1) * dt;
      // Out of the tunnel's mouth, it fades up; going back, it fades into it.
      a.opacity = a.leaving ? Math.min(a.opacity, clamp(dist / 1.1, 0, 1)) : clamp(a.opacity + dt / 0.3, 0, 1);
      if (a.leaving && a.opacity === 0) {
        this.actors.delete(id);
        continue;
      }
      if (!a.arrived && dist <= 0.02 && !a.leaving) {
        a.arrived = true;
        this.excite = Math.max(this.excite, 0.4);
        this.onArrive?.(id);
      }
      moving = true;
    }
    if (this.bits.length > 0) {
      const g = 9 * this.scale();
      for (const b of this.bits) {
        b.vy += g * dt;
        b.vx *= 1 - dt * 1.4;
        b.vy *= 1 - dt * 1.1;
        b.x += b.vx * dt;
        b.y += b.vy * dt;
        b.angle += b.spin * dt;
        b.life -= dt;
      }
      this.bits = this.bits.filter((b) => b.life > 0);
      moving = true;
    }
    return moving;
  }

  /** The stadium's own time: the lights and the camera's way down as the page opens, the crowd, the following light. */
  private stepStadium(dt: number) {
    if (this.still) {
      for (const f of this.fans) f.color = this.fanColor(f);
      if (!this.tintOn) this.tintLevel = 0;
      return;
    }
    this.age += dt;
    this.pull = 1 - easeInOut(clamp((this.age - 0.5) / 2.3, 0, 1));
    this.fill += (this.fillTarget - this.fill) * (1 - Math.exp(-dt * 1.6));
    this.excite = Math.max(0, this.excite - dt * 0.45);
    this.tintLevel = clamp(this.tintLevel + (this.tintOn ? dt : -dt) / 0.25, 0, 1);
    if (this.wave !== null) {
      const front = (this.time - this.wave) / 1.25 - 0.1;
      for (const f of this.fans) if (f.u < front) f.color = this.fanColor(f);
      if (front > 1.15) this.wave = null;
    }
    // The following light: on the player picked out, else under the pointer, else where the camera looks.
    const picked = this.actors.get(this.hover ?? this.highlight ?? "");
    const g = this.pointer ? this.ground(this.pointer) : null;
    const to = picked ? { x: picked.x, y: picked.y } : g && Math.abs(g.x) < SLAB.w + 1 && Math.abs(g.y) < SLAB.d + 1 ? g : this.target;
    const k = 1 - Math.exp(-dt * 6);
    this.beam = { x: this.beam.x + (to.x - this.beam.x) * k, y: this.beam.y + (to.y - this.beam.y) * k };
    for (const r of this.ripples) r.age += dt;
    this.ripples = this.ripples.filter((r) => r.age < 0.6);
    // Cameras in the crowd, when it's up.
    if (this.excite > 0.5 && Math.random() < dt * 14 * this.excite) this.flashes.push({ fan: Math.floor(Math.random() * this.fans.length), life: 0.16 });
    for (const f of this.flashes) f.life -= dt;
    this.flashes = this.flashes.filter((f) => f.life > 0);
  }

  /** How bright a floodlight is, 0 to 1: each comes on in turn, with a flicker, as the page opens. */
  private lit(i: number): number {
    const t = this.age - (0.35 + i * 0.34);
    if (t < 0) return 0;
    if (t < 0.05) return 0.9;
    if (t < 0.12) return 0.2;
    return clamp(0.6 + (t - 0.12) * 2, 0, 1);
  }

  // MARK: - Projection

  /** Points per figure unit. */
  private scale(): number {
    const { left, top, right, bottom } = this.view;
    return this.camera.zoom * (1 - 0.34 * this.pull) * Math.min(((right - left) * this.width) / 11.5, ((bottom - top) * this.height) / 6.6);
  }

  private point(x: number, y: number, z = 0): Point {
    const s = this.scale();
    const eye = this.eye();
    const rx = x - eye.x;
    const ry = y - eye.y;
    return {
      x: (this.width * (this.view.left + this.view.right)) / 2 + (rx * COS + ry * SIN) * s,
      y: (this.height * (this.view.top + this.view.bottom)) / 2 + (0.5 * rx * SIN - 0.5 * ry * COS) * s - z * s,
    };
  }

  private lens(x: number, y: number): RigLens {
    const s = this.scale() / 1.1;
    return new RigLens(this.point(x, y), { x: COS * s, y: 0.5 * SIN * s }, { x: SIN * s, y: -0.5 * COS * s }, { x: 0, y: -s }, 1, { x: -SIN * 0.866, y: COS * 0.866, z: -0.5 }, s * 1.1);
  }

  // MARK: - Drawing

  private draw() {
    const { ctx, ink } = this;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    const lit = (this.lit(0) + this.lit(1) + this.lit(2)) / 3;
    this.drawBase();
    this.drawStands();
    this.drawSlab();
    this.drawPools();
    this.drawTowers();
    for (const r of this.ripples) {
      const u = r.age / 0.6;
      ctx.strokeStyle = chalk(ink, 0.9 * (1 - u));
      ctx.lineWidth = Math.max(1, 0.03 * this.scale());
      ctx.beginPath();
      for (let i = 0; i <= 32; i++) {
        const a = (i / 32) * Math.PI * 2;
        const p = this.point(r.x + Math.cos(a) * (0.12 + 0.5 * u), r.y + Math.sin(a) * (0.12 + 0.5 * u));
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();
    }
    // Further from the camera first.
    const view = (a: Actor) => -SIN * a.x + COS * a.y;
    const order = [...this.actors.values()].sort((p, q) => view(q) - view(p));
    const s = this.scale();
    for (const a of order) {
      const p = this.point(a.x, a.y);
      drawShadow(ctx, p, 0.32 * s, shadow(ink, a.opacity));
    }
    for (const a of order) {
      if (a.wave < 0.02) continue;
      // Picked out: a ring at its feet.
      const p = this.point(a.x, a.y);
      ctx.strokeStyle = chalk(ink, 0.95 * a.wave * a.opacity);
      ctx.lineWidth = Math.max(1.5, 0.035 * s);
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, 0.42 * s * (0.8 + 0.2 * a.wave), 0.21 * s * (0.8 + 0.2 * a.wave), 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    for (const a of order) this.drawActor(a);
    // The lights still coming on: the whole stage dimmed.
    if (lit < 1) {
      ctx.fillStyle = `rgb(0 0 0 / ${(ink.dark ? 0.55 : 0.3) * (1 - lit)})`;
      ctx.fillRect(0, 0, this.width, this.height);
    }
    for (const a of order) this.drawTags(a);
    for (const b of this.bits) {
      ctx.save();
      ctx.globalAlpha = clamp(b.life / 0.4, 0, 1);
      ctx.translate(b.x, b.y);
      ctx.rotate(b.angle);
      ctx.fillStyle = b.color;
      ctx.fillRect(-b.size, -b.size * 0.45, b.size * 2, b.size * 0.9);
      ctx.restore();
    }
  }

  private quad(points: readonly Point[], fill: string) {
    const { ctx } = this;
    ctx.beginPath();
    points.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  }

  /** The ground the stadium stands on. */
  private drawBase() {
    const { w, d } = SLAB;
    const far = STAND.gap + STAND.rows * STAND.row + 0.5;
    const c = [this.point(-w - 0.5, -d - 0.5), this.point(w + far, -d - 0.5), this.point(w + far, d + far), this.point(-w - 0.5, d + far)];
    this.quad(c, this.ink.dark ? "rgb(255 255 255 / 0.035)" : "rgb(0 0 0 / 0.035)");
  }

  /** The stands behind the turf's far edges: the wall with its boards, the rows, the tunnel's mouth, the crowd. */
  private drawStands() {
    const { ctx, ink } = this;
    const s = this.scale();
    const { w, d } = SLAB;
    const top = STAND.wall + STAND.rows * STAND.rise;
    const deep = STAND.rows * STAND.row;
    const yf = d + STAND.gap;
    const xf = w + STAND.gap;
    const face = ink.dark ? "rgb(44 46 54)" : "rgb(214 217 223)";
    const rake = ink.dark ? "rgb(32 34 40)" : "rgb(229 231 236)";
    const end = ink.dark ? "rgb(24 25 30)" : "rgb(196 200 208)";
    // The back stand: its rake, the end toward the camera, the wall.
    this.quad([this.point(-w, yf, STAND.wall), this.point(w, yf, STAND.wall), this.point(w, yf + deep, top), this.point(-w, yf + deep, top)], rake);
    this.quad([this.point(-w, yf, 0), this.point(-w, yf, STAND.wall), this.point(-w, yf + deep, top), this.point(-w, yf + deep, 0)], end);
    this.quad([this.point(-w, yf, 0), this.point(w, yf, 0), this.point(w, yf, STAND.wall), this.point(-w, yf, STAND.wall)], face);
    // The side stand.
    this.quad([this.point(xf, d, STAND.wall), this.point(xf, -d, STAND.wall), this.point(xf + deep, -d, top), this.point(xf + deep, d, top)], rake);
    this.quad([this.point(xf, -d, 0), this.point(xf, -d, STAND.wall), this.point(xf + deep, -d, top), this.point(xf + deep, -d, 0)], end);
    this.quad([this.point(xf, d, 0), this.point(xf, -d, 0), this.point(xf, -d, STAND.wall), this.point(xf, d, STAND.wall)], face);
    // The rows' edges.
    ctx.strokeStyle = ink.dark ? "rgb(255 255 255 / 0.05)" : "rgb(0 0 0 / 0.05)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let k = 1; k < STAND.rows; k++) {
      const z = STAND.wall + k * STAND.rise;
      const a = this.point(-w, yf + k * STAND.row, z);
      const b = this.point(w, yf + k * STAND.row, z);
      const e = this.point(xf + k * STAND.row, d, z);
      const f = this.point(xf + k * STAND.row, -d, z);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.moveTo(e.x, e.y);
      ctx.lineTo(f.x, f.y);
    }
    ctx.stroke();
    // The tunnel's mouth.
    const mz = STAND.wall + MOUTH.rows * STAND.rise;
    this.quad([this.point(MOUTH.x0, yf, 0), this.point(MOUTH.x1, yf, 0), this.point(MOUTH.x1, yf + MOUTH.rows * STAND.row, mz), this.point(MOUTH.x0, yf + MOUTH.rows * STAND.row, mz)], ink.dark ? "rgb(8 8 10)" : "rgb(58 62 72)");
    this.drawBoards();
    this.drawCrowd(s);
  }

  /** The boards on the stands' walls: the competitions picked along the back, the name down the side. */
  private drawBoards() {
    const { ctx, ink } = this;
    const s = this.scale();
    const size = 0.19 * s;
    if (size < 6) return;
    ctx.save();
    ctx.font = `700 ${size}px ${FONT}`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillStyle = ink.dark ? "rgb(255 255 255 / 0.62)" : "rgb(0 0 0 / 0.5)";
    // Along the back wall, left to right, round the tunnel.
    const at = this.point(-SLAB.w, SLAB.d + STAND.gap, STAND.wall / 2);
    ctx.setTransform(this.dpr * COS, this.dpr * 0.5 * SIN, 0, this.dpr, this.dpr * at.x, this.dpr * at.y);
    let x = 0.3;
    for (let i = 0; x < SLAB.w * 2 - 0.3 && i < 40; i++) {
      const board = this.boards[i % this.boards.length]!;
      const width = (board.width / 100) * 0.19;
      const from = x - SLAB.w;
      if (from + width > MOUTH.x0 - 0.15 && from < MOUTH.x1 + 0.15) {
        x = MOUTH.x1 + 0.3 + SLAB.w;
        i--;
        continue;
      }
      if (x + width > SLAB.w * 2 - 0.2) break;
      ctx.fillText(board.word, x * s, 0);
      x += width + 0.55;
    }
    // Down the side wall, away from the back corner.
    const side = this.point(SLAB.w + STAND.gap, SLAB.d, STAND.wall / 2);
    ctx.setTransform(-this.dpr * SIN, this.dpr * 0.5 * COS, 0, this.dpr, this.dpr * side.x, this.dpr * side.y);
    const name = (this.ctx.measureText("SCORELINE").width / s) * 1;
    for (let y = 0.3; y + name < SLAB.d * 2 - 0.2; y += name + 0.7) ctx.fillText("SCORELINE", y * s, 0);
    ctx.restore();
  }

  private drawCrowd(s: number) {
    const { ctx, ink } = this;
    const tones = FAN_TONES[ink.dark ? "dark" : "light"];
    const front = this.wave === null ? -9 : (this.time - this.wave) / 1.25 - 0.1;
    const bw = 0.11 * s;
    const bh = 0.2 * s;
    const head = 0.062 * s;
    const skin = ink.dark ? "rgb(150 128 112)" : "rgb(226 196 172)";
    this.fans.forEach((f, i) => {
      const seated = clamp((this.fill - f.join) / 0.06, 0, 1);
      if (seated <= 0) return;
      const pulse = Math.exp(-Math.pow((f.u - front) / 0.07, 2));
      const up = this.still ? 0 : 0.012 * Math.sin(this.time * 2 + f.seed) + this.excite * 0.09 * Math.abs(Math.sin(this.time * 7 + f.seed)) + pulse * 0.16;
      const p = this.point(f.x, f.y, f.z + up);
      ctx.globalAlpha = seated;
      ctx.fillStyle = f.color ?? tones[f.tone]!;
      ctx.beginPath();
      ctx.roundRect(p.x - bw, p.y - bh, bw * 2, bh, bw * 0.7);
      ctx.fill();
      if (this.tintLevel > 0 && this.tint && (i * 7) % 10 < 6) {
        ctx.globalAlpha = seated * this.tintLevel;
        ctx.fillStyle = this.tint;
        ctx.fill();
        ctx.globalAlpha = seated;
      }
      ctx.fillStyle = skin;
      ctx.beginPath();
      ctx.arc(p.x, p.y - bh - head * 0.75, head, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.globalAlpha = 1;
    for (const flash of this.flashes) {
      const f = this.fans[flash.fan]!;
      if (f.join > this.fill) continue;
      const p = this.point(f.x, f.y, f.z + 0.3);
      const r = 0.28 * s;
      const glow = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
      glow.addColorStop(0, `rgb(255 255 255 / ${0.95 * (flash.life / 0.16)})`);
      glow.addColorStop(1, "rgb(255 255 255 / 0)");
      ctx.fillStyle = glow;
      ctx.fillRect(p.x - r, p.y - r, r * 2, r * 2);
    }
  }

  /** Where each floodlight falls on the turf. */
  private aim(i: number): Point {
    return TOWERS[i]!.aim ?? this.beam;
  }

  /** The lights' pools on the turf. */
  private drawPools() {
    const { ctx, ink } = this;
    const s = this.scale();
    ctx.save();
    if (ink.dark) ctx.globalCompositeOperation = "lighter";
    TOWERS.forEach((tower, i) => {
      const level = this.lit(i);
      if (level <= 0) return;
      const g = this.aim(i);
      const p = this.point(g.x, g.y);
      const r = (tower.aim ? 2.6 : 1.5) * s;
      const strength = (tower.aim ? 0.1 : 0.2) * level * (ink.dark ? 1 : 1.3);
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.scale(1, 0.5);
      const pool = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
      pool.addColorStop(0, `rgb(255 247 224 / ${strength})`);
      pool.addColorStop(1, "rgb(255 247 224 / 0)");
      ctx.fillStyle = pool;
      ctx.fillRect(-r, -r, r * 2, r * 2);
      ctx.restore();
    });
    ctx.restore();
  }

  /** The floodlights: a mast, its lamps, and its beam down to the turf. */
  private drawTowers() {
    const { ctx, ink } = this;
    const s = this.scale();
    TOWERS.forEach((tower, i) => {
      const level = this.lit(i);
      const foot = this.point(tower.x, tower.y);
      const top = this.point(tower.x, tower.y, TOWER_HEIGHT);
      ctx.strokeStyle = ink.dark ? "rgb(70 73 84)" : "rgb(168 173 183)";
      ctx.lineWidth = Math.max(1.5, 0.07 * s);
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(foot.x, foot.y);
      ctx.lineTo(top.x, top.y);
      ctx.stroke();
      if (level > 0) {
        const g = this.aim(i);
        const to = this.point(g.x, g.y);
        const dx = to.x - top.x;
        const dy = to.y - top.y;
        const len = Math.hypot(dx, dy) || 1;
        const r = (tower.aim ? 1.9 : 1.1) * s;
        const nx = (-dy / len) * r;
        const ny = (dx / len) * r * 0.5;
        const beam = ctx.createLinearGradient(top.x, top.y, to.x, to.y);
        const strength = (ink.dark ? 0.2 : 0.34) * level * (tower.aim ? 0.7 : 1);
        beam.addColorStop(0, `rgb(255 247 224 / ${strength})`);
        beam.addColorStop(1, "rgb(255 247 224 / 0)");
        ctx.save();
        if (ink.dark) ctx.globalCompositeOperation = "lighter";
        ctx.beginPath();
        ctx.moveTo(top.x, top.y);
        ctx.lineTo(to.x + nx, to.y + ny);
        ctx.lineTo(to.x - nx, to.y - ny);
        ctx.closePath();
        ctx.fillStyle = beam;
        ctx.fill();
        ctx.restore();
      }
      // The lamps: a bank of six, glowing when it's on.
      const bw = 0.34 * s;
      const bh = 0.2 * s;
      ctx.fillStyle = ink.dark ? "rgb(54 57 66)" : "rgb(150 156 168)";
      ctx.beginPath();
      ctx.roundRect(top.x - bw, top.y - bh, bw * 2, bh * 2, bh * 0.35);
      ctx.fill();
      if (level > 0) {
        const halo = ctx.createRadialGradient(top.x, top.y, 0, top.x, top.y, 1.1 * s);
        halo.addColorStop(0, `rgb(255 247 224 / ${(ink.dark ? 0.5 : 0.75) * level})`);
        halo.addColorStop(1, "rgb(255 247 224 / 0)");
        ctx.fillStyle = halo;
        ctx.fillRect(top.x - 1.1 * s, top.y - 1.1 * s, 2.2 * s, 2.2 * s);
      }
      ctx.fillStyle = level > 0 ? `rgb(255 251 238 / ${0.35 + 0.65 * level})` : ink.dark ? "rgb(90 94 106)" : "rgb(190 195 204)";
      for (let c = 0; c < 3; c++)
        for (let r = 0; r < 2; r++) {
          ctx.beginPath();
          ctx.arc(top.x + (c - 1) * bw * 0.62, top.y + (r - 0.5) * bh * 0.9, bh * 0.3, 0, Math.PI * 2);
          ctx.fill();
        }
    });
  }

  private drawSlab() {
    const { ctx, ink } = this;
    const s = this.scale();
    const { w, d } = SLAB;
    const c = [this.point(-w, -d), this.point(w, -d), this.point(w, d), this.point(-w, d)];
    const depth = 0.38 * s;
    // The slab's edges toward the camera, then its top.
    ctx.fillStyle = ink.dark ? "rgb(255 255 255 / 0.05)" : "rgb(0 0 0 / 0.06)";
    for (const [a, b] of [
      [c[0]!, c[1]!],
      [c[3]!, c[0]!],
    ] as const) {
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.lineTo(b.x, b.y + depth);
      ctx.lineTo(a.x, a.y + depth);
      ctx.closePath();
      ctx.fill();
    }
    ctx.beginPath();
    c.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
    ctx.fillStyle = turf(ink);
    ctx.fill();
    // Mowing stripes.
    ctx.fillStyle = ink.dark ? "rgb(255 255 255 / 0.025)" : "rgb(255 255 255 / 0.16)";
    const bands = 10;
    for (let i = 0; i < bands; i += 2) {
      const x0 = -w + (2 * w * i) / bands;
      const x1 = -w + (2 * w * (i + 1)) / bands;
      const q = [this.point(x0, -d), this.point(x1, -d), this.point(x1, d), this.point(x0, d)];
      ctx.beginPath();
      q.forEach((p, j) => (j ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.fill();
    }
    // The chalk: the touchline, halfway, the centre circle.
    ctx.strokeStyle = chalk(ink, 0.8);
    ctx.lineWidth = Math.max(1, 0.035 * s);
    ctx.lineJoin = "round";
    const inset = 0.35;
    const line = [this.point(-w + inset, -d + inset), this.point(w - inset, -d + inset), this.point(w - inset, d - inset), this.point(-w + inset, d - inset)];
    ctx.beginPath();
    line.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
    const h0 = this.point(0, -d + inset);
    const h1 = this.point(0, d - inset);
    ctx.moveTo(h0.x, h0.y);
    ctx.lineTo(h1.x, h1.y);
    for (let i = 0; i <= 48; i++) {
      const a = (i / 48) * Math.PI * 2;
      const p = this.point(Math.cos(a) * 1.3, Math.sin(a) * 1.3);
      if (i === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    }
    ctx.stroke();
  }

  private pose(a: Actor): { pose: RigPose; lift: number } {
    const prop = a.member.prop ?? "none";
    let rest = POSES[prop];
    let lift = 0;
    if (prop === "juggle" && a.arrived && a.speed < 0.3 && !this.still) {
      // Keepy-ups: the right foot comes up to meet the ball as it drops.
      const touch = Math.pow(1 - Math.abs(Math.sin(this.time * JUGGLE)), 6);
      rest = rigPose({
        lean: 0.12,
        hip: vec(0, 0, Rig.stand - 0.015),
        right: vec(0.05 + 0.1 * touch, -0.06, 0.2 * touch),
        knees: 0.15,
        leftArm: rigArm({ swing: 0.25, spread: 0.45, bend: 0.3 }),
        rightArm: rigArm({ swing: -0.15, spread: 0.45, bend: 0.3 }),
      });
    } else if ((a.member.cheer || this.time < this.cheerUntil) && a.arrived && !this.still) {
      const hop = Math.max(0, Math.sin(this.time * 7 + a.seed));
      rest = mix(rest, CHEER, 0.85);
      lift = hop * 0.16;
    } else if (!this.still) {
      // Breathing: a little give at the knees, now and then.
      const breath = Math.sin(this.time * 1.6 + a.seed) * 0.008;
      rest = { ...rest, hip: vec(rest.hip.x, rest.hip.y, rest.hip.z + breath) };
    }
    if (a.wave > 0.01 && !this.still) {
      // Under the pointer: a hop, and a wave of the free arm.
      lift += a.wave * 0.05 * Math.abs(Math.sin(this.time * 8 + a.seed));
      const arm = rigArm({ swing: 2.7, spread: -0.45 + 0.28 * Math.sin(this.time * 10), bend: 0.3 });
      if (prop !== "football") rest = mix(rest, prop === "baseball" || prop === "basketball" ? { ...rest, leftArm: arm } : { ...rest, rightArm: arm }, a.wave);
    }
    if (a.trick > 0) {
      // Clicked: up, arms out, once round.
      const u = 1 - a.trick / TRICK;
      rest = mix(rest, CHEER, Math.sin(Math.PI * u));
      lift += 0.5 * Math.sin(Math.PI * u);
    }
    const v = a.speed / 1.1;
    const w = clamp(a.speed / 1.2, 0, 1);
    if (w === 0) return { pose: rest, lift };
    const stride = 0.1 + 0.1 * RigGait.run(v);
    const t = a.phase * Math.PI * 2;
    const feet = {
      left: vec(stride * Math.sin(t), 0.06, 0.07 * Math.max(0, Math.cos(t))),
      right: vec(-stride * Math.sin(t), -0.06, 0.07 * Math.max(0, -Math.cos(t))),
    };
    const run = gait({ heading: a.heading, phase: a.phase, speed: v, push: 0, weight: 1 }, feet);
    return { pose: mix(rest, run, w), lift };
  }

  private drawActor(a: Actor) {
    if (a.opacity <= 0.01) return;
    const { ctx, ink } = this;
    const s = this.scale();
    const lens = this.lens(a.x, a.y);
    const { pose, lift } = this.pose(a);
    const figure = rigFigure(pose, a.heading + (a.trick > 0 ? Math.PI * 2 * easeInOut(1 - a.trick / TRICK) : 0), lens);
    if (lift > 0) shift(figure, 0, -lift * s);
    const prop = a.speed < 0.5 ? a.member.prop : a.member.prop === "basketball" || a.member.prop === "soccer" ? a.member.prop : a.member.prop === "juggle" ? "soccer" : null;
    // A climber's wall goes behind him.
    if (prop === "climbing") this.drawWall(a, lens);
    drawFigure(ctx, figure, figureInks(a.member.kit, ink), lens.height, a.opacity);
    if (prop) this.drawProp(a, prop, figure.hands, lift);
  }

  private drawWall(a: Actor, lens: RigLens) {
    const { ctx, ink } = this;
    const fx = Math.cos(a.heading);
    const fy = Math.sin(a.heading);
    // A panel just in front of him (he faces it), with a few holds.
    const cx = 0.28 * fx;
    const cy = 0.28 * fy;
    const px = -fy * 0.45;
    const py = fx * 0.45;
    const corners = [vec(cx - px, cy - py, 0), vec(cx + px, cy + py, 0), vec(cx + px, cy + py, 1.6), vec(cx - px, cy - py, 1.6)].map((v) => lens.point(v));
    ctx.globalAlpha = a.opacity;
    ctx.fillStyle = ink.dark ? "rgb(255 255 255 / 0.12)" : "rgb(0 0 0 / 0.08)";
    ctx.beginPath();
    corners.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
    ctx.fill();
    const holds = ["#ff9f0a", "#30d158", "#0a84ff", "#ff375f"];
    [
      [0.3, 0.5],
      [-0.25, 0.9],
      [0.2, 1.25],
      [-0.1, 1.45],
    ].forEach(([u, z], i) => {
      const p = lens.point(vec(cx + (px * u!) / 0.45, cy + (py * u!) / 0.45, z!));
      ctx.fillStyle = holds[i]!;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 0.035 * lens.height, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.globalAlpha = 1;
  }

  private drawProp(a: Actor, prop: Exclude<Prop, null>, hands: readonly Point[], lift: number) {
    const { ctx, ink } = this;
    const s = this.scale();
    const lens = this.lens(a.x, a.y);
    const fx = Math.cos(a.heading);
    const fy = Math.sin(a.heading);
    const r = 0.075 * s;
    // A ball at his feet rolls the way he runs, once round a stride, and stops with him.
    const front = this.point(a.x + fx, a.y + fy);
    const rolled = { x: (front.x - lens.origin.x) / s, y: (front.y - lens.origin.y) / s, angle: 2 * Math.PI * a.phase };
    ctx.globalAlpha = a.opacity;
    switch (prop) {
      case "soccer": {
        // At his feet; on the move, a touch ahead of him.
        const ahead = a.speed > 0.3 ? 0.32 : 0.22;
        const p = lens.point(vec(fx * ahead - fy * 0.08, fy * ahead + fx * 0.08, 0.065));
        drawBall(ctx, p, r, [], ink, a.opacity, rolled);
        break;
      }
      case "juggle": {
        const settled = a.arrived && a.speed < 0.3 && !this.still;
        const up = settled ? Math.abs(Math.sin(this.time * JUGGLE)) : 0;
        const p = lens.point(vec(fx * 0.2 - fy * 0.06, fy * 0.2 + fx * 0.06, 0.065 + up * 0.5 + (settled ? 0.16 : 0)));
        if (settled) drawShadow(ctx, lens.point(vec(fx * 0.2 - fy * 0.06, fy * 0.2 + fx * 0.06, 0)), r * (1 - up * 0.4), shadow(ink, 0.5));
        // Kept up with a little backspin: once round a touch.
        drawBall(ctx, p, r, [], ink, a.opacity, settled ? { x: 1, y: 0, angle: -2 * JUGGLE * this.time } : rolled);
        break;
      }
      case "basketball": {
        const bounce = Math.abs(Math.sin(this.time * 5.5 + a.seed));
        const p = lens.point(vec(fx * 0.18 - fy * 0.16, fy * 0.18 + fx * 0.16, 0.08 + bounce * 0.42));
        const ground = lens.point(vec(fx * 0.18 - fy * 0.16, fy * 0.18 + fx * 0.16, 0));
        drawShadow(ctx, ground, r * 0.9, shadow(ink, 0.6));
        drawBasketball(ctx, p, r * 1.15, { dark: ink.dark });
        break;
      }
      case "baseball": {
        const hand = hands[1] ?? hands[0];
        if (hand) drawBaseball(ctx, { x: hand.x, y: hand.y - lift * s }, r * 0.7, { dark: ink.dark, held: true });
        break;
      }
      case "football": {
        const [h0, h1] = hands;
        if (h0 && h1) {
          ctx.save();
          ctx.translate((h0.x + h1.x) / 2, (h0.y + h1.y) / 2 - lift * s);
          ctx.rotate(-0.5);
          ctx.fillStyle = "#8a4b22";
          ctx.strokeStyle = ink.dark ? "rgb(0 0 0 / 0.5)" : "rgb(0 0 0 / 0.35)";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.ellipse(0, 0, r * 1.25, r * 0.75, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }
        break;
      }
      case "esports": {
        // A headset's glow round his head: the one thing a CS2 player carries.
        const head = lens.point(vec(0, 0, 1.0));
        ctx.strokeStyle = a.member.kit.accent ?? "#ff9f0a";
        ctx.lineWidth = Math.max(1.5, 0.03 * s);
        ctx.beginPath();
        ctx.arc(head.x, head.y - lift * s, 0.13 * s, Math.PI * 1.05, Math.PI * 1.95);
        ctx.stroke();
        break;
      }
      case "climbing":
        break;
    }
    ctx.globalAlpha = 1;
  }

  private drawTags(a: Actor) {
    const { ctx, ink } = this;
    const label = a.member.label ?? (a.wave > 0.05 ? a.member.name : null);
    if (a.opacity <= 0.01 || (!label && !a.crest)) return;
    const s = this.scale();
    const lens = this.lens(a.x, a.y);
    const reveal = a.arrived ? 1 : clamp(1 - a.speed / 1.5, 0, 1);
    ctx.globalAlpha = a.opacity * reveal;
    if (a.crest?.complete && a.crest.naturalWidth > 0) {
      const head = lens.point(vec(0, 0, 1.45));
      const size = 0.5 * s;
      ctx.drawImage(a.crest, head.x - size / 2, head.y - size, size, size);
    }
    if (label) {
      const foot = this.point(a.x, a.y);
      const size = clamp(0.2 * s, 10, 13);
      ctx.font = `600 ${size}px ${FONT}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      const width = ctx.measureText(label).width;
      const y = foot.y + 0.16 * s;
      if (!a.member.label) ctx.globalAlpha = a.opacity * reveal * a.wave;
      ctx.fillStyle = ink.dark ? "rgb(30 30 34 / 0.82)" : "rgb(255 255 255 / 0.86)";
      const padX = size * 0.6;
      const h = size * 1.55;
      ctx.beginPath();
      ctx.roundRect(foot.x - width / 2 - padX, y, width + padX * 2, h, h / 2);
      ctx.fill();
      ctx.fillStyle = ink.dark ? "rgb(255 255 255 / 0.9)" : "rgb(0 0 0 / 0.82)";
      ctx.fillText(label, foot.x, y + (h - size) / 2 - size * 0.04);
    }
    ctx.globalAlpha = 1;
  }
}

/** A team's kit from its colors alone (the welcome has no opponent to clash with). */
export function teamKit(color: string | null | undefined, alternate: string | null | undefined): Uniform {
  const c = color ? `#${color.replace(/^#/, "")}` : "#8e8e93";
  const alt = alternate ? `#${alternate.replace(/^#/, "")}` : null;
  // A near-white or near-black first color reads as the halo or the shadow: take the alternate for the head.
  const [r, g, b] = hexRGB(c);
  const light = (r * 299 + g * 587 + b * 114) / 1000;
  return { jersey: c, cap: alt && (light > 225 || light < 25) ? alt : c, piping: light > 225 ? (alt ?? "#8e8e93") : null, accent: alt ?? c };
}
