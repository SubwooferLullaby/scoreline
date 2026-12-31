/**
 * The American leagues' playoffs as knockout trees: the NFL, the NBA, the
 * WNBA and the College Football Playoff, from ESPN's scoreboards and the
 * seeds in its standings. (MLB's postseason and CS2's tournaments are in
 * brackets.ts, soccer's cups in soccerCompetition.ts.)
 *
 * Each league says its tree as nodes: who can reach each side. `knit` finds
 * the game or series played at each node by its teams, turns it to the
 * tree's sides and carries every winner forward the moment they're through,
 * before ESPN names them in the next round. Pure, but for the loaders.
 */
import { bracketMatch, shortSummary, type Bracket, type BracketMatch, type BracketTeam, type TournamentBrackets } from "./brackets";
import { dayAndTime } from "./format";
import type { Fetcher } from "./http";
import { arr, at, bool, num, str, type JSONValue } from "./json";
import { parseDate } from "./providers/espn";
import { PLAYOFF_TITLE, type PlayoffLeague } from "./schedule";

const BOARD = "https://site.api.espn.com/apis/site/v2/sports";
const STANDINGS = "https://site.api.espn.com/apis/v2/sports";

export async function loadPlayoffs(league: PlayoffLeague, year: number, fetcher: Fetcher, now = Date.now(), signal?: AbortSignal): Promise<TournamentBrackets> {
  const get = (url: string) => fetcher(url, { signal });
  const done = (bracket: Bracket | null): TournamentBrackets => ({ title: PLAYOFF_TITLE[league], swiss: null, bracket });
  switch (league) {
    case "college-football":
      // ESPN files the playoff's games as one "week" (999) of the postseason.
      return done(collegeBracket(await get(`${BOARD}/football/college-football/scoreboard?seasontype=3&week=999&dates=${year}&limit=100`), now));
    case "nfl": {
      const [seeds, ...weeks] = await Promise.all([get(`${STANDINGS}/football/nfl/standings?season=${year}`), ...[1, 2, 3, 4, 5].map((week) => get(`${BOARD}/football/nfl/scoreboard?seasontype=3&week=${week}&dates=${year}`))]);
      return done(nflBracket(weeks, parseSeeds(seeds!), now));
    }
    case "nba": {
      const [seeds, boards] = await Promise.all([get(`${STANDINGS}/basketball/nba/standings?season=${year}`), monthBoards("basketball/nba", year, [4, 5, 6], get, now)]);
      return done(nbaBracket(boards, parseSeeds(seeds), now));
    }
    case "wnba":
      return done(wnbaBracket(await monthBoards("basketball/wnba", year, [9, 10, 11], get, now)));
  }
}

/** A month that's over never changes: kept for the session. */
const monthCache = new Map<string, JSONValue>();

/** The boards of a postseason's months, up to tomorrow's. */
async function monthBoards(path: string, year: number, months: readonly number[], get: (url: string) => Promise<JSONValue>, now: number): Promise<JSONValue[]> {
  const DAY = 86_400_000;
  const begun = months.filter((month) => Date.UTC(year, month - 1, 1) <= now + DAY);
  return Promise.all(
    begun.map(async (month) => {
      const url = `${BOARD}/${path}/scoreboard?dates=${year}${String(month).padStart(2, "0")}&limit=300`;
      const kept = monthCache.get(url);
      if (kept !== undefined) return kept;
      const board = await get(url);
      // Two days' grace: a late game's final, and ESPN's own corrections.
      if (Date.UTC(year, month, 1) + 2 * DAY < now) monthCache.set(url, board);
      return board;
    }),
  );
}

// MARK: - Seeds

export interface Seeds {
  /** By conference ("AFC", "East"), first seed first. */
  readonly groups: Readonly<Record<string, readonly BracketTeam[]>>;
  /** The fewest games any team has played: too few, and the seeds say nothing yet. */
  readonly played: number;
}

export function parseSeeds(json: JSONValue): Seeds {
  const groups: Record<string, BracketTeam[]> = {};
  let played = Infinity;
  for (const group of arr(at(json, "children"))) {
    const teams = arr(at(group, "standings", "entries")).flatMap((e): BracketTeam[] => {
      const stats = new Map(arr(at(e, "stats")).map((s) => [str(at(s, "name")), num(at(s, "value"))]));
      const id = str(at(e, "team", "id"));
      const seed = stats.get("playoffSeed");
      if (!id || !seed) return [];
      played = Math.min(played, (stats.get("wins") ?? 0) + (stats.get("losses") ?? 0) + (stats.get("ties") ?? 0));
      return [{ id, name: str(at(e, "team", "shortDisplayName")) ?? str(at(e, "team", "displayName")) ?? "", abbreviation: str(at(e, "team", "abbreviation")) ?? "", logo: str(at(e, "team", "logos", 0, "href")) ?? null, seed }];
    });
    const name = str(at(group, "abbreviation"));
    if (name && teams.length > 0) groups[name] = teams.sort((a, b) => a.seed! - b.seed!);
  }
  return { groups, played: Number.isFinite(played) ? played : 0 };
}

// MARK: - The tree

/** A matchup as ESPN has it, not yet in its place. */
interface Played {
  readonly round: number;
  /** "AFC", "East": which half, when the round's name says so. */
  readonly half: string | null;
  readonly match: BracketMatch;
}

/** One place in the tree: each side a team already there (a bye), or the winner of an earlier place. */
interface Node {
  readonly id: string;
  readonly round: number;
  readonly half: string | null;
  readonly top: Node | BracketTeam | null;
  readonly bottom: Node | BracketTeam | null;
  /** The places drawn before it with no line to it, while a reseeding league hasn't said who goes where. */
  readonly loose?: readonly Node[];
}

const isNode = (side: Node | BracketTeam | null): side is Node => side != null && "round" in side;
const won = (m: BracketMatch) => (m.winner === "top" ? m.top : m.winner === "bottom" ? m.bottom : null);

/** The tree with each place's game in it. */
function knit(root: Node, played: readonly Played[]): { matches: Record<string, BracketMatch>; finalID: string } {
  const matches: Record<string, BracketMatch> = {};
  const taken = new Set<Played>();
  const nodes: Node[] = [];
  const visit = (node: Node) => {
    for (const side of [node.top, node.bottom, ...(node.loose ?? [])]) if (isNode(side)) visit(side);
    nodes.push(node);
  };
  visit(root);

  /** Everyone who can be on a side. */
  const reach = (side: Node | BracketTeam | null): Set<string> => (side == null ? new Set() : isNode(side) ? new Set([...reach(side.top), ...reach(side.bottom), ...(side.loose ?? []).flatMap((n) => [...reach(n)])]) : new Set([side.id]));
  const placed = new Map<Node, Played>();
  for (const node of nodes) {
    const teams = reach(node);
    const game = played.find((p) => !taken.has(p) && p.round === node.round && [p.match.top, p.match.bottom].some((t) => t && teams.has(t.id)));
    if (game) {
      placed.set(node, game);
      taken.add(game);
    }
  }
  // A game whose teams aren't known belongs to the one place left in its round (and half): with two left, nobody has said which.
  for (const node of nodes) {
    if (placed.has(node)) continue;
    const alike = (n: { round: number; half: string | null }) => n.round === node.round && (n.half == null || node.half == null || n.half === node.half);
    const games = played.filter((p) => !taken.has(p) && alike(p));
    if (games.length === 1 && nodes.filter((n) => !placed.has(n) && alike(n)).length === 1) {
      placed.set(node, games[0]!);
      taken.add(games[0]!);
    }
  }

  const ids = new Map<Node, string>();
  const through = (side: Node | BracketTeam | null): BracketTeam | null => (isNode(side) ? won(matches[ids.get(side)!]!) : side);
  for (const node of nodes) {
    let match = placed.get(node)?.match ?? bracketMatch({ id: node.id });
    const [top, bottom] = [reach(node.top), reach(node.bottom)];
    if ((match.top && bottom.has(match.top.id)) || (match.bottom && top.has(match.bottom.id))) {
      match = { ...match, top: match.bottom, bottom: match.top, topScore: match.bottomScore, bottomScore: match.topScore, winner: match.winner && (match.winner === "top" ? "bottom" : "top") };
    }
    const feeders = [...[node.top, node.bottom].filter(isNode), ...(node.loose ?? [])].map((n) => ids.get(n)!);
    ids.set(node, match.id);
    matches[match.id] = { ...match, top: match.top ?? through(node.top), bottom: match.bottom ?? through(node.bottom), feeders, loose: node.loose != null };
  }
  return { matches, finalID: ids.get(root)! };
}

/** The teams' seeds put on them (ESPN's boards leave them out). */
function seeded(played: readonly Played[], groups: Seeds["groups"]): Played[] {
  const seeds = new Map(Object.values(groups).flat().map((t) => [t.id, t.seed!]));
  const put = (t: BracketTeam | null) => (t && seeds.has(t.id) ? { ...t, seed: seeds.get(t.id)! } : t);
  return played.map((p) => ({ ...p, match: { ...p.match, top: put(p.match.top), bottom: put(p.match.bottom) } }));
}

// MARK: - Reading a board

const headlineOf = (e: JSONValue) => str(at(e, "competitions", 0, "notes", 0, "headline")) ?? "";
const boardEvents = (boards: readonly JSONValue[]) => boards.flatMap((b) => arr(at(b, "events")));

function boardTeam(competitor: JSONValue): BracketTeam | null {
  const team = at(competitor, "team");
  const id = str(at(team, "id"));
  // "TBD" is a team of its own at ESPN, with a negative ID.
  if (!id || id.startsWith("-")) return null;
  return { id, name: str(at(team, "shortDisplayName")) ?? str(at(team, "displayName")) ?? "", abbreviation: str(at(team, "abbreviation")) ?? "", logo: str(at(team, "logo")) ?? null };
}

/** The home and the away side: at a neutral site ESPN's "home" is the higher seed. */
function sides(e: JSONValue): [JSONValue, JSONValue] {
  const list = arr(at(e, "competitions", 0, "competitors"));
  const find = (where: string) => list.find((c) => str(at(c, "homeAway")) === where) ?? null;
  return [find("home"), find("away")];
}

/** ESPN's boards send scores as text. */
function scoreOf(value: JSONValue): number | null {
  const text = str(value);
  return text ? Number(text) : null;
}

/** A matchup that is one game: its score, its place and time until it starts, its status after. */
function singleGame(e: JSONValue, league: PlayoffLeague, place: string | null, now: number): BracketMatch | null {
  const id = str(at(e, "id"));
  if (!id) return null;
  const state = str(at(e, "status", "type", "state"));
  const [home, away] = sides(e);
  const start = bool(at(e, "competitions", 0, "timeValid")) === false ? null : parseDate(str(at(e, "date")));
  const when = state === "pre" ? (start == null ? null : dayAndTime(start, now)) : (str(at(e, "status", "type", "shortDetail")) ?? null);
  return bracketMatch({
    id,
    top: boardTeam(home),
    bottom: boardTeam(away),
    topScore: state === "pre" ? null : scoreOf(at(home, "score")),
    bottomScore: state === "pre" ? null : scoreOf(at(away, "score")),
    winner: state === "post" ? (bool(at(home, "winner")) ? "top" : bool(at(away, "winner")) ? "bottom" : null) : null,
    live: state === "in",
    // The time first: a narrow card cuts the end off.
    note: [when, place].filter(Boolean).join(" · ") || null,
    href: `/game/espn-${id}?league=${league}`,
  });
}

/** Each series from its games: the standing after the latest, and the game to open (the live one, else the next, else the last). */
function seriesOf(boards: readonly JSONValue[], league: PlayoffLeague, roundOf: (headline: string) => { round: number; half: string | null } | null): Played[] {
  const series = new Map<string, { round: number; half: string | null; games: JSONValue[] }>();
  for (const e of boardEvents(boards)) {
    // ESPN attaches a series to the same teams' regular-season games too.
    if (str(at(e, "season", "slug")) !== "post-season") continue;
    const place = roundOf(headlineOf(e));
    const teams = sides(e).map(boardTeam);
    if (!place || !teams[0] || !teams[1]) continue;
    const key = `${place.round}:${teams.map((t) => t!.id).sort().join("-")}`;
    const entry = series.get(key) ?? { ...place, games: [] };
    entry.games.push(e);
    series.set(key, entry);
  }
  return [...series].map(([key, { round, half, games }]) => {
    games.sort((a, b) => (str(at(a, "date")) ?? "").localeCompare(str(at(b, "date")) ?? ""));
    const state = (e: JSONValue) => str(at(e, "status", "type", "state"));
    const live = games.find((e) => state(e) === "in");
    const last = games.filter((e) => state(e) === "post").at(-1);
    // The first game is at the higher seed's.
    const [top, bottom] = sides(games[0]!).map(boardTeam) as [BracketTeam, BracketTeam];
    const standing = at(live ?? last ?? games[0]!, "competitions", 0, "series");
    const wins = new Map(arr(at(standing, "competitors")).map((c) => [str(at(c, "id")), num(at(c, "wins")) ?? 0]));
    const [topScore, bottomScore] = [wins.get(top.id) ?? null, wins.get(bottom.id) ?? null];
    const over = bool(at(standing, "completed")) === true;
    const open = live ?? (over ? last : games.find((e) => state(e) === "pre")) ?? last ?? games[0]!;
    const summary = str(at(standing, "summary"));
    return {
      round,
      half,
      match: bracketMatch({
        id: `series-${key}`,
        top,
        bottom,
        topScore,
        bottomScore,
        winner: over && topScore != null && bottomScore != null && topScore !== bottomScore ? (topScore > bottomScore ? "top" : "bottom") : null,
        live: live != null,
        note: summary ? shortSummary(summary) : null,
        href: `/game/espn-${str(at(open, "id"))}?league=${league}`,
      }),
    };
  });
}

// MARK: - College Football Playoff

/** Each quarterfinal's bye and the seeds of the first-round game it waits for, top to bottom; the first two and the last two meet in a semifinal. */
const COLLEGE_PATHS = [
  [1, 8, 9],
  [4, 5, 12],
  [2, 7, 10],
  [3, 6, 11],
] as const;

/** "College Football Playoff Quarterfinal at the Rose Bowl Presented by Prudential" → "Rose Bowl". */
function bowlName(headline: string): string | null {
  const place = headline.split(" at the ")[1];
  return place ? place.replace(/ (Game )?(Pres\.|Presented) by .*$/, "") : null;
}

/** First Round → Quarterfinals → Semifinals → Championship: the 12-team field's fixed tree. Null until the field is set. */
export function collegeBracket(board: JSONValue, now: number): Bracket | null {
  const teams = new Map<number, BracketTeam>();
  const seedOf = (competitor: JSONValue) => num(at(competitor, "curatedRank", "current")) ?? 99;
  const events = arr(at(board, "events")).filter((e) => headlineOf(e).startsWith("College Football Playoff"));
  for (const c of events.flatMap(sides)) {
    const team = boardTeam(c);
    if (team && seedOf(c) <= 12) teams.set(seedOf(c), { ...team, seed: seedOf(c) });
  }
  if (teams.size < 12) return null;
  const played = events.flatMap((e): Played[] => {
    const headline = headlineOf(e);
    const round = headline.includes("First Round") ? 0 : headline.includes("Quarterfinal") ? 1 : headline.includes("Semifinal") ? 2 : headline.includes("National Championship") ? 3 : null;
    const match = singleGame(e, "college-football", bowlName(headline), now);
    return round != null && match ? [{ round, half: null, match }] : [];
  });
  const seed = (n: number) => teams.get(n)!;
  const quarters = COLLEGE_PATHS.map(([bye, high, low], i): Node => ({ id: `quarter-${i}`, round: 1, half: null, top: seed(bye), bottom: { id: `first-${i}`, round: 0, half: null, top: seed(high), bottom: seed(low) } }));
  const semi = (i: number): Node => ({ id: `semi-${i}`, round: 2, half: null, top: quarters[i * 2]!, bottom: quarters[i * 2 + 1]! });
  const root: Node = { id: "final", round: 3, half: null, top: semi(0), bottom: semi(1) };
  return { rounds: ["First Round", "Quarterfinals", "Semifinals", "Championship"], ...knit(root, seeded(played, { all: [...teams.values()] })), extra: [] };
}

// MARK: - NFL

/** Wild Card → Divisional → Conference → Super Bowl. The NFL reseeds: the top seed plays the lowest left, so the lines to the Divisional Round wait for the Wild Card. */
export function nflBracket(weeks: readonly JSONValue[], seeds: Seeds, now: number): Bracket | null {
  const played = seeded(
    boardEvents(weeks).flatMap((e): Played[] => {
      const headline = headlineOf(e);
      const round = headline.includes("Wild Card") ? 0 : headline.includes("Divisional") ? 1 : /^[AN]FC Championship/.test(headline) ? 2 : headline.startsWith("Super Bowl") ? 3 : null;
      const match = singleGame(e, "nfl", round === 3 ? headline : null, now);
      return round != null && match ? [{ round, half: /^[AN]FC/.exec(headline)?.[0] ?? null, match }] : [];
    }),
    seeds.groups,
  );
  const known = played.some((p) => p.round === 0 && p.match.top && p.match.bottom);
  const halves = ["AFC", "NFC"];
  if (halves.some((h) => (seeds.groups[h]?.length ?? 0) < 7) || (!known && seeds.played < 8)) return null;
  const champions = halves.map((half): Node => {
    const seed = (n: number) => seeds.groups[half]![n - 1]!;
    const wildCard = (high: number, low: number): Node => ({ id: `${half}-wc-${high}`, round: 0, half, top: seed(high), bottom: seed(low) });
    const games = [wildCard(4, 5), wildCard(2, 7), wildCard(3, 6)];
    const has = (p: Played, t: BracketTeam) => p.match.top?.id === t.id || p.match.bottom?.id === t.id;
    const divisional = (top: Node | BracketTeam | null, bottom: Node | null, i: number, loose?: readonly Node[]): Node => ({ id: `${half}-div-${i}`, round: 1, half, top, bottom, ...(loose ? { loose } : {}) });
    // Who the top seed drew: from its game, or the lowest seed left once all three are over.
    const drawn = played.find((p) => p.round === 1 && has(p, seed(1)));
    const winners = games.map((g) => {
      const game = played.find((p) => p.round === 0 && (has(p, g.top as BracketTeam) || has(p, g.bottom as BracketTeam)));
      return game ? won(game.match) : null;
    });
    const opponent = (drawn && [drawn.match.top, drawn.match.bottom].find((t) => t && t.id !== seed(1).id)) || (winners.every(Boolean) ? winners.reduce((a, b) => (a!.seed! > b!.seed! ? a : b)) : null);
    const from = opponent ? games.findIndex((g) => [g.top, g.bottom].some((t) => (t as BracketTeam).id === opponent.id)) : -1;
    const [first, second] =
      from >= 0
        ? [divisional(seed(1), games[from]!, 0), (([a, b]) => divisional(a!, b!, 1))(games.filter((_, i) => i !== from))]
        : [divisional(seed(1), null, 0, [games[0]!]), divisional(null, null, 1, games.slice(1))];
    return { id: `${half}-title`, round: 2, half, top: first, bottom: second };
  });
  const root: Node = { id: "super-bowl", round: 3, half: null, top: champions[0]!, bottom: champions[1]! };
  return { rounds: ["Wild Card", "Divisional", "Championships", "Super Bowl"], ...knit(root, played), extra: [], halves: ["AFC", "NFC"], projected: !known };
}

// MARK: - NBA and WNBA

const NBA_PAIRS = [
  [1, 8],
  [4, 5],
  [2, 7],
  [3, 6],
] as const;

/** First Round → Conference Semifinals → Conference Finals → NBA Finals, East over West. */
export function nbaBracket(boards: readonly JSONValue[], seeds: Seeds, now: number): Bracket | null {
  const played = seeded(
    seriesOf(boards, "nba", (headline) => {
      const half = /^(East|West)/.exec(headline)?.[1] ?? null;
      const round = headline.startsWith("NBA Finals") ? 3 : !half ? null : headline.includes("1st Round") ? 0 : headline.includes("Semifinals") ? 1 : headline.includes("Finals") ? 2 : null;
      return round == null ? null : { round, half };
    }),
    seeds.groups,
  );
  const known = played.some((p) => p.round === 0);
  const halves = ["East", "West"];
  if (halves.some((h) => (seeds.groups[h]?.length ?? 0) < 8) || (!known && seeds.played < 20)) return null;
  const champions = halves.map((half): Node => {
    const firsts = NBA_PAIRS.map(([high, low]): Node => ({ id: `${half}-first-${high}`, round: 0, half, top: seeds.groups[half]![high - 1]!, bottom: seeds.groups[half]![low - 1]! }));
    const semi = (i: number): Node => ({ id: `${half}-semi-${i}`, round: 1, half, top: firsts[i * 2]!, bottom: firsts[i * 2 + 1]! });
    return { id: `${half}-final`, round: 2, half, top: semi(0), bottom: semi(1) };
  });
  const root: Node = { id: "nba-finals", round: 3, half: null, top: champions[0]!, bottom: champions[1]! };
  return { rounds: ["First Round", "Conf. Semifinals", "Conf. Finals", "NBA Finals"], ...knit(root, played), extra: halves.flatMap((half) => playIn(half, boards, known ? [] : seeds.groups[half]!, now)), extraTitle: "Play-In", halves: ["Eastern Conference", "Western Conference"], projected: !known };
}

/**
 * A conference's Play-In: 7 against 8 for the seventh seed; its loser, against
 * the winner of 9 and 10, for the eighth. From the games ESPN has, else from
 * today's seeds. Played games carry no seeds: the standings hold the ones
 * they decided, not the ones they were played with.
 */
function playIn(half: string, boards: readonly JSONValue[], seeds: readonly BracketTeam[], now: number): Bracket["extra"] {
  const game = (place: string) => {
    const e = boardEvents(boards).find((b) => headlineOf(b).startsWith(`NBA Play-In - ${half} - ${place}`));
    return e ? singleGame(e, "nba", null, now) : null;
  };
  const between = (high: number, low: number) => bracketMatch({ id: `${half}-play-in-${high}`, top: seeds[high - 1] ?? null, bottom: seeds[low - 1] ?? null });
  const [seventh, ninth, eighth] = [game("7th Place") ?? between(7, 8), game("9th Place") ?? between(9, 10), game("8th Seed")];
  const loser = seventh.winner && (seventh.winner === "top" ? seventh.bottom : seventh.top);
  const last = eighth ?? bracketMatch({ id: `${half}-play-in-last` });
  return [
    { title: `${half} · 7 vs. 8`, match: seventh },
    { title: `${half} · 9 vs. 10`, match: ninth },
    { title: `${half} · For the 8th Seed`, match: { ...last, top: last.top ?? loser, bottom: last.bottom ?? won(ninth) } },
  ];
}

/** First Round → Semifinals → WNBA Finals. ESPN seeds the WNBA by conference, not the playoffs' one table, so the halves are read from the semifinals. */
export function wnbaBracket(boards: readonly JSONValue[]): Bracket | null {
  const played = seriesOf(boards, "wnba", (headline) => (headline.startsWith("First Round") ? { round: 0, half: null } : headline.startsWith("WNBA Semifinals") ? { round: 1, half: null } : headline.startsWith("WNBA Finals") ? { round: 2, half: null } : null));
  const firsts = played.filter((p) => p.round === 0);
  if (firsts.length !== 4) return null;
  const nodes = firsts.map((p, i): Node => ({ id: `first-${i}`, round: 0, half: null, top: p.match.top, bottom: p.match.bottom }));
  const pairs = played.filter((p) => p.round === 1).map((semi) => nodes.filter((n) => [semi.match.top, semi.match.bottom].some((t) => t && [n.top, n.bottom].some((s) => (s as BracketTeam).id === t.id))));
  const first = pairs.find((p) => p.length === 2);
  const semi = (list: readonly Node[], i: number): Node => (first ? { id: `semi-${i}`, round: 1, half: null, top: list[0]!, bottom: list[1]! } : { id: `semi-${i}`, round: 1, half: null, top: null, bottom: null, loose: list });
  const root: Node = { id: "wnba-finals", round: 2, half: null, top: semi(first ?? nodes.slice(0, 2), 0), bottom: semi(first ? nodes.filter((n) => !first.includes(n)) : nodes.slice(2), 1) };
  return { rounds: ["First Round", "Semifinals", "WNBA Finals"], ...knit(root, played), extra: [] };
}
