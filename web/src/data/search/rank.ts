/**
 * The universal search's ranking: every result scored by how well it
 * matches (match.ts), then nudged by what matters to you (the teams you
 * follow, where you've just been, what's live, the sport you're looking
 * at) only enough to reorder results that match about as well: an exact
 * name always beats a boosted guess.
 *
 * What's typed can say more than a name:
 *
 *   "> dark"            commands only
 *   "lakers schedule"   the Lakers' schedule first (schedule, results, standings, table, roster, stats)
 *   "chiefs vs bills"   their game ("vs", "v", "at", "@" are dropped; a game's names hold both teams)
 *
 * Results are grouped (Games, Teams, Players…), the strongest group first,
 * with the single best result above them all. Pure.
 */
import { hasTable } from "../leagues";
import type { Sport } from "../models";
import { schedulePath, scopeFor, standingsPath } from "../schedule";
import { KIND_ORDER, KIND_TITLE, type SearchDoc, type SearchKind } from "./docs";
import { match, prepare, query as prepareQuery, wordScore, type Query } from "./match";

export interface SearchContext {
  /** Keys of the results you follow ("team:espn-football-12", "competition:nfl"). */
  readonly followed: ReadonlySet<string>;
  /** Keys of where you've been, most recent first. */
  readonly recent: readonly string[];
  /** The sport of the page behind the search. */
  readonly sport: Sport | null;
}

export const NO_CONTEXT: SearchContext = { followed: new Set(), recent: [], sport: null };

export type Scope = "all" | SearchKind;

export interface Hit {
  readonly doc: SearchDoc;
  readonly score: number;
  readonly ranges: readonly (readonly [number, number])[];
  /** The matched name when it isn't the title ("matched “LAL”"), or the facet it was found by. */
  readonly via: string | null;
  /** `via` is a facet (a player's hometown or college), not another name. */
  readonly facet?: boolean;
}

export interface Group {
  readonly kind: SearchKind | "top";
  readonly title: string;
  readonly hits: readonly Hit[];
  /** How many of its kind matched in all, when more than it shows ("Show All 23 Players"). */
  readonly total?: number;
}

// MARK: - A word index, for the big lists

/**
 * Every distinct word of a large list of results (every rostered player:
 * 17,000), each with the results it's in. A query scores the words once
 * (a few thousand, not every player's), and only results holding a match
 * for every word typed are scored in full.
 */
export interface WordIndex {
  readonly docs: readonly SearchDoc[];
  readonly vocab: readonly string[];
  readonly postings: readonly (readonly number[])[];
}

export function wordIndex(docs: readonly SearchDoc[]): WordIndex {
  const ids = new Map<string, number>();
  const vocab: string[] = [];
  const postings: number[][] = [];
  docs.forEach((doc, i) => {
    const seen = new Set<string>();
    for (const list of [doc.names, doc.keywords, doc.facets ?? []])
      for (const p of list)
        for (const w of p.words) {
          if (seen.has(w)) continue;
          seen.add(w);
          let id = ids.get(w);
          if (id == null) {
            id = vocab.length;
            ids.set(w, id);
            vocab.push(w);
            postings.push([]);
          }
          postings[id]!.push(i);
        }
  });
  return { docs, vocab, postings };
}

/** Past this many, a word's loose matches (inside a word, a slip) aren't added to its strong ones (the word, its start). */
const ENOUGH = 1500;

/** The results that hold a match for every word typed (by `wordScore`'s rules). */
function candidates(index: WordIndex, q: Query): SearchDoc[] {
  let keep: Set<number> | null = null;
  q.words.forEach((typed, i) => {
    const last = i === q.words.length - 1;
    const strong: number[] = [];
    const loose: number[] = [];
    index.vocab.forEach((w, id) => {
      const s = wordScore(typed, w, last);
      if (s >= 0.85) strong.push(id);
      else if (s > 0) loose.push(id);
    });
    const found = new Set<number>();
    const add = (ids: readonly number[]) => {
      for (const id of ids) for (const d of index.postings[id]!) if (!keep || keep.has(d)) found.add(d);
    };
    add(strong);
    if (found.size < ENOUGH) add(loose);
    keep = found;
  });
  return keep ? [...(keep as Set<number>)].map((i) => index.docs[i]!) : [];
}

/** How much each kind starts with among equals: a competition named outright before a page about it. */
const KIND_PRIOR: Readonly<Record<SearchKind, number>> = { competition: 34, game: 30, team: 30, player: 18, place: 16, page: 8, command: 0 };

/** Never more than this from boosts: a boosted prefix can pass a plain prefix, never an exact name. */
const MAX_BOOST = 95;

export function boost(doc: SearchDoc, ctx: SearchContext): number {
  let b = KIND_PRIOR[doc.kind] + doc.weight * 0.6;
  if (ctx.followed.has(doc.key)) b += 40;
  const r = ctx.recent.indexOf(doc.key);
  if (r >= 0) b += Math.max(10, 35 - r * 4);
  if (doc.live) b += 15;
  if (ctx.sport && doc.sport === ctx.sport) b += 10;
  return Math.min(MAX_BOOST, b);
}

/** Words that ask for a page of the thing named, and that page's word. */
const ACTION_WORDS: Readonly<Record<string, Action>> = {
  schedule: "schedule",
  fixtures: "schedule",
  calendar: "schedule",
  next: "schedule",
  results: "results",
  scores: "results",
  standings: "standings",
  table: "standings",
  roster: "roster",
  squad: "roster",
  players: "roster",
  stats: "stats",
};
export type Action = "schedule" | "results" | "standings" | "roster" | "stats";

const VERSUS = new Set(["vs", "v", "at", "versus", "@"]);

export interface ParsedQuery {
  readonly text: string;
  readonly commandsOnly: boolean;
  readonly action: Action | null;
}

/** What was typed, read: a ">" for commands, an action word at either end, "vs" between teams. */
export function parseQuery(raw: string): ParsedQuery {
  let text = raw.trim();
  const commandsOnly = text.startsWith(">");
  if (commandsOnly) text = text.slice(1).trim();
  const tokens = text.split(/\s+/).filter(Boolean);
  let action: Action | null = null;
  if (tokens.length > 1) {
    const last = tokens[tokens.length - 1]!.toLowerCase();
    const first = tokens[0]!.toLowerCase();
    if (ACTION_WORDS[last]) {
      action = ACTION_WORDS[last]!;
      tokens.pop();
    } else if (ACTION_WORDS[first]) {
      action = ACTION_WORDS[first]!;
      tokens.shift();
    }
  }
  const kept = tokens.filter((t) => !VERSUS.has(t.toLowerCase()));
  return { text: (kept.length ? kept : tokens).join(" "), commandsOnly, action };
}

/** Every result for what was typed, best first, within a scope. */
export function rank(docs: readonly SearchDoc[], raw: string, ctx: SearchContext = NO_CONTEXT, scope: Scope = "all", big: WordIndex | null = null): Hit[] {
  const parsed = parseQuery(raw);
  const q = prepareQuery(parsed.text);
  if (q.words.length === 0) return [];
  const seen = new Set<string>();
  const hits: Hit[] = [];
  const pool = big && !parsed.commandsOnly && (scope === "all" || scope === "player" || scope === "place") ? [...docs, ...candidates(big, q)] : docs;
  for (const doc of pool) {
    if (seen.has(doc.key)) continue;
    if (parsed.commandsOnly ? doc.kind !== "command" : scope !== "all" && doc.kind !== scope) continue;
    const m = match(q, doc.names, doc.keywords, doc.facets);
    if (!m) continue;
    seen.add(doc.key);
    // Found by another name: bold it in the title when the title holds those words ("lakers": Los Angeles Lakers), else show the name.
    // Found by a facet: say which ("Huntington Beach, CA").
    const inTitle = m.name === 0 ? m : match(q, doc.names.slice(0, 1), doc.keywords, doc.facets);
    const via = m.facet ? m.facet.text : inTitle ? null : doc.names[m.name]!.text;
    hits.push({ doc, score: m.score + boost(doc, ctx), ranges: inTitle?.ranges ?? [], via, facet: m.facet != null });
  }
  hits.sort((a, b) => b.score - a.score || KIND_ORDER.indexOf(a.doc.kind) - KIND_ORDER.indexOf(b.doc.kind) || a.doc.title.localeCompare(b.doc.title));
  if (parsed.action) return withAction(hits, parsed.action, q);
  return hits;
}

/** "lakers schedule": the best team or competition's page for the action goes first. */
function withAction(hits: Hit[], action: Action, q: Query): Hit[] {
  const target = hits.find((h) => h.doc.kind === "team" || h.doc.kind === "competition");
  if (!target) return hits;
  const sub = actionsFor(target.doc).find((a) => a.action === action);
  if (!sub) return hits;
  const top: Hit = { doc: sub.doc, score: target.score + 1, ranges: [], via: null };
  return [top, ...hits.filter((h) => h.doc.key !== sub.doc.key)];
  void q;
}

/** Results in groups, the best above them all; each group at most `perGroup`, the strongest group first. */
export function groupHits(hits: readonly Hit[], perGroup = 5): Group[] {
  if (hits.length === 0) return [];
  const [top, ...rest] = hits;
  const byKind = new Map<SearchKind, Hit[]>();
  const totals = new Map<SearchKind, number>();
  for (const h of hits) totals.set(h.doc.kind, (totals.get(h.doc.kind) ?? 0) + 1);
  for (const h of rest) {
    const list = byKind.get(h.doc.kind) ?? [];
    if (list.length < perGroup) list.push(h);
    byKind.set(h.doc.kind, list);
  }
  const groups = [...byKind.entries()]
    .sort(([ka, a], [kb, b]) => b[0]!.score - a[0]!.score || KIND_ORDER.indexOf(ka) - KIND_ORDER.indexOf(kb))
    .map(([kind, list]): Group => ({ kind, title: KIND_TITLE[kind], hits: list, total: totals.get(kind) }));
  return [{ kind: "top", title: "Best Match", hits: [top!] }, ...groups];
}

// MARK: - A result's own pages (→)

export interface SubAction {
  readonly action: Action | "open" | "follow" | "hometown" | "team";
  readonly doc: SearchDoc;
}

const sub = (parent: SearchDoc, key: string, title: string, href: string, icon: NonNullable<SearchDoc["image"]>, state?: unknown): SearchDoc => ({
  key: `${parent.key}:${key}`,
  kind: "page",
  title,
  subtitle: parent.title,
  names: [prepare(title)],
  keywords: [],
  image: icon,
  target: { kind: "href", href, state },
  sport: parent.sport,
  weight: 0,
});

/**
 * What → opens on a result: a team's page, schedule, results and table; a
 * competition's schedule, results and table; a player's page and team.
 * (Following is ⇧Return, on the result itself.)
 */
export function actionsFor(doc: SearchDoc): SubAction[] {
  const e = doc.entity;
  if (!e) return [];
  if (e.kind === "team") {
    const team = { id: e.ref.id, name: e.ref.name, logo: e.ref.logo };
    const out: SubAction[] = [
      { action: "open", doc: { ...sub(doc, "open", e.ref.name, doc.target.kind === "href" ? doc.target.href : "/", doc.image ?? { kind: "icon", icon: "person" }, doc.target.kind === "href" ? doc.target.state : undefined), subtitle: "Team Page" } },
      { action: "roster", doc: sub(doc, "roster", e.ref.id.startsWith("espn-soccer-") ? "Squad" : "Roster", `${doc.target.kind === "href" ? doc.target.href : "/"}#roster`, { kind: "icon", icon: "person" }, doc.target.kind === "href" ? doc.target.state : undefined) },
      { action: "stats", doc: sub(doc, "stats", "Team Stats", `${doc.target.kind === "href" ? doc.target.href : "/"}#stats`, { kind: "icon", icon: "list" }, doc.target.kind === "href" ? doc.target.state : undefined) },
      { action: "schedule", doc: sub(doc, "schedule", "Schedule", schedulePath({ kind: "team", team }), { kind: "icon", icon: "calendar" }) },
      { action: "results", doc: sub(doc, "results", "Results", schedulePath({ kind: "team", team }, "results"), { kind: "icon", icon: "calendar" }) },
    ];
    if (e.league && hasTable(e.league)) out.push({ action: "standings", doc: sub(doc, "standings", `${e.league.shortName} Standings`, standingsPath(e.league.id, [e.ref.id]), { kind: "icon", icon: "list" }) });
    return out;
  }
  if (e.kind === "competition") {
    const l = e.league;
    const out: SubAction[] = [
      { action: "open", doc: { ...sub(doc, "open", l.name, doc.target.kind === "href" ? doc.target.href : "/", { kind: "icon", icon: l.sport }), subtitle: "Competition" } },
      { action: "schedule", doc: sub(doc, "schedule", "Schedule", schedulePath(scopeFor(l)), { kind: "icon", icon: "calendar" }) },
      { action: "results", doc: sub(doc, "results", "Results", schedulePath(scopeFor(l), "results"), { kind: "icon", icon: "calendar" }) },
    ];
    if (hasTable(l)) out.push({ action: "standings", doc: sub(doc, "standings", "Standings", standingsPath(l.id), { kind: "icon", icon: "list" }) });
    return out;
  }
  const p = e.ref;
  const out: SubAction[] = [{ action: "open", doc: { ...sub(doc, "open", p.name, doc.target.kind === "href" ? doc.target.href : "/", doc.image ?? { kind: "icon", icon: "person" }, doc.target.kind === "href" ? doc.target.state : undefined), subtitle: "Player Page" } }];
  return out;
}

/** Filters a result's own pages by what's typed after → (all of them when nothing is). */
export function rankActions(actions: readonly SubAction[], raw: string): SubAction[] {
  const q = prepareQuery(raw);
  if (q.words.length === 0) return [...actions];
  return actions
    .map((a) => ({ a, m: match(q, a.doc.names) }))
    .filter((x) => x.m)
    .sort((x, y) => y.m!.score - x.m!.score)
    .map((x) => x.a);
}

export { KIND_TITLE };
