/**
 * The round balls, drawn as the football is (drawFootball.ts `leather`): lit
 * from above, ringed (the white ones in dark alone) so they read on grass, on
 * hardwood and on any jersey, lifted off the man who holds one by a small shadow, and
 * marked as the sport marks them. The markings are lines on a sphere, turned
 * with the ball's flight and drawn where they face us; the light stays on top.
 *
 * A ball is 2 to 6 points in radius, so each drops the detail its size can't
 * hold, counted in the screen's own pixels (`pixels`). Drawn every frame: the lines are laid out once, turned in
 * place, and nothing here is kept between frames.
 */
import { easeValue, type Ease, type Point } from "../../../../data/mlb/theaterField";
import { hsb, rgba } from "../../mlb/theater/theaterInk";

type Ctx = CanvasRenderingContext2D;

// MARK: - The turn

/** How far a ball has turned (radians), rolling the way (x, y) points on screen; less than nothing is backspin. */
export interface BallTurn {
  readonly x: number;
  readonly y: number;
  readonly angle: number;
}

/**
 * A ball's turn at t on its flight between two spots on screen, at about
 * `rate` turns a second, slowing as the flight does. Always whole turns, so it
 * leaves one hand and lands in the next as it's held, without a jump. Slower
 * than life where life would strobe.
 */
export function flightTurn(flight: { readonly start: number; readonly end: number; readonly ease?: Ease }, t: number, from: Point, to: Point, rate: number): BallTurn {
  const seconds = flight.end - flight.start;
  const along = seconds > 0 ? easeValue(flight.ease ?? "linear", (t - flight.start) / seconds) : 1;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const d = Math.hypot(dx, dy);
  const angle = 2 * Math.PI * Math.round(seconds * rate) * along;
  return d > 0.5 ? { x: dx / d, y: dy / d, angle } : { x: 1, y: 0, angle };
}

// MARK: - The markings, on a unit sphere (x right, y down, z toward us)

type Vec3 = readonly [number, number, number];
/** Points on the sphere, x y z after x y z. */
type Line = Float64Array;

const unit = ([x, y, z]: Vec3): Vec3 => {
  const l = Math.hypot(x, y, z);
  return [x / l, y / l, z / l];
};

/** A closed line round the ball, `n` steps of it, tipped to how the ball sits at rest: about x, then y, then in the picture's plane. */
function loop(n: number, at: (u: number) => Vec3, [tx, ty, tz]: Vec3): Line {
  const line = new Float64Array((n + 1) * 3);
  for (let i = 0; i <= n; i++) {
    let [x, y, z] = unit(at((i / n) * 2 * Math.PI));
    [y, z] = [y * Math.cos(tx) - z * Math.sin(tx), y * Math.sin(tx) + z * Math.cos(tx)];
    [x, z] = [x * Math.cos(ty) + z * Math.sin(ty), z * Math.cos(ty) - x * Math.sin(ty)];
    [x, y] = [x * Math.cos(tz) - y * Math.sin(tz), x * Math.sin(tz) + y * Math.cos(tz)];
    line.set([x, y, z], i * 3);
  }
  return line;
}

/** A basketball's ribs: two rings crossing, and a curve on either side bowed in toward them. */
const COURT_REST: Vec3 = [0.3, 0.38, -0.42];
const COURT_RINGS = [loop(40, (u) => [0, Math.cos(u), Math.sin(u)], COURT_REST), loop(40, (u) => [Math.cos(u), 0, Math.sin(u)], COURT_REST)];
const COURT_SIDES = [-1, 1].map((side) =>
  loop(
    40,
    (u) => {
      const open = 0.8 - 0.16 * Math.cos(2 * u);
      return [side * Math.cos(open), Math.sin(open) * Math.cos(u), Math.sin(open) * Math.sin(u)];
    },
    COURT_REST,
  ),
);

/** A baseball's one seam, winding round it as the two pieces of its cover meet. */
const SEAM = loop(
  72,
  (u) => {
    const a = 0.44;
    const polar = Math.PI / 2 - (Math.PI / 2 - a) * Math.cos(2 * u);
    const round = u + a * Math.sin(4 * u);
    return [Math.sin(polar) * Math.cos(round), Math.sin(polar) * Math.sin(round), Math.cos(polar)];
  },
  [0, 0, 0.4],
);

/** A soccer ball's twelve black panels: the middles, their corners, and the seams from each corner to the next panel's. */
const PITCH_REST: Vec3 = [0.3, 0.25, 0.2];
const PANELS = (() => {
  const g = (1 + Math.sqrt(5)) / 2;
  const middles: Vec3[] = [];
  for (const a of [-1, 1]) for (const b of [-g, g]) middles.push([0, a, b], [a, b, 0], [b, 0, a]);
  const near = (m: Vec3) => middles.filter((o) => Math.abs(Math.hypot(o[0] - m[0], o[1] - m[1], o[2] - m[2]) - 2) < 0.01);
  const toward = (m: Vec3, o: Vec3, k: number): Vec3 => [m[0] + (o[0] - m[0]) * k, m[1] + (o[1] - m[1]) * k, m[2] + (o[2] - m[2]) * k];
  const at = (points: readonly Vec3[]) => loop(points.length, (u) => points[Math.round((u / (2 * Math.PI)) * points.length) % points.length]!, PITCH_REST);
  return {
    faces: middles.map((m) => {
      const n = unit(m);
      // The corners in order round the panel.
      const [first] = near(m);
      const side = unit([first![0] - m[0], first![1] - m[1], first![2] - m[2]]);
      const cross: Vec3 = [n[1] * side[2] - n[2] * side[1], n[2] * side[0] - n[0] * side[2], n[0] * side[1] - n[1] * side[0]];
      const turn = (o: Vec3) => Math.atan2(o[0] * cross[0] + o[1] * cross[1] + o[2] * cross[2], o[0] * side[0] + o[1] * side[1] + o[2] * side[2]);
      return { middle: at([m]), corners: at(near(m).sort((a, b) => turn(a) - turn(b)).map((o) => toward(m, o, 1 / 3))) };
    }),
    seams: middles.flatMap((m) => near(m).filter((o) => middles.indexOf(o) > middles.indexOf(m)).map((o) => at([toward(m, o, 1 / 3), toward(m, o, 2 / 3)]))),
  };
})();

/** The turn in hand, as a matrix by rows (written by `face` before each ball's markings, read as they're drawn). */
const M = new Float64Array(9);

/** Sets the turn: about the line across the way it rolls. */
function face(turn: BallTurn | null): void {
  const x = turn ? -turn.y : 0;
  const y = turn ? turn.x : 0;
  const c = turn ? Math.cos(turn.angle) : 1;
  const s = turn ? Math.sin(turn.angle) : 0;
  const k = 1 - c;
  M[0] = c + x * x * k;
  M[1] = x * y * k;
  M[2] = y * s;
  M[3] = x * y * k;
  M[4] = c + y * y * k;
  M[5] = -x * s;
  M[6] = -y * s;
  M[7] = x * s;
  M[8] = c;
}

const depth = (l: Line, i: number) => M[6]! * l[i]! + M[7]! * l[i + 1]! + M[8]! * l[i + 2]!;

/** Adds the parts of a line that face us to the path (the pen's width set first). */
function trace(ctx: Ctx, line: Line, p: Point, r: number): void {
  // Kept inside the outline, half its width in.
  r -= ctx.lineWidth / 2;
  let on = false;
  for (let i = 0; i < line.length; i += 3) {
    const facing = depth(line, i) > 0;
    if (facing) {
      const x = p.x + r * (M[0]! * line[i]! + M[1]! * line[i + 1]! + M[2]! * line[i + 2]!);
      const y = p.y + r * (M[3]! * line[i]! + M[4]! * line[i + 1]! + M[5]! * line[i + 2]!);
      if (on) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    }
    on = facing;
  }
}

/** Adds a panel to the path, what's round the edge of the ball folded onto its outline; `grow` widens it about its middle. */
function panel(ctx: Ctx, middle: Line, corners: Line, p: Point, r: number, grow: number): void {
  for (let i = 0; i < corners.length - 3; i += 3) {
    const a = middle[0]! + (corners[i]! - middle[0]!) * grow;
    const b = middle[1]! + (corners[i + 1]! - middle[1]!) * grow;
    const c = middle[2]! + (corners[i + 2]! - middle[2]!) * grow;
    let x = M[0]! * a + M[1]! * b + M[2]! * c;
    let y = M[3]! * a + M[4]! * b + M[5]! * c;
    const z = M[6]! * a + M[7]! * b + M[8]! * c;
    const flat = Math.hypot(x, y);
    if (flat > 0 && (z < 0 || flat > 1)) {
      x /= flat;
      y /= flat;
    }
    if (i === 0) ctx.moveTo(p.x + r * x, p.y + r * y);
    else ctx.lineTo(p.x + r * x, p.y + r * y);
  }
  ctx.closePath();
}

// MARK: - What every ball shares, the football too

/** The ring round a ball's outline (the path in hand): dark against the ball, light outside it. */
export function ringBall(ctx: Ctx, dark: boolean): void {
  ctx.strokeStyle = dark ? "rgb(255 255 255 / 0.4)" : "rgb(255 255 255 / 0.9)";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.strokeStyle = dark ? "rgb(0 0 0 / 0.6)" : "rgb(0 0 0 / 0.5)";
  ctx.lineWidth = 0.9;
  ctx.stroke();
}

/** A held ball's shadow on the man: how far below it, and its shade. */
export const liftBelow = (r: number) => Math.max(r * 0.35, 0.8);
export const liftShade = (dark: boolean) => (dark ? "rgb(0 0 0 / 0.45)" : "rgb(0 0 0 / 0.25)");

/** A ball's radius in the canvas's own pixels: what decides how much of its markings would read. */
const pixels = (ctx: Ctx, r: number) => r * ctx.getTransform().a;

/** A marking comes in between two sizes, 0…1, so it never pops as the camera pushes in. */
const between = (px: number, from: number, to: number) => Math.min(Math.max((px - from) / (to - from), 0), 1);

/** Strokes the path in hand at a part of the canvas's own alpha. */
function strokeAt(ctx: Ctx, color: string, alpha: number): void {
  const whole = ctx.globalAlpha;
  ctx.globalAlpha = whole * alpha;
  ctx.strokeStyle = color;
  ctx.lineCap = "butt";
  ctx.lineJoin = "round";
  ctx.stroke();
  ctx.globalAlpha = whole;
}

function disc(ctx: Ctx, x: number, y: number, r: number): void {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, 2 * Math.PI);
}

/** A cover lit from above: its shade at the top and at the foot, in the dark and in the light. */
interface Cover {
  /** White already: it stands out on any dark by itself, and a light ring would only blur it on pale ground. */
  readonly white: boolean;
  readonly dark: readonly [string, string];
  readonly light: readonly [string, string];
}

const cover = (dark: readonly [number, number, number][], light: readonly [number, number, number][]): Cover => {
  const css = (c: readonly [number, number, number][]) => [rgba(hsb(...c[0]!), 1), rgba(hsb(...c[1]!), 1)] as const;
  return { white: dark[0]![1] < 0.1, dark: css(dark), light: css(light) };
};

/** The ball without its markings: the shadow when it's held, the ring, the cover. */
function round(ctx: Ctx, p: Point, r: number, { white, dark, light }: Cover, isDark: boolean, held: boolean): void {
  if (held) {
    disc(ctx, p.x, p.y + liftBelow(r), r);
    ctx.fillStyle = liftShade(isDark);
    ctx.fill();
  }
  disc(ctx, p.x, p.y, r);
  if (white) {
    ctx.strokeStyle = isDark ? "rgb(0 0 0 / 0.5)" : "rgb(0 0 0 / 0.55)";
    ctx.lineWidth = 1.3;
    ctx.stroke();
  } else ringBall(ctx, isDark);
  const [top, foot] = isDark ? dark : light;
  const fill = ctx.createLinearGradient(0, p.y - r, 0, p.y + r);
  fill.addColorStop(0.15, top);
  fill.addColorStop(1, foot);
  ctx.fillStyle = fill;
  ctx.fill();
}

// MARK: - The balls

export interface BallLook {
  readonly dark: boolean;
  /** In a man's hands: a small shadow lifts it off him. */
  readonly held?: boolean;
  /** How far it has turned (none: at rest). */
  readonly turn?: BallTurn | null;
}

const COURT = cover([[0.075, 0.72, 1], [0.045, 0.85, 0.7]], [[0.075, 0.74, 0.96], [0.045, 0.86, 0.62]]);

const RIBS = "rgb(38 14 4 / 0.78)";

/** A basketball: orange leather and its black ribs, the side ones once there's room between them. */
export function drawBasketball(ctx: Ctx, p: Point, r: number, { dark, held = false, turn = null }: BallLook): void {
  round(ctx, p, r, COURT, dark, held);
  const px = pixels(ctx, r);
  const rings = between(px, 2.3, 3);
  const sides = between(px, 3.6, 4.6);
  if (!(rings > 0)) return;
  face(turn);
  ctx.lineWidth = Math.max(r * 0.12, 0.5);
  ctx.beginPath();
  for (const ring of COURT_RINGS) trace(ctx, ring, p, r);
  strokeAt(ctx, RIBS, rings);
  if (!(sides > 0)) return;
  ctx.beginPath();
  for (const side of COURT_SIDES) trace(ctx, side, p, r);
  strokeAt(ctx, RIBS, sides);
}

const HIDE = cover([[0.12, 0.02, 1], [0.1, 0.07, 0.88]], [[0.12, 0.02, 1], [0.1, 0.07, 0.9]]);

/** A baseball: white hide and its red seam, once it reads as a line and not a blush. */
export function drawBaseball(ctx: Ctx, p: Point, r: number, { dark, held = false, turn = null }: BallLook): void {
  round(ctx, p, r, HIDE, dark, held);
  const seam = between(pixels(ctx, r), 3.5, 4.6);
  if (!(seam > 0)) return;
  face(turn);
  ctx.lineWidth = Math.max(r * 0.15, 0.5);
  ctx.beginPath();
  trace(ctx, SEAM, p, r);
  strokeAt(ctx, "rgb(200 30 38 / 0.9)", seam);
}

const PITCH = cover([[0.6, 0, 1], [0.6, 0.04, 0.86]], [[0.6, 0, 1], [0.6, 0.04, 0.88]]);

/** A soccer ball: white, its black panels (fewer and a touch large when it's small), the seams between them once they'd show. */
export function drawSoccerBall(ctx: Ctx, p: Point, r: number, { dark, held = false, turn = null }: BallLook): void {
  round(ctx, p, r, PITCH, dark, held);
  const px = pixels(ctx, r);
  face(turn);
  const seams = between(px, 7, 9);
  if (seams > 0) {
    ctx.lineWidth = Math.max(r * 0.05, 0.4);
    ctx.beginPath();
    for (const seam of PANELS.seams) trace(ctx, seam, p, r);
    strokeAt(ctx, "rgb(30 32 38 / 0.45)", seams);
  }
  ctx.beginPath();
  const grow = 1.2 - 0.15 * between(px, 4, 7);
  // Small, only the panels that face us: the ones at its edge would grey it all over. Each opens as it turns in.
  const facing = 0.6 - 0.85 * between(px, 2, 5.5);
  for (const { middle, corners } of PANELS.faces) {
    const open = between(depth(middle, 0), facing, facing + 0.15);
    if (open > 0) panel(ctx, middle, corners, p, r, grow * open);
  }
  ctx.fillStyle = "rgb(24 26 32 / 0.94)";
  ctx.fill();
}
