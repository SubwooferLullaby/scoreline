/**
 * What every directed theater's component stands on, whatever the sport: the
 * well and its canvas, the stage that draws the director's plan on it (made
 * and disposed with the director), the names over the men, and the scratch
 * its frames are sampled into. The component gives the stage its painter
 * (`stage.current?.update`) and what's worth an instant replay (`rules`).
 */
import { useEffect, useMemo, useRef, type RefObject } from "react";
import type { TheaterClip } from "../../../../data/theater/theaterClips";
import type { ReplayRules } from "../../../../data/theater/instantReplay";
import { FrameScratch } from "../../../../data/theater/theaterFrameScratch";
import { DirectedFrame } from "../../../../data/theater/theaterView";
import { DirectedStage, type DirectedSource } from "./directedStage";
import { useTheaterNames, type TheaterNames } from "./useTheaterNames";
import { useWellHeight } from "./TheaterStatus";

export interface DirectedStageParts<Clip extends TheaterClip> {
  readonly well: RefObject<HTMLDivElement | null>;
  readonly canvas: RefObject<HTMLCanvasElement | null>;
  readonly stage: RefObject<DirectedStage<Clip> | null>;
  readonly nameTags: TheaterNames;
  readonly scratch: FrameScratch;
  readonly shown: DirectedFrame;
  /** The well's height: the tag's type is sized by it. */
  readonly height: number;
}

export function useDirectedStage<Clip extends TheaterClip>(director: DirectedSource<Clip>, rules: ReplayRules<Clip>): DirectedStageParts<Clip> {
  const canvas = useRef<HTMLCanvasElement>(null);
  const well = useRef<HTMLDivElement>(null);
  const stage = useRef<DirectedStage<Clip> | null>(null);
  const nameTags = useTheaterNames(well, stage);
  const scratch = useMemo(() => new FrameScratch(), []);
  const shown = useMemo(() => new DirectedFrame(), []);
  const height = useWellHeight(well);
  useEffect(() => {
    if (!canvas.current) return;
    const s = new DirectedStage(canvas.current, director, rules);
    stage.current = s;
    return () => {
      s.dispose();
      stage.current = null;
    };
  }, [director, rules]);
  return { well, canvas, stage, nameTags, scratch, shown, height };
}
