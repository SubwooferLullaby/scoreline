/**
 * The Worker. It gets every request that isn't a static file, and the built
 * pages, which are (cloudflare.config.ts: `assets.runWorkerFirst`), so it
 * decides before any HTML goes out:
 *
 * - `/api/auth/*`: Better Auth (worker/auth.ts), behind AUTH_LIMITER per
 *   client, and only the endpoints the landing and Settings use.
 * - `/api/me*`: the signed-in account and its synced settings (worker/me.ts).
 * - `/api/t` and `/api/admin/stats`: the analytics ingest and the owner's
 *   numbers (worker/analytics.ts). The ingest takes signed-out events too
 *   (the landing's), behind EVENTS_LIMITER; the stats are for admins only.
 * - `/api/*`: the proxy (worker/proxy.ts), for a session only (401 JSON
 *   without one, while `REQUIRE_SIGN_IN` is on), behind API_LIMITER per
 *   session, through the cached `Proxy` entrypoint.
 * - `/assets/*`: the asset layer serves the hashed bundles itself; one it
 *   lacks comes here for its 404 (never index.html).
 * - Another host than `SITE_URL`'s: a 301 there (`elsewhere`).
 * - Every minute, `scheduled` sends push alerts (worker/push).
 * - Pages: the gate (worker/gate.ts) picks the landing, the app's shell, a
 *   public page, a redirect to the landing or the plain 404 (worker/pages.ts).
 *   A landing served to a visitor is counted (`recordLandingView`).
 */
import { WorkerEntrypoint } from "cloudflare:workers";
import { INGEST_PATH } from "../shared/analytics";
import { safeNext } from "../shared/routes";
import { API_PREFIX } from "../shared/upstreams";
import { adminStats, ingest, recordLandingView, type CurrentUser } from "./analytics";
import { getAuth, getSession, isLocalhost, requireSignIn, withCookies, type SignedIn } from "./auth";
import { cardFor, type GameCard } from "./gameCard";
import { decide, needsSession } from "./gate";
import { problem } from "./headers";
import { guardPasskeyRemoval, me } from "./me";
import { appShell, staticPage, unavailable } from "./pages";
import { proxy } from "./proxy";
import { runPush } from "./push";

/** The Better Auth endpoints the landing and Settings → Account use; the rest of its API isn't exposed. */
export const AUTH_ENDPOINTS: ReadonlySet<string> = new Set([
  "/get-session",
  "/sign-out",
  "/sign-in/social",
  "/callback/google",
  "/error",
  "/list-accounts",
  "/passkey/generate-register-options",
  "/passkey/verify-registration",
  "/passkey/generate-authenticate-options",
  "/passkey/verify-authentication",
  "/passkey/list-user-passkeys",
  "/passkey/update-passkey",
  "/passkey/delete-passkey",
]);

/** Session reads are frequent and cheap; everything else counts against the client's auth limit. */
const UNLIMITED_AUTH = new Set(["/get-session"]);

/** Who is asking, for the analytics: the session's user (the end-to-end harness's stand-in too, which exists only under `pnpm dev`). */
async function currentUser(request: Request, env: Env): Promise<CurrentUser> {
  const signedIn = await getSession(request, env);
  if (!signedIn || signedIn.unverified) return null;
  return { id: signedIn.user.id, email: signedIn.user.email, emailVerified: signedIn.user.emailVerified, ...(signedIn.bypass ? { standIn: true as const } : null) };
}

/**
 * A hashed bundle, or a 404 that nothing caches, never a page. In production
 * the asset layer serves the bundles it has without asking the Worker
 * (cloudflare.config.ts), so what comes here is mostly a page from another
 * deploy asking for a chunk this one lacks: `/assets/*` carries a year's
 * immutable cache, and an answer kept under it would stay broken for good.
 */
async function asset(request: Request, env: Env): Promise<Response> {
  const response = await env.ASSETS.fetch(request);
  if (!response.ok || (response.headers.get("Content-Type") ?? "").includes("text/html")) return problem(404, "Not found.");
  if (response.headers.has("Cache-Control")) return response;
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  return new Response(response.body, { status: response.status, headers });
}

/**
 * The client's key for the limits: Cloudflare's connecting address, used only
 * as a counter's key and never stored. An IPv6 client holds a whole /64, so
 * its key is the network's four groups, or every address would be a new client.
 */
export function clientKey(request: Request): string {
  const address = request.headers.get("CF-Connecting-IP") ?? "local";
  if (!address.includes(":") || address.includes(".")) return address;
  const [head = "", tail] = address.toLowerCase().split("::");
  const groups = head ? head.split(":") : [];
  if (tail !== undefined) {
    const end = tail ? tail.split(":") : [];
    while (groups.length + end.length < 8) groups.push("0");
    groups.push(...end);
  }
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

async function limited(limiter: RateLimit | undefined, key: string): Promise<boolean> {
  if (!limiter) return false;
  try {
    return !(await limiter.limit({ key })).success;
  } catch {
    // A limiter that can't answer never takes the site down.
    return false;
  }
}

const TOO_MANY = () => problem(429, "Too many requests. Try again in a minute.", { "Retry-After": "60" });

async function auth(request: Request, env: Env, path: string): Promise<Response> {
  const endpoint = path.slice("/api/auth".length);
  if (!AUTH_ENDPOINTS.has(endpoint)) return problem(404, "Not found.");
  if (!UNLIMITED_AUTH.has(endpoint) && (await limited(env.AUTH_LIMITER, `auth:${clientKey(request)}`))) return TOO_MANY();
  if (endpoint === "/passkey/delete-passkey" && request.method === "POST") {
    const refusal = await guardPasskeyRemoval(request, env);
    if (refusal) return refusal;
  }
  try {
    const response = await getAuth(env, request).handler(request);
    // Sessions, challenges and account details: no cache keeps them.
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "no-store");
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
    return new Response(response.body, { status: response.status, headers });
  } catch (error) {
    console.log(JSON.stringify({ event: "auth_failed", endpoint, error: String(error) }));
    return problem(500, "Sign-in isn't working right now.");
  }
}

async function api(request: Request, env: Env, ctx: ExecutionContext, url: URL): Promise<Response> {
  const signedIn: SignedIn | null = await getSession(request, env);
  if (!signedIn && requireSignIn(env)) return problem(401, "Sign in to use Scoreline.");
  if (signedIn && !signedIn.bypass && (await limited(env.API_LIMITER, `api:${signedIn.user.id}`))) return TOO_MANY();
  // The proxy needs no cookies: a clean request, so the cache keys on the URL alone.
  const forwarded = new Request(url.href, { method: request.method, headers: { Accept: request.headers.get("Accept") ?? "*/*" } });
  const response = ctx.exports?.Proxy ? await ctx.exports.Proxy.fetch(forwarded) : await proxy(forwarded, url, ctx);
  // The shared copy is the Proxy entrypoint's; past the session check an answer is this browser's alone.
  const headers = new Headers(response.headers);
  headers.delete("CDN-Cache-Control");
  headers.set("Cache-Control", (headers.get("Cache-Control") ?? "no-store").replace("public", "private"));
  return withCookies(new Response(response.body, { status: response.status, headers }), signedIn?.headers);
}

/** The game a signed-out visitor was sent, named on the landing; counted against the client's limit, since nobody's signed in. */
async function sharedCard(request: Request, env: Env, ctx: ExecutionContext, url: URL): Promise<GameCard | null> {
  if (!url.searchParams.has("next") || (await limited(env.AUTH_LIMITER, `card:${clientKey(request)}`))) return null;
  return cardFor(url.search, url.origin, (r) => (ctx.exports?.Proxy ? ctx.exports.Proxy.fetch(r) : proxy(r, new URL(r.url), ctx)));
}

async function page(request: Request, env: Env, ctx: ExecutionContext, url: URL, dev: boolean): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return problem(405, "Only GET and HEAD.", { Allow: "GET, HEAD" });
  const signedIn = needsSession(url.pathname, dev) ? await getSession(request, env) : null;
  const decision = decide({ pathname: url.pathname, search: url.search, signedIn: signedIn != null, requireSignIn: requireSignIn(env), dev });
  const cookies = signedIn?.headers;
  switch (decision.kind) {
    case "app":
      return appShell(env, request, dev, cookies);
    case "landing":
      if (request.method === "GET" && !(await limited(env.EVENTS_LIMITER, `landing:${clientKey(request)}`))) recordLandingView(request, env, ctx);
      return staticPage(env, request, "landing", dev, undefined, await sharedCard(request, env, ctx, url));
    case "page":
      return staticPage(env, request, decision.page, dev, cookies);
    case "redirect": {
      const location = safeNext(decision.location) ?? "/";
      const headers = new Headers(cookies);
      headers.set("Location", location);
      headers.set("Cache-Control", "no-store");
      return new Response(null, { status: 302, headers });
    }
    case "pass":
      return env.ASSETS.fetch(request);
    case "not-found":
      return staticPage(env, request, "not-found", dev);
  }
}

/** The cached side of the proxy: Workers Caching sits in front of this entrypoint only (cloudflare.config.ts). */
export class Proxy extends WorkerEntrypoint<Env> {
  override fetch(request: Request): Promise<Response> {
    return proxy(request, new URL(request.url), this.ctx);
  }
}

/**
 * With `SITE_URL` set, every other host (workers.dev) sends you there, path
 * and all: passkeys belong to one origin, so the site has one address.
 * Localhost is exempt, so development and the e2e specs run as they are.
 */
export function elsewhere(url: URL, env: Env): string | null {
  const configured = (env.SITE_URL ?? "").trim();
  if (!configured) return null;
  const site = new URL(configured);
  if (url.origin === site.origin || isLocalhost(url.hostname)) return null;
  return `${site.origin}${url.pathname}${url.search}`;
}

/** Push alerts' looks and sends, each in its own invocation (worker/push). */
export { Push } from "./push";

/** The ingest behind its limit, per account or client: past it a batch is dropped with the same 204 (worker/analytics.ts). */
async function events(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const user = await currentUser(request, env);
  if (await limited(env.EVENTS_LIMITER, `events:${user?.id ?? clientKey(request)}`)) return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  return ingest(request, env, ctx, user);
}

/** Every request. `dev` is the build's (`import.meta.env.DEV`); tests pass their own. Whatever throws is an answer of ours, never the platform's error page. */
export async function handle(request: Request, env: Env, ctx: ExecutionContext, dev: boolean): Promise<Response> {
  try {
    return await route(request, env, ctx, dev);
  } catch (error) {
    const path = new URL(request.url).pathname;
    console.error(JSON.stringify({ event: "request_failed", section: path.split("/", 3).join("/"), error: String(error) }));
    return path.startsWith(API_PREFIX) ? problem(500, "Something went wrong here. Try again in a moment.") : unavailable(dev);
  }
}

async function route(request: Request, env: Env, ctx: ExecutionContext, dev: boolean): Promise<Response> {
  const url = new URL(request.url);
  const moved = elsewhere(url, env);
  if (moved) return Response.redirect(moved, 301);
  const path = url.pathname;
  if (path === "/api/auth" || path.startsWith("/api/auth/")) return auth(request, env, path);
  if (path === "/api/me" || path.startsWith("/api/me/")) return me(request, env, path);
  if (path === INGEST_PATH) return events(request, env, ctx);
  if (path === "/api/admin/stats") return adminStats(request, env, await currentUser(request, env));
  if (path.startsWith(API_PREFIX)) return api(request, env, ctx, url);
  if (path.startsWith("/assets/")) return asset(request, env);
  return page(request, env, ctx, url, dev);
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    // `pnpm dev`: the local D1 gets the migrations on first use (never in a production bundle).
    if (import.meta.env.DEV) await (await import("./devMigrations")).migrateLocal(env.DB);
    return handle(request, env, ctx, import.meta.env.DEV);
  },
  /** Every minute: push alerts (worker/push). */
  async scheduled(controller, env, ctx): Promise<void> {
    if (import.meta.env.DEV) await (await import("./devMigrations")).migrateLocal(env.DB);
    await runPush(env, ctx, Date.now(), controller.scheduledTime);
  },
} satisfies ExportedHandler<Env>;
