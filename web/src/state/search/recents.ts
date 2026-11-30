/**
 * Where you've been, for the search's empty state and its ranking: the last
 * results chosen and the team and player pages visited, newest first, on
 * this device (localStorage), at most 12. Each is kept as it looked (title,
 * subtitle, image, where it goes), so it shows before anything loads.
 */
import { useSyncExternalStore } from "react";
import type { SearchDoc } from "../../data/search/docs";
import { prepare } from "../../data/search/match";

const KEY = "scoreline.search.recents";
const MAX = 12;

export type RecentDoc = Pick<
  SearchDoc,
  "key" | "kind" | "title" | "subtitle" | "image" | "target" | "sport"
>;

let recents: readonly RecentDoc[] = read();
const listeners = new Set<() => void>();

function read(): RecentDoc[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(parsed)
      ? (parsed as RecentDoc[])
          .filter(
            (r) =>
              r &&
              typeof r.key === "string" &&
              typeof r.title === "string" &&
              r.target,
          )
          .slice(0, MAX)
      : [];
  } catch {
    return [];
  }
}

/** Remembers a result as the newest recent. Commands aren't places, so they're not kept. */
export function remember(doc: RecentDoc): void {
  if (doc.kind === "command") return;
  const { key, kind, title, subtitle, image, target, sport } = doc;
  recents = [
    { key, kind, title, subtitle, image, target, sport },
    ...recents.filter((r) => r.key !== key),
  ].slice(0, MAX);
  try {
    localStorage.setItem(KEY, JSON.stringify(recents));
  } catch {
    // Private mode or a full store: recents last the session.
  }
  listeners.forEach((l) => l());
}

export function forgetRecents(): void {
  recents = [];
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Nothing kept to clear.
  }
  listeners.forEach((l) => l());
}

export function useRecents(): readonly RecentDoc[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => recents,
    () => recents,
  );
}

/** A recent as a searchable result (its title its only name). */
export function recentDoc(r: RecentDoc): SearchDoc {
  return {
    ...r,
    names: [prepare(r.title)],
    keywords: r.subtitle ? [prepare(r.subtitle)] : [],
    weight: 10,
  };
}
