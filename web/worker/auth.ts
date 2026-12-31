/**
 * Accounts: Better Auth on D1, mounted at `/api/auth/*` (docs/LAUNCH.md).
 *
 * - Passkeys work with no setup, and a passkey can make an account on its
 *   own: registration needs no session (`requireSession: false`); a new
 *   ceremony resolves a pending user, and only a verified passkey creates
 *   the account ("Scoreline user", no email), so an abandoned sign-up
 *   leaves nothing behind. Signed in, the same endpoints add a passkey to
 *   your account.
 * - Google is on only when `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are
 *   set (`authMethods`); the landing and Settings hide it otherwise.
 * - Sessions live in an HttpOnly cookie, with the cookie cache on: a signed
 *   copy of the session rides along for 5 minutes, so the gate's check on a
 *   page or an /api call usually needs no D1 read.
 * - No IP addresses are stored (`disableIpTracking`); rate limits are the
 *   Worker's own (AUTH_LIMITER, worker/index.ts), not Better Auth's
 *   per-isolate memory.
 * - The base URL, the passkeys' relying party ID and their origin come from
 *   `SITE_URL`, else from the request's own origin, so a move to a custom
 *   domain is a config change.
 *
 * `getSession(request, env)` is the one way Worker code asks who is signed
 * in (the gate, the proxy's limit, /api/me, analytics).
 */
import { betterAuth } from "better-auth";
import { getAuthenticatorName, passkey } from "@better-auth/passkey";

/** Shown in Settings and to passkey managers. */
const ACCOUNT_NAME = "Scoreline user";
/** Better Auth requires a unique email; a passkey account's is this reserved, undeliverable placeholder. */
const PLACEHOLDER_EMAIL_DOMAIN = "passkey.invalid";
const PENDING = "pending:";
/** `scoreline.session_token` (`__Secure-` over https). */
const COOKIE_PREFIX = "scoreline";
/** Used only by `pnpm dev` when `.dev.vars` has no BETTER_AUTH_SECRET. Never in a production bundle. */
const DEV_SECRET = "scoreline-local-development-secret-do-not-deploy";

/** How long a session check may wait for the database before the signed cookie has to do (`unverified`). */
const SESSION_TIMEOUT_MS = 4_000;
const NO_TOKENS = { accessToken: null, refreshToken: null, idToken: null, accessTokenExpiresAt: null, refreshTokenExpiresAt: null };

export interface SignedInUser {
  readonly id: string;
  readonly name: string;
  /** Null for a passkey account. */
  readonly email: string | null;
  /** Google's emails are verified; a passkey account has none. `/admin` trusts only a verified email. */
  readonly emailVerified: boolean;
  readonly image: string | null;
}

export interface SignedIn {
  readonly user: SignedInUser;
  readonly session: { readonly id: string; readonly expiresAt: Date };
  /** Set-Cookie headers to forward (a refreshed session or cookie cache). Often empty. */
  readonly headers: Headers;
  /**
   * The database couldn't say (down, over a limit, too slow), but the cookie is one this site signed:
   * enough for the app's shell and the scores, never for the account (/api/me answers 503). `user.id` is a stand-in.
   */
  readonly unverified?: true;
  /** The end-to-end harness's stand-in session (`devSession`): development only. */
  readonly bypass?: true;
}

export interface AuthMethods {
  readonly passkey: true;
  readonly google: boolean;
}

export function authMethods(env: Env): AuthMethods {
  return { passkey: true, google: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) };
}

/** The site's origin: `SITE_URL`, else the request's (always the request's on localhost, so development runs as is). No trailing slash. */
export function siteOrigin(request: Request, env: Env): string {
  const own = new URL(request.url);
  const configured = (env.SITE_URL ?? "").trim();
  if (configured && !isLocalhost(own.hostname)) return new URL(configured).origin;
  return own.origin;
}

export function isLocalhost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1";
}

export function requireSignIn(env: Env): boolean {
  return (env.REQUIRE_SIGN_IN ?? "on").trim().toLowerCase() !== "off";
}

/** The part of Better Auth the Worker uses (its full inferred type is too large to name). */
export interface Auth {
  handler(request: Request): Promise<Response>;
  api: {
    getSession(options: { headers: Headers; returnHeaders: true; query?: { disableCookieCache?: boolean } }): Promise<{
      headers: Headers;
      response: { user: { id: string; name: string; email: string; image?: string | null }; session: { id: string; expiresAt: Date } } | null;
    }>;
    signOut(options: { headers: Headers; returnHeaders: true }): Promise<{ headers: Headers }>;
  };
}

function createAuth(env: Env, origin: string, dev: boolean): Auth {
  const secret = env.BETTER_AUTH_SECRET || (dev ? DEV_SECRET : "");
  if (!secret) throw new Error("BETTER_AUTH_SECRET is not set");
  const google = authMethods(env).google ? { clientId: env.GOOGLE_CLIENT_ID!, clientSecret: env.GOOGLE_CLIENT_SECRET!, prompt: "select_account" as const } : null;
  return betterAuth({
    appName: "Scoreline",
    baseURL: origin,
    basePath: "/api/auth",
    secret,
    database: env.DB,
    trustedOrigins: [origin],
    telemetry: { enabled: false },
    // The Worker's AUTH_LIMITER does this across isolates (worker/index.ts).
    rateLimit: { enabled: false },
    session: {
      expiresIn: 60 * 60 * 24 * 60,
      updateAge: 60 * 60 * 24,
      cookieCache: { enabled: true, maxAge: 5 * 60 },
    },
    user: { deleteUser: { enabled: false } },
    account: { accountLinking: { enabled: false } },
    // Only what the privacy page says: Better Auth would also keep each session's browser (its user
    // agent) and Google's tokens, which nothing here uses.
    databaseHooks: {
      session: { create: { before: async () => ({ data: { userAgent: null, ipAddress: null } }) } },
      account: {
        create: { before: async () => ({ data: NO_TOKENS }) },
        update: { before: async () => ({ data: NO_TOKENS }) },
      },
    },
    // A Google callback that lost its state goes to the landing, which says so, not to Better Auth's own page.
    onAPIError: { errorURL: `${origin}/?error=google` },
    advanced: {
      // The migrations are the schema (migrations/); checking it costs a D1 read in every new isolate.
      // Development keeps the check, so a missing migration fails loudly.
      database: { validateSchema: dev },
      // The library's default, except that under NODE_ENV=test it turns the checks off: said here, they're on everywhere and tested.
      disableOriginCheck: false,
      cookiePrefix: COOKIE_PREFIX,
      ipAddress: { disableIpTracking: true },
    },
    socialProviders: google ? { google } : {},
    plugins: [
      passkey({
        rpID: new URL(origin).hostname,
        rpName: "Scoreline",
        origin,
        // Accounts have no username, so every passkey must be discoverable: the browser offers it unasked.
        authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
        registration: {
          requireSession: false,
          // A passkey-first sign-up: nobody yet. The account is made once the passkey verifies.
          resolveUser: () => ({ id: `${PENDING}${crypto.randomUUID()}`, name: ACCOUNT_NAME, displayName: ACCOUNT_NAME }),
          afterVerification: async ({ ctx, user, verification }) => {
            const name = getAuthenticatorName(verification.registrationInfo?.aaguid) ?? "Passkey";
            if (!user.id.startsWith(PENDING)) return { name };
            const created = await ctx.context.internalAdapter.createUser({
              name: ACCOUNT_NAME,
              email: `${crypto.randomUUID()}@${PLACEHOLDER_EMAIL_DOMAIN}`,
              emailVerified: false,
            }, { method: "passkey" });
            return { userId: created.id, name };
          },
        },
      }),
    ],
  });
}

// One instance per isolate and origin (an isolate serves one deploy's env).
const instances = new WeakMap<Env, Map<string, Auth>>();

export function getAuth(env: Env, request: Request, dev = import.meta.env.DEV): Auth {
  const origin = siteOrigin(request, env);
  let byOrigin = instances.get(env);
  if (!byOrigin) instances.set(env, (byOrigin = new Map()));
  let auth = byOrigin.get(origin);
  if (!auth) byOrigin.set(origin, (auth = createAuth(env, origin, dev)));
  return auth;
}

/** The cookie the end-to-end harness sets (playwright.config.ts) for `devSession`. */
export const DEV_SESSION_COOKIE = "scoreline_dev_session";

/**
 * Development only: the end-to-end harness's stand-in session, so the
 * existing Playwright specs run signed in without a passkey ceremony each.
 * It holds only when all three are true: the Worker was built for
 * development (`import.meta.env.DEV`, false in every production bundle, so
 * this returns before reading anything), the request is to localhost, and it
 * carries the harness's cookie. It opens the gate and the proxy; it is never
 * an account (/api/me answers 401). The cookie's value, when it's an id
 * (letters, digits, dashes), is the user's id, so the analytics specs can be
 * a known user ("e2e-admin"); otherwise the id is "dev-harness".
 */
export function devSession(request: Request, dev = import.meta.env.DEV): SignedIn | null {
  if (!dev) return null;
  const host = new URL(request.url).hostname;
  if (host !== "localhost" && host !== "127.0.0.1") return null;
  const value = readCookie(request, DEV_SESSION_COOKIE);
  if (!value) return null;
  const id = /^[A-Za-z][\w-]{1,39}$/.test(value) ? value : "dev-harness";
  return {
    user: { id, name: ACCOUNT_NAME, email: null, emailVerified: false, image: null },
    session: { id: "dev-harness", expiresAt: new Date(Date.now() + 3_600_000) },
    headers: new Headers(),
    bypass: true,
  };
}

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("Cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

/**
 * The session cookie's signature, when it's one this site made (Better Auth
 * signs the token: `token.base64(HMAC-SHA256)`), else null. It proves a
 * sign-in happened here, not that the session still stands.
 */
async function signedCookie(request: Request, secret: string): Promise<string | null> {
  const raw = readCookie(request, `__Secure-${COOKIE_PREFIX}.session_token`) ?? readCookie(request, `${COOKIE_PREFIX}.session_token`);
  if (!raw || !secret) return null;
  try {
    const value = decodeURIComponent(raw);
    const dot = value.lastIndexOf(".");
    if (dot <= 0) return null;
    const signature = value.slice(dot + 1);
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    const bytes = Uint8Array.from(atob(signature), (c) => c.charCodeAt(0));
    return (await crypto.subtle.verify("HMAC", key, bytes, new TextEncoder().encode(value.slice(0, dot)))) ? signature : null;
  } catch {
    return null;
  }
}

/** `work`, or a rejection once `ms` have passed. */
async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("The session check timed out")), ms)))]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Whether the request carries a session cookie at all (no cookie: signed out, without starting Better Auth). */
function hasSessionCookie(request: Request): boolean {
  const header = request.headers.get("Cookie") ?? "";
  return header.includes(`${COOKIE_PREFIX}.session_token=`);
}

/**
 * Who is signed in, or null. Reads the cookie cache when it's fresh (no D1
 * read), else the session row; a refreshed session or cache comes back in
 * `headers` for the response to forward.
 *
 * When the database can't answer, a cookie this site signed still opens the
 * app and the scores (`unverified`): an outage costs the account's pages, not
 * everyone's games. `fresh` reads the session row whatever the cookie cache
 * says, for what a session signed out elsewhere moments ago must not do.
 */
export async function getSession(request: Request, env: Env, { fresh = false }: { fresh?: boolean } = {}): Promise<SignedIn | null> {
  const bypass = devSession(request);
  if (bypass) return bypass;
  if (!hasSessionCookie(request)) return null;
  try {
    const { headers, response } = await within(
      SESSION_TIMEOUT_MS,
      getAuth(env, request).api.getSession({ headers: request.headers, returnHeaders: true, ...(fresh ? { query: { disableCookieCache: true } } : null) }),
    );
    if (!response) return null;
    const { user, session } = response;
    return {
      user: {
        id: user.id,
        name: user.name || ACCOUNT_NAME,
        email: user.email && !user.email.endsWith(`@${PLACEHOLDER_EMAIL_DOMAIN}`) ? user.email : null,
        // In the row (Better Auth's core field), though this plugin set's inferred user type leaves it out.
        emailVerified: (user as { emailVerified?: unknown }).emailVerified === true,
        image: user.image ?? null,
      },
      session: { id: session.id, expiresAt: new Date(session.expiresAt) },
      headers: cookiesOnly(headers),
    };
  } catch (error) {
    console.log(JSON.stringify({ event: "session_check_failed", error: String(error) }));
    // Better Auth's own refusal (the session went while it was being refreshed) is an answer.
    if ((error as { statusCode?: unknown }).statusCode === 401) return null;
    const signature = await signedCookie(request, env.BETTER_AUTH_SECRET);
    if (!signature) return null;
    return {
      user: { id: `unverified:${signature}`, name: ACCOUNT_NAME, email: null, emailVerified: false, image: null },
      session: { id: "unverified", expiresAt: new Date(Date.now() + 60_000) },
      headers: new Headers(),
      unverified: true,
    };
  }
}

/** Only the Set-Cookie lines of a header set. */
export function cookiesOnly(headers: Headers | null | undefined): Headers {
  const out = new Headers();
  for (const cookie of headers?.getSetCookie() ?? []) out.append("Set-Cookie", cookie);
  return out;
}

/** A response with extra Set-Cookie lines appended (a response from fetch has immutable headers). */
export function withCookies(response: Response, cookies: Headers | null | undefined): Response {
  const lines = cookies?.getSetCookie() ?? [];
  if (lines.length === 0) return response;
  const out = new Response(response.body, response);
  for (const line of lines) out.headers.append("Set-Cookie", line);
  return out;
}
