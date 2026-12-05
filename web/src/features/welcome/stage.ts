/**
 * The welcome's stage: a slab of turf in the theaters' dimetric view, and
 * the theaters' own figures on it (rigFigure.ts), cast by what the visitor
 * picks. A sport picked sends its player out of the tunnel at the back to a
 * spot of its own, with its ball; a team followed sends one out in that
 * team's colors, its crest over its head, and confetti in them when it gets
 * there. Unpicked, a player jogs back in. The camera eases between each
 * step's framing.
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
}

export interface StageCamera {
  /** The world point at the stage's focus. */
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

/** The turf's half width and half depth, in figure units. */
export const SLAB = { w: 6.5, d: 3.6 } as const;
/** Where players come out from and go back to: the tunnel at the back. */
const TUNNEL: Point = { x: -1.2, y: SLAB.d + 2.4 };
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
        actor.member = member;
        actor.leaving = false;
        actor.crest = crestImage(member.crest, () => this.invalidate());
        return;
      }
      // A newcomer: from the tunnel, a little apart from anyone else coming out with it. The opening cast is
      // already in place, so the first frame is alive.
      const here = this.still || this.opening;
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
      });
    });
    this.opening = false;
    this.invalidate();
  }

  /** Confetti in these colors over a player (a team followed, the last step). */
  burst(id: string, colors: readonly string[]): void {
    if (this.still) return;
    const actor = this.actors.get(id);
    if (!actor || colors.length === 0) return;
    const head = this.lens(actor.x, actor.y).point(vec(0, 0, 1.3));
    const s = this.scale();
    for (let i = 0; i < 36; i++) {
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
      if (this.still) {
        const goal = a.leaving ? 0 : 1;
        if (a.opacity !== goal) {
          a.opacity = clamp(a.opacity + (goal > a.opacity ? dt : -dt) / 0.2, 0, 1);
          moving = true;
        }
        if (a.leaving && a.opacity === 0) this.actors.delete(id);
        continue;
      }
      const goal = a.leaving ? TUNNEL : a.member.spot;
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
        a.heading = turnToward(a.heading, FACING + (a.member.prop === "baseball" ? 1.1 : 0), dt * 5);
      }
      a.phase += RigGait.cadence(a.speed / 1.1) * dt;
      // Out of the tunnel, it fades up; going back, it fades as it goes (the tunnel may be off screen).
      a.opacity = clamp(a.opacity + (a.leaving ? -dt / 0.45 : dt / 0.3), 0, 1);
      if (a.leaving && a.opacity === 0) {
        this.actors.delete(id);
        continue;
      }
      if (!a.arrived && dist <= 0.02 && !a.leaving) {
        a.arrived = true;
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

  // MARK: - Projection

  /** Points per figure unit. */
  private scale(): number {
    const { left, top, right, bottom } = this.view;
    return this.camera.zoom * Math.min(((right - left) * this.width) / 11.5, ((bottom - top) * this.height) / 6.6);
  }

  private point(x: number, y: number, z = 0): Point {
    const s = this.scale();
    const rx = x - this.camera.x;
    const ry = y - this.camera.y;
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
    this.drawSlab();
    // Further from the camera first.
    const view = (a: Actor) => -SIN * a.x + COS * a.y;
    const order = [...this.actors.values()].sort((p, q) => view(q) - view(p));
    const s = this.scale();
    for (const a of order) {
      const p = this.point(a.x, a.y);
      drawShadow(ctx, p, 0.32 * s, shadow(ink, a.opacity));
    }
    for (const a of order) this.drawActor(a);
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
    if (prop === "juggle" && a.arrived && !this.still) {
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
    } else if (a.member.cheer && a.arrived) {
      const hop = Math.max(0, Math.sin(this.time * 7 + a.seed));
      rest = mix(rest, CHEER, 0.85);
      lift = hop * 0.16;
    } else if (!this.still) {
      // Breathing: a little give at the knees, now and then.
      const breath = Math.sin(this.time * 1.6 + a.seed) * 0.008;
      rest = { ...rest, hip: vec(rest.hip.x, rest.hip.y, rest.hip.z + breath) };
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
    const figure = rigFigure(pose, a.heading, lens);
    if (lift > 0) shift(figure, 0, -lift * s);
    const prop = a.arrived || a.speed < 0.5 ? a.member.prop : a.member.prop === "basketball" || a.member.prop === "soccer" ? a.member.prop : a.member.prop === "juggle" ? "soccer" : null;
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
    ctx.globalAlpha = a.opacity;
    switch (prop) {
      case "soccer": {
        // At his feet; on the move, a touch ahead of him.
        const ahead = a.speed > 0.3 ? 0.32 : 0.22;
        const p = lens.point(vec(fx * ahead - fy * 0.08, fy * ahead + fx * 0.08, 0.065));
        drawBall(ctx, p, r, [], ink, a.opacity);
        break;
      }
      case "juggle": {
        const settled = a.arrived && !this.still;
        const up = settled ? Math.abs(Math.sin(this.time * JUGGLE)) : 0;
        const p = lens.point(vec(fx * 0.2 - fy * 0.06, fy * 0.2 + fx * 0.06, 0.065 + up * 0.5 + (settled ? 0.16 : 0)));
        if (settled) drawShadow(ctx, lens.point(vec(fx * 0.2 - fy * 0.06, fy * 0.2 + fx * 0.06, 0)), r * (1 - up * 0.4), shadow(ink, 0.5));
        drawBall(ctx, p, r, [], ink, a.opacity);
        break;
      }
      case "basketball": {
        const bounce = Math.abs(Math.sin(this.time * 5.5 + a.seed));
        const p = lens.point(vec(fx * 0.18 - fy * 0.16, fy * 0.18 + fx * 0.16, 0.08 + bounce * 0.42));
        const ground = lens.point(vec(fx * 0.18 - fy * 0.16, fy * 0.18 + fx * 0.16, 0));
        drawShadow(ctx, ground, r * 0.9, shadow(ink, 0.6));
        this.ball(p, r * 1.15, "#e8742c");
        break;
      }
      case "baseball": {
        const hand = hands[1] ?? hands[0];
        if (hand) this.ball({ x: hand.x, y: hand.y - lift * s }, r * 0.7, "#ffffff");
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

  private ball(p: Point, r: number, color: string) {
    const { ctx, ink } = this;
    ctx.fillStyle = color;
    ctx.strokeStyle = ink.dark ? "rgb(0 0 0 / 0.55)" : "rgb(0 0 0 / 0.4)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  private drawTags(a: Actor) {
    const { ctx, ink } = this;
    const { label } = a.member;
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
