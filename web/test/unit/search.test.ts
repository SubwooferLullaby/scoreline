/**
 * The universal search (src/data/search): the scorer on its own, then the
 * whole ranking against real team lists and ESPN's real search answers
 * (test/fixtures/search), query by query: what people actually type, typos,
 * abbreviations and nicknames, and the intents ("lakers schedule", "> dark").
 */
import { describe, expect, it } from "vitest";
import { CATALOG, leagueWithID } from "../../src/data/leagues";
import { espnOptions, collegeOptions, type TeamOption } from "../../src/data/providers/teams";
import { commandDocs, competitionDocs, followedDocs, pageDocs, sportDocs, teamDocs, type SearchDoc } from "../../src/data/search/docs";
import { espnSearchURL, parseESPNSearch } from "../../src/data/search/espn";
import { fold, match, prefixDistance, prepare, query, wordScore } from "../../src/data/search/match";
import { actionsFor, groupHits, parseQuery, rank, rankActions, type SearchContext } from "../../src/data/search/rank";
import { fixture } from "./fixtures";

describe("the scorer", () => {
  it("folds accents, case, punctuation and ampersands", () => {
    expect(fold("Atlético Madrid")).toBe("atletico madrid");
    expect(fold("St. Louis Cardinals")).toBe("st louis cardinals");
    expect(fold("Brighton & Hove Albion")).toBe("brighton and hove albion");
    expect(fold("Paris Saint-Germain")).toBe("paris saint germain");
  });

  it("forgives a slip in a word of four letters or more, two from eight", () => {
    expect(prefixDistance("lebrn", "lebron", 1)).toBe(1);
    expect(prefixDistance("mahoms", "mahomes", 1)).toBe(1);
    expect(prefixDistance("lkaers", "lakers", 1)).toBe(1);
    expect(prefixDistance("manchestr", "manchester", 2)).toBe(1);
    expect(wordScore("cub", "cubs", true)).toBeGreaterThan(0.8);
    expect(wordScore("xyz", "lakers", true)).toBe(0);
    // Three letters must be right: "lal" isn't a slip of "lak".
    expect(wordScore("lal", "lakers", true)).toBe(0);
  });

  it("ranks the whole name over its start, its start over its words, and those over a slip", () => {
    const n = [prepare("Los Angeles Lakers")];
    const exact = match(query("los angeles lakers"), n)!.score;
    const start = match(query("los ang"), n)!.score;
    const words = match(query("lakers los"), n)!.score;
    const initials = match(query("lal"), n)!.score;
    const slip = match(query("lkaers"), n)!.score;
    expect(exact).toBeGreaterThan(start);
    expect(start).toBeGreaterThan(words);
    expect(words).toBeGreaterThan(initials);
    expect(initials).toBeGreaterThan(slip);
    expect(match(query("celtics"), n)).toBeNull();
  });

  it("marks what matched in the title", () => {
    expect(match(query("lak"), [prepare("Los Angeles Lakers")])!.ranges).toEqual([[12, 15]]);
    expect(match(query("los an"), [prepare("Los Angeles Lakers")])!.ranges).toEqual([
      [0, 3],
      [4, 6],
    ]);
    expect(match(query("atl"), [prepare("Atlético Madrid")])!.ranges).toEqual([[0, 3]]);
  });
});

// MARK: - The ranking on real data

const options = (file: string, id: string): [string, TeamOption[]] => {
  const league = leagueWithID(id)!;
  return [id, espnOptions(fixture(file), (league.source as { path: string }).path, league)];
};
const directory: Record<string, readonly TeamOption[]> = Object.fromEntries([
  options("search/espn-teams-football-nfl.json", "nfl"),
  options("search/espn-teams-basketball-nba.json", "nba"),
  options("search/espn-teams-baseball-mlb.json", "mlb"),
  options("search/espn-teams-soccer-eng.1.json", "eng.1"),
  options("search/espn-teams-soccer-esp.1.json", "esp.1"),
  ["college-football", collegeOptions(fixture("espn-college-standings.json"), "football/college-football")],
]);
const players = ["lebron", "mahomes", "messi"].flatMap((q) => parseESPNSearch(fixture(`search/espn-search-${q}.json`)));
const DOCS: SearchDoc[] = [...competitionDocs(CATALOG), ...sportDocs(), ...pageDocs(CATALOG), ...commandDocs(), ...teamDocs(directory, CATALOG), ...players];
const top = (q: string, ctx?: SearchContext) => rank(DOCS, q, ctx)[0]?.doc.title;
const top3 = (q: string) => rank(DOCS, q).slice(0, 3).map((h) => h.doc.title);

describe("what people type", () => {
  it.each([
    ["nfl", "NFL"],
    ["nba", "NBA"],
    ["epl", "Premier League"],
    ["premier", "Premier League"],
    ["ucl", "Champions League"],
    ["champions", "Champions League"],
    ["la liga", "LaLiga"],
    ["cfb", "College Football"],
    ["world cup", "FIFA World Cup"],
    ["cs", "Counter-Strike 2"],
    ["chiefs", "Kansas City Chiefs"],
    ["kc", "Kansas City Chiefs"],
    ["lakers", "Los Angeles Lakers"],
    ["lal", "Los Angeles Lakers"],
    ["lkaers", "Los Angeles Lakers"],
    ["sixers", "Philadelphia 76ers"],
    ["76ers", "Philadelphia 76ers"],
    ["man utd", "Manchester United"],
    ["man city", "Manchester City"],
    ["atletico", "Atlético Madrid"],
    ["real madrid", "Real Madrid"],
    ["barca", "Barcelona"],
    ["yankees", "New York Yankees"],
    ["red sox", "Boston Red Sox"],
    ["st louis", "St. Louis Cardinals"],
    ["lebron", "LeBron James"],
    ["mahomes", "Patrick Mahomes"],
    ["messi", "Lionel Messi"],
    ["settings", "Settings"],
    ["dark mode", "Dark Mode"],
    ["nba standings", "Standings"],
    ["ap poll", "Top 25"],
  ])("%s → %s", (q, expected) => {
    expect(top(q)).toBe(expected);
  });

  it("lists both Spurs, and puts the namesakes of a big club behind it", () => {
    expect(top3("spurs").slice(0, 2).sort()).toEqual(["San Antonio Spurs", "Tottenham Hotspur"]);
    expect(top3("arsenal")[0]).toBe("Arsenal");
    expect(top3("united")).toContain("Manchester United");
  });

  it("lifts the teams you follow and where you've been, among equals only", () => {
    // "Los Angeles": the Lakers and the Dodgers and more match alike; following the Dodgers puts them first.
    const dodgers = DOCS.find((d) => d.title === "Los Angeles Dodgers")!;
    expect(top("los angeles", { followed: new Set([dodgers.key]), recent: [], sport: null })).toBe("Los Angeles Dodgers");
    const lakers = DOCS.find((d) => d.title === "Los Angeles Lakers")!;
    expect(top("los angeles", { followed: new Set(), recent: [lakers.key], sport: null })).toBe("Los Angeles Lakers");
    // Never over an exact name: following the Chiefs doesn't move them above the NFL for "nfl".
    const chiefs = DOCS.find((d) => d.title === "Kansas City Chiefs")!;
    expect(top("nfl", { followed: new Set([chiefs.key]), recent: [chiefs.key], sport: "football" })).toBe("NFL");
  });

  it("groups results with the best above them all", () => {
    const groups = groupHits(rank(DOCS, "los angeles"));
    expect(groups[0]!.kind).toBe("top");
    expect(groups[0]!.hits).toHaveLength(1);
    expect(groups.slice(1).map((g) => g.kind)).toContain("team");
    for (const g of groups) expect(g.hits.length).toBeLessThanOrEqual(5);
  });
});

describe("intents", () => {
  it("reads commands, actions and versus", () => {
    expect(parseQuery("> dark")).toEqual({ text: "dark", commandsOnly: true, action: null });
    expect(parseQuery("lakers schedule")).toEqual({ text: "lakers", commandsOnly: false, action: "schedule" });
    expect(parseQuery("standings nba")).toEqual({ text: "nba", commandsOnly: false, action: "standings" });
    expect(parseQuery("chiefs vs bills")).toEqual({ text: "chiefs bills", commandsOnly: false, action: null });
    // A word alone is a name, not an action.
    expect(parseQuery("schedule")).toEqual({ text: "schedule", commandsOnly: false, action: null });
  });

  it("opens the named thing's page for an action", () => {
    const hit = rank(DOCS, "lakers schedule")[0]!;
    expect(hit.doc.title).toBe("Schedule");
    expect(hit.doc.subtitle).toBe("Los Angeles Lakers");
    expect(hit.doc.target).toMatchObject({ kind: "href", href: expect.stringMatching(/^\/schedule\/team\/espn-basketball-13\?/) });
    expect(rank(DOCS, "chiefs roster")[0]!.doc.target).toMatchObject({ href: expect.stringMatching(/#roster$/) });
    expect(rank(DOCS, "epl table")[0]!.doc.title).toMatch(/Standings$/);
  });

  it("keeps a > search to commands", () => {
    expect(rank(DOCS, "> mode").every((h) => h.doc.kind === "command")).toBe(true);
    expect(rank(DOCS, "> mode").length).toBeGreaterThan(0);
  });

  it("lists a result's own pages for →, narrowed by what's typed", () => {
    const lakers = DOCS.find((d) => d.title === "Los Angeles Lakers")!;
    const actions = actionsFor(lakers);
    expect(actions.map((a) => a.doc.title)).toEqual(["Los Angeles Lakers", "Roster", "Team Stats", "Schedule", "Results", "NBA Standings"]);
    expect(rankActions(actions, "res").map((a) => a.doc.title)).toEqual(["Results"]);
    const nfl = DOCS.find((d) => d.key === "competition:nfl")!;
    expect(actionsFor(nfl).map((a) => a.doc.title)).toEqual(["NFL", "Schedule", "Results"]);
    expect(actionsFor(DOCS.find((d) => d.key === "competition:eng.1")!).map((a) => a.doc.title)).toContain("Standings");
  });
});

describe("ESPN's search", () => {
  it("asks for players and teams only", () => {
    expect(espnSearchURL("pat mahomes")).toBe("https://site.api.espn.com/apis/search/v2?query=pat%20mahomes&limit=8&type=player,team");
  });

  it("keeps the players and teams Scoreline has pages for", () => {
    const lebron = parseESPNSearch(fixture("search/espn-search-lebron.json"));
    expect(lebron[0]).toMatchObject({ kind: "player", title: "LeBron James", target: { kind: "href", href: "/player/nba-1966" } });
    // College basketball has no pages here: LeBron Thomas of Green Bay isn't kept.
    expect(lebron.some((d) => d.subtitle?.includes("Green Bay"))).toBe(false);
    const arsenal = parseESPNSearch(fixture("search/espn-search-arsenal.json"));
    // The Premier League's Arsenal; the women's and youth sides play in competitions Scoreline doesn't cover.
    expect(arsenal.filter((d) => d.kind === "team").map((d) => d.subtitle)).toEqual(["Premier League"]);
    const messi = parseESPNSearch(fixture("search/espn-search-messi.json"));
    expect(messi[0]).toMatchObject({ title: "Lionel Messi", target: { href: expect.stringMatching(/^\/player\/[a-z.]+-\d+$/) } });
    // Hockey and college basketball have no pages here.
    expect(messi.map((d) => d.title)).not.toContain("Mark Messier");
  });

  it("finds a slip ESPN forgives", () => {
    expect(parseESPNSearch(fixture("search/espn-search-lebrn.json"))[0]!.title).toBe("LeBron James");
  });
});

describe("follows", () => {
  it("finds the teams you follow before any list loads", () => {
    const docs = followedDocs([{ id: "espn-football-12", name: "Kansas City Chiefs", logo: null }], () => leagueWithID("nfl") ?? null);
    expect(rank(docs, "chiefs")[0]!.doc.key).toBe("team:espn-football-12");
  });
});
