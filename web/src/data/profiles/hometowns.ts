/**
 * Who else is from here: every player on this season's rosters in one league
 * whose ESPN birthplace (college: hometown) is the same town as a profile's.
 *
 *     /hometown/nfl/Akron%2C%20OH     the NFL players born in Akron, OH
 *
 * ESPN has no search by birthplace, but every roster lists each player's
 * (`birthPlace: { city, state, country }`), so the league's rosters, read
 * once and kept small (`Townie`), answer any town in it. NFL, NBA and MLB
 * read the league's team list; college football the FBS teams, from the
 * conference standings (the team list mixes in every division). Soccer
 * rosters carry no birthplaces, so soccer has no hometown pages.
 *
 * Towns match on the city and its state, or its country where there's no
 * state ("Mao, Dominican Republic"), case and accents aside. A profile's
 * place is ESPN's display text ("Akron, OH"); its own roster entry, when the
 * index has one, says the same thing structured, and wins.
 */
import { arr, at, int, str, type JSONValue } from "../json";
import { espnTeamID } from "../teams";
import { espnPhoto } from "./photos";
import { leagueForPath, playerRef, sportOfPath, teamRef, type PlayerRef, type TeamRef } from "./models";

const SITE = "https://site.api.espn.com/apis/site/v2/sports";

/** The leagues with hometown pages, by the league in their URLs. */
export const HOMETOWN_LEAGUES: Readonly<Record<string, { readonly path: string; readonly name: string; readonly players: string }>> = {
  nfl: { path: "football/nfl", name: "NFL", players: "NFL players" },
  nba: { path: "basketball/nba", name: "NBA", players: "NBA players" },
  mlb: { path: "baseball/mlb", name: "MLB", players: "MLB players" },
  "college-football": { path: "football/college-football", name: "FBS", players: "FBS players" },
};

/** The league's hometown key for an ESPN path ("football/nfl" → "nfl"), or null where there are none (soccer). */
export function hometownLeague(path: string): string | null {
  const league = leagueForPath(path);
  return league && league in HOMETOWN_LEAGUES ? league : null;
}

export const isCollegePath = (path: string) => path.endsWith("college-football");

/** "/hometown/nfl/Akron%2C%20OH". */
export function hometownHref(league: string, place: string): string {
  return `/hometown/${encodeURIComponent(league)}/${encodeURIComponent(place)}`;
}

// MARK: - Places

export interface Place {
  readonly city: string;
  readonly state: string | null;
  readonly country: string | null;
}

/** Lowercase, accents and punctuation folded, spaces single: "São Paulo" and "Sao Paulo" are one town. */
export function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[.'’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** ESPN's display text ("Akron, OH", "Mao, Dominican Republic") as a city and the region after it. */
export function parsePlace(text: string | null | undefined): { city: string; region: string | null } | null {
  if (!text) return null;
  const parts = text.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  return { city: parts[0]!, region: parts.length > 1 ? parts[parts.length - 1]! : null };
}

/** The country names ESPN writes more than one way, folded. */
const COUNTRY_ALIASES: Readonly<Record<string, string>> = {
  "united states": "usa",
  "united states of america": "usa",
  us: "usa",
};
const country = (text: string) => COUNTRY_ALIASES[fold(text)] ?? fold(text);

/** Whether a roster place is the town a display text names. */
export function sameTown(place: Place, target: { city: string; region: string | null }): boolean {
  if (fold(place.city) !== fold(target.city)) return false;
  if (target.region == null) return true;
  const region = fold(target.region);
  return (place.state != null && fold(place.state) === region) || (place.country != null && country(place.country) === country(target.region));
}

/** The text a place shows as, as the profile does: the city and its state, else its country. */
export function placeText(place: Place): string {
  return [place.city, place.state ?? place.country].filter(Boolean).join(", ");
}

// MARK: - The league's rosters

/** The URL listing the league's teams (FBS: the conference standings). */
export function teamListURL(path: string): string {
  return isCollegePath(path) ? `https://site.api.espn.com/apis/v2/sports/${path}/standings` : `${SITE}/${path}/teams?limit=1000`;
}

/** ESPN's team IDs from the team list (or, for college, every standings table). */
export function parseTeamIDs(json: JSONValue, path: string): string[] {
  const ids: string[] = [];
  if (isCollegePath(path)) {
    const walk = (node: JSONValue) => {
      for (const e of arr(at(node, "standings", "entries"))) {
        const id = str(at(e, "team", "id"));
        if (id) ids.push(id);
      }
      for (const child of arr(at(node, "children"))) walk(child);
    };
    walk(json);
  } else {
    for (const entry of arr(at(json, "sports", 0, "leagues", 0, "teams"))) {
      const id = str(at(entry, "team", "id"));
      if (id) ids.push(id);
    }
  }
  return [...new Set(ids)];
}

/** A rostered player and where they're from, kept small (a college index holds 15,000). */
export interface Townie {
  readonly id: string;
  readonly name: string;
  /** "QB", "SP", "G". */
  readonly position: string | null;
  readonly jersey: string | null;
  /** Index into `HometownIndex.teams`. */
  readonly team: number;
  readonly place: Place;
  /** "1999-11-11" (pro rosters; college rosters have none). */
  readonly born: string | null;
  /** Seasons: a pro's in the league, a college player's in school (1 is a freshman). */
  readonly years: number | null;
  /** A pro's college ("Ohio State"): where townies may have played together since. */
  readonly college: string | null;
}

export interface HometownIndex {
  readonly teams: readonly TeamRef[];
  readonly players: readonly Townie[];
  /** Teams whose roster couldn't be read (the page says so). */
  readonly missing: number;
}

/** The team a roster belongs to (its `team` block): pro teams by nickname ("Texans"), college by school ("Auburn"). */
export function rosterTeam(json: JSONValue, path: string): TeamRef | null {
  const t = at(json, "team");
  const id = str(at(t, "id"));
  if (!id) return null;
  const name = (isCollegePath(path) ? str(at(t, "location")) : str(at(t, "name"))) ?? str(at(t, "displayName")) ?? "";
  return teamRef({
    id: espnTeamID(path, sportOfPath(path), id),
    name,
    logo: str(at(t, "logo")) ?? null,
    league: leagueForPath(path),
    color: str(at(t, "color")) ?? null,
    alternateColor: str(at(t, "alternateColor")) ?? null,
    abbreviation: str(at(t, "abbreviation")) ?? null,
  });
}

/** A roster's players that have a birthplace (grouped as the NFL's are, or flat). */
export function parseTownies(json: JSONValue, team: number): Townie[] {
  const out: Townie[] = [];
  const add = (a: JSONValue) => {
    const id = str(at(a, "id"));
    const name = str(at(a, "displayName")) ?? str(at(a, "fullName"));
    const city = str(at(a, "birthPlace", "city"))?.trim();
    if (!id || !name || !city) return;
    out.push({
      id,
      name,
      position: str(at(a, "position", "abbreviation")) ?? null,
      jersey: str(at(a, "jersey")) ?? null,
      team,
      place: { city, state: str(at(a, "birthPlace", "state"))?.trim() || null, country: str(at(a, "birthPlace", "country"))?.trim() || null },
      born: str(at(a, "dateOfBirth"))?.slice(0, 10) ?? null,
      years: int(at(a, "experience", "years")) ?? null,
      college: str(at(a, "college", "name"))?.trim() || null,
    });
  };
  for (const entry of arr(at(json, "athletes"))) {
    const items = at(entry, "items");
    if (Array.isArray(items)) for (const a of items) add(a);
    else add(entry);
  }
  return out;
}

/** Everyone in the index from the town `text` names, but `except` (the profile's own player): by surname, then name. */
export function townies(index: HometownIndex, text: string, except: string | null = null): Townie[] {
  const shown = parsePlace(text);
  if (!shown) return [];
  // The profile's own roster entry says its place structured; it wins over the display text.
  const own = except ? index.players.find((p) => p.id === except) : undefined;
  const target = own && sameTown(own.place, shown) ? { city: own.place.city, region: own.place.state ?? own.place.country } : shown;
  const seen = new Set<string>();
  return index.players
    .filter((p) => p.id !== except && sameTown(p.place, target) && !seen.has(p.id) && (seen.add(p.id), true))
    .sort((a, b) => surname(a.name).localeCompare(surname(b.name)) || a.name.localeCompare(b.name));
}

function surname(name: string): string {
  const parts = name.split(" ").filter((p) => !/^(jr\.?|sr\.?|ii|iii|iv|v)$/i.test(p));
  return parts[parts.length - 1] ?? name;
}

// MARK: - Years

/**
 * The season a roster is this fall's: football and college seasons start in
 * late summer, so until July the rosters are last fall's.
 */
export function rosterSeason(now: Date = new Date()): number {
  return now.getMonth() >= 6 ? now.getFullYear() : now.getFullYear() - 1;
}

/**
 * The year a player would have finished high school, estimated: ESPN says
 * nobody's high school or graduation. A college player from their year in
 * school (this season's freshman is this year's class; a redshirt can put it
 * a year late); a pro from their birth date, by the usual September 1
 * cut-off (born Dec 30, 1984: the class of 2003). Null when neither is known.
 */
export function classOf(p: Townie, college: boolean, season: number): number | null {
  if (college) return p.years != null && p.years >= 1 ? season - p.years + 1 : null;
  const m = p.born ? /^(\d{4})-(\d{2})/.exec(p.born) : null;
  if (!m) return null;
  return Number(m[1]) + 18 + (Number(m[2]) >= 9 ? 1 : 0);
}

/** A pro's birth year, for towns where a class year means nothing (outside the US and Canada). */
export function bornYear(p: Townie): number | null {
  const m = p.born ? /^(\d{4})/.exec(p.born) : null;
  return m ? Number(m[1]) : null;
}

/** Whether a town's players went through school on the US calendar, so a class year reads naturally. */
export function usesClassYears(place: Place | { city: string; region: string | null }): boolean {
  if ("state" in place) return place.state != null || (place.country != null && ["usa", "canada"].includes(country(place.country)));
  return place.region != null && (/^[A-Z]{2}$/.test(place.region.trim()) || ["usa", "canada"].includes(country(place.region)));
}

export interface TownYear {
  /** The class year (or birth year), null for the players with neither. */
  readonly year: number | null;
  readonly players: readonly Townie[];
  /** This group's year minus the profile's own player's (positive: younger), when theirs is known. */
  readonly apart: number | null;
}

/**
 * Townies by year, newest first, the unknown last: by class year (or, outside
 * the US and Canada, birth year), each group's distance from the profile's
 * own player so a page can say who overlapped and who was years apart.
 */
export function byYear(index: HometownIndex, players: readonly Townie[], opts: { college: boolean; season: number; self: string | null; classes: boolean }): { groups: TownYear[]; own: number | null } {
  const year = (p: Townie) => (opts.classes || opts.college ? classOf(p, opts.college, opts.season) : bornYear(p));
  const selfEntry = opts.self ? index.players.find((p) => p.id === opts.self) : undefined;
  const own = selfEntry ? year(selfEntry) : null;
  const map = new Map<number | null, Townie[]>();
  for (const p of players) {
    const y = year(p);
    const list = map.get(y);
    if (list) list.push(p);
    else map.set(y, [p]);
  }
  const groups = [...map.entries()]
    .sort(([a], [b]) => (a == null ? 1 : b == null ? -1 : b - a))
    .map(([y, list]) => ({ year: y, players: list, apart: y != null && own != null ? y - own : null }));
  return { groups, own };
}

/** How a year group stands to the profile's player: the same class, in high school at the same time (within three years), or years apart. */
export function yearRelation(apart: number | null, name: string | null, classes: boolean): string | null {
  if (apart == null || name == null) return null;
  const n = Math.abs(apart);
  const years = `${n} ${n === 1 ? "year" : "years"}`;
  if (!classes) return apart === 0 ? `Same age as ${name}` : `${years} ${apart > 0 ? "younger" : "older"} than ${name}`;
  if (apart === 0) return `Same class as ${name}`;
  const side = `${years} ${apart > 0 ? "behind" : "ahead of"} ${name}`;
  return n <= 3 ? `${side} · in high school at the same time` : side;
}

/** The player's page reference, with the team and photo a link hands over. */
export function townieRef(index: HometownIndex, p: Townie, path: string): PlayerRef {
  return playerRef({ source: { kind: "espn", path }, id: p.id, name: p.name, photo: espnPhoto(path, p.id, "small"), team: index.teams[p.team] ?? null, jersey: p.jersey, position: p.position });
}
