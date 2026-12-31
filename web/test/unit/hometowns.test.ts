/**
 * Who else is from here (src/data/profiles/hometowns.ts): ESPN's roster
 * birthplaces folded into one league index, and a profile's display text
 * ("Akron, OH") matched against it.
 */
import { describe, expect, it } from "vitest";
import { aboutFacts } from "../../src/data/profiles/display";
import {
  bornYear,
  classOf,
  groupEntries,
  inSchoolTogether,
  townEntries,
  fold,
  hometownHref,
  hometownLeague,
  parsePlace,
  parseTeamIDs,
  parseTownies,
  rosterSeason,
  rosterTeam,
  sameTown,
  teamListURL,
  townieRef,
  townies,
  usesClassYears,
  yearRelation,
  type HometownIndex,
  type Townie,
} from "../../src/data/profiles/hometowns";
import { emptyBio, EMPTY_PROFILE } from "../../src/data/profiles/models";
import { fixture } from "./fixtures";

const athlete = (id: string, name: string, birthPlace: Record<string, string> | undefined, position = "WR") => ({ id, displayName: name, jersey: "1", position: { abbreviation: position }, birthPlace });

// NFL rosters come grouped by unit; NBA and MLB flat.
const NFL_ROSTER = {
  team: { id: "34", abbreviation: "HOU", location: "Houston", name: "Texans", displayName: "Houston Texans", color: "021018", logo: "https://a.espncdn.com/i/teamlogos/nfl/500/hou.png" },
  athletes: [
    { position: "offense", items: [athlete("1", "C.J. Stroud", { city: "Inland Empire", state: "CA", country: "USA" }, "QB"), athlete("2", "Jake Andrews", { city: "Millbrook", state: "AL", country: "USA" }, "C")] },
    { position: "defense", items: [athlete("3", "No Birthplace", {}), athlete("4", "Akron Ohio", { city: "Akron", state: "OH", country: "USA" })] },
  ],
};
const MLB_ROSTER = {
  team: { id: "29", location: "Arizona", name: "Diamondbacks", color: "aa182c" },
  athletes: [
    athlete("10", "Mao One", { city: "Mao", country: "Dominican Republic", displayText: "Mao, Dominican Republic" }, "SP"),
    athlete("11", "Mao Two", { city: "Mao", country: "Dominican Republic" }, "SS"),
    athlete("12", "Newmarket", { city: "Newmarket", state: "ON", country: "Canada" }, "RP"),
    athlete("13", "Akron, Other State", { city: "Akron", state: "NY", country: "USA" }, "C"),
  ],
};

function index(path: string, rosters: unknown[]): HometownIndex {
  const teams = rosters.map((r) => rosterTeam(r, path)!);
  return { teams, players: rosters.flatMap((r, i) => parseTownies(r, i)), missing: 0 };
}

describe("places", () => {
  it("folds case, accents and punctuation", () => {
    expect(fold("São Paulo")).toBe(fold("sao paulo"));
    expect(fold("St. Louis")).toBe("st louis");
    expect(fold("Coeur d'Alene")).toBe(fold("Coeur dAlene"));
  });

  it("reads ESPN's display text as a city and the region after it", () => {
    expect(parsePlace("Akron, OH")).toEqual({ city: "Akron", region: "OH" });
    expect(parsePlace("Mao, Dominican Republic")).toEqual({ city: "Mao", region: "Dominican Republic" });
    expect(parsePlace("")).toBeNull();
    expect(parsePlace(null)).toBeNull();
  });

  it("matches a town by city and its state, or its country where it has none", () => {
    const akron = { city: "Akron", state: "OH", country: "USA" };
    expect(sameTown(akron, { city: "akron", region: "OH" })).toBe(true);
    expect(sameTown(akron, { city: "Akron", region: "NY" })).toBe(false);
    expect(sameTown(akron, { city: "Akron", region: "United States" })).toBe(true);
    expect(sameTown({ city: "Mao", state: null, country: "Dominican Republic" }, { city: "Mao", region: "Dominican Republic" })).toBe(true);
    expect(sameTown({ city: "Newmarket", state: "ON", country: "Canada" }, { city: "Newmarket", region: "Canada" })).toBe(true);
  });
});

describe("a league's index", () => {
  it("lists the league's teams: the team list, or for college the FBS standings", () => {
    expect(teamListURL("football/nfl")).toBe("https://site.api.espn.com/apis/site/v2/sports/football/nfl/teams?limit=1000");
    expect(teamListURL("football/college-football")).toBe("https://site.api.espn.com/apis/v2/sports/football/college-football/standings");
    const fbs = parseTeamIDs(fixture("espn-college-standings.json"), "football/college-football");
    expect(fbs.length).toBeGreaterThan(0);
    expect(new Set(fbs).size).toBe(fbs.length);
    const teams = { sports: [{ leagues: [{ teams: [{ team: { id: "1" } }, { team: { id: "2" } }] }] }] };
    expect(parseTeamIDs(teams, "football/nfl")).toEqual(["1", "2"]);
  });

  it("keeps each rostered player with a birthplace, grouped rosters and flat", () => {
    const i = index("football/nfl", [NFL_ROSTER]);
    expect(i.players.map((p) => p.name)).toEqual(["C.J. Stroud", "Jake Andrews", "Akron Ohio"]);
    expect(i.teams[0]).toMatchObject({ id: "espn-football-34", name: "Texans", league: "nfl" });
    expect(index("baseball/mlb", [MLB_ROSTER]).players).toHaveLength(4);
  });

  it("names college teams by school", () => {
    expect(rosterTeam({ team: { id: "2", location: "Auburn", name: "Tigers" } }, "football/college-football")).toMatchObject({ id: "espn-ncaaf-2", name: "Auburn" });
  });

  it("finds everyone from the town, the player it was opened from among them", () => {
    const i = index("baseball/mlb", [MLB_ROSTER]);
    expect(townies(i, "Mao, Dominican Republic").map((p) => p.id)).toEqual(["10", "11"]);
    expect(townies(i, "Mao, Dominican Republic", "10").map((p) => p.id)).toEqual(["10", "11"]);
    expect(townies(i, "Akron, OH")).toEqual([]);
    // The profile's own roster entry says its place structured: "Newmarket, Canada" from the display text still finds it.
    expect(townies(i, "Newmarket, ON").map((p) => p.id)).toEqual(["12"]);
  });

  it("hands a link the player's team and photo", () => {
    const i = index("football/nfl", [NFL_ROSTER]);
    const ref = townieRef(i, i.players[0]!, "football/nfl");
    expect(ref).toMatchObject({ id: "1", name: "C.J. Stroud", position: "QB", team: { id: "espn-football-34" } });
    expect(ref.photo).toContain("/headshots/nfl/players/full/1.png");
  });
});

describe("the profile's link", () => {
  it("has pages for the leagues whose rosters say where players are from", () => {
    expect(hometownLeague("football/nfl")).toBe("nfl");
    expect(hometownLeague("football/college-football")).toBe("college-football");
    expect(hometownLeague("baseball/mlb")).toBe("mlb");
    expect(hometownLeague("basketball/nba")).toBe("nba");
    expect(hometownLeague("soccer/eng.1")).toBeNull();
    expect(hometownHref("Akron, OH")).toBe("/hometown/Akron%2C%20OH");
  });

  it("marks the place a Born or Hometown fact ends with", () => {
    const bio = { ...emptyBio("LeBron James"), birthDate: Date.UTC(1984, 11, 30), birthPlace: "Akron, OH" };
    expect(aboutFacts(bio, "basketball", false, EMPTY_PROFILE)[0]).toEqual(["Born", "Dec 30, 1984 · Akron, OH", "Akron, OH"]);
    expect(aboutFacts(bio, "football", true, EMPTY_PROFILE).find(([l]) => l === "Hometown")).toEqual(["Hometown", "Akron, OH", "Akron, OH"]);
    // Soccer rosters don't say: no link.
    expect(aboutFacts(bio, "soccer", false, EMPTY_PROFILE)[0]).toEqual(["Born", "Dec 30, 1984 · Akron, OH"]);
  });
});

describe("years", () => {
  const t = (id: string, over: Partial<Townie>): Townie => ({ id, name: id, position: null, jersey: null, team: 0, place: { city: "Akron", state: "OH", country: "USA" }, born: null, years: null, college: null, ...over });

  it("reads a roster's birth date, years and a pro's college", () => {
    const roster = { athletes: [{ ...athlete("1", "Pro", { city: "Akron", state: "OH" }), dateOfBirth: "1999-11-11T08:00Z", experience: { years: 4 }, college: { name: "Troy" } }] };
    expect(parseTownies(roster, 0)[0]).toMatchObject({ born: "1999-11-11", years: 4, college: "Troy" });
  });

  it("counts this fall's rosters as this season until July", () => {
    expect(rosterSeason(new Date(2026, 10, 29))).toBe(2026);
    expect(rosterSeason(new Date(2027, 1, 1))).toBe(2026);
    expect(rosterSeason(new Date(2027, 7, 1))).toBe(2027);
  });

  it("estimates the high school class: a pro's from the September cut-off, a college player's from the year in school", () => {
    expect(classOf(t("lebron", { born: "1984-12-30" }), false, 2026)).toBe(2003);
    expect(classOf(t("curry", { born: "1988-03-14" }), false, 2026)).toBe(2006);
    expect(classOf(t("sep", { born: "1998-09-02" }), false, 2026)).toBe(2017);
    expect(classOf(t("fr", { years: 1 }), true, 2026)).toBe(2026);
    expect(classOf(t("sr", { years: 4 }), true, 2026)).toBe(2023);
    expect(classOf(t("none", {}), true, 2026)).toBeNull();
    expect(bornYear(t("b", { born: "1995-06-20" }))).toBe(1995);
  });

  it("uses class years in the US and Canada, birth years elsewhere", () => {
    expect(usesClassYears({ city: "Akron", region: "OH" })).toBe(true);
    expect(usesClassYears({ city: "Mao", region: "Dominican Republic" })).toBe(false);
    expect(usesClassYears({ city: "Mao", state: null, country: "Dominican Republic" })).toBe(false);
  });

  it("lists a town across the leagues and groups it by class, newest first, against the profile's player", () => {
    const nba: HometownIndex = { teams: [], players: [t("lebron", { born: "1984-12-30" }), t("curry", { born: "1988-03-14" }), t("bronny", { born: "2004-10-06" })], missing: 0 };
    const cfb: HometownIndex = { teams: [], players: [t("fr", { years: 1 }), t("none", {})], missing: 0 };
    const nfl: HometownIndex = { teams: [], players: [t("elsewhere", { born: "1999-01-01", place: { city: "Tyler", state: "TX", country: "USA" } })], missing: 0 };
    const self = { league: "nba", id: "lebron" };
    const all = townEntries([{ league: "nba", index: nba }, { league: "college-football", index: cfb }, { league: "nfl", index: nfl }], "Akron, OH", self);
    expect(all.map((e) => e.townie.id)).toEqual(["bronny", "curry", "fr", "lebron", "none"]);
    const { groups, own } = groupEntries(all, "class", { season: 2026, classes: true, self });
    expect(own).toBe(2003);
    expect(groups.map((g) => [g.title, g.entries.map((e) => e.townie.id), g.apart, g.own])).toEqual([
      ["Class of 2026", ["fr"], 23, false],
      ["Class of 2023", ["bronny"], 20, false],
      ["Class of 2006", ["curry"], 3, false],
      ["Class of 2003", ["lebron"], 0, true],
      ["Class Unknown", ["none"], null, false],
    ]);
    expect(groupEntries(all, "league", { season: 2026, classes: true, self }).groups.map((g) => [g.title, g.entries.length])).toEqual([
      ["NBA", 3],
      ["FBS", 2],
    ]);
    // Who was in high school at the same time as LeBron: Curry, three years behind.
    expect(all.filter((e) => inSchoolTogether(e, own, 2026, true)).map((e) => e.townie.id)).toEqual(["curry", "lebron"]);
  });

  it("groups by birth year outside the US and Canada", () => {
    const mlb: HometownIndex = { teams: [], players: [t("a", { born: "1995-06-20", place: { city: "Mao", state: null, country: "Dominican Republic" } })], missing: 0 };
    const all = townEntries([{ league: "mlb", index: mlb }], "Mao, Dominican Republic");
    expect(groupEntries(all, "class", { season: 2026, classes: false, self: null }).groups[0]!.title).toBe("Born 1995");
  });

  it("never calls a college player's class year a birth year", () => {
    const place = { city: "Melbourne", state: null, country: "Australia" };
    const nfl: HometownIndex = { teams: [], players: [t("pro", { born: "1998-02-01", place })], missing: 0 };
    const cfb: HometownIndex = { teams: [], players: [t("punter", { years: 2, place })], missing: 0 };
    const all = townEntries([{ league: "nfl", index: nfl }, { league: "college-football", index: cfb }], "Melbourne, Australia");
    expect(groupEntries(all, "class", { season: 2026, classes: false, self: null }).groups.map((g) => [g.title, g.entries.map((e) => e.townie.id)])).toEqual([
      ["Born 1998", ["pro"]],
      ["Birth Year Unknown", ["punter"]],
    ]);
  });

  it("says who was in high school at the same time and who was years apart", () => {
    expect(yearRelation(0, "Stroud", true)).toBe("Same class as Stroud");
    expect(yearRelation(-2, "Stroud", true)).toBe("2 years ahead of Stroud · in high school at the same time");
    expect(yearRelation(5, "Stroud", true)).toBe("5 years behind Stroud");
    expect(yearRelation(1, "Soto", false)).toBe("1 year younger than Soto");
    expect(yearRelation(null, "Stroud", true)).toBeNull();
    expect(yearRelation(0, "LeBron James", true, true)).toBe("LeBron James’s class");
    expect(yearRelation(0, "Juan Soto", false, true)).toBe("Juan Soto’s year");
  });
});
