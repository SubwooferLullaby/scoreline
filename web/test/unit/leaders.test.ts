/** League leaders (data/leaders.ts), from recordings of ESPN's boards on December 30, 2026. */
import { describe, expect, it } from "vitest";
import { hasLeaders, parseLeaders, type LeagueLeaders } from "../../src/data/leaders";
import { leagueWithID } from "../../src/data/leagues";
import type { JSONValue } from "../../src/data/json";
import { proxyPath } from "../../shared/upstreams";
import { fixture } from "./fixtures";

const recorded = fixture("leaders.json") as unknown as Record<"nfl" | "nba" | "mlb" | "epl", JSONValue>;
const read = (key: keyof typeof recorded, id: string) => parseLeaders(recorded[key], leagueWithID(id)!);
const top = (l: LeagueLeaders, title: string) => {
  const list = l.groups.flatMap((g) => g.lists).find((x) => x.title === title)!;
  return list.leaders.slice(0, 2).map((x) => [x.rank, x.player.name, x.team, x.value]);
};

describe("league leaders", () => {
  it("each sport's categories, in groups", () => {
    expect(read("nfl", "nfl").groups.map((g) => [g.title, g.lists.length])).toEqual([["Passing", 2], ["Rushing", 2], ["Receiving", 3], ["Defense", 3]]);
    expect(read("nba", "nba").groups.map((g) => [g.title, g.lists.length])).toEqual([["Per Game", 6], ["Shooting", 3]]);
    expect(read("epl", "eng.1").groups.map((g) => g.lists.map((x) => x.title))).toEqual([["Goals", "Assists"]]);
    expect([read("nba", "nba").season, read("epl", "eng.1").season, read("mlb", "mlb").season]).toEqual(["2026-27", "2026-27", "2026"]);
  });

  it("writes each number as its sport does, not as ESPN's text has it", () => {
    expect(top(read("nfl", "nfl"), "Passing Yards")[0]).toEqual([1, "Jordan Love", "GB", "4,147"]);
    expect(top(read("nba", "nba"), "Points")[0]).toEqual([1, "Luka Doncic", "LAL", "36.2"]);
    // ESPN sends this one as a fraction, rounded to "0.5".
    expect(top(read("nba", "nba"), "3-Point %")[0]![3]).toBe("46.7%");
    // ESPN's text here is the player's whole stat line.
    const mlb = read("mlb", "mlb");
    expect(top(mlb, "Batting Average")[0]![3]).toBe(".316");
    expect(top(mlb, "OPS")[0]![3]).toBe("1.033");
    expect(top(mlb, "Earned Run Average")[0]![3]).toBe("1.80");
  });

  it("a tie shares its rank", () => {
    expect(top(read("mlb", "mlb"), "Home Runs")).toEqual([[1, "Kyle Schwarber", "PHI", "45"], [1, "Pete Crow-Armstrong", "CHC", "45"]]);
  });

  it("nothing for a season that hasn't begun, and no such page for sports without leaders", () => {
    expect(parseLeaders({}, leagueWithID("nba")!).groups).toEqual([]);
    expect(["cs2", "ifsc"].map((id) => hasLeaders(leagueWithID(id)!))).toEqual([false, false]);
  });

  it("goes through the Worker's list", () => {
    expect(() => proxyPath("https://site.api.espn.com/apis/site/v3/sports/basketball/nba/leaders")).not.toThrow();
  });
});
