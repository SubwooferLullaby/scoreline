/**
 * The leagues' playoff trees (data/playoffs.ts), from recordings of whole
 * postseasons: the NFL's 2025, the NBA's and WNBA's 2026, college football's
 * 2025 and its 2026 partway; and what they show before a field is set.
 */
import { describe, expect, it } from "vitest";
import { bracketLayout, hasTeam, readingOrder, type Bracket, type BracketMatch } from "../../src/data/brackets";
import type { JSONValue } from "../../src/data/json";
import { loadPlayoffs, nbaBracket, nflBracket, parseSeeds, wnbaBracket } from "../../src/data/playoffs";
import { leagueBracket } from "../../src/data/schedule";
import { fixture, replay } from "./fixtures";

type Recording = { boards: JSONValue[]; standings: JSONValue };
const recorded = fixture("playoffs.json") as unknown as Record<"nfl" | "nflAhead" | "nba" | "nbaAhead" | "wnba", Recording>;
const NOW = Date.parse("2026-12-31T06:00:00Z");

const rounds = (b: Bracket): BracketMatch[][] => {
  const layout = bracketLayout(b);
  return b.rounds.map((_, n) => readingOrder(layout).filter((id) => layout.slots[id]!.column === n).map((id) => b.matches[id]!));
};
const codes = (m: BracketMatch) => `${m.top?.abbreviation ?? "TBD"}-${m.bottom?.abbreviation ?? "TBD"}`;
const seeds = (m: BracketMatch) => [m.top?.seed ?? null, m.bottom?.seed ?? null];
/** Every decided matchup's winner plays in the matchup its line leads to. */
function followsWinners(b: Bracket) {
  for (const m of Object.values(b.matches)) {
    for (const f of m.feeders) {
      const from = b.matches[f]!;
      if (!from.winner) continue;
      expect(hasTeam(m, (from.winner === "top" ? from.top : from.bottom)!.id), `${codes(from)} to ${codes(m)}`).toBe(true);
    }
  }
}
/** A board with its later rounds unplayed. */
const until = (boards: JSONValue[], keep: (headline: string) => boolean): JSONValue[] =>
  (boards as { events: { competitions: { notes: { headline: string }[] }[] }[] }[]).map((b) => ({ events: b.events.filter((e) => keep(e.competitions[0]!.notes[0]?.headline ?? "")) })) as unknown as JSONValue[];

describe("the NFL", () => {
  const parse = parseSeeds(recorded.nfl.standings);

  it("a whole postseason: reseeded lines, every winner carried to the Super Bowl", () => {
    const b = nflBracket(recorded.nfl.boards, parse, NOW)!;
    expect(rounds(b).map((r) => r.length)).toEqual([6, 4, 2, 1]);
    followsWinners(b);
    // Denver, the top seed, drew Buffalo (6), who had won at Jacksonville: the line comes from that game.
    const denver = rounds(b)[1]!.find((m) => m.top?.abbreviation === "DEN")!;
    expect(denver.feeders.map((f) => codes(b.matches[f]!))).toEqual(["JAX-BUF"]);
    const final = b.matches[b.finalID]!;
    expect([codes(final), final.topScore, final.bottomScore, final.winner]).toEqual(["NE-SEA", 13, 29, "bottom"]);
    expect(final.note).toContain("Super Bowl LX");
    expect(b.projected).toBe(false);
  });

  it("with the Wild Card over and the next round not listed, the top seed gets the lowest left", () => {
    const b = nflBracket(until(recorded.nfl.boards, (h) => h.includes("Wild Card")), parse, NOW)!;
    expect(rounds(b)[1]!.map(codes)).toEqual(["DEN-BUF", expect.stringMatching(/NE|HOU/), "SEA-SF", expect.stringMatching(/CHI|LAR/)]);
    followsWinners(b);
  });

  it("before the Wild Card, today's seeds, and no line anyone could be wrong about", () => {
    const b = nflBracket(recorded.nflAhead.boards, parseSeeds(recorded.nflAhead.standings), NOW)!;
    expect(b.projected).toBe(true);
    expect(rounds(b)[0]!.map(seeds)).toEqual([[4, 5], [2, 7], [3, 6], [4, 5], [2, 7], [3, 6]]);
    expect(rounds(b)[1]!.map((m) => [m.top?.seed ?? null, m.bottom, m.loose])).toEqual([[1, null, true], [null, null, true], [1, null, true], [null, null, true]]);
    expect(b.matches[b.finalID]!.note).toContain("Super Bowl LXI");
  });

  it("early in a season there's nothing to draw", () => {
    expect(nflBracket([], { ...parse, played: 3 }, NOW)).toBeNull();
  });
});

describe("the NBA", () => {
  it("a whole postseason: series won, East over West, the regular season's meetings left out", () => {
    const b = nbaBracket(recorded.nba.boards, parseSeeds(recorded.nba.standings), NOW)!;
    expect(rounds(b).map((r) => r.map(codes))).toEqual([
      ["DET-ORL", "CLE-TOR", "BOS-PHI", "NY-ATL", "OKC-PHX", "LAL-HOU", "SA-POR", "DEN-MIN"],
      ["DET-CLE", "PHI-NY", "OKC-LAL", "SA-MIN"],
      ["CLE-NY", "OKC-SA"],
      ["NY-SA"],
    ]);
    followsWinners(b);
    const final = b.matches[b.finalID]!;
    expect([final.topScore, final.bottomScore, final.winner, final.note]).toEqual([4, 1, "top", "NY wins 4–1"]);
    expect(rounds(b)[0]!.map(seeds).slice(0, 4)).toEqual([[1, 8], [4, 5], [2, 7], [3, 6]]);
  });

  it("midway, a team that's through waits in the next round", () => {
    const b = nbaBracket(until(recorded.nba.boards, (h) => h.includes("1st Round")), parseSeeds(recorded.nba.standings), NOW)!;
    expect(rounds(b)[1]!.map(codes)).toEqual(["DET-CLE", "PHI-NY", "OKC-LAL", "SA-MIN"]);
    expect(rounds(b)[1]!.every((m) => m.topScore == null && m.href == null)).toBe(true);
  });

  it("the Play-In, as it was played: 7 and 8 for the seventh seed, then the loser for the eighth", () => {
    const b = nbaBracket(recorded.nba.boards, parseSeeds(recorded.nba.standings), NOW)!;
    expect(b.extra.map((x) => [x.title, codes(x.match), x.match.winner, seeds(x.match)[0]])).toEqual([
      ["East · 7 vs. 8", "PHI-ORL", "top", null],
      ["East · 9 vs. 10", "CHA-MIA", "top", null],
      ["East · For the 8th Seed", "ORL-CHA", "top", null],
      ["West · 7 vs. 8", "PHX-POR", "bottom", null],
      ["West · 9 vs. 10", "LAC-GS", "bottom", null],
      ["West · For the 8th Seed", "PHX-GS", "top", null],
    ]);
    const early = nbaBracket(until(recorded.nba.boards, (h) => h.includes("7th Place")), parseSeeds(recorded.nba.standings), NOW)!;
    expect(codes(early.extra[2]!.match)).toBe("ORL-TBD");
  });

  it("before the playoffs, today's seeds", () => {
    const b = nbaBracket([], parseSeeds(recorded.nbaAhead.standings), NOW)!;
    expect(b.projected).toBe(true);
    expect(rounds(b)[0]!.map(seeds)).toEqual([[1, 8], [4, 5], [2, 7], [3, 6], [1, 8], [4, 5], [2, 7], [3, 6]]);
    expect(b.extra.slice(0, 3).map((x) => seeds(x.match))).toEqual([[7, 8], [9, 10], [null, null]]);
  });
});

describe("the WNBA", () => {
  it("a whole postseason, its halves read from the semifinals", () => {
    const b = wnbaBracket(recorded.wnba.boards)!;
    expect(rounds(b).map((r) => r.length)).toEqual([4, 2, 1]);
    followsWinners(b);
    const final = b.matches[b.finalID]!;
    expect([codes(final).split("-").sort(), final.note]).toEqual([["ATL", "GS"], "GS wins 4–3"]);
  });

  it("before the semifinals are set, claims no path", () => {
    const b = wnbaBracket(until(recorded.wnba.boards, (h) => h.startsWith("First Round")))!;
    expect(rounds(b)[1]!.map((m) => [m.top, m.bottom, m.loose])).toEqual([[null, null, true], [null, null, true]]);
  });
});

describe("the College Football Playoff", () => {
  const load = async (year: number) => (await loadPlayoffs("college-football", year, replay([[/week=999&dates=/, fixture(`playoffs-cfp-${year}.json`)]]), NOW)).bracket!;

  it("draws a finished season's tree by seed", async () => {
    const b = await load(2025);
    expect(rounds(b).map((r) => r.map(seeds))).toEqual([
      [[8, 9], [5, 12], [7, 10], [6, 11]],
      [[1, 9], [4, 5], [2, 10], [3, 6]],
      [[1, 5], [10, 6]],
      [[1, 10]],
    ]);
    followsWinners(b);
    const final = b.matches[b.finalID]!;
    expect([codes(final), final.topScore, final.bottomScore, final.winner]).toEqual(["IU-MIA", 27, 21, "top"]);
    // The home side at ESPN was Ole Miss: the tree's sides, scores and winner turn together.
    const semi = rounds(b)[2]![1]!;
    expect([semi.top?.abbreviation, semi.topScore, semi.bottomScore, semi.winner]).toEqual(["MIA", 31, 27, "top"]);
  });

  it("partway, puts who's through in the next round, and the other semifinal in the other half", async () => {
    const b = await load(2026);
    expect(rounds(b)[2]!.map((m) => [codes(m), m.topScore])).toEqual([["TBD-TBD", null], ["UTAH-TBD", null]]);
    expect(rounds(b)[2]!.map((m) => m.note?.split(" · ")[1])).toEqual(["Capital One Orange Bowl", "Allstate Sugar Bowl"]);
    const rose = rounds(b)[1]![1]!;
    expect([seeds(rose), rose.topScore, rose.winner, rose.href]).toEqual([[4, 5], null, null, "/game/espn-401874321?league=college-football"]);
    expect(rose.note).toMatch(/ · Rose Bowl$/);
  });

  it("has no tree until the field is set", async () => {
    expect((await loadPlayoffs("college-football", 2027, replay([[/week=999/, { events: [] }]]), NOW)).bracket).toBeNull();
  });
});

it("each league shows this season's bracket, or the last one's until the next begins", () => {
  const year = (league: string, day: string) => (leagueBracket(league, Date.parse(`${day}T12:00:00`))!.source as { year: number }).year;
  expect([year("nfl", "2026-12-30"), year("nfl", "2027-02-10"), year("nfl", "2027-09-10")]).toEqual([2026, 2026, 2027]);
  expect([year("nba", "2026-12-30"), year("nba", "2027-06-10"), year("nba", "2027-10-25")]).toEqual([2027, 2027, 2028]);
  expect([year("wnba", "2026-12-30"), year("wnba", "2027-09-30")]).toEqual([2026, 2027]);
  expect([year("mlb", "2027-01-05"), year("mlb", "2027-10-05")]).toEqual([2026, 2027]);
  expect(leagueBracket("eng.1", NOW)).toBeNull();
});
