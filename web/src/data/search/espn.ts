/**
 * ESPN's own search (`site.api.espn.com/apis/search/v2`): every sport's
 * players and teams by name, prefix and small slips included ("leb" and
 * "lebrn" find LeBron James). The universal search asks it for players,
 * which nothing else lists, and for teams beyond the team lists.
 *
 * It answers across all of ESPN (MMA, cricket, women's and youth sides), so
 * only what Scoreline has pages for is kept: players in the NFL, NBA, MLB,
 * college football and soccer, teams in the catalog's competitions. Its
 * order is a hint; the search's own scorer ranks.
 */
import { arr, at, str, type JSONValue } from "../json";
import { leagueWithID } from "../leagues";
import { playerRef, type PlayerRef } from "../profiles/models";
import { pathForLeague } from "../profiles/routes";
import { espnTeamID } from "../teams";
import { playerDoc, teamDoc, type SearchDoc } from "./docs";

/** The URL for a query: players and teams only (articles and clips make it ten times bigger). */
export function espnSearchURL(query: string, limit = 8): string {
  return `https://site.api.espn.com/apis/search/v2?query=${encodeURIComponent(query.trim())}&limit=${limit}&type=player,team`;
}

/** The ESPN ID in a uid ("s:40~l:46~a:1966" → a: "1966"). */
function uidPart(uid: string | undefined, key: "a" | "t"): string | null {
  const m = uid ? new RegExp(`(?:^|~)${key}:(\\d+)`).exec(uid) : null;
  return m ? m[1]! : null;
}

const PLAYER_LEAGUES = new Set(["nfl", "nba", "mlb", "college-football"]);

/** ESPN's search answer as results: players and teams Scoreline has pages for, in ESPN's order. */
export function parseESPNSearch(json: JSONValue): SearchDoc[] {
  const out: SearchDoc[] = [];
  for (const group of arr(at(json, "results"))) {
    const type = str(at(group, "type"));
    for (const [i, c] of arr(at(group, "contents")).entries()) {
      const uid = str(at(c, "uid"));
      const name = str(at(c, "displayName"));
      const slug = str(at(c, "defaultLeagueSlug"));
      const sport = str(at(c, "sport"));
      if (!name || !slug) continue;
      // A little weight for ESPN's own order: its first answer is usually the famous one.
      const weight = Math.max(0, 14 - i * 2);
      if (type === "player") {
        const id = uidPart(uid, "a");
        if (!id || !(PLAYER_LEAGUES.has(slug) || sport === "soccer")) continue;
        const path = pathForLeague(slug);
        if (!path) continue;
        const team = str(at(c, "subtitle"));
        const ref: PlayerRef = playerRef({
          source: { kind: "espn", path },
          id,
          name,
          photo: str(at(c, "image", "default")) ?? null,
        });
        out.push(playerDoc(ref, slug, weight, team ?? null));
      } else if (type === "team") {
        const id = uidPart(uid, "t");
        const league = leagueWithID(slug);
        if (!id || !league || league.source.kind !== "espn") continue;
        const doc = teamDoc({ id: espnTeamID(league.source.path, league.sport, id), name, logo: str(at(c, "image", "default")) ?? null }, league, { weight });
        if (doc) out.push(doc);
      }
    }
  }
  return out;
}
