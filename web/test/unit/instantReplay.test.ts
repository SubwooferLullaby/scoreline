/**
 * Instant replays (src/data/theater/instantReplay.ts; CHOREOGRAPHY §5.6.4):
 * each sport's recording played through the engine with its rules run as the
 * page's stage runs them, and the promises held on every one: a big play
 * only, once, while the ball is dead, out of the way before it's live again,
 * and every frame of it from the plans that drew the play.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DiamondClip, DiamondSport } from "../../src/data/mlb/baseballClips";
import { baseballArrivals } from "../../src/data/mlb/replayBaseball";
import { HoopsSport } from "../../src/data/theater/basketballClips";
import type { BasketballScene } from "../../src/data/theater/basketballScene";
import { gridFacts, GridSport } from "../../src/data/theater/footballClips";
import { InstantReplays, ReplayPace, type ReplayRules, type RunningReplay } from "../../src/data/theater/instantReplay";
import { basketballReplay, DIAMOND_REPLAYS, GRID_REPLAYS, HOOPS_REPLAYS, PITCH_REPLAYS } from "../../src/data/theater/instantReplayRules";
import { FOOTBALL_AHEAD, footballArrivals } from "../../src/data/theater/replayFootball";
import { soccerArrivals } from "../../src/data/theater/replaySoccer";
import { basketballArrivals, type Arrival } from "../../src/data/theater/replayTimeline";
import { PitchSport } from "../../src/data/theater/soccerClips";
import type { TheaterClip } from "../../src/data/theater/theaterClips";
import type { TheaterSport } from "../../src/data/theater/theaterDirector";
import { MotionLimits } from "../../src/data/theater/theaterEngine";
import { FrameScratch } from "../../src/data/theater/theaterFrameScratch";
import { runEngine } from "./theaterRun";

interface Shown {
  readonly words: string;
  /** Seconds into the recording it began (wall). */
  readonly at: number;
  /** How long after the play's moment. */
  readonly after: number;
  readonly angle: string;
  /** Dead time left when it was off the screen (Infinity: nothing live known). */
  readonly spare: number;
  /** The furthest a man, drawn again, is from where he was drawn the first time (field units). */
  readonly drift: number;
}

const load = (name: string) => JSON.parse(readFileSync(join(import.meta.dirname, "..", "fixtures", `directed-${name}.json`), "utf8")) as { arrivals: { at: number; play: Record<string, unknown> }[] };

/** The recording through the engine, its replays run as directedStage.ts runs them. */
function replaysOf<Clip extends TheaterClip, Play, Facts, Context>(
  sport: TheaterSport<Clip, Play, Facts, Context>,
  facts: Facts,
  arrivals: readonly Arrival[],
  rules: ReplayRules<Clip>,
  limits: MotionLimits,
  delay: number,
  options: { ahead?: number; rereads?: boolean } = {},
): Shown[] {
  const replays = new InstantReplays(rules);
  const out: Shown[] = [];
  const from = arrivals[0]!.at;
  const drawn = new Map<number, Map<number, { x: number; y: number }>>();
  const again = new FrameScratch();
  let revision = -1;
  let wake: number | null = -Infinity;
  let on: { replay: RunningReplay<Clip>; drift: number } | null = null;
  const key = (T: number) => Math.round(T * 60);
  runEngine(sport, facts, arrivals, from, arrivals.at(-1)!.at + delay, delay, limits, "replays", null, {
    ...options,
    frame: (T, chain, scratch, { wall, nextLive }) => {
      drawn.set(key(T), new Map(scratch.actors.slice(0, scratch.count).map((a) => [a.id, { x: a.x, y: a.y }])));
      const running = replays.running;
      if (running && wall >= running.ends + ReplayPace.stinger) {
        out.push({ words: running.words, at: running.began - from, after: running.began - delay - (running.moment), angle: running.angle, spare: (nextLive ?? Infinity) - T, drift: on?.drift ?? 0 });
        replays.finish();
        wake = -Infinity;
      }
      if (chain.revision !== revision || (wake != null && T >= wake)) {
        revision = chain.revision;
        wake = replays.update({ chain, nextLive: () => nextLive }, T, wall);
      }
      if (replays.running) {
        if (on?.replay !== replays.running) {
          on = { replay: replays.running, drift: 0 };
          // A touchdown turns on the ball crossing as it was drawn.
          if (on.replay.words.endsWith("TOUCHDOWN")) {
            const y = (t: number) => on!.replay.chain.ball(t)?.y ?? NaN;
            expect(y(on.replay.moment) <= 0.5 || y(on.replay.moment) >= 299.5).toBe(true);
            // And he keeps it: it isn't on the try's spot yet.
            expect(y(on.replay.moment + 1) <= 0.5 || y(on.replay.moment + 1) >= 299.5).toBe(true);
          }
        }
        const at = replays.running.moment + ReplayPace.at(wall - replays.running.began);
        replays.running.chain.sample(at, again);
        // A frame either side: the first telling's frames weren't at these exact times.
        const then = [-1, 0, 1].map((d) => drawn.get(key(at) + d));
        for (let i = 0; i < again.count; i++) {
          const a = again.actors[i]!;
          const off = then.flatMap((f) => f?.get(a.id) ?? []).map((b) => Math.hypot(a.x - b.x, a.y - b.y));
          if (off.length > 0) on.drift = Math.max(on.drift, Math.min(...off));
        }
      }
    },
  });
  return out;
}

const arrivalsOf = (name: string, read: (plays: Record<string, unknown>[], from: number, when: (id: string) => number | null) => Arrival[]) => {
  const { arrivals } = load(name);
  const when = new Map(arrivals.map((a) => [a.play.id as string, a.at]));
  return read(
    arrivals.map((a) => a.play),
    0,
    (id) => when.get(id) ?? null,
  );
};

/** Matisse Thybulle's layup at 4:16 as a dunk: the recording has no big play with a stoppage (3:51's timeout) after it. */
const dunked = (plays: Record<string, unknown>[], from: number, when: (id: string) => number | null) =>
  basketballArrivals(
    plays.map((p) => ((p.text as string).startsWith("Matisse Thybulle makes driving layup") ? { ...p, type: { id: "96", text: "Driving Dunk Shot" }, text: (p.text as string).replace("layup", "dunk") } : p)) as never,
    from,
    when,
  );

/** Sal Frelick's line-out as a home run with a man on: this recording has no big play at all (Pratt's strikeout, out at the plate, isn't one). */
const homered = (plays: Record<string, unknown>[], from: number, when: (id: string) => number | null) =>
  baseballArrivals(
    plays.map((p) => {
      if (p.id === "4019080440203050032") return { ...p, type: { text: "Home Run", abbreviation: "HR", type: "home-run" }, scoringPlay: true, scoreValue: 2, trajectory: "F", hitCoordinate: { x: 38, y: 60 } };
      if (p.id === "4019080440203990057") return { ...p, alternativeType: { text: "Home Run", abbreviation: "HR", type: "home-run" }, text: "Frelick homered to left (391 feet), Mitchell scored.", shortAlternativeText: "Sal Frelick homers to left field", scoringPlay: true, scoreValue: 2 };
      return p;
    }) as never,
    from,
    when,
  );

const RUNS: Record<string, () => Shown[]> = {
  basketball: () => replaysOf(HoopsSport, { topIsHome: false, flipped: false, topID: "13", bottomID: "9", topName: "LAL", bottomName: "GS" }, arrivalsOf("nba-401909285", dunked), HOOPS_REPLAYS, MotionLimits.basketball, 50),
  football: () => replaysOf(GridSport, gridFacts({ topIsHome: false, topID: "6", bottomID: "21", homeAbbreviation: "PHI", awayAbbreviation: "DAL" }), arrivalsOf("nfl-401873009", footballArrivals as never), GRID_REPLAYS, MotionLimits.football, 74, { ahead: FOOTBALL_AHEAD, rereads: true }),
  soccer: () => replaysOf(PitchSport, { homeTeamID: "362", flipped: false, lineups: {}, atBreak: false }, arrivalsOf("soccer-401879256", soccerArrivals as never), PITCH_REPLAYS, MotionLimits.soccer, 60),
  baseball: () => replaysOf(DiamondSport, { topID: "8", bottomID: "30", names: {}, heldUp: null }, arrivalsOf("mlb-ws3-synthetic", homered), DIAMOND_REPLAYS, DiamondClip.limits, 55),
};

/** Each recording's big plays that a stoppage follows, in order. */
const EXPECTED: Record<string, readonly string[]> = {
  basketball: ["REPLAY · TIMEOUT"],
  football: ["REPLAY · 21-YARD CATCH", "REPLAY · TOUCHDOWN", "REPLAY · 35-YARD CATCH", "REPLAY · TOUCHDOWN"],
  soccer: ["REPLAY · GOAL"],
  baseball: ["REPLAY · HOME RUN"],
};

describe("instant replays, on the recordings", () => {
  for (const [sport, run] of Object.entries(RUNS)) {
    it(sport, { timeout: 120_000 }, () => {
      const shown = run();
      expect(shown.map((r) => r.words)).toEqual(EXPECTED[sport]);
      for (const r of shown) {
        expect(r.words).toMatch(/^REPLAY · ./);
        expect(r.spare).toBeGreaterThanOrEqual(0);
        // Under a foot: a frame or two of a sprint, the times not being exactly the first telling's.
        expect(r.drift).toBeLessThan(1);
      }
    });
  }
});

describe("the replay's pace", () => {
  it("runs 2.5 s up to the moment, half speed around it, then on", () => {
    expect(ReplayPace.length).toBeCloseTo(5.8);
    expect(ReplayPace.at(0)).toBe(-2.5);
    expect(ReplayPace.at(1.6)).toBeCloseTo(-0.9);
    expect(ReplayPace.at(3.4)).toBeCloseTo(0);
    expect(ReplayPace.at(5.2)).toBeCloseTo(0.9);
    expect(ReplayPace.at(9)).toBeCloseTo(1.5);
  });
});

describe("what basketball shows again", () => {
  const basket = (over: Partial<BasketballScene>) => ({ kind: "layup", result: "make", offense: "top", top: 100, bottom: 99, points: 2, period: 4, clock: "1:12", dunk: false, andOne: false, buzzer: false, fouler: null, ...over }) as BasketballScene;
  it("a go-ahead basket only in the last two minutes, and only if it took the lead", () => {
    expect(basketballReplay(basket({}))).toBe("GO-AHEAD BASKET");
    expect(basketballReplay(basket({ clock: "2:01" }))).toBeNull();
    expect(basketballReplay(basket({ period: 3 }))).toBeNull();
    expect(basketballReplay(basket({ top: 104 }))).toBeNull();
    expect(basketballReplay(basket({ clock: "34.2", offense: "bottom", top: 99, bottom: 101 }))).toBe("GO-AHEAD BASKET");
  });
  it("a dunk or a block any time; never a free throw or a miss", () => {
    expect(basketballReplay(basket({ kind: "dunk", dunk: true, period: 1 }))).toBe("DUNK");
    expect(basketballReplay(basket({ kind: "block", result: "blocked" }))).toBe("BLOCK");
    expect(basketballReplay(basket({ kind: "freeThrow" }))).toBeNull();
    expect(basketballReplay(basket({ result: "miss", dunk: true }))).toBeNull();
  });
});
