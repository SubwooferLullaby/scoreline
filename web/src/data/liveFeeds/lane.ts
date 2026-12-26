/**
 * What every live lane is (LiveFeeds.swift): something the page looks
 * through again and again, one look at a time, and hears from when a look
 * changed something (`subscribe`, `version`: made for
 * `useSyncExternalStore`). Each sport's feed says what a look reads.
 */
import type { Fetcher } from "../http";

/**
 * A live feed's looks while its page is open (LiveFeeds.swift `FeedLooks`;
 * every lane keeps one). The page stops looking while its tab is hidden (or
 * its lane otherwise pauses: the computer asleep) and starts again on coming
 * back: the look that catches up on what was missed is history, as on
 * opening the page, so the theater doesn't replay the plays it missed back
 * to back. Only the newest replays, if it only just happened. (pure; tested)
 */
export class FeedLooks {
  /** Longer than the wait between looks plus a slow look's round trips (ms). */
  static readonly gap = 30_000;
  private last: number | null = null;

  /** Whether the look at `now` (epoch ms) follows on from the last one; marks it. */
  follows(now: number): boolean {
    const last = this.last;
    this.last = now;
    return last == null || now - last <= FeedLooks.gap;
  }
}

export abstract class LiveLane<Update extends { readonly signal?: AbortSignal | undefined }> {
  /** Bumped with every change the page hears of: a snapshot for `useSyncExternalStore`. */
  version = 0;
  private inflight: Promise<void> | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(protected readonly now: () => number = Date.now) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  protected emit(): void {
    this.version += 1;
    for (const listener of this.listeners) listener();
  }

  /**
   * One look. One at a time: a second caller waits for the first (an
   * abandoned page's look finishes, but commits nothing once its signal is
   * aborted).
   */
  async update(fetcher: Fetcher, options: Update): Promise<void> {
    while (this.inflight) await this.inflight.catch(() => {});
    if (options.signal?.aborted) return;
    this.inflight = this.look(fetcher, options);
    try {
      await this.inflight;
    } finally {
      this.inflight = null;
    }
  }

  /** What a look reads, and what it changes. */
  protected abstract look(fetcher: Fetcher, options: Update): Promise<void>;
}
