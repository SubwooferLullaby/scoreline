/**
 * What the universal search searches, gathered from what the app already
 * holds: the catalog, pages and commands (fixed), every league's teams (the
 * team lists, loaded when the search opens and kept on disk a day), the
 * teams and competitions you follow, today's games on the scoreboards
 * (without polling them twice), where you've been, every rostered NFL,
 * NBA, MLB and FBS player and hometown (the hometown pages' index, behind a
 * word index), and ESPN's own search for players and teams as you type
 * (`useESPNSearch`).
 */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { getJSON } from "../../data/http";
import { CATALOG, leagueWithID } from "../../data/leagues";
import type { League } from "../../data/models";
import { eventHref } from "../../data/gameHref";
import { commandDocs, competitionDocs, followedDocs, gameDocs, pageDocs, rosterDocs, sportDocs, teamDocs, type RosterSource, type SearchDoc } from "../../data/search/docs";
import { espnSearchURL, parseESPNSearch } from "../../data/search/espn";
import { wordIndex, type SearchContext, type WordIndex } from "../../data/search/rank";
import { HOMETOWN_LEAGUES } from "../../data/profiles/hometowns";
import { useHometownIndexes } from "../hometowns";
import { useScoreboard, type Scoreboard } from "../scores";
import { useSettings } from "../settings";
import { loadAllTeams, useSportsDirectory } from "../sportsDirectory";
import { recentDoc, useRecents, type RecentDoc } from "./recents";

/** The league a followed team plays in, from its ID, when no team list has said. */
function leagueFromID(id: string): League | null {
  if (id.startsWith("espn-football-")) return leagueWithID("nfl") ?? null;
  if (id.startsWith("espn-ncaaf-")) return leagueWithID("college-football") ?? null;
  if (id.startsWith("espn-basketball-")) return leagueWithID("nba") ?? null;
  if (id.startsWith("espn-baseball-")) return leagueWithID("mlb") ?? null;
  if (id.startsWith("cs-")) return leagueWithID("cs2") ?? null;
  return null;
}

const FIXED: readonly SearchDoc[] = [...competitionDocs(CATALOG), ...sportDocs(), ...pageDocs(CATALOG), ...commandDocs()];

export interface SearchIndex {
  readonly docs: readonly SearchDoc[];
  readonly ctx: SearchContext;
  /** Every league's teams are still loading ("Searching every team…"). */
  readonly indexing: boolean;
  readonly recents: readonly RecentDoc[];
  readonly scores: Scoreboard;
  /** Every rostered player and hometown, behind a word index (`rank`'s `big`). */
  readonly rosters: WordIndex | null;
  /** Leagues whose rosters are still on their way ("Reading every roster…"). */
  readonly rostersLoading: number;
}

const ROSTER_LEAGUES = Object.keys(HOMETOWN_LEAGUES);
const ROSTER_PATHS = ROSTER_LEAGUES.map((l) => HOMETOWN_LEAGUES[l]!.path);

/** The last word index built, by its data's stamp: the search opens many times a day, and building it each time (17,000 players) cost a third of a second. */
let built: { readonly stamp: string; readonly rosters: WordIndex | null } | null = null;

/** Every league's rosters (the hometown pages' index: on disk a day, so usually there at once), as one word index. */
function useRosters(): { readonly rosters: WordIndex | null; readonly loading: number } {
  const results = useHometownIndexes(ROSTER_PATHS);
  const stamp = results.map((r) => r.dataUpdatedAt).join(",");
  const rosters = useMemo(() => {
    if (built?.stamp === stamp) return built.rosters;
    const sources: RosterSource[] = results.flatMap((r, i) => (r.data ? [{ league: ROSTER_LEAGUES[i]!, index: r.data }] : []));
    const { players, places } = rosterDocs(sources);
    const rosters = sources.length === 0 ? null : wordIndex([...places, ...players]);
    built = { stamp, rosters };
    return rosters;
    // The data changes only with its stamp.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stamp]);
  return { rosters, loading: results.filter((r) => r.isPending).length };
}

export function useSearchIndex(): SearchIndex {
  const directory = useSportsDirectory();
  const followed = useSettings((s) => s.followed);
  const enabled = useSettings((s) => s.enabledLeagues);
  const scores = useScoreboard({ poll: false });
  const recents = useRecents();
  const { rosters, loading } = useRosters();

  // The search opened: every league's team list (from disk when it's been read today).
  useEffect(() => void loadAllTeams(), []);

  const teams = useMemo(() => teamDocs(directory.teams, CATALOG), [directory.teams]);
  const leagueOf = useMemo(() => {
    const byTeam = new Map<string, League>();
    for (const l of CATALOG) for (const t of directory.teams[l.id] ?? []) if (!byTeam.has(t.id)) byTeam.set(t.id, l);
    return (id: string) => byTeam.get(id) ?? leagueFromID(id);
  }, [directory.teams]);
  const follows = useMemo(() => followedDocs(followed, leagueOf), [followed, leagueOf]);
  const games = useMemo(
    () =>
      gameDocs(
        Object.entries(scores.results).flatMap(([id, result]) => {
          const league = leagueWithID(id) ?? null;
          return result.events.map((event) => ({
            event,
            league,
            href: eventHref(event),
          }));
        }),
      ),
    [scores.results],
  );
  const recent = useMemo(() => recents.map(recentDoc), [recents]);

  const docs = useMemo(() => [...games, ...follows, ...teams, ...FIXED, ...recent], [games, follows, teams, recent]);
  const ctx = useMemo<SearchContext>(
    () => ({
      followed: new Set([...followed.map((t) => `team:${t.id}`), ...enabled.map((id) => `competition:${id}`)]),
      recent: recents.map((r) => r.key),
      sport: null,
    }),
    [followed, enabled, recents],
  );
  return { docs, ctx, indexing: directory.indexing, recents, scores, rosters, rostersLoading: loading };
}

/** The query ESPN is asked, settled: two letters or more, 120 ms after the last key. */
export function useSettled(query: string, ms = 120): string {
  const [settled, setSettled] = useState(query);
  useEffect(() => {
    const t = window.setTimeout(() => setSettled(query), ms);
    return () => window.clearTimeout(t);
  }, [query, ms]);
  return settled;
}

/**
 * ESPN's players and teams for what's typed: once it settles, two letters
 * or more, each query once a session (and at the edge for half an hour).
 * The last answer stays while the next is on its way, so the list doesn't
 * blink; a stale answer never replaces a newer one (TanStack keys by query).
 */
export function useESPNSearch(query: string, enabled: boolean) {
  const settled = useSettled(query.trim());
  const q = settled.replace(/^>\s*/, "");
  const on = enabled && q.length >= 2 && !settled.startsWith(">");
  return useQuery({
    queryKey: ["search", "espn", q.toLowerCase()],
    queryFn: async ({ signal }) => parseESPNSearch(await getJSON(espnSearchURL(q, 12), { signal })),
    enabled: on,
    staleTime: 30 * 60_000,
    gcTime: 30 * 60_000,
    placeholderData: keepPreviousData,
    retry: 1,
  });
}
