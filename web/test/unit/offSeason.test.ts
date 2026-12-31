/**
 * Between seasons ESPN's default board and schedules are already the next
 * season's, with nothing played (seen 2026-12-30 for MLB, the WNBA and MLS):
 * results still show the season that ended, on both sides of New Year.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setFetcherOverride } from "../../src/data/http";
import { leagueWithID } from "../../src/data/leagues";
import { currentSeasonYear } from "../../src/data/results";
import { loadLeagueResults, loadTeamSeason } from "../../src/state/schedule";
import { queryClient } from "../../src/state/scores";

const side = (homeAway: string, id: string, name: string, score: string) => ({ homeAway, score: { displayValue: score }, winner: score === "4", team: { id, displayName: name, shortDisplayName: name, abbreviation: name.slice(0, 3).toUpperCase() } });
const game = {
  id: "401908046",
  date: "2026-10-29T00:00Z",
  competitions: [{ timeValid: true, status: { type: { state: "post", completed: true, name: "STATUS_FINAL", shortDetail: "Final" } }, competitors: [side("home", "30", "Rays", "1"), side("away", "8", "Brewers", "4")] }],
};
const upcoming = { id: "401917883", date: "2027-02-19T18:05Z", competitions: [{ timeValid: true, status: { type: { state: "pre", name: "STATUS_SCHEDULED" } }, competitors: [side("home", "8", "Brewers", "0"), side("away", "3", "Angels", "0")] }] };
const board = (start: string, end: string, events: unknown[]) => ({ leagues: [{ calendarType: "day", calendarIsWhitelist: false, calendarStartDate: start, calendarEndDate: end, calendar: [] }], events });

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-31T06:00:00Z") });
  queryClient.clear();
  setFetcherOverride(async (url) => {
    const q = new URL(url).searchParams;
    if (url.includes("/teams/")) return { events: q.get("season") === "2026" && q.get("seasontype") !== "2" ? [game] : q.has("season") || url.includes("/soccer/") ? [] : [upcoming] };
    const day = q.get("dates");
    if (!day) return board("2027-02-18T08:00Z", "2027-12-11T07:59Z", [upcoming]);
    return board("2026-02-19T08:00Z", "2026-10-30T07:59Z", day === "20261028" ? [game] : []);
  });
});
afterEach(() => {
  setFetcherOverride(null);
  queryClient.clear();
  vi.useRealTimers();
});

it("a league's results open on the last season's latest day", async () => {
  const page = await loadLeagueResults(leagueWithID("mlb")!, null, null);
  expect(page.ok).toBe(true);
  expect(page.items.map((i) => i.id)).toEqual(["espn-401908046"]);
  expect(page.selected).toBe("d:2026-10-28");
});

it("a team's results are the last season's, named as it", async () => {
  const page = await loadTeamSeason({ id: "espn-baseball-8", name: "Brewers", logo: null, league: "mlb" } as never, null, 50, false);
  expect(page.season).toMatchObject({ season: "2026", isCurrent: false, played: 1, won: 1 });
});

it("a club whose own list is empty shows its last season", async () => {
  const page = await loadTeamSeason({ id: "espn-soccer-8", name: "LAFC", logo: null, league: "usa.1" } as never, null, 50, false);
  expect(page.season).toMatchObject({ season: "2026", isCurrent: false, played: 1 });
});

it("seasons inside one calendar year don't turn over at New Year", () => {
  const newYear = { year: 2027, month: 1, day: 1 };
  expect(currentSeasonYear("baseball", "mlb", newYear)).toBe(2026);
  expect(currentSeasonYear("basketball", "wnba", newYear)).toBe(2026);
  expect(currentSeasonYear("soccer", "usa.1", newYear)).toBe(2026);
  expect(currentSeasonYear("basketball", "nba", newYear)).toBe(2027);
  expect(currentSeasonYear("soccer", "eng.1", newYear)).toBe(2026);
  expect(currentSeasonYear("football", "nfl", newYear)).toBe(2026);
  expect(currentSeasonYear("baseball", "mlb", { year: 2027, month: 4, day: 1 })).toBe(2027);
});
