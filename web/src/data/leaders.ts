/**
 * A league's leaders: the season's best by category, from the one board ESPN
 * keeps for each league (goals and assists for a soccer competition). Web
 * only. ESPN's own display text is a whole stat line in baseball and rounds
 * half sacks, so values are written here, each the way its sport writes it.
 */
import type { Fetcher } from "./http";
import { arr, at, num, str, type JSONValue } from "./json";
import { espnPath } from "./leagues";
import type { League } from "./models";
import { playerRef, teamRef, type PlayerRef } from "./profiles/models";
import { espnPhoto } from "./profiles/photos";
import { espnTeamID } from "./teams";

/** How a number is written: "4,147", "15.5" (whole when it's whole), "36.2", ".316", "1.80", "45.0%". */
type Format = "count" | "half" | "tenths" | "rate" | "hundredths" | "percent";

interface Category {
  /** ESPN's name for it. */
  readonly key: string;
  readonly title: string;
  readonly format: Format;
}

const row = (key: string, title: string, format: Format = "count"): Category => ({ key, title, format });

type Groups = readonly (readonly [title: string, categories: readonly Category[]])[];

/** Which of ESPN's categories a sport shows, in the order a broadcast would. ESPN's own ratings and the counts nobody follows are left out. */
const GRIDIRON: Groups = [
  ["Passing", [row("passingYards", "Passing Yards"), row("passingTouchdowns", "Passing Touchdowns")]],
  ["Rushing", [row("rushingYards", "Rushing Yards"), row("rushingTouchdowns", "Rushing Touchdowns")]],
  ["Receiving", [row("receivingYards", "Receiving Yards"), row("receptions", "Receptions"), row("receivingTouchdowns", "Receiving Touchdowns")]],
  ["Defense", [row("sacks", "Sacks", "half"), row("interceptions", "Interceptions"), row("totalTackles", "Tackles", "half")]],
];
const HOOPS: Groups = [
  ["Per Game", [row("pointsPerGame", "Points", "tenths"), row("reboundsPerGame", "Rebounds", "tenths"), row("assistsPerGame", "Assists", "tenths"), row("stealsPerGame", "Steals", "tenths"), row("blocksPerGame", "Blocks", "tenths"), row("3PointsMadePerGame", "3-Pointers Made", "tenths")]],
  ["Shooting", [row("fieldGoalPercentage", "Field Goal %", "percent"), row("3PointPct", "3-Point %", "percent"), row("FreeThrowPct", "Free Throw %", "percent")]],
];
const DIAMOND: Groups = [
  ["Batting", [row("avg", "Batting Average", "rate"), row("homeRuns", "Home Runs"), row("RBIs", "Runs Batted In"), row("OPS", "OPS", "rate"), row("hits", "Hits"), row("stolenBases", "Stolen Bases")]],
  ["Pitching", [row("ERA", "Earned Run Average", "hundredths"), row("wins", "Wins"), row("strikeouts", "Strikeouts"), row("saves", "Saves"), row("WHIP", "WHIP", "hundredths")]],
];
const SOCCER: Groups = [["", [row("goalsLeaders", "Goals"), row("assistsLeaders", "Assists")]]];

const GROUPS: Readonly<Record<string, Groups>> = { nfl: GRIDIRON, "college-football": GRIDIRON, nba: HOOPS, wnba: HOOPS, mlb: DIAMOND };

const groupsFor = (league: League): Groups | null => GROUPS[league.id] ?? (league.sport === "soccer" ? SOCCER : null);

/** Whether ESPN keeps leaders for the competition. */
export function hasLeaders(league: League): boolean {
  return espnPath(league) != null && groupsFor(league) != null;
}

export interface Leader {
  /** 1 for everyone tied at the top. */
  readonly rank: number;
  readonly tied: boolean;
  readonly player: PlayerRef;
  /** "LAL": who they play for. */
  readonly team: string | null;
  readonly value: string;
}

export interface LeaderList {
  readonly key: string;
  readonly title: string;
  readonly leaders: readonly Leader[];
}

export interface LeagueLeaders {
  /** "2026-27". */
  readonly season: string | null;
  readonly groups: readonly { readonly title: string; readonly lists: readonly LeaderList[] }[];
}

/** No list goes deeper than this. */
const DEEPEST = 25;

function leadersURL(league: League): string {
  const path = espnPath(league)!;
  return league.sport === "soccer" ? `https://site.api.espn.com/apis/site/v2/sports/${path}/statistics` : `https://site.api.espn.com/apis/site/v3/sports/${path}/leaders`;
}

export async function fetchLeaders(league: League, fetcher: Fetcher, signal?: AbortSignal): Promise<LeagueLeaders> {
  return parseLeaders(await fetcher(leadersURL(league), { signal }), league);
}

export function parseLeaders(json: JSONValue, league: League): LeagueLeaders {
  const boards = new Map(arr(at(json, "leaders", "categories") ?? at(json, "stats")).map((c) => [str(at(c, "name")), arr(at(c, "leaders"))]));
  const groups = (groupsFor(league) ?? []).flatMap(([title, categories]) => {
    const lists = categories.flatMap((c): LeaderList[] => {
      const leaders = ranked(boards.get(c.key) ?? [], c.format, league);
      return leaders.length > 0 ? [{ key: c.key, title: c.title, leaders }] : [];
    });
    return lists.length > 0 ? [{ title, lists }] : [];
  });
  // Soccer names the season with its competition ("2026-27 English Premier League").
  const season = str(at(json, "requestedSeason", "displayName")) ?? str(at(json, "season", "displayName"));
  return { season: season?.match(/^\d{4}(-\d{2,4})?/)?.[0] ?? null, groups };
}

/** In ESPN's order; two whose numbers read the same share a rank. */
function ranked(board: readonly JSONValue[], format: Format, league: League): Leader[] {
  const path = espnPath(league)!;
  const rows = board.flatMap((l) => {
    const [value, id, name] = [num(at(l, "value")), str(at(l, "athlete", "id")), str(at(l, "athlete", "displayName"))];
    // A zero leads nothing: a season that has just begun.
    if (!value || !id || !name) return [];
    const team = at(l, "team") ?? at(l, "athlete", "team");
    const teamID = str(at(team, "id"));
    const player = playerRef({
      source: { kind: "espn", path },
      id,
      name,
      // Few soccer players have one: ask only for those ESPN lists.
      photo: str(at(l, "athlete", "headshot", "href")) != null ? espnPhoto(path, id, "small") : null,
      jersey: str(at(l, "athlete", "jersey")) ?? null,
      position: str(at(l, "athlete", "position", "abbreviation")) ?? null,
      team: teamID
        ? teamRef({
            id: espnTeamID(path, league.sport, teamID),
            name: str(at(team, "shortDisplayName")) ?? str(at(team, "displayName")) ?? "",
            logo: str(at(team, "logos", 0, "href")) ?? null,
            league: league.id,
            color: str(at(team, "color")) ?? null,
            alternateColor: str(at(team, "alternateColor")) ?? null,
            abbreviation: str(at(team, "abbreviation")) ?? null,
          })
        : null,
    });
    return [{ player, team: str(at(team, "abbreviation")) ?? null, value: written(value, format) }];
  });
  return rows.slice(0, DEEPEST).map((r) => ({ ...r, rank: rows.findIndex((o) => o.value === r.value) + 1, tied: rows.filter((o) => o.value === r.value).length > 1 }));
}

function written(value: number, format: Format): string {
  switch (format) {
    case "count":
      return Math.round(value).toLocaleString("en-US");
    case "half":
      return Number.isInteger(value) ? String(value) : value.toFixed(1);
    case "tenths":
      return value.toFixed(1);
    case "rate":
      return value.toFixed(3).replace(/^0/, "");
    case "hundredths":
      return value.toFixed(2);
    case "percent":
      // ESPN sends 3-point shooting as a fraction and the rest as percentages.
      return `${(value <= 1 ? value * 100 : value).toFixed(1)}%`;
  }
}

/** "1st, Luka Doncic, LAL, 36.2" for a screen reader. */
export function spokenLeader(leader: Leader): string {
  return [`${leader.tied ? "Tied for " : ""}${leader.rank}`, leader.player.name, leader.player.team?.name, leader.value].filter(Boolean).join(", ");
}
