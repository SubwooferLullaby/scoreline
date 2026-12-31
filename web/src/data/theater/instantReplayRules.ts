/**
 * What each sport shows again, and when its ball is dead (CHOREOGRAPHY
 * §5.6.4: big plays only): the rules `InstantReplays` runs on. Basketball
 * and soccer play on after most of these, so they wait for a stoppage;
 * football and baseball stop between plays by nature.
 */
import { ordinal } from "../format";
import type { DiamondClip } from "../mlb/baseballClips";
import type { HoopsClip } from "./basketballClips";
import { periodWords } from "./basketballFlow";
import { made, posterized, type BasketballScene } from "./basketballScene";
import type { GridClip } from "./footballClips";
import type { ReplayMoment, ReplayRules } from "./instantReplay";
import type { PitchClip } from "./soccerClips";
import { scored } from "./soccerScene";
import type { TheaterClip } from "./theaterClips";

/** The last flash of a kind, in the script's time. */
const lastFlash = (flashes: readonly { readonly beat: string; readonly at: number }[], beat: string): number | null => flashes.findLast((f) => f.beat === beat)?.at ?? null;

/** Shown again once the headline's gone and the play has had its three seconds after it was over (a catch runs on to the tackle). */
const moment = (clip: TheaterClip, at: number | null, headline: number | null | undefined, words: string): ReplayMoment | null =>
  at == null ? null : { at, over: Math.max(headline ?? 0, Math.max(at, clip.decisive ?? 0) + 3), words };

/** Seconds left on a period's clock ("1:58", "34.2"). */
function secondsLeft(clock: string): number | null {
  const parts = clock.split(":").map(Number);
  if (parts.length === 0 || parts.some((n) => !Number.isFinite(n))) return null;
  return parts.reduce((sum, n) => sum * 60 + n, 0);
}

/** A basket that took the lead in the last two minutes of the fourth or overtime. */
function goAhead(s: BasketballScene): boolean {
  const left = secondsLeft(s.clock);
  if (!made(s) || s.offense == null || (s.period ?? 0) < 4 || left == null || left > 120) return false;
  const lead = s.offense === "top" ? s.top - s.bottom : s.bottom - s.top;
  return lead > 0 && lead - s.points <= 0;
}

/** What a basketball play is shown again as, or null. */
export function basketballReplay(s: BasketballScene): string | null {
  if (s.kind === "freeThrow") return null;
  if (s.kind === "block") return "BLOCK";
  if (!made(s)) return null;
  if (s.buzzer) return "BUZZER-BEATER";
  if (posterized(s)) return "POSTERIZED";
  if (s.andOne) return "AND-ONE";
  if (s.dunk) return "DUNK";
  return goAhead(s) ? "GO-AHEAD BASKET" : null;
}

const HOOPS_STOPS: ReadonlySet<string> = new Set(["substitution", "timeout", "periodEnd", "challenge", "foul", "violation"]);

export const HOOPS_REPLAYS: ReplayRules<HoopsClip> = {
  angles: ["reverse", "tight"],
  follow: { weight: 0.8 },
  live: (clip) => clip.scene != null && !HOOPS_STOPS.has(clip.scene.kind),
  moment(clip) {
    const words = clip.kind === "replay" && clip.scene ? basketballReplay(clip.scene) : null;
    return words == null ? null : moment(clip, clip.decisive, clip.script.banner?.until, words);
  },
  dead(told) {
    // Who came in doesn't start play again, or stop it.
    const s = told.findLast((c) => c.scene != null && c.scene.kind !== "substitution")?.scene;
    if (!s) return null;
    switch (s.kind) {
      case "timeout":
        return { words: "TIMEOUT" };
      case "periodEnd":
        return { words: periodWords(s.period ?? 0, s.final, s.top === s.bottom) };
      case "challenge":
        return { words: s.review ? "REVIEW" : "CHALLENGE" };
      case "foul":
        // To the line: a long wait. A foul on the floor is thrown straight in.
        return s.trip != null || s.call?.kind === "shooting" || s.call?.kind === "flagrant" || s.call?.kind === "technical" ? { words: null } : null;
      case "freeThrow":
        // Between the shots of a trip.
        return (s.attempt ?? 1) < (s.attempts ?? 1) ? { words: null } : null;
      default:
        return made(s) && s.andOne ? { words: null } : null;
    }
  },
};

const FOOTBALL_STOPS = {
  timeout: "TIMEOUT",
  official: "OFFICIAL TIMEOUT",
  twoMinuteWarning: "TWO-MINUTE WARNING",
  halftime: "HALFTIME",
  endOfGame: "FINAL",
} as const;

export const GRID_REPLAYS: ReplayRules<GridClip> = {
  angles: ["reverse", "tight"],
  follow: { weight: 0.8 },
  live: (clip) => clip.scene != null,
  moment(clip) {
    const s = clip.scene;
    if (!s || s.penalty?.noPlay) return null;
    const { banner, flashes } = clip.script;
    const caught = lastFlash(flashes, "catchBall");
    if (s.scoring === "touchdown") {
      const m = moment(clip, clip.decisive, banner?.until, "TOUCHDOWN");
      return m && { ...m, when: (ball) => ball.y <= 0 || ball.y >= 300 };
    }
    if (s.kind.type === "interception") return moment(clip, caught ?? clip.decisive, banner?.until, "INTERCEPTION");
    if (s.kind.type === "fumble" && s.sackers.length > 0) return moment(clip, clip.decisive, banner?.until, "SACK-FUMBLE");
    if (s.kind.type === "pass" && s.yards >= 20) return moment(clip, caught ?? clip.decisive, banner?.until, `${s.yards}-YARD CATCH`);
    return null;
  },
  dead(told) {
    const last = told.at(-1);
    const stop = last?.stoppage;
    if (stop) return { words: stop.kind === "endOfPeriod" ? `END OF ${ordinal(stop.period ?? 1).toUpperCase()}` : FOOTBALL_STOPS[stop.kind] };
    return { words: last?.scene?.review ? "REVIEW" : null };
  },
};

const SOCCER_STOPS: Readonly<Record<string, string | null>> = {
  injury: "INJURY",
  delay: "DELAY",
  varCheck: "VAR CHECK",
  halftime: "HALF TIME",
  fullTime: "FULL TIME",
  substitution: null,
  card: null,
};

export const PITCH_REPLAYS: ReplayRules<PitchClip> = {
  angles: ["tight", "reverse"],
  follow: { weight: 0 },
  live: (clip) => clip.scene != null,
  moment(clip) {
    const s = clip.scene;
    if (!s || s.review === "overturned") return null;
    const over = Math.max(0, ...clip.script.banners.map((b) => b.until));
    if (scored(s)) return moment(clip, clip.decisive, over, s.outcome === "ownGoal" ? "OWN GOAL" : "GOAL");
    return s.shot.penalty && s.outcome === "saved" ? moment(clip, clip.decisive, over, "PENALTY SAVED") : null;
  },
  dead(told) {
    const last = told.at(-1);
    if (last?.scene) return scored(last.scene) && last.scene.review !== "overturned" ? { words: null } : null;
    const event = last?.idle?.event?.kind.type;
    const words = event == null ? undefined : SOCCER_STOPS[event];
    return words === undefined ? null : { words };
  },
};

export const DIAMOND_REPLAYS: ReplayRules<DiamondClip> = {
  // The ballpark never turns: closer in.
  angles: ["tight"],
  follow: { weight: 0.6, view: true },
  live: (clip) => clip.beat?.kind.kind === "pitch" || clip.beat?.kind.kind === "play",
  moment(clip) {
    const s = clip.scene;
    if (clip.kind !== "play" || !s) return null;
    const { banner, flashes } = clip.script;
    if (s.kind.type === "homeRun") return moment(clip, clip.decisive, banner?.until, "HOME RUN");
    // A runner, not a batter struck out there.
    if (s.runners.some((r) => r.from > 0 && r.end.kind === "out" && r.end.at === 0)) return moment(clip, lastFlash(flashes, "out") ?? clip.decisive, banner?.until, "OUT AT HOME");
    if (s.effort === "diving" && s.runners.some((r) => r.from === 0 && r.end.kind === "out")) return moment(clip, lastFlash(flashes, "out") ?? lastFlash(flashes, "catchBall") ?? clip.decisive, banner?.until, "DIVING CATCH");
    return null;
  },
  dead(told) {
    const k = told.at(-1)?.beat?.kind;
    switch (k?.kind) {
      case "timeout":
        return { words: "TIMEOUT" };
      case "moundVisit":
        return { words: "MOUND VISIT" };
      case "pitchingChange":
        return { words: "PITCHING CHANGE" };
      case "review":
        return { words: "REVIEW" };
      case "inningBreak":
        return { words: `${k.middle ? "MID" : "END"} ${ordinal(k.inning).toUpperCase()}` };
      default:
        return { words: null };
    }
  },
};
