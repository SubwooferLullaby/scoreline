/**
 * Who gets push alerts: the browsers that asked (`push_subscriptions`) and
 * the teams each account wants to hear about (`push_follows`).
 *
 *   GET    /api/me/push   { user, key }: the server's public key, null while push is off
 *   PUT    /api/me/push   a browser's subscription (shared/push.ts `PushRegistration`)
 *   DELETE /api/me/push   { endpoint }: this account's only
 *
 * worker/me.ts routes them, so they need a real session and, to write, this
 * site's Origin, like the rest of /api/me.
 *
 * Push is on once both VAPID keys are set (cloudflare.config.ts,
 * `VAPID_PRIVATE_KEY`). Without them nothing here touches the database, the
 * cron does nothing, and the app keeps to alerts from an open tab.
 */
import { PUSH_PATH, type PushInfo } from "../../shared/push";
import { alertTeams, sanitizeFollowed, sanitizeMuted } from "../../src/data/following";
import { teamSource } from "../../src/data/providers/schedule";
import type { SignedIn } from "../auth";
import { jsonResponse, problem } from "../headers";
import { isPushEndpoint, readRecipient, vapid, type Vapid, type VapidKeys } from "./webpush";

/** Browsers an account can have alerts on; one more replaces the one unseen the longest. */
export const DEVICES = 10;
/** Followed teams that count, per account. */
const TEAMS = 200;
const BODY_LIMIT = 4096;

// MARK: - Keys

/** `pnpm dev` only, when none are set: a pair made for development, in no production bundle. */
const DEV_KEYS: VapidKeys = {
  publicKey: "BGOYzIGCStccehy8FtyB4gg4QKq3jnujh5ETMee8C0E9wYsca5pr80dN_OBdpZOL9_GMjopoP4pAq8VjX5y5jmk",
  privateKey: "EZuas7TkT9Sp0RrJlAWA4x5szE3KnQrIQ_8iwRM9f_M",
};

const signers = new WeakMap<Env, Promise<Vapid | null>>();

/** This server's signature, or null while push is off (no keys, or two that aren't a pair). */
export function pushSigner(env: Env, dev = import.meta.env.DEV): Promise<Vapid | null> {
  let signer = signers.get(env);
  if (!signer) signers.set(env, (signer = readSigner(env, dev)));
  return signer;
}

async function readSigner(env: Env, dev: boolean): Promise<Vapid | null> {
  const publicKey = (env.VAPID_PUBLIC_KEY ?? "").trim();
  const privateKey = (env.VAPID_PRIVATE_KEY ?? "").trim();
  const keys = publicKey && privateKey ? { publicKey, privateKey } : dev ? DEV_KEYS : null;
  if (!keys) return null;
  try {
    return await vapid(keys, (env.SITE_URL ?? "").trim() || "https://scoreline.fyi");
  } catch (error) {
    // The name only: an import error can quote what it was given.
    console.log(JSON.stringify({ event: "push_keys_refused", error: error instanceof Error ? error.name : "unknown" }));
    return null;
  }
}

// MARK: - /api/me/push

export async function push(request: Request, env: Env, { user }: SignedIn, dev = import.meta.env.DEV): Promise<Response> {
  const signer = await pushSigner(env, dev);
  if (request.method === "GET") return jsonResponse({ user: user.id, key: signer?.publicKey ?? null } satisfies PushInfo);
  if (request.method !== "PUT" && request.method !== "DELETE") return problem(405, "Only GET, PUT and DELETE.", { Allow: "GET, PUT, DELETE" });
  const body = await readBody(request);
  if (!body) return problem(400, "Expected JSON.");
  if (!isPushEndpoint(body.endpoint, dev)) {
    console.log(JSON.stringify({ event: "push_endpoint_refused", host: hostOf(body.endpoint) }));
    return problem(400, "Not a push service Scoreline knows.");
  }
  if (request.method === "DELETE") {
    if (signer) await env.DB.prepare(`delete from push_subscriptions where endpoint = ? and user_id = ?`).bind(body.endpoint, user.id).run();
    return jsonResponse({ registered: false });
  }
  if (!signer) return problem(503, "Push alerts are off.");
  const keys = (body.keys ?? {}) as Record<string, unknown>;
  const { p256dh, auth } = keys;
  if (typeof p256dh !== "string" || typeof auth !== "string" || p256dh.length > 200 || auth.length > 100) return problem(400, "Expected the subscription's keys.");
  try {
    await readRecipient({ p256dh, auth });
  } catch {
    return problem(400, "Those aren't a subscription's keys.");
  }
  const registered = await register(env, user.id, { endpoint: body.endpoint, p256dh, auth, replaces: typeof body.replaces === "string" ? body.replaces : null }, Date.now());
  return registered ? jsonResponse({ registered: true }) : problem(401, "Sign in to use Scoreline.");
}

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  if (Number(request.headers.get("Content-Length") ?? "0") > BODY_LIMIT) return null;
  const text = await request.text();
  if (text.length > BODY_LIMIT) return null;
  try {
    const body: unknown = JSON.parse(text);
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** For the log: which push service isn't on the list, never the address itself. */
function hostOf(endpoint: unknown): string | null {
  try {
    return new URL(String(endpoint)).hostname.slice(0, 100);
  } catch {
    return null;
  }
}

interface Registration {
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
  readonly replaces: string | null;
}

/** Keeps a browser's subscription for this account, and reads the account's teams. False when the account is gone. */
export async function register(env: Env, userID: string, r: Registration, now: number): Promise<boolean> {
  const db = env.DB;
  const [kept] = await db.batch([
    // Only for an account that still exists (as worker/me.ts `writeSettings`). A browser that changed accounts changes hands.
    db
      .prepare(
        `insert into push_subscriptions (endpoint, user_id, p256dh, auth, created_at, seen_at)
         select ?1, ?2, ?3, ?4, ?5, ?5 where exists (select 1 from "user" where id = ?2)
         on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, seen_at = excluded.seen_at
         returning endpoint`,
      )
      .bind(r.endpoint, userID, r.p256dh, r.auth, now),
    db.prepare(`delete from push_subscriptions where endpoint = ? and endpoint <> ? and user_id = ?`).bind(r.replaces ?? "", r.endpoint, userID),
    db
      .prepare(
        `delete from push_subscriptions where user_id = ?1 and endpoint not in
         (select endpoint from push_subscriptions where user_id = ?1 order by seen_at desc, endpoint limit ${DEVICES})`,
      )
      .bind(userID),
  ]);
  if (!kept?.results.length) return false;
  const row = await db.prepare(`select "json" from "user_settings" where "user_id" = ?`).bind(userID).first<{ json: string }>();
  if (row) await followTeams(env, userID, teamsIn(row.json));
  return true;
}

// MARK: - Whose games

/** The teams a settings copy asks for alerts on, by the app's own rule. */
export function teamsIn(json: string): string[] {
  let raw: Record<string, unknown>;
  try {
    raw = (JSON.parse(json) ?? {}) as Record<string, unknown>;
  } catch {
    return [];
  }
  const followed = sanitizeFollowed(raw.followed);
  const teams = alertTeams({ followed, mutedTeams: sanitizeMuted(raw.mutedTeams, followed), notifyFollowed: raw.notifyFollowed !== false });
  return [...new Set(teams)].filter((t) => lookFor(t) != null).slice(0, TEAMS);
}

/**
 * Where a team's games show up (`push_looks.id`): its league's scoreboard. A
 * soccer club plays in many competitions and its ID names none, so its own
 * fixtures say which scoreboard is next (as src/state/nextGames.ts does).
 */
export function lookFor(teamID: string): string | null {
  if (/^cs-\d+$/.test(teamID)) return "cs2";
  const source = teamSource(teamID);
  if (!source || !/^\d+$/.test(source.team)) return null;
  return source.sport === "soccer" ? teamID : source.league;
}

/** The account's settings changed (worker/me.ts): keep up, when it has a browser to tell. Never fails the save. */
export async function settingsChanged(env: Env, userID: string, json: string, dev = import.meta.env.DEV): Promise<void> {
  try {
    if (!(await pushSigner(env, dev))) return;
    const has = await env.DB.prepare(`select 1 from push_subscriptions where user_id = ? limit 1`).bind(userID).first();
    if (has) await followTeams(env, userID, teamsIn(json));
  } catch (error) {
    console.log(JSON.stringify({ event: "push_follow_failed", error: String(error) }));
  }
}

/** Writes only what changed; a new team's scoreboard is looked at on the cron's next run. */
async function followTeams(env: Env, userID: string, teams: readonly string[]): Promise<void> {
  const db = env.DB;
  const list = JSON.stringify(teams.map((team) => ({ team, look: lookFor(team) })));
  await db.batch([
    db
      .prepare(
        `insert into push_looks (id, look_at)
         select distinct t.value ->> 'look', 0 from json_each(?1) t
         where not exists (select 1 from push_follows f where f.team_id = t.value ->> 'team' and f.user_id = ?2)
         on conflict (id) do update set look_at = 0`,
      )
      .bind(list, userID),
    db.prepare(`delete from push_follows where user_id = ?2 and team_id not in (select t.value ->> 'team' from json_each(?1) t)`).bind(list, userID),
    db.prepare(`insert or ignore into push_follows (team_id, user_id) select t.value ->> 'team', ?2 from json_each(?1) t`).bind(list, userID),
  ]);
}

/** Delete Account: with everything else keyed to it (worker/me.ts). */
export function forgetStatements(env: Env, userID: string): D1PreparedStatement[] {
  return [env.DB.prepare(`delete from push_subscriptions where user_id = ?`).bind(userID), env.DB.prepare(`delete from push_follows where user_id = ?`).bind(userID)];
}

export { PUSH_PATH };
