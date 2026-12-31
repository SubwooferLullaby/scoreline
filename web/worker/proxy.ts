/**
 * The `/api/*` proxy: fetches allowlisted upstreams (shared/upstreams.ts) on
 * the browser's behalf, so the client never fights CORS, and caches each
 * response at the edge for as long as its kind of data stays true, so
 * upstreams see one request per URL per cache lifetime rather than one per
 * viewer.
 *
 * - GET and HEAD only. Nothing else is proxied: unknown hosts, paths outside
 *   the allowed prefixes and traversal attempts get a 404.
 * - The Cache API holds successful responses under the upstream URL, stamped
 *   with when they were fetched, so a hit can say how long it has left
 *   (`Age`, and a browser `max-age` that never outlives the edge copy).
 * - A refusal (401, 403) is a standing answer: the shared cache and the
 *   browser both hold it (`refusalHold`), so a service that turns everyone
 *   away is asked a few times an hour, not once a page.
 * - Other upstream failures are never kept by the browser or the Cache API. The
 *   shared cache in front holds one for FAILURE_S, so a crowd polling a feed
 *   that refuses or fails asks it once every few seconds, not once each; and
 *   where it has an older good answer it serves that for up to STALE_S
 *   (`stale-if-error`), stamped with its true age.
 * - A redirect is followed only on the same host and inside the allowlist: an
 *   upstream can't point the proxy at another site.
 * - Bodies stream through (no buffering), and only `Content-Type` is copied
 *   from upstream: no cookies, no upstream caching headers.
 * - Every answer is data, never a page: a sandboxing CSP means an HTML
 *   upstream (World Climbing's YouTube pages) opened at its `/api` path
 *   can't run on this origin. `fetch` ignores it.
 */
import { API_PREFIX, REFUSED_HEADER, resolveProxyPath, type CachePolicy } from "../shared/upstreams";

const USER_AGENT = "Scoreline/1.0 (web; +https://github.com/SubwooferLullaby/scoreline)";
/** Milliseconds since the epoch at which the edge copy was fetched. Exposed: the client reads it as "updated at". */
export const FETCHED_AT = "x-scoreline-fetched-at";
/** HIT or MISS. */
export const CACHE_STATUS = "x-scoreline-cache";
const UPSTREAM_TIMEOUT_MS = 15_000;
/** How long the shared cache answers for a failing upstream before asking it again. */
const FAILURE_S = 5;
/** How long a refusal stands, in seconds: ten minutes, but one for feeds that move with a game, where a passing 403 mustn't black out a night. */
const refusalHold = (policy: CachePolicy) => (policy.edge < 60 ? 60 : 600);
/** How long past its lifetime a good answer may stand in for a failing upstream (Cloudflare's default is without end). */
const STALE_S = 300;
const MAX_REDIRECTS = 3;
/** Whatever an upstream sends, it never runs here as a page (scripts, frames, forms, plugins: none). */
const DATA_ONLY = "default-src 'none'; sandbox";

/** The upstream's answer, following redirects only within its own allowlisted host; null for one that leads elsewhere. */
async function ask(target: URL, headers: HeadersInit): Promise<Response | null> {
  const signal = AbortSignal.timeout(UPSTREAM_TIMEOUT_MS);
  let url = target;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await fetch(url.href, { headers, signal, redirect: "manual" });
    const location = response.status >= 300 && response.status < 400 ? response.headers.get("Location") : null;
    if (!location) return response;
    await response.body?.cancel();
    let next: URL;
    try {
      next = new URL(location, url);
    } catch {
      return null;
    }
    if (next.protocol !== "https:" || next.host !== target.host || !resolveProxyPath(`${API_PREFIX}${next.host}${next.pathname}`, next.search)) return null;
    url = next;
  }
  return null;
}

export async function proxy(request: Request, url: URL, ctx: ExecutionContext): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return problem(405, "Only GET and HEAD are proxied.", { Allow: "GET, HEAD" });
  }
  const resolved = resolveProxyPath(url.pathname, url.search);
  if (!resolved) return problem(404, "Not an allowed upstream.");
  const { upstream, url: target, policy } = resolved;

  const cache = caches.default;
  const key = new Request(target.href, { method: "GET" });
  // The cache is an optimization: if it fails, fetch as on a miss rather than fail the request.
  const cached = await cache.match(key).catch((error: unknown) => {
    log("cache_match_failed", { host: target.host, path: target.pathname, error: String(error) });
    return undefined;
  });
  if (cached?.headers.has(REFUSED_HEADER)) return refusal(await cached.text(), policy, Number(cached.headers.get(FETCHED_AT)));
  if (cached) return respond(cached, policy, "HIT", request.method);

  const started = Date.now();
  let response: Response | null;
  try {
    response = await ask(target, { Accept: "application/json", "User-Agent": USER_AGENT, ...upstream.headers });
  } catch (error) {
    const timedOut = error instanceof DOMException && error.name === "TimeoutError";
    log(timedOut ? "upstream_timeout" : "upstream_unreachable", { host: target.host, path: target.pathname, ms: Date.now() - started, error: String(error) });
    return failure(timedOut ? 504 : 502, timedOut ? "The upstream took too long to answer." : "The upstream didn't answer.");
  }
  if (!response) {
    log("upstream_redirect", { host: target.host, path: target.pathname });
    return failure(502, "The upstream sent the request elsewhere.");
  }
  if (!response.ok) {
    log("upstream_status", { host: target.host, path: target.pathname, status: response.status, ms: Date.now() - started });
    // Discard the body unread.
    await response.body?.cancel();
    // An upstream's refusal is its own, never the viewer's: on `/api` a 401 means signed out (the client leaves
    // for the landing on one, http.ts `noteUnauthorized`, which would loop) and a 429 is this site's own limit.
    // As a 502 it also lets the shared cache stand in with its last good answer.
    const message = `The upstream answered ${response.status}.`;
    if (response.status === 401 || response.status === 403) {
      const now = Date.now();
      const kept = new Response(message, { headers: { [REFUSED_HEADER]: "1", [FETCHED_AT]: String(now), "Cache-Control": `public, max-age=${refusalHold(policy)}` } });
      ctx.waitUntil(cache.put(key, kept).catch((error: unknown) => log("cache_put_failed", { host: target.host, path: target.pathname, error: String(error) })));
      return refusal(message, policy, now);
    }
    return failure(response.status >= 500 || response.status < 400 || response.status === 429 ? 502 : response.status, message);
  }

  const headers = new Headers({
    "Content-Type": response.headers.get("Content-Type") ?? "application/json; charset=utf-8",
    [FETCHED_AT]: String(Date.now()),
    // For the Cache API: how long the edge copy lives.
    "Cache-Control": `public, max-age=${policy.edge}`,
  });
  const fresh = new Response(response.body, { status: 200, headers });
  ctx.waitUntil(
    cache.put(key, fresh.clone()).catch((error: unknown) => log("cache_put_failed", { host: target.host, path: target.pathname, error: String(error) })),
  );
  log("miss", { host: target.host, path: target.pathname, ms: Date.now() - started });
  return respond(fresh, policy, "MISS", request.method);
}

/** The client's copy: browser and CDN lifetimes cut to what the edge copy has left. */
function respond(source: Response, policy: CachePolicy, status: "HIT" | "MISS", method: string): Response {
  const fetchedAt = Number(source.headers.get(FETCHED_AT)) || Date.now();
  const age = Math.max(0, Math.floor((Date.now() - fetchedAt) / 1000));
  const remaining = Math.max(0, policy.edge - age);
  const headers = new Headers({
    "Content-Type": source.headers.get("Content-Type") ?? "application/json; charset=utf-8",
    "Cache-Control": `public, max-age=${Math.min(policy.browser, remaining)}`,
    // Workers Caching (and any CDN in front) keeps it only as long as the edge copy has left.
    "CDN-Cache-Control": `max-age=${remaining}, stale-if-error=${STALE_S}`,
    Age: String(age),
    [FETCHED_AT]: String(fetchedAt),
    [CACHE_STATUS]: status,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": DATA_ONLY,
  });
  return new Response(method === "HEAD" ? null : source.body, { status: 200, headers });
}

/** An upstream's refusal, for what's left of its hold. */
function refusal(message: string, policy: CachePolicy, at: number): Response {
  const left = Math.max(0, refusalHold(policy) - Math.floor((Date.now() - at) / 1000));
  return problem(502, message, { "Cache-Control": `public, max-age=${left}`, "CDN-Cache-Control": `max-age=${left}`, [REFUSED_HEADER]: "1" });
}

/** An upstream's failure: the browser never keeps it, the shared cache only for a moment. */
function failure(status: number, message: string): Response {
  return problem(status, message, { "CDN-Cache-Control": `max-age=${FAILURE_S}` });
}

function problem(status: number, message: string, extra: Record<string, string> = {}): Response {
  return Response.json(
    { error: { status, message } },
    { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": DATA_ONLY, ...extra } },
  );
}

/** One structured line per event (Workers Logs indexes the JSON fields). */
function log(event: string, fields: Record<string, unknown>): void {
  console.log(JSON.stringify({ event, ...fields }));
}
