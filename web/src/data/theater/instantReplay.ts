/**
 * Instant replays (CHOREOGRAPHY §5.6.4; web only): a big play shown again
 * while the ball is dead, in slow motion and from another angle. Nothing is
 * staged for it: the plans that drew the play are kept (`ReplayFilm`) and
 * sampled again, so the replay is what was on screen. The live world runs on
 * underneath, and the way back needs no catch-up.
 *
 * Pure: a sport says which clips are worth it and when its ball is dead
 * (`ReplayRules`, instantReplayRules.ts); `InstantReplays` decides when one
 * begins and ends; the stage (directedStage.ts) draws it.
 */
import type { FieldPoint } from "../mlb/theaterField";
import { TheaterCurve, type PTime } from "./theaterEngine";
import { PlanChain, type BakedPlan } from "./theaterPlanChain";
import type { ClipPlacement, TheaterClip } from "./theaterClips";
import type { FrameScratch } from "./theaterFrameScratch";

/** From behind the play, or closer in than the live camera was. */
export type ReplayAngle = "reverse" | "tight";

/** A clip worth seeing again: its big moment, and when its telling (the headline) is over, in the clip's seconds. */
export interface ReplayMoment {
  readonly at: number;
  readonly over: number;
  /** What it was, for the tag when no stoppage has a name ("TOUCHDOWN"). */
  readonly words: string;
  /**
   * The ball where the moment is (over the goal line). The man drawn can get
   * there a second or so after his script has him there, his run kept to a
   * man's speed: the replay turns on what was seen.
   */
  readonly when?: (ball: FieldPoint) => boolean;
}

/** The longest a drawn moment is looked for after its script's, seconds. */
const LATE = 2;

/** When the ball's where the moment is on the film; the script's own time without one. */
function seenAt<Clip extends TheaterClip>(chain: PlanChain<Clip>, moment: PTime, when: ReplayMoment["when"]): PTime {
  if (!when) return moment;
  for (let t = moment; t <= moment + LATE; t += 0.05) {
    const ball = chain.ball(t);
    if (ball && when(ball)) return t;
  }
  return moment;
}

export interface ReplayRules<Clip extends TheaterClip> {
  readonly angles: readonly ReplayAngle[];
  /**
   * How far the replay's camera leans from the live framing to the ball (0…1):
   * the live one leads the play and leaves room for its headline, which from
   * behind is the wrong way. `view`: the sport's camera is in view units
   * (height counted in y), not on the ground.
   */
  readonly follow: { readonly weight: number; readonly view?: boolean };
  /** Whether a clip is the ball in play (a snap, a pitch, a shot), which a replay never covers. */
  live(clip: Clip): boolean;
  /** The clip's big moment, or null: not a play to show again. */
  moment(clip: Clip): ReplayMoment | null;
  /** Whether the ball is dead after the plays `told` (the newest last), and the stoppage's name if it has one. */
  dead(told: readonly Clip[]): { readonly words: string | null } | null;
}

/** The replay's pace: 2.5 s up to the moment, the 1.8 s around it at half speed, 0.6 s after. */
export const ReplayPace = {
  before: 2.5,
  slow: 0.9,
  after: 0.6,
  rate: 0.5,
  /** The wipe in, and out. */
  stinger: 0.35,
  /** Dead time to spare after it. */
  spare: 1.0,
  /** A play this old isn't shown again. */
  stale: 60,

  /** How long it's on screen. */
  get length(): number {
    return this.before - this.slow + (2 * this.slow) / this.rate + this.after;
  },

  /** Seconds from the moment (negative: before it), `elapsed` seconds into the replay. */
  at(elapsed: number): number {
    const slowFrom = this.before - this.slow;
    const slowFor = (2 * this.slow) / this.rate;
    if (elapsed <= slowFrom) return elapsed - this.before;
    if (elapsed <= slowFrom + slowFor) return -this.slow + (elapsed - slowFrom) * this.rate;
    return Math.min(this.slow + (elapsed - slowFrom - slowFor), this.slow + this.after);
  },
};

/** The plans that drew the last few seconds, kept past the chain's own letting go. */
export class ReplayFilm<Clip extends TheaterClip> {
  private kept: readonly BakedPlan<Clip>[] = [];

  /** Takes in the chain as it is now; what's more than `behind` seconds old goes. */
  add(chain: PlanChain<Clip>, T: PTime, behind = ReplayPace.before + ReplayPace.slow + ReplayPace.after + 1): void {
    const first = chain.plans[0];
    if (!first) return;
    const plans = [...this.kept.filter((p) => p.start < first.start - 1e-9), ...chain.plans];
    while (plans.length > 1 && plans[1]!.start <= T - behind) plans.shift();
    this.kept = plans;
  }

  clear(): void {
    this.kept = [];
  }

  /** The plans that drew from `from` to `until`, or null if they don't reach back that far or T jumped in between. */
  cut(from: PTime, until: PTime): PlanChain<Clip> | null {
    const plans = this.kept.filter((p, i) => p.start < until && (this.kept[i + 1]?.start ?? Infinity) > from);
    if (!plans[0] || plans[0].start > from || plans.some((p) => p.plan.declared && p.start > from)) return null;
    return PlanChain.of(plans);
  }
}

/** A replay on screen. */
export interface RunningReplay<Clip extends TheaterClip> {
  readonly chain: PlanChain<Clip>;
  /** The theater's time of its big moment. */
  readonly moment: PTime;
  readonly angle: ReplayAngle;
  readonly follow: ReplayRules<Clip>["follow"];
  readonly words: string;
  /** Wall time it began (the wipe in) and when the wipe out begins. */
  readonly began: PTime;
  ends: PTime;
}

interface Candidate<Clip extends TheaterClip> {
  readonly play: string;
  readonly chain: PlanChain<Clip>;
  readonly moment: PTime;
  readonly ready: PTime;
  readonly words: string;
}

/** What it reads of the director. */
export interface ReplaySource<Clip extends TheaterClip> {
  readonly chain: PlanChain<Clip>;
  /** When (on the theater's time) the next live ball the timeline knows of begins, or null: none known. */
  nextLive(wall: PTime): PTime | null;
}

const told = <Clip extends TheaterClip>(p: ClipPlacement<Clip>): PTime => p.offset + (p.clip.decisive ?? 0);

/** Picks each big play up as it's told, and says when to show it again. */
export class InstantReplays<Clip extends TheaterClip> {
  private readonly film = new ReplayFilm<Clip>();
  private candidate: Candidate<Clip> | null = null;
  private readonly seen = new Set<string>();
  private shown = 0;
  /** The theater's time since which everything drawn was drawn for the eye (off screen the plans carry no strides). */
  private since: PTime = Infinity;
  running: RunningReplay<Clip> | null = null;

  constructor(private readonly rules: ReplayRules<Clip>) {}

  /** The theater went out of sight: what was filmed and what was showing are gone. */
  hide(): void {
    this.film.clear();
    this.candidate = null;
    this.running = null;
    this.since = Infinity;
  }

  /**
   * Looks again (a splice, the clock, a wake it asked for): begins a replay,
   * cuts one short, and answers with the theater's time to look next (null:
   * nothing to wait for).
   */
  update(source: ReplaySource<Clip>, T: PTime, wall: PTime): PTime | null {
    const { chain } = source;
    if (chain.isEmpty) return null;
    // Its first second back in view is drawn on a plan made while it was away.
    if (this.since === Infinity) this.since = T + 1;
    this.film.add(chain, T);
    const placements = this.placements(chain);
    this.pick(placements, T);
    let next = source.nextLive(wall) ?? Infinity;
    // What the plan has to tell, whatever its time in the data (a touchdown's try has none of its own).
    for (const p of placements) if (p.play != null && told(p) > T && this.rules.live(p.clip)) next = Math.min(next, Math.max(p.offset + p.clip.still, p.start));
    const room = next - T;
    const running = this.running;
    if (running) {
      // The ball's about to be live: back to it.
      const latest = wall + Math.max(room - ReplayPace.stinger, 0);
      if (latest < running.ends) running.ends = latest;
      return null;
    }
    const c = this.candidate;
    // The next big moment to come, so the film is cut before it's let go.
    let wake = Infinity;
    for (const p of placements) {
      const m = p.play != null && !this.seen.has(p.play) ? this.rules.moment(p.clip) : null;
      const cut = m ? p.offset + m.at + (m.when ? LATE : 0) + ReplayPace.slow + ReplayPace.after + 0.05 : Infinity;
      if (cut > T) wake = Math.min(wake, cut);
    }
    if (c) {
      if (T - c.moment > ReplayPace.stale) this.candidate = null;
      else if (T < c.ready) wake = Math.min(wake, c.ready);
      else {
        const dead = this.rules.dead(placements.filter((p) => p.play != null && told(p) <= T).map((p) => p.clip));
        if (dead && room >= ReplayPace.length + ReplayPace.stinger + ReplayPace.spare) {
          const angles = this.rules.angles;
          this.running = {
            chain: c.chain,
            moment: c.moment,
            angle: angles[this.shown % angles.length]!,
            follow: this.rules.follow,
            words: `REPLAY · ${dead.words ?? c.words}`,
            began: wall,
            ends: wall + ReplayPace.length,
          };
          this.shown += 1;
          this.candidate = null;
          return null;
        }
        // Not now: when the next play has been told, the ball may be dead.
        for (const p of placements) if (p.play != null && told(p) > T) wake = Math.min(wake, told(p) + 0.05);
      }
    }
    return Number.isFinite(wake) ? wake : null;
  }

  /** Ended (its wipe out done). */
  finish(): void {
    this.running = null;
  }

  /** The placements in charge, oldest first, a plan's until the next takes over. */
  private placements(chain: PlanChain<Clip>): ClipPlacement<Clip>[] {
    const out: ClipPlacement<Clip>[] = [];
    chain.plans.forEach((plan, i) => {
      const until = chain.plans[i + 1]?.start ?? Infinity;
      for (const p of plan.plan.placements) {
        if (!(p.start < until)) continue;
        // Carried on from the plan before: the newer copy.
        const k = p.play == null ? -1 : out.findIndex((q) => q.play === p.play);
        if (k >= 0) out.splice(k, 1);
        out.push(p);
      }
    });
    return out;
  }

  private pick(placements: readonly ClipPlacement<Clip>[], T: PTime): void {
    for (const p of placements) {
      if (p.play == null || this.seen.has(p.play)) continue;
      const m = this.rules.moment(p.clip);
      if (!m) continue;
      const moment = p.offset + m.at;
      const until = moment + (m.when ? LATE : 0) + ReplayPace.slow + ReplayPace.after;
      if (!(until <= T)) continue;
      this.seen.add(p.play);
      const from = moment - ReplayPace.before;
      const chain = from >= this.since ? this.film.cut(from, until) : null;
      if (chain) this.candidate = { play: p.play, chain, moment: seenAt(chain, moment, m.when), ready: Math.max(p.offset + m.over, until), words: m.words };
    }
  }
}

/** What a frame is drawn from: the chain live, or a replay's with its angle. */
export interface FrameView<Clip extends TheaterClip> {
  readonly chain: PlanChain<Clip>;
  readonly replay: RunningReplay<Clip> | null;
}

/** How much closer the tight angle is, and the reverse one. */
const CLOSER: Readonly<Record<ReplayAngle, number>> = { tight: Math.log(0.72), reverse: Math.log(0.86) };

/** Seconds either side the camera's view of the ball is averaged over: it pans, never snaps. */
const PAN = [-0.6, -0.4, -0.2, 0, 0.2, 0.4, 0.6] as const;

/** Where the ball is about T, smoothed, in the camera's own units; null: out of sight. */
function ballAbout<Clip extends TheaterClip>(chain: PlanChain<Clip>, T: PTime, view: boolean): { x: number; y: number } | null {
  let x = 0;
  let y = 0;
  let n = 0;
  for (const d of PAN) {
    const b = chain.ball(T + d);
    if (!b) continue;
    x += b.x;
    y += view ? b.y * 0.5 + b.z * 0.82 : b.y;
    n += 1;
  }
  return n > 0 ? { x: x / n, y: y / n } : null;
}

/** The world at T into the scratch, through the replay's camera when it's one: the frame drawn is otherwise the live painter's. */
export function sampleView<Clip extends TheaterClip>(view: FrameView<Clip>, T: PTime, scratch: FrameScratch): void {
  view.chain.sample(T, scratch);
  const replay = view.replay;
  if (!replay) return;
  const { camera } = scratch;
  const { weight, view: flat = false } = replay.follow;
  const ball = weight > 0 ? ballAbout(replay.chain, T, flat) : null;
  if (ball) {
    camera.x += (ball.x - camera.x) * weight;
    camera.y += (ball.y - camera.y) * weight;
  }
  camera.z += CLOSER[replay.angle];
  if (replay.angle === "reverse") camera.w += Math.PI;
}

/** How far across the stinger's wipe is at `u` of its time. */
export const stingerSweep = (u: number): number => TheaterCurve.inOut(Math.min(Math.max(u, 0), 1));
