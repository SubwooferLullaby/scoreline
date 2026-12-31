/**
 * The basketball theater on the choreography engine, while the page
 * broadcasts the game (BasketballTheater.swift `BasketballDirectedStage`):
 * the broadcast's timeline and clock say what's told and when; the director
 * places today's scripts at their plays' anchors and splices every hand-off
 * (nothing cuts, nothing crossfades); frames come at the plan's tiers on the
 * theater's time, only while the court is seen (directedStage.ts). Over the
 * court, as today: the broadcast tag, the heartbeat, the names over the men,
 * the court's turn on hover, a marquee's celebration.
 *
 *     <BasketballDirected source={broadcast} cues={cues} teams={teams} kits={kits} palette={palette} names={names} homeName="UTAH" eventId={id} />
 */
import { useEffect, useMemo } from "react";
import type { Teams } from "../../../../data/liveFeeds/basketball";
import { dress, solid, type TheaterKits } from "../../../../data/mlb/theaterTeams";
import type { Side } from "../../../../data/models";
import type { TeamPalette } from "../../../../data/teamColors";
import { HoopsSport, type HoopsFacts } from "../../../../data/theater/basketballClips";
import { statusBetween, statusDuring, type Said } from "../../../../data/theater/basketballFlow";
import type { BasketballScene } from "../../../../data/theater/basketballScene";
import { Hoops } from "../../../../data/theater/basketballScript";
import { basketballCast, BasketballCelebration, type BasketballBurst } from "../../../../data/theater/basketballTheater";
import { TheaterDirector } from "../../../../data/theater/theaterDirector";
import { theaterLabels, type HitFigure, type TheaterPerson } from "../../../../data/theater/theaterNames";
import { NO_PEOPLE } from "../../../../data/theater/theaterPeople";
import { sampleView } from "../../../../data/theater/instantReplay";
import { HOOPS_REPLAYS } from "../../../../data/theater/instantReplayRules";
import { inCharge } from "../../../../data/theater/theaterPlanChain";
import type { BroadcastTheaterSource } from "../../../../data/theater/theaterSource";
import type { TheaterCues } from "../../../../data/theater/theaterView";
import { useSettings } from "../../../../state/settings";
import { useColorScheme } from "../../../../state/theme";
import { useChartMoment } from "../../core/moments";
import { saidKey, TheaterFlipButton, TheaterHeartbeat, TheaterStatusTag, useSaid, useTheaterFlip } from "../../core/theater/TheaterStatus";
import { accentOf, drawBursts, stageBurstEnd, TheaterType, teamPalette, type Size, type StageBurst } from "../../core/theater/theaterKit";
import styles from "../../core/theater/TheaterWell.module.css";
import { useDirectedStage } from "../../core/theater/useDirectedStage";
import { useCues, useDirected, useDirector, useHeard } from "../../core/theater/useDirected";
import { useReducedMotion } from "../../core/useMedia";
import { theaterInk } from "../../mlb/theater/theaterInk";
import { hoopsFrame } from "./directedCourt";
import { drawBasketballFrame, drawCourt, HoopProjection, layoutLabels, type BasketballTeams, type Labels, type Paint } from "./drawBasketball";
import { useSlideDirected } from "../../core/scoringSlides";

export interface BasketballDirectedProps {
  readonly source: BroadcastTheaterSource;
  readonly cues?: TheaterCues | null;
  /** Who's playing (the lane's teams). */
  readonly teams: Teams;
  readonly kits: TheaterKits;
  readonly palette: TeamPalette;
  /** The teams as the tag names them ("SPURS BALL"). */
  readonly names: { readonly top: string; readonly bottom: string };
  /** The home team's name, at center court. */
  readonly homeName: string;
  readonly eventId: string;
  readonly people?: Readonly<Record<string, TheaterPerson>>;
  /** When the lane last brought a play (epoch ms): the heartbeat counts from it. */
  readonly heard?: number | null;
  /** A game held up says so over anything else, in ESPN's words ("Rain Delay"): TheaterStatus.holding. */
  readonly holding?: string | null;
}

/** An instant replay's: the play without its type. */
const NO_LABELS: Labels = { stamp: null, banner: null };

const hoopsFacts = (teams: Teams, flipped: boolean): HoopsFacts => ({
  topIsHome: teams.topIsHome,
  flipped,
  topID: teams.topID,
  bottomID: teams.bottomID,
  topName: teams.topName,
  bottomName: teams.bottomName,
});

export default function BasketballDirected({ source, cues: givenCues = null, teams, kits, palette, names, homeName, eventId, people = NO_PEOPLE, heard: given = null, holding = null }: BasketballDirectedProps) {
  const [flipped, flip] = useTheaterFlip(eventId);
  const facts = hoopsFacts(teams, flipped);
  const director = useDirector(() => new TheaterDirector(HoopsSport, facts), eventId);
  // The slides read the plan's scoring cues (the page's, or the theater's own).
  const cues = useCues(givenCues);
  useDirected(director, source, facts, cues);
  useSlideDirected("court", cues);
  const scheme = useColorScheme();
  const level = useSettings((s) => s.celebrationLevel);
  const reduceMotion = useReducedMotion();
  const moment = useChartMoment("court");
  const { well, canvas, stage, nameTags, scratch, shown, height } = useDirectedStage(director, HOOPS_REPLAYS);
  const [said, report] = useSaid<Said | null>(null, saidKey);
  const heard = useHeard(source, given);

  const dressed = useMemo(
    () => dress(kits, scheme),
    [kits, scheme],
  );
  const teamsBy = useMemo((): Record<Side, BasketballTeams> => ({ top: { offense: dressed.top, defense: dressed.bottom }, bottom: { offense: dressed.bottom, defense: dressed.top } }), [dressed]);
  // The paint in the home team's color, its name at center court.
  const paint: Paint = useMemo(
    () => ({ color: solid(teams.topIsHome ? palette.top : palette.bottom, scheme), name: homeName.toUpperCase(), three: Hoops.three }),
    [teams.topIsHome, palette.top, palette.bottom, scheme, homeName],
  );
  const ink = useMemo(() => theaterInk(scheme), [scheme]);
  const tagLabels = useMemo(
    () => theaterLabels(kits, scheme, names),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [kits, scheme, names.top, names.bottom],
  );

  useEffect(() => {
    // The type, laid out once per clip, size and point.
    let labels: { key: unknown; size: string; value: Labels } | null = null;
    let bursts: { key: string; value: readonly StageBurst[] } | null = null;
    /** The last play told before the court between plays on screen (the stoppage its tag keeps saying). */
    const context = (): BasketballScene | null => {
      const charge = inCharge(director.chain, scratch);
      if (!charge) return null;
      for (let i = charge.placement; i >= 0; i--) {
        const scene = charge.baked.plan.placements[i]!.clip.scene;
        if (scene && scene.kind !== "substitution") return scene;
      }
      return null;
    };
    stage.current?.update((ctx, size: Size, pt, view, T, primary = true) => {
      const { chain } = view;
      sampleView(view, T, scratch);
      const drawn = hoopsFrame(chain, scratch, size);
      if (!drawn) return;
      const { clip, t, world } = drawn;
      const script = clip.script;
      const teamsNow = teamsBy[script.side ?? "top"];
      const h = new HoopProjection(size, world.camera, world.yaw);
      if (view.replay) {
        drawCourt(ctx, h, ink, paint);
        drawBasketballFrame(ctx, h, { script, t, teams: teamsNow, ink, labels: NO_LABELS, tags: null, world });
        if (primary) report({ text: view.replay.words, side: null });
        return;
      }
      // What the tag says: the play being told (as today's stage words it), else the court between plays after the last.
      const scene = clip.scene;
      const told: Said | null = scene ? statusDuring({ scene, group: [], covers: [], skipped: 0 }, script, t, names) : statusBetween(context(), clip.rest, names);
      const saying: Said | null = holding ? { text: holding, side: null } : told;
      // The names: the clip in charge's cast, as the engine's men play it.
      const baked = chain.plans[scratch.plan]!;
      const placement = baked.plan.placements[drawn.placement]!;
      const cast = shown.castFor(`${baked.start}#${drawn.placement}|${flipped}`, placement.cast, () => basketballCast(script, scene, people, `${placement.play ?? "rest"}|${flipped}`));
      const hits = (): HitFigure[] =>
        world.figures.flatMap((f) => {
          if (!(f.opacity > 0.01)) return [];
          const lens = h.lens(f.at);
          return [{ index: f.index, ground: lens.origin, height: lens.height }];
        });

      const tags = primary ? nameTags.frame(cast, tagLabels, { status: saying?.text ?? null, flip: true, heartbeat: heard != null ? "trailing" : null }, hits) : null;
      if (labels?.key !== clip || labels.size !== `${size.width}x${size.height}|${pt}`) {
        labels = { key: clip, size: `${size.width}x${size.height}|${pt}`, value: layoutLabels(ctx, scene, script, teamsNow, ink, size, pt) };
      }
      drawCourt(ctx, h, ink, paint);
      drawBasketballFrame(ctx, h, { script, t, teams: teamsNow, ink, labels: labels.value, tags, world });
      // A marquee's celebration: the page's moment for this play, its bursts on the clip's time.
      if (clip.kind === "replay" && scene && moment?.id === scene.id) {
        const key = `${scene.id}|${size.height}|${level}|${reduceMotion}`;
        if (bursts?.key !== key) bursts = { key, value: BasketballCelebration.theater(moment, scene, script, level, reduceMotion, size.height) };
        if (bursts.value.length > 0) {
          const end = Math.max(...bursts.value.map(stageBurstEnd));
          if (primary && end > t) stage.current?.keepAwake(performance.now() + (end - t) * 1000);
          const color = (side: Side | null) => (side == null || side === script.side ? accentOf(teamsNow.offense, ink) : accentOf(teamsNow.defense, ink));
          drawBursts(ctx, bursts.value, t, (p) => h.at(p), TheaterType.bannerOrigin(size, pt), (b) => teamPalette(color((b as BasketballBurst).side ?? null), ink), size);
        }
      }
      if (primary) report(saying);
    }, reduceMotion);
  }, [director, stage, report, scratch, shown, teamsBy, paint, ink, names, flipped, people, tagLabels, nameTags, heard, holding, moment, level, reduceMotion]);

  return (
    <div ref={well} className={styles.well} data-theater="basketball" data-directed="">
      <canvas ref={canvas} className={styles.canvas} aria-hidden="true" />
      <TheaterStatusTag tag={said?.text ?? null} tint={said?.side ? (said.side === "top" ? (kits.top.color ?? null) : (kits.bottom.color ?? null)) : null} height={height} />
      <TheaterHeartbeat updated={heard} source="ESPN" />
      <TheaterFlipButton surface="court" flipped={flipped} onFlip={flip} />
    </div>
  );
}
