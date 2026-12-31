/**
 * What the universal search can find, each as one `SearchDoc`: its names
 * (title first, then aliases), its keywords (a team's league, a player's
 * team), how it looks in a row, and where choosing it goes. Built from what
 * the app already has: the catalog, every league's team list, the follows,
 * the scoreboards, and ESPN's own search for players (search/espn.ts). Pure.
 */
import type { IconName } from "../../design/icons";
import { competitionHref, hasTable, leagueWithID } from "../leagues";
import { SPORT_NAME, SPORTS, type FollowedTeam, type League, type ScoreEvent, type Sport } from "../models";
import { isSupportedTeam, teamRef, type PlayerRef, type TeamRef } from "../profiles/models";
import { playerHref, teamHref } from "../profiles/routes";
import { HOMETOWN_LEAGUES, hometownHref, placeText, townieRef, type HometownIndex } from "../profiles/hometowns";
import type { TeamOption } from "../providers/teams";
import { hasLeaders } from "../leaders";
import { bracketPath, leadersPath, leagueBracket, schedulePath, scopeFor, standingsPath, rankingsPath } from "../schedule";
import { competitionPath } from "../soccerCompetition";
import { LEAGUE_ALIASES, TEAM_ALIASES } from "./aliases";
import { prepare, type Prepared } from "./match";

export type SearchKind = "game" | "team" | "player" | "place" | "competition" | "page" | "command";

/** The groups results come in, in the order they're listed when equally strong. */
export const KIND_ORDER: readonly SearchKind[] = ["game", "team", "player", "place", "competition", "page", "command"];

export const KIND_TITLE: Readonly<Record<SearchKind, string>> = {
  game: "Games",
  team: "Teams",
  player: "Players",
  place: "Hometowns",
  competition: "Competitions",
  page: "Pages",
  command: "Commands",
};

/** What choosing a result does: open a page (with the history state its links pass), or run a command. */
export type SearchTarget = { readonly kind: "href"; readonly href: string; readonly state?: unknown } | { readonly kind: "command"; readonly id: CommandID };

export type CommandID = "theme-light" | "theme-dark" | "theme-system" | "refresh" | "view-list" | "view-tiles" | `scope-${SearchKind}`;

export type SearchImage = { readonly kind: "logo"; readonly src: string } | { readonly kind: "photo"; readonly src: string | null; readonly tint: string | null } | { readonly kind: "icon"; readonly icon: IconName };

export interface SearchDoc {
  /** Unique and stable across sources ("team:espn-football-12"): the same team from ESPN's search and the team lists is one result. */
  readonly key: string;
  readonly kind: SearchKind;
  readonly title: string;
  readonly subtitle: string | null;
  readonly names: readonly Prepared[];
  readonly keywords: readonly Prepared[];
  /** What it can also be found by alone, as a player by their hometown and college ("huntington beach", "texas tech"). */
  readonly facets?: readonly Prepared[];
  readonly image: SearchImage | null;
  readonly target: SearchTarget;
  readonly sport: Sport | null;
  /** How prominent it is among equals, 0–40 (the NFL over Liga F, a live game over a final). */
  readonly weight: number;
  /** A game's event ID (its row reads the live score from the scoreboard). */
  readonly eventID?: string;
  readonly live?: boolean;
  /** What → opens: a team's, a player's or a competition's own pages and actions. */
  readonly entity?: { readonly kind: "team"; readonly ref: TeamRef; readonly league: League | null } | { readonly kind: "player"; readonly ref: PlayerRef } | { readonly kind: "competition"; readonly league: League };
}

const names = (...list: readonly (string | null | undefined)[]) => [...new Set(list.filter((x): x is string => !!x && x.trim().length > 0))].map(prepare);

// MARK: - Competitions and sports

/** A competition's page: a soccer competition's season, any other's. */
const competitionTarget = (league: League): string => (league.sport === "soccer" ? competitionPath(league.id) : competitionHref(league.id));

/** The big leagues come first among equals. */
const LEAGUE_WEIGHT: Readonly<Record<string, number>> = { nfl: 40, nba: 38, "eng.1": 38, mlb: 34, "uefa.champions": 34, "college-football": 32, "esp.1": 28, cs2: 26 };

const KIND_WORD: Readonly<Record<League["kind"], string>> = { league: "League", cup: "Cup", tournament: "Tournament", circuit: "Circuit" };

export function competitionDocs(catalog: readonly League[]): SearchDoc[] {
  return catalog.map((league) => ({
    key: `competition:${league.id}`,
    kind: "competition",
    title: league.name,
    subtitle: `${SPORT_NAME[league.sport]} · ${KIND_WORD[league.kind]}`,
    names: names(league.name, league.shortName, ...(LEAGUE_ALIASES[league.id] ?? [])),
    keywords: names(SPORT_NAME[league.sport], league.sport === "soccer" ? "Football" : null, KIND_WORD[league.kind]),
    image: { kind: "icon", icon: league.sport },
    target: { kind: "href", href: competitionTarget(league) },
    sport: league.sport,
    weight: LEAGUE_WEIGHT[league.id] ?? 20,
    entity: { kind: "competition", league },
  }));
}

export function sportDocs(): SearchDoc[] {
  return SPORTS.map((sport) => ({
    key: `page:sport:${sport}`,
    kind: "page",
    title: SPORT_NAME[sport],
    subtitle: "Sport",
    names: names(SPORT_NAME[sport], sport === "soccer" ? "Football" : sport === "football" ? "American Football" : sport === "esports" ? "Counter-Strike" : null),
    keywords: names("Sport", "Sports"),
    image: { kind: "icon", icon: sport },
    target: { kind: "href", href: `/sports/${sport}` },
    sport,
    weight: 10,
  }));
}

// MARK: - Pages and commands

const page = (key: string, title: string, href: string, icon: IconName, aliases: readonly string[] = [], subtitle: string | null = null): SearchDoc => ({
  key: `page:${key}`,
  kind: "page",
  title,
  subtitle,
  names: names(title, ...aliases),
  keywords: [],
  image: { kind: "icon", icon },
  target: { kind: "href", href },
  sport: null,
  weight: 20,
});

/** What people look for leaders by. */
const LEADER_ALIASES: Partial<Record<Sport, readonly string[]>> = {
  football: ["Passing Leaders", "Rushing Leaders", "Receiving Leaders", "Sack Leaders"],
  basketball: ["Scoring Leaders", "Rebound Leaders", "Assist Leaders"],
  baseball: ["Home Run Leaders", "Batting Leaders", "ERA Leaders", "Strikeout Leaders"],
  soccer: ["Goals", "Golden Boot", "Assists", "Goalscorers"],
};

/** What else people call a league's bracket. */
const BRACKET_ALIASES: Readonly<Record<string, readonly string[]>> = {
  nfl: ["NFL Playoff Bracket", "NFL Bracket", "Super Bowl", "Wild Card"],
  nba: ["NBA Playoff Bracket", "NBA Bracket", "NBA Finals"],
  wnba: ["WNBA Playoff Bracket", "WNBA Bracket", "WNBA Finals"],
  mlb: ["MLB Playoffs", "MLB Bracket", "Baseball Playoffs", "World Series", "Postseason Bracket"],
  "college-football": ["College Football Playoffs", "College Football Bracket", "CFP", "CFP Bracket", "CFB Playoffs"],
};

/** The app's own pages, and each competition's schedule, results and table. */
export function pageDocs(catalog: readonly League[]): SearchDoc[] {
  const fixed = [
    page("scores", "Scores", "/", "list", ["Home", "Today", "Live"]),
    page("schedule", "Schedule", "/schedule", "calendar", ["Fixtures", "Upcoming", "Calendar"]),
    page("results", "Results", "/schedule?mode=results", "calendar", ["Past Games", "Finals"]),
    page("your-teams", "Your Teams' Schedule", "/schedule/your-teams", "star", ["My Teams", "My Schedule"]),
    page("sports", "Sports", "/sports", "sportscourt", ["All Sports", "Browse", "Add Sports"]),
    page("following", "Following", "/following", "star", ["Favorites", "My Teams", "Follows"]),
    page("settings", "Settings", "/settings", "gear", ["Preferences", "Options"]),
    page("notifications", "Notifications", "/settings", "bell", ["Alerts", "Push"], "Settings"),
    page("appearance", "Appearance", "/settings", "display", ["Theme", "Colors"], "Settings"),
    page("keyboard", "Keyboard Shortcuts", "/settings", "sliders", ["Keys", "Hotkeys", "Shortcuts"], "Settings"),
    page("tournaments", "Tournaments", "/schedule/tournaments", "esports", ["CS2 Tournaments", "Events"]),
  ];
  const perLeague = catalog.flatMap((league) => {
    const scope = scopeFor(league);
    const out: SearchDoc[] = [
      { ...page(`schedule:${league.id}`, `${league.shortName} Schedule`, schedulePath(scope), "calendar", [`${league.name} Schedule`, `${league.shortName} Fixtures`, `${league.name} Fixtures`]), sport: league.sport, weight: LEAGUE_WEIGHT[league.id] ?? 20 },
      { ...page(`results:${league.id}`, `${league.shortName} Results`, schedulePath(scope, "results"), "calendar", [`${league.name} Results`, `${league.shortName} Scores`]), sport: league.sport, weight: (LEAGUE_WEIGHT[league.id] ?? 20) - 2 },
    ];
    if (hasTable(league)) out.push({ ...page(`standings:${league.id}`, `${league.shortName} Standings`, standingsPath(league.id), "list", [`${league.name} Standings`, `${league.shortName} Table`, `${league.name} Table`]), sport: league.sport, weight: LEAGUE_WEIGHT[league.id] ?? 20 });
    if (league.id === "college-football") out.push({ ...page("rankings", "Top 25", rankingsPath(), "trophy", ["AP Poll", "College Football Rankings", "CFB Rankings", "AP Top 25"]), sport: "football", weight: 30 });
    if (hasLeaders(league)) out.push({ ...page(`leaders:${league.id}`, `${league.shortName} ${league.sport === "soccer" ? "Top Scorers" : "Leaders"}`, leadersPath(league.id), "trophy", [`${league.name} Leaders`, `${league.shortName} Stats`, `${league.shortName} Leaders`, ...(LEADER_ALIASES[league.sport] ?? []).map((a) => `${league.shortName} ${a}`)]), sport: league.sport, weight: (LEAGUE_WEIGHT[league.id] ?? 20) - 1 });
    const bracket = leagueBracket(league.id, Date.now());
    if (bracket) out.push({ ...page(`bracket:${league.id}`, bracket.title, bracketPath(bracket.source), "trophy", BRACKET_ALIASES[league.id], "Bracket"), sport: league.sport, weight: (LEAGUE_WEIGHT[league.id] ?? 20) + 2 });
    return out;
  });
  return [...fixed, ...perLeague];
}

const command = (id: CommandID, title: string, icon: IconName, aliases: readonly string[], subtitle: string): SearchDoc => ({
  key: `command:${id}`,
  kind: "command",
  title,
  subtitle,
  names: names(title, ...aliases),
  keywords: names("Command"),
  image: { kind: "icon", icon },
  target: { kind: "command", id },
  sport: null,
  weight: 0,
});

export function commandDocs(): SearchDoc[] {
  return [
    command("theme-dark", "Dark Mode", "moon", ["Theme Dark", "Night", "Appearance Dark"], "Appearance"),
    command("theme-light", "Light Mode", "sun", ["Theme Light", "Day", "Appearance Light"], "Appearance"),
    command("theme-system", "Match System Appearance", "display", ["Theme System", "Auto Theme", "Automatic"], "Appearance"),
    command("refresh", "Refresh Scores", "refresh", ["Reload", "Update"], "R"),
    command("view-list", "Show Scores as a List", "list", ["List View"], "Scores"),
    command("view-tiles", "Show Scores as Tiles", "tiles", ["Tiles View", "Grid View"], "Scores"),
  ];
}

// MARK: - Teams

/** A team's result: its page, its league's name to tell namesakes apart ("Arsenal · Premier League"). */
export function teamDoc(option: Pick<TeamOption, "id" | "name" | "logo"> & { readonly aliases?: readonly string[] }, league: League | null, extra: { readonly followed?: boolean; readonly weight?: number } = {}): SearchDoc | null {
  const ref = teamRef({ id: option.id, name: option.name, logo: option.logo, league: league?.id ?? null });
  if (!isSupportedTeam(ref)) return null;
  return {
    key: `team:${option.id}`,
    kind: "team",
    title: option.name,
    subtitle: league ? league.name : null,
    names: names(option.name, ...(option.aliases ?? []), ...(TEAM_ALIASES[option.name] ?? [])),
    keywords: names(league?.name, league?.shortName, league ? SPORT_NAME[league.sport] : null),
    image: option.logo ? { kind: "logo", src: option.logo } : { kind: "icon", icon: league?.sport ?? "person" },
    target: { kind: "href", href: teamHref(ref), state: { team: ref } },
    sport: league?.sport ?? null,
    weight: extra.weight ?? (league ? Math.round((LEAGUE_WEIGHT[league.id] ?? 20) * 0.75) : 10),
    entity: { kind: "team", ref, league },
  };
}

/** Every league's teams, each team once (under the first league that lists it). */
export function teamDocs(directory: Readonly<Record<string, readonly TeamOption[]>>, catalog: readonly League[]): SearchDoc[] {
  const seen = new Set<string>();
  const out: SearchDoc[] = [];
  for (const league of catalog) {
    for (const option of directory[league.id] ?? []) {
      if (seen.has(option.id)) continue;
      const doc = teamDoc(option, league);
      if (!doc) continue;
      seen.add(option.id);
      out.push(doc);
    }
  }
  return out;
}

/** The teams you follow, findable before any team list has loaded. */
export function followedDocs(followed: readonly FollowedTeam[], leagueOf: (teamID: string) => League | null): SearchDoc[] {
  return followed.flatMap((t) => {
    const doc = teamDoc(t, leagueOf(t.id));
    return doc ? [doc] : [];
  });
}

// MARK: - Games

/** "Chiefs @ Bills" (soccer: "Arsenal v Man City"), from the scoreboard's event. */
function gameTitle(event: ScoreEvent, sport: Sport | null): string {
  if (event.content.kind !== "match") return event.content.title;
  const { top, bottom } = event.content;
  return `${top.name} ${sport === "soccer" ? "v" : "@"} ${bottom.name}`;
}

/** Today's games on the scoreboards: live first among equals. */
export function gameDocs(events: readonly { readonly event: ScoreEvent; readonly league: League | null; readonly href: string }[]): SearchDoc[] {
  return events.map(({ event, league, href }) => {
    const sport = league?.sport ?? null;
    const live = event.state === "live";
    const match = event.content.kind === "match" ? event.content : null;
    return {
      key: `game:${event.id}`,
      kind: "game",
      title: gameTitle(event, sport),
      subtitle: [league?.name, event.caption].filter(Boolean).join(" · ") || null,
      names: match
        ? names(`${match.top.name} ${match.bottom.name}`, `${match.top.abbreviation} ${match.bottom.abbreviation}`, `${match.bottom.name} ${match.top.name}`)
        : names(event.content.kind === "field" ? event.content.title : null),
      keywords: names(league?.name, league?.shortName, live ? "Live" : null, event.state === "final" ? "Final" : null, "Game", "Match", "Today"),
      image: match?.top.logo ? { kind: "logo", src: match.top.logo } : { kind: "icon", icon: sport ?? "sportscourt" },
      target: { kind: "href", href },
      sport,
      weight: live ? 40 : event.state === "scheduled" ? 22 : 18,
      eventID: event.id,
      live,
    };
  });
}

// MARK: - Players

/** A player's result: their page, their team and position to tell namesakes apart. */
export function playerDoc(ref: PlayerRef, league: string | null, weight = 12, teamName: string | null = ref.team?.name ?? null): SearchDoc {
  // The league's own name, never ESPN's slug ("esp.copa_del_rey"): a competition the catalog doesn't carry says only the team.
  const label = league ? (LEAGUE_LABEL[league] ?? leagueWithID(league)?.name ?? null) : null;
  const sub = [teamName, ref.position, label].filter(Boolean).join(" · ");
  return {
    key: `player:${ref.source.kind === "espn" ? `${ref.source.path}:` : `${ref.source.kind}:`}${ref.id}`,
    kind: "player",
    title: ref.name,
    subtitle: sub || null,
    names: names(ref.name),
    keywords: names(teamName, label, ref.position),
    image: { kind: "photo", src: ref.photo, tint: ref.team?.color ? `#${ref.team.color}` : null },
    target: { kind: "href", href: playerHref(ref), state: { player: ref } },
    sport: null,
    weight,
    entity: { kind: "player", ref },
  };
}

const LEAGUE_LABEL: Readonly<Record<string, string>> = { nfl: "NFL", nba: "NBA", mlb: "MLB", "college-football": "College Football", wnba: "WNBA", cs2: "CS2" };

// MARK: - Every roster (the hometown index)

/** A league's rosters as the hometown index holds them (`state/hometowns.ts`). */
export interface RosterSource {
  readonly league: string;
  readonly index: HometownIndex;
}

const CLASS_YEAR = ["Freshman", "Sophomore", "Junior", "Senior"];

/**
 * Every player on this season's NFL, NBA, MLB and FBS rosters, each findable
 * by name, narrowed by team and position ("boyd ohio state", "mahomes qb"),
 * and found alone by hometown or college; and every hometown as a result of
 * its own, opening who's from there.
 */
export function rosterDocs(sources: readonly RosterSource[]): { readonly players: SearchDoc[]; readonly places: SearchDoc[] } {
  const players: SearchDoc[] = [];
  const towns = new Map<string, { text: string; city: string; count: number; leagues: Set<string> }>();
  for (const { league, index } of sources) {
    const info = HOMETOWN_LEAGUES[league];
    if (!info) continue;
    const college = league === "college-football";
    for (const p of index.players) {
      const ref = townieRef(index, p, info.path);
      const place = placeText(p.place);
      const doc = playerDoc(ref, league, college ? 4 : 8, ref.team?.name ?? null);
      const year = college && p.years != null ? CLASS_YEAR[p.years - 1] : null;
      players.push({
        ...doc,
        subtitle: [ref.team?.name, p.position, LEAGUE_LABEL[league] ?? info.name].filter(Boolean).join(" · "),
        keywords: names(ref.team?.name, info.name, college ? "College Football" : null, p.position, year),
        facets: names(place, p.college),
      });
      const key = place.toLowerCase();
      const town = towns.get(key) ?? { text: place, city: p.place.city, count: 0, leagues: new Set<string>() };
      town.count++;
      town.leagues.add(info.name);
      towns.set(key, town);
    }
  }
  const places = [...towns.entries()].map(([key, t]): SearchDoc => ({
    key: `place:${key}`,
    kind: "place",
    title: t.text,
    subtitle: `Hometown · ${t.count} ${t.count === 1 ? "player" : "players"} · ${[...t.leagues].join(", ")}`,
    names: names(t.text, t.city),
    keywords: names("Hometown", "From"),
    image: { kind: "icon", icon: "person" },
    target: { kind: "href", href: hometownHref(t.text) },
    sport: null,
    // A town with more players from it comes first among namesakes.
    weight: Math.min(30, 6 + t.count),
  }));
  return { players, places };
}
