/**
 * A league's hometown index (data/profiles/hometowns.ts): its team list, then
 * every team's roster, six at a time, folded into one small index that's
 * kept in memory and on disk for a day, so a second town in the same league
 * answers at once. Asked for only when a hometown page or the universal
 * search opens (which finds every rostered player by it), never ahead.
 *
 * The rosters go through the proxy like a team page's (the edge keeps each
 * for half an hour), so ESPN sees a league's rosters a few times an hour at
 * most, however many people look. While the index builds, `progress` says
 * how many rosters are in.
 */
import { useQueries, useQuery } from "@tanstack/react-query";
import { useCallback, useSyncExternalStore } from "react";
import * as espn from "../data/profiles/espn";
import { parseTeamIDs, parseTownies, rosterTeam, teamListURL, type HometownIndex, type Townie } from "../data/profiles/hometowns";
import type { TeamRef } from "../data/profiles/models";
import { persisted } from "./persist";
import { profileFetch, TTL } from "./profiles";
import { retrying } from "./retry";

const DAY = 24 * 3_600_000;
const AT_ONCE = 6;
/** Parsed values: the module's URL, which a build fingerprints with the parser's code. */
const VERSION = `2:${import.meta.url}`;

// MARK: - Progress

export interface Progress {
  readonly done: number;
  readonly total: number;
}

const progress = new Map<string, Progress>();
const listeners = new Set<() => void>();

function report(path: string, value: Progress | null) {
  if (value) progress.set(path, value);
  else progress.delete(path);
  for (const l of listeners) l();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** How far the league's index has got (null when it isn't building). */
export function useHometownProgress(path: string | null): Progress | null {
  const read = useCallback(() => (path ? (progress.get(path) ?? null) : null), [path]);
  return useSyncExternalStore(subscribe, read, read);
}

// MARK: - The index

async function buildIndex(path: string, signal: AbortSignal): Promise<HometownIndex> {
  const ids = parseTeamIDs(await profileFetch(teamListURL(path), signal), path);
  if (ids.length === 0) throw new Error(`No teams for ${path}`);
  const teams: TeamRef[] = [];
  const players: Townie[] = [];
  let missing = 0;
  let done = 0;
  let next = 0;
  report(path, { done, total: ids.length });
  const roster = async (id: string) => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await profileFetch(espn.rosterURL(path, id), signal);
      } catch (e) {
        if (signal.aborted) throw e;
      }
    }
    return null;
  };
  const worker = async () => {
    while (next < ids.length) {
      const json = await roster(ids[next++]!);
      const team = json == null ? null : rosterTeam(json, path);
      if (json == null || !team) missing++;
      else {
        teams.push(team);
        players.push(...parseTownies(json, teams.length - 1));
      }
      report(path, { done: ++done, total: ids.length });
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, ids.length) }, worker));
  } finally {
    report(path, null);
  }
  // A league whose rosters mostly failed isn't an answer: the page shows its error and retries.
  if (missing > ids.length / 2) throw new Error(`${missing} of ${ids.length} rosters failed`);
  return { teams, players, missing };
}

const indexQuery = (path: string) => ({
  queryKey: ["hometowns", path],
  queryFn: ({ signal }: { signal: AbortSignal }) => buildIndex(path, signal),
  staleTime: TTL.roster,
  gcTime: TTL.roster,
  persister: persisted({ family: "hometowns", version: VERSION, maxAge: DAY }),
  ...retrying(),
  refetchOnWindowFocus: false,
});

export function useHometownIndex(path: string | null) {
  return useQuery({ ...indexQuery(path ?? ""), enabled: path != null });
}

/** Every league's index at once (a town across sports): each arrives on its own, so the page fills in as they do. */
export function useHometownIndexes(paths: readonly string[]) {
  return useQueries({ queries: paths.map(indexQuery) });
}
