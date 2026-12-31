/**
 * Sending an alert to everyone who asked for it, a page of browsers at a
 * time, in order of account.
 *
 * A page is claimed before it's sent (the alert's place in the list moves
 * past it), so nobody gets an alert twice, whatever overlaps or is retried;
 * if a run dies in the middle of a page, the rest of that page misses it. A
 * game's newer alert replaces the one still going out and carries on from its
 * place, round to where it began: whoever missed the last one is first.
 */
import { prepare, type Vapid } from "./webpush";

/**
 * Browsers per invocation. Workers Free allows 50 requests out and 10 ms of
 * CPU for each invocation; a message costs one request and about 0.12 ms of
 * encryption (measured in workerd; ARCHITECTURE.md § Push).
 */
export const PAGE = 25;
/** Requests waiting for an answer at once: the platform's limit is six. */
const AT_ONCE = 6;
/** An alert that hasn't gone out by now is old news. */
export const STALE = 10 * 60_000;
/** How long a push service holds one for a phone that's off, in seconds. */
const TTL = 3600;

interface AlertRow {
  readonly game: string;
  readonly run: string;
  readonly message: string;
  readonly teams: string;
  readonly created_at: number;
  readonly after_user: string;
  readonly after_endpoint: string;
  readonly stop_user: string;
  readonly stop_endpoint: string;
  readonly wrapped: number;
}

interface Browser {
  readonly user_id: string;
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
}

export interface Sent {
  readonly sent: number;
  readonly failed: number;
  /** Subscriptions that were over, dropped. */
  readonly gone: number;
  /** There are more people to tell. */
  readonly more: boolean;
}

const NONE: Sent = { sent: 0, failed: 0, gone: 0, more: false };

/** The runtime's own refusal once an invocation has made all the requests it may. */
const outOfRequests = (error: unknown) => /too many (subrequests|api requests)/i.test(String(error));

/** Sends a game's alert to the next page of people. */
export async function sendPage(env: Env, as: Vapid, game: string, now: number): Promise<Sent> {
  const db = env.DB;
  const alert = await db.prepare(`select * from push_alerts where game = ?`).bind(game).first<AlertRow>();
  if (!alert) return NONE;
  const done = () => db.prepare(`delete from push_alerts where game = ? and run = ?`).bind(game, alert.run);
  if (now - alert.created_at > STALE) {
    await done().run();
    return NONE;
  }

  // It began part way down: past the end, it starts again from the top as far as there.
  const toWrap = alert.stop_user !== "" && !alert.wrapped;
  const wrap = (from: Pick<Browser, "user_id" | "endpoint">) =>
    db
      .prepare(`update push_alerts set after_user = '', after_endpoint = '', wrapped = 1 where game = ? and run = ? and after_user = ? and after_endpoint = ? and wrapped = 0`)
      .bind(game, alert.run, from.user_id, from.endpoint);

  const [home, away] = JSON.parse(alert.teams) as string[];
  // Each team's followers from here on, a page of each (in index order, so it reads no more than that), then their browsers.
  // Only those with a browser: a signed-out follower on the page would make it short, and a short page is the last.
  const people = (n: number) =>
    `select user_id from (select user_id from push_follows f where team_id = ?${n} and user_id >= ?3 and exists (select 1 from push_subscriptions b where b.user_id = f.user_id) order by user_id limit ${PAGE + 1})`;
  const { results: page } = await db
    .prepare(
      `select s.user_id, s.endpoint, s.p256dh, s.auth from (${people(1)} union ${people(2)}) u
       join push_subscriptions s on s.user_id = u.user_id
       where (s.user_id, s.endpoint) > (?3, ?4) and (?5 = 0 or (s.user_id, s.endpoint) <= (?6, ?7)) order by s.user_id, s.endpoint limit ${PAGE}`,
    )
    .bind(home ?? "", away ?? "", alert.after_user, alert.after_endpoint, alert.wrapped, alert.stop_user, alert.stop_endpoint)
    .all<Browser>();
  const last = page.at(-1);
  if (!last) {
    await (toWrap ? wrap({ user_id: alert.after_user, endpoint: alert.after_endpoint }) : done()).run();
    return { ...NONE, more: toWrap };
  }

  const move = (from: Pick<Browser, "user_id" | "endpoint">, to: Pick<Browser, "user_id" | "endpoint">) =>
    db
      .prepare(`update push_alerts set after_user = ?, after_endpoint = ? where game = ? and run = ? and after_user = ? and after_endpoint = ? and wrapped = ? returning game`)
      .bind(to.user_id, to.endpoint, game, alert.run, from.user_id, from.endpoint, alert.wrapped)
      .first();
  if (!(await move({ user_id: alert.after_user, endpoint: alert.after_endpoint }, last))) return NONE;

  const payload = new TextEncoder().encode(alert.message);
  const gone: string[] = [];
  const statuses: Record<string, number> = {};
  const count = (key: string) => (statuses[key] = (statuses[key] ?? 0) + 1);
  let sent = 0;
  /** The first browser that never got its request, when the invocation ran out of them. */
  let cut = page.length;
  for (let i = 0; i < cut; i += AT_ONCE) {
    // Posted in the page's order, so when the runtime starts refusing, everyone before the cut was written to and nobody after.
    const ready = await Promise.allSettled(page.slice(i, i + AT_ONCE).map((to) => prepare({ to, payload, ttl: TTL, topic: game }, as, now)));
    const posted = await Promise.allSettled(ready.map((r) => (r.status === "fulfilled" ? r.value.post() : Promise.reject(r.reason))));
    posted.forEach((p, n) => {
      const to = page[i + n]!;
      if (p.status === "rejected") {
        if (outOfRequests(p.reason)) cut = Math.min(cut, i + n);
        else count(p.reason instanceof Error ? p.reason.name : "error");
      } else if (p.value >= 200 && p.value < 300) sent += 1;
      else {
        count(`${new URL(to.endpoint).hostname} ${p.value}`);
        if (p.value === 404 || p.value === 410) gone.push(to.endpoint);
      }
    });
  }
  // Those after the cut were never written to: the next run starts with them.
  if (cut < page.length) await move(last, cut > 0 ? page[cut - 1]! : { user_id: alert.after_user, endpoint: alert.after_endpoint });
  if (gone.length) await db.prepare(`delete from push_subscriptions where endpoint in (select value from json_each(?))`).bind(JSON.stringify(gone)).run();
  const failed = Object.values(statuses).reduce((a, b) => a + b, 0) - gone.length;
  if (failed > 0) console.log(JSON.stringify({ event: "push_failed", statuses }));
  const end = page.length < PAGE && cut === page.length;
  if (end) await (toWrap ? wrap(last) : done()).run();
  return { sent, failed, gone: gone.length, more: cut === page.length && (!end || toWrap) };
}
