import { describe, expect, it } from "vitest";
import type { ScoreEvent } from "../../src/data/models";
import type { Section, TierPlan } from "../../src/data/scoreboard";
import { holdSections, holdTiers, lateLast, type ListShape } from "../../src/features/scores/held";

const events = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `g${i}` }) as unknown as ScoreEvent);
const section = (id: string, n: number, failed = false): Section => ({ id, title: id, sport: null, events: events(n), failed, liveCount: 0 });
type Prefs = Parameters<typeof holdSections>[1];
const prefs = (over: Partial<Prefs> = {}): Prefs => ({ enabledLeagues: ["eng.1", "nfl", "mlb"], followed: [], editions: [], liveFirst: false, ...over });
const shape = (sections: ListShape["sections"], leagues = ["eng.1", "nfl", "mlb"]): ListShape => ({ leagues, sections });
const drawn = (list: ReturnType<typeof holdSections>) => list.map((s) => [s.id, s.events.length, s.held.length]);

describe("the list's held places", () => {
  it("gives every followed league its place before any has answered", () => {
    const list = holdSections([], prefs(), null, false);
    expect(drawn(list)).toEqual([["eng.1", 0, 2], ["nfl", 0, 2], ["mlb", 0, 2]]);
    expect(list.every((s) => s.pending)).toBe(true);
  });

  it("holds as many rows as last time, and none for a league that had nothing on", () => {
    const last = shape([{ id: "eng.1", rows: ["match", "match", "match"] }, { id: "mlb", rows: ["match+"] }]);
    expect(drawn(holdSections([], prefs(), last, false))).toEqual([["eng.1", 0, 3], ["mlb", 0, 1]]);
  });

  it("seats games in their league's place as they arrive, and holds the rest", () => {
    const last = shape([{ id: "eng.1", rows: ["match"] }, { id: "nfl", rows: ["match+", "match+", "match+"] }]);
    expect(drawn(holdSections([section("nfl", 2)], prefs(), last, false))).toEqual([["eng.1", 0, 1], ["nfl", 2, 1]]);
  });

  it("holds nothing under a league that couldn't load", () => {
    expect(drawn(holdSections([section("nfl", 0, true)], prefs({ enabledLeagues: ["nfl"] }), shape([{ id: "nfl", rows: ["match"] }], ["nfl"]), false))).toEqual([["nfl", 0, 0]]);
  });

  it("keeps last time's order until every league is in, when live leagues go first", () => {
    const last = shape([{ id: "mlb", rows: ["match"] }, { id: "eng.1", rows: ["match"] }]);
    expect(holdSections([], prefs({ liveFirst: true }), last, false).map((s) => s.id)).toEqual(["mlb", "eng.1"]);
  });

  it("stays all placeholders on a first visit, whatever has arrived, until the swap", () => {
    expect(drawn(holdSections([section("nfl", 5)], prefs(), null, false))).toEqual([["eng.1", 0, 2], ["nfl", 0, 2], ["mlb", 0, 2]]);
  });

  it("seats a league that missed the swap after the ones being read", () => {
    const list = [section("eng.1", 1), section("nfl", 1), section("mlb", 1)];
    expect(lateLast(list, new Set(["eng.1"])).map((s) => s.id)).toEqual(["nfl", "mlb", "eng.1"]);
    expect(lateLast(list, new Set())).toBe(list);
  });

  it("gives everything unused back once all have answered", () => {
    expect(drawn(holdSections([section("nfl", 1)], prefs(), null, true))).toEqual([["nfl", 1, 0]]);
  });
});

describe("the tiles' held places", () => {
  const live = { tier: { kind: "live", events: [] }, tiles: [{ event: events(1)[0]!, size: "large" }], heroFirst: false } as unknown as TierPlan;

  it("holds last time's tiles, less the ones that have arrived", () => {
    const tiers = holdTiers([live], [{ kind: "live", large: 2, small: 1 }, { kind: "final", large: 0, small: 3 }], false);
    expect(tiers.map((t) => [t.tier.kind, t.held])).toEqual([["live", { large: 1, small: 1 }], ["final", { large: 0, small: 3 }]]);
  });

  it("holds none once settled, or on a first visit", () => {
    for (const tiers of [holdTiers([live], [{ kind: "live", large: 5, small: 5 }], true), holdTiers([live], null, false)])
      expect(tiers.map((t) => t.held)).toEqual([{ large: 0, small: 0 }]);
  });
});
