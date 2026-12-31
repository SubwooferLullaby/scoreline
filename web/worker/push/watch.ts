/**
 * Watching games for push alerts: when to look at which scoreboard, what
 * changed since the last look, and what that's worth saying. The words and
 * the rules are the open tab's own (src/data/notifier.ts, following.ts), and
 * so are the parsers.
 *
 * - **Only what's needed.** A league's scoreboard is read every minute while
 *   a game someone follows is on or about to start, else once an hour to find
 *   the next one, and never when nobody follows anyone in it. A soccer club's
 *   fixtures, every six hours, say which competition's scoreboard is next.
 * - **News, not history.** A game's first look only notes it. So does a look
 *   that comes after its `fresh_until`: after an outage, what was missed
 *   isn't told late.
 * - **Once.** A look claims its row first, and each change is written over
 *   the exact version it was compared with, in one transaction with its
 *   alert. Two runs at once, or one retried, tell it once.
 */
import type { PushMessage } from "../../shared/push";
import { EASTERN, compactDay, dayKeyIn } from "../../src/data/days";
import type { Fetcher } from "../../src/data/fetcher";
import { gameHref } from "../../src/data/gameHref";
import { leagueResolving } from "../../src/data/leagues";
import { competitors, type League, type ScoreEvent } from "../../src/data/models";
import { alertFor } from "../../src/data/notifier";
import { fetchCounterStrike } from "../../src/data/providers/counterStrike";
import { parseBoards, scoreboardURLs } from "../../src/data/providers/espn";
import { parseTeamSchedule, scoreboardURL, teamScheduleURL, teamSource } from "../../src/data/providers/schedule";
import { sortDate } from "../../src/data/schedule";
import { espnTeamID } from "../../src/data/teams";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** The next minute's run, wherever in the minute this one is. */
const NEXT_RUN = 30_000;
/** Watched every minute from this long before its start. */
const LEAD = 6 * MINUTE;
/** A start this long past is a delay still worth watching for; after it, a feed that never moved on. */
const DELAYED = 3 * HOUR;
/** Between looks for the next game. */
export const IDLE = HOUR;
const FIXTURES = 6 * HOUR;
/** A look this late has a gap behind it. */
const GRACE = 5 * MINUTE;

/** After reading only one of a club's two pages. */
const HALF_READ = 10 * MINUTE;
/** A game that was on and isn't on its scoreboard any more is looked for this long. */
const MISSING = HOUR;

/** A row due a look (`push_looks`). */
export interface Look {
  readonly id: string;
  readonly look_at: number;
  readonly fresh_until: number;
}

export const isClub = (id: string) => id.startsWith("espn-soccer-");

// MARK: - The rules (pure)

const finished = (e: ScoreEvent) => e.state === "final";

/** When a scoreboard is worth the next look, from the watched games on it. */
export function nextLook(games: readonly ScoreEvent[], now: number): number {
  let next = now + IDLE;
  for (const game of games) {
    if (finished(game) || (game.state === "scheduled" && game.start < now - DELAYED)) continue;
    next = Math.min(next, game.state === "live" ? 0 : game.start - LEAD);
  }
  return Math.max(next, now + NEXT_RUN);
}

/** What was last seen of a game (`push_games`). */
export interface Seen {
  readonly event: ScoreEvent;
  readonly version: number;
  readonly told: string | null;
  /** Since when it hasn't been on its scoreboard, while it isn't. */
  readonly missing?: number | null;
}

export interface Change {
  readonly event: ScoreEvent;
  /** Null for a first look. */
  readonly before: Seen | null;
  readonly alert: PushMessage | null;
}

/** All an alert turns on: the rest of a reading (the clock, the count) moves every minute and isn't worth a write. */
const reading = (e: ScoreEvent) => [e.state, e.start, ...competitors(e).map((c) => c.score)].join("|");

const words = (m: PushMessage) => `${m.title}\n${m.body}`;

/** The watched games that changed, each with its alert when it's news. `fresh`: no gap behind this look. */
export function changes(seen: ReadonlyMap<string, Seen>, games: readonly ScoreEvent[], board: string, fresh: boolean, now: number): Change[] {
  return games.flatMap((event): Change[] => {
    const before = seen.get(event.id) ?? null;
    // Over before anyone looked: nothing more will happen to it.
    if (!before) return finished(event) ? [] : [{ event, before, alert: null }];
    if (reading(before.event) === reading(event)) return [];
    const alert = fresh && (before.missing == null || now - before.missing <= GRACE) ? alertFor(before.event, event, now) : null;
    const message = alert && { ...alert, path: gameHref(event.id, board) };
    // A feed that went back and forth: said already.
    return [{ event, before, alert: message && words(message) !== before.told ? message : null }];
  });
}

/** The games that were on, or due to be, and aren't on the scoreboard now: an answer cut short, or a day's page that didn't come. */
export function missingGames(seen: ReadonlyMap<string, Seen>, events: readonly ScoreEvent[], now: number): string[] {
  const here = new Set(events.map((e) => e.id));
  return [...seen].flatMap(([id, { event, missing }]) =>
    !here.has(id) && !finished(event) && event.start <= now + LEAD && event.start > now - 12 * HOUR && (missing == null || now - missing < MISSING) ? [id] : [],
  );
}

/** The Eastern days (as ESPN files games) a daily league's look covers: now, up to the next look, and any game still on from the evening before. */
export function daysToRead(unfinished: readonly number[], now: number): string[] {
  const times = [now, now + IDLE + LEAD, ...unfinished.filter((start) => start > now - 12 * HOUR && start < now)];
  return [...new Set(times.map((t) => compactDay(dayKeyIn(t, EASTERN))))].sort();
}

// MARK: - Looking

/** Looks at a due row, unless another run has it. The number of alerts it made. */
export async function look(env: Env, due: Look, fetcher: Fetcher, now: number): Promise<number> {
  // The claim is also the retry: a look that fails comes round again next minute.
  const lease = now + NEXT_RUN;
  const claimed = await env.DB.prepare(`update push_looks set look_at = ? where id = ? and look_at = ? returning id`).bind(lease, due.id, due.look_at).first();
  if (!claimed) return 0;
  return isClub(due.id) ? lookAtClub(env, due.id, lease, fetcher, now) : lookAtBoard(env, due, lease, fetcher, now);
}

/** A club's fixtures: puts the scoreboards of its games until the next look in line. */
async function lookAtClub(env: Env, id: string, lease: number, fetcher: Fetcher, now: number): Promise<number> {
  const db = env.DB;
  const source = teamSource(id);
  const followed = source && (await db.prepare(`select 1 from push_follows where team_id = ? limit 1`).bind(id).first());
  if (!followed) {
    await db.prepare(`delete from push_looks where id = ? and look_at = ?`).bind(id, lease).run();
    return 0;
  }
  // Fixtures, and results: a game that's on can be in either.
  const urls = [teamScheduleURL(source.path, source.team, { fixtures: true }), teamScheduleURL(source.path, source.team)];
  const { pages, whole } = await readAll(urls, fetcher);
  const until = now + FIXTURES + LEAD;
  const boards = new Map<string, number>();
  for (const item of pages.flatMap((p) => parseTeamSchedule(p as never, source.path, source.league, source.sport, now).items)) {
    const start = sortDate(item);
    if ((item.status !== "scheduled" && item.status !== "live") || start < now - DELAYED || start > until) continue;
    const board = leagueResolving(item.league)?.id;
    if (board) boards.set(board, Math.min(boards.get(board) ?? Infinity, start - LEAD));
  }
  await db.batch([
    ...[...boards].map(([board, at]) =>
      db.prepare(`insert into push_looks (id, look_at) values (?, ?) on conflict (id) do update set look_at = min(look_at, excluded.look_at)`).bind(board, at),
    ),
    db.prepare(`update push_looks set look_at = ? where id = ? and look_at = ?`).bind(now + (whole ? FIXTURES : HALF_READ), id, lease),
  ]);
  return 0;
}

async function lookAtBoard(env: Env, due: Look, lease: number, fetcher: Fetcher, now: number): Promise<number> {
  const db = env.DB;
  const board = due.id;
  const league = leagueResolving(board);
  const drop = () => db.prepare(`delete from push_looks where id = ? and look_at = ?`).bind(board, lease);
  if (!league || league.source.kind === "ifsc") {
    await drop().run();
    return 0;
  }
  const rows = await db.prepare(`select id, start, event, version, told, missing_since from push_games where board = ?`).bind(board).all<{ id: string; start: number; event: string; version: number; told: string | null; missing_since: number | null }>();
  const seen = new Map<string, Seen>(rows.results.map((r) => [r.id, { event: JSON.parse(r.event) as ScoreEvent, version: r.version, told: r.told, missing: r.missing_since }]));

  const { events, whole } = await readBoard(league, [...seen.values()].filter((s) => !finished(s.event)).map((s) => s.event.start), fetcher, now);
  const teams = [...new Set(events.flatMap((e) => competitors(e).flatMap((c) => c.id ?? [])))];
  const followed = new Set(
    (await db.prepare(`select t.value as team from json_each(?) t where exists (select 1 from push_follows f where f.team_id = t.value)`).bind(JSON.stringify(teams)).all<{ team: string }>()).results.map((r) => r.team),
  );
  const mine = events.filter((e) => competitors(e).some((c) => c.id != null && followed.has(c.id)));

  const missing = missingGames(seen, events, now);
  /** Everything there is to see was seen: if not, it's looked at again next minute. */
  const complete = whole && missing.length === 0;

  // Nothing left to watch: a soccer competition waits for a club's fixtures to name it again, a league for someone to follow a team in it.
  const over = complete && mine.every(finished) && (league.sport === "soccer" || !(await anyoneFollows(db, league)));
  const run = crypto.randomUUID();
  const next = complete ? nextLook(mine, now) : now + NEXT_RUN;
  const found = changes(seen, mine, board, now <= due.fresh_until, now);
  const statements = found.flatMap(({ event, before, alert }) => {
    // What a tile draws isn't compared: it needn't be kept.
    const json = JSON.stringify({ ...event, snapshot: null });
    if (!before) return [db.prepare(`insert or ignore into push_games (board, id, start, event, version, run) values (?, ?, ?, ?, 1, ?)`).bind(board, event.id, event.start, json, run)];
    const write = db
      .prepare(`update push_games set start = ?, event = ?, version = version + 1, run = ?, told = coalesce(?, told), missing_since = null where board = ? and id = ? and version = ?`)
      .bind(event.start, json, run, alert && words(alert), board, event.id, before.version);
    if (!alert) return [write];
    const sides = JSON.stringify(competitors(event).flatMap((c) => c.id ?? []));
    // Only when the line above took: another look may have told this change already.
    const tell = db
      .prepare(
        `insert into push_alerts (game, run, message, teams, created_at)
         select ?1, ?2, ?3, ?4, ?5 from push_games where board = ?6 and id = ?1 and run = ?2
         on conflict (game) do update set run = excluded.run, message = excluded.message, teams = excluded.teams, created_at = excluded.created_at, stop_user = after_user, stop_endpoint = after_endpoint, wrapped = 0`,
      )
      .bind(event.id, run, JSON.stringify(alert), sides, now, board);
    return [write, tell];
  });
  // Followed by nobody now, a game is forgotten: followed again later, what happened meanwhile isn't news.
  const watched = new Set(mine.map((e) => e.id));
  const dropped = events.filter((e) => seen.has(e.id) && !watched.has(e.id)).map((e) => e.id);
  const lost = missing.filter((id) => seen.get(id)?.missing == null);
  const back = mine.filter((e) => seen.get(e.id)?.missing != null).map((e) => e.id);
  const among = "board = ? and id in (select value from json_each(?))";
  await db.batch([
    ...statements,
    ...(dropped.length ? [db.prepare(`delete from push_games where ${among}`).bind(board, JSON.stringify(dropped))] : []),
    ...(lost.length ? [db.prepare(`update push_games set missing_since = ? where ${among}`).bind(now, board, JSON.stringify(lost))] : []),
    ...(back.length ? [db.prepare(`update push_games set missing_since = null where ${among}`).bind(board, JSON.stringify(back))] : []),
    // `look_at` only if nobody asked for a sooner look meanwhile (a new follow).
    over ? drop() : db.prepare(`update push_looks set fresh_until = ?1 + ${GRACE}, look_at = case when look_at = ?3 then ?1 else look_at end where id = ?2`).bind(next, board, lease),
  ]);
  return found.filter((c) => c.alert).length;
}

async function anyoneFollows(db: D1Database, league: League): Promise<boolean> {
  const prefix = league.source.kind === "espn" ? espnTeamID(league.source.path, league.sport, "") : "cs-";
  // ':' comes right after '9': every ID that starts with the prefix and a digit.
  return (await db.prepare(`select 1 from push_follows where team_id >= ? and team_id < ? limit 1`).bind(`${prefix}0`, `${prefix}:`).first()) != null;
}

async function readBoard(league: League, unfinished: readonly number[], fetcher: Fetcher, now: number): Promise<{ events: ScoreEvent[]; whole: boolean }> {
  if (league.source.kind !== "espn") return { events: await fetchCounterStrike(fetcher), whole: true };
  const { path, weekly } = league.source;
  // The app's own URLs, so a look and the people watching share one copy at the edge.
  const urls = weekly ? scoreboardURLs(path, true, now) : daysToRead(unfinished, now).map((day) => `${scoreboardURL(path, { kind: "undated" })}?dates=${day}`);
  const { pages, whole } = await readAll(urls, fetcher);
  return { events: parseBoards(pages as never, path, league.sport, now), whole };
}

/** Every page that answers with a list of games, and whether they all did; throws when none does. */
async function readAll(urls: readonly string[], fetcher: Fetcher): Promise<{ pages: unknown[]; whole: boolean }> {
  const settled = await Promise.allSettled(
    urls.map(async (url) => {
      const page: unknown = await fetcher(url);
      if (!Array.isArray((page as { events?: unknown } | null)?.events)) throw new Error(`No games in ${url}`);
      return page;
    }),
  );
  const pages = settled.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
  if (pages.length === 0) throw settled[0]?.status === "rejected" ? settled[0].reason : new Error("Nothing to read");
  return { pages, whole: pages.length === urls.length };
}
