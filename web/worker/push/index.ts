/**
 * Push alerts, once a minute (cloudflare.config.ts `triggers`): look at the
 * scoreboards that are due (watch.ts), then send what they brought (send.ts).
 * With nothing due it's one small read. ARCHITECTURE.md § Push.
 *
 * Each look and each page of sends runs in an invocation of its own (the
 * `Push` entrypoint, through ctx.exports), so each has its own CPU and
 * requests to spend; a request may start 32 of them in all, which is what
 * `INVOCATIONS` shares out. Boards come first, so a game that's on is never
 * kept waiting, then alerts, then clubs' fixtures. What doesn't fit goes on
 * the next minute.
 */
import { WorkerEntrypoint } from "cloudflare:workers";
import { proxyPath } from "../../shared/upstreams";
import type { Fetcher } from "../../src/data/fetcher";
import { proxy } from "../proxy";
import { sendPage, STALE, type Sent } from "./send";
import { pushSigner } from "./subscriptions";
import { isClub, look, type Look } from "./watch";

/** The platform's 32 a request, less this run's own and one spare. */
const INVOCATIONS = 30;
const FOR_BOARDS = 20;
/** A look and what it reads through the proxy. */
const cost = (id: string) => (id === "cs2" ? 4 : isClub(id) ? 3 : 2);

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** A session's length (worker/auth.ts): not seen since, a browser is signed out. */
const UNSEEN = 60 * DAY;

/** An upstream's answer through the app's own cached proxy. */
function upstream(env: Env, ctx: ExecutionContext): Fetcher {
  return async (url) => {
    const replay = import.meta.env.DEV ? import.meta.env.VITE_PUSH_UPSTREAM : undefined;
    if (replay) return (await fetch(`${replay}${proxyPath(url)}`)).json();
    const request = new Request(new URL(proxyPath(url), (env.SITE_URL ?? "").trim() || "https://scoreline.fyi"), { headers: { Accept: "application/json" } });
    const response = ctx.exports?.Proxy ? await ctx.exports.Proxy.fetch(request) : await proxy(request, new URL(request.url), ctx);
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`HTTP ${response.status} for ${url}`);
    }
    return response.json();
  };
}

/** One look, or one page of sends. Reached only from this Worker. */
export class Push extends WorkerEntrypoint<Env> {
  look(due: Look, now: number): Promise<number> {
    return look(this.env, due, upstream(this.env, this.ctx), now);
  }

  async send(game: string, now: number): Promise<Sent> {
    const signer = await pushSigner(this.env);
    return signer ? sendPage(this.env, signer, game, now) : { sent: 0, failed: 0, gone: 0, more: false };
  }
}

type Steps = Pick<Push, "look" | "send">;

export async function runPush(env: Env, ctx: ExecutionContext, now: number, scheduled = now): Promise<void> {
  if (!(await pushSigner(env))) return;
  const steps = (ctx.exports?.Push as unknown as Steps | undefined) ?? new Push(ctx, env);
  const db = env.DB;
  const [due, waiting] = await db.batch<{ id: string; look_at: number; fresh_until: number } & { game: string }>([
    db.prepare(`select id, look_at, fresh_until from push_looks where look_at <= ? order by id like 'espn-soccer-%', look_at limit 100`).bind(now),
    db.prepare(`select game from push_alerts limit 1`),
  ]);
  const looks: readonly Look[] = due?.results ?? [];
  let left = INVOCATIONS;
  let made = 0;
  const run = async (some: readonly Look[]) => {
    const settled = await Promise.allSettled(some.map((l) => steps.look({ id: l.id, look_at: l.look_at, fresh_until: l.fresh_until }, now)));
    settled.forEach((s, i) => {
      if (s.status === "fulfilled") made += s.value;
      else console.log(JSON.stringify({ event: "push_look_failed", id: some[i]!.id, error: String(s.reason) }));
    });
  };
  /** As many as fit, first come first served. */
  const take = (from: readonly Look[], room: number) =>
    from.filter((l) => {
      if (cost(l.id) > room) return false;
      room -= cost(l.id);
      left -= cost(l.id);
      return true;
    });

  await run(take(looks.filter((l) => !isClub(l.id)), FOR_BOARDS));

  let sent = 0;
  let failed = 0;
  let gone = 0;
  if (made > 0 || waiting?.results.length) {
    await db.prepare(`delete from push_alerts where created_at < ?`).bind(now - STALE).run();
    let queue = (await db.prepare(`select game from push_alerts order by created_at limit ${INVOCATIONS}`).all<{ game: string }>()).results.map((r) => r.game);
    // Everyone's first page before anyone's second.
    for (let game = queue.shift(); game && left > 0; game = queue.shift()) {
      left -= 1;
      try {
        const page = await steps.send(game, now);
        sent += page.sent;
        failed += page.failed;
        gone += page.gone;
        if (page.more) queue = [...queue, game];
      } catch (error) {
        console.log(JSON.stringify({ event: "push_send_failed", error: String(error) }));
      }
    }
  }

  await run(take(looks.filter((l) => isClub(l.id)), left));
  if (made || sent || failed || gone) console.log(JSON.stringify({ event: "push_run", looks: looks.length, alerts: made, sent, failed, gone, ms: Date.now() - now }));
  if (Math.floor(scheduled / MINUTE) % 1440 === 9 * 60 + 7) await tidy(db, now);
}

/** Once a day: games over, browsers not seen in a session's length, and follows left without a browser. */
async function tidy(db: D1Database, now: number): Promise<void> {
  await db.batch([
    db.prepare(`delete from push_games where start < ?`).bind(now - 3 * DAY),
    db.prepare(`delete from push_subscriptions where seen_at < ?`).bind(now - UNSEEN),
    db.prepare(`delete from push_follows where not exists (select 1 from push_subscriptions s where s.user_id = push_follows.user_id)`),
  ]);
}
