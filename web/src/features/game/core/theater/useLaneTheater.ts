/**
 * A theater's reading of the page's live lane, kept beside it: each change
 * to the lane read as it happens, and the theater's state after it.
 */
import { useMemo, useSyncExternalStore } from "react";

/** What a theater keeps of a lane (`FootballTheaterWatch`, `SoccerTheaterWatch`). */
interface Watch<State> {
  readonly state: State;
}

interface Lane {
  readonly loaded: boolean;
  subscribe(listener: () => void): () => void;
}

class LaneFollow<State> {
  /** Whether the lane had had a complete look before this change: until then everything is history. */
  private primed = false;

  constructor(
    private readonly lane: Lane,
    private readonly watch: Watch<State>,
    /** Reads the lane into the watch; whether that changed anything. */
    private readonly read: (primed: boolean) => boolean,
  ) {
    this.process();
  }

  private process(): boolean {
    const changed = this.read(this.primed);
    this.primed = this.lane.loaded;
    return changed;
  }

  readonly subscribe = (listener: () => void) => {
    // Catch up on anything the lane said between this follower's making and React's subscribing.
    if (this.process()) listener();
    return this.lane.subscribe(() => {
      if (this.process()) listener();
    });
  };

  readonly state = () => this.watch.state;
}

const none = () => () => {};

/**
 * The state a theater's watch reads off `lane` (null: nothing to follow yet,
 * `empty`). `make` gives the watch and its reading, once per lane and `key`
 * (whatever else the reading depends on).
 */
export function useLaneTheater<L extends Lane, State>(
  lane: L | null,
  key: string,
  empty: State,
  make: (lane: L) => { readonly watch: Watch<State>; readonly read: (primed: boolean) => boolean },
): State {
  const follow = useMemo(() => {
    if (!lane) return null;
    const { watch, read } = make(lane);
    return new LaneFollow(lane, watch, read);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lane, key]);
  return useSyncExternalStore(follow ? follow.subscribe : none, follow ? follow.state : () => empty, () => empty);
}
