/**
 * Accounts on the real Better Auth over SQLite with the real migrations
 * (d1.ts): what a session and a Google account keep, what the site does when
 * the database is down, and that deleting an account leaves nothing of it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAuth, getSession } from "../../worker/auth";
import { clientKey, handle } from "../../worker/index";
import { testD1, type TestD1 } from "./d1";

const ORIGIN = "https://scoreline.example";
const SECRET = "test-secret-test-secret-test-secret";
const SCORES = "/api/site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard";

interface Adapter {
  createUser(user: Record<string, unknown>): Promise<{ id: string }>;
  createSession(userId: string): Promise<{ token: string; id: string }>;
  createAccount(account: Record<string, unknown>): Promise<{ id: string }>;
  updateAccount(id: string, data: Record<string, unknown>): Promise<unknown>;
}

let d1: TestD1;
let env: Env;
let down: boolean;
let log: ReturnType<typeof vi.spyOn>;
const waits: Promise<unknown>[] = [];
const limit = vi.fn(async (_: { key: string }) => ({ success: true }));

beforeEach(() => {
  d1 = testD1();
  down = false;
  waits.length = 0;
  limit.mockClear();
  const failing = <T,>(real: (...args: never[]) => T) =>
    ((...args: never[]) => {
      if (down) throw new Error("D1_ERROR: daily limit exceeded");
      return real(...args);
    });
  env = {
    DB: { prepare: failing(d1.db.prepare.bind(d1.db) as never), batch: failing(d1.db.batch.bind(d1.db) as never), exec: d1.db.exec },
    ASSETS: { fetch: async () => new Response("<!doctype html><title>x</title>", { headers: { "Content-Type": "text/html" } }) },
    BETTER_AUTH_SECRET: SECRET,
    REQUIRE_SIGN_IN: "on",
    SITE_URL: ORIGIN,
    API_LIMITER: { limit },
    AUTH_LIMITER: { limit },
    EVENTS_LIMITER: { limit },
  } as unknown as Env;
  log = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

async function sign(value: string, secret = SECRET): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return encodeURIComponent(`${value}.${btoa(String.fromCharCode(...new Uint8Array(mac)))}`);
}

async function adapter(): Promise<Adapter> {
  const auth = getAuth(env, new Request(ORIGIN)) as unknown as { $context: Promise<{ internalAdapter: Adapter }> };
  return (await auth.$context).internalAdapter;
}

/** An account with a session: its ID and the cookie a browser would send. */
async function account() {
  const db = await adapter();
  const user = await db.createUser({ name: "Scoreline user", email: `${crypto.randomUUID()}@passkey.invalid`, emailVerified: false });
  const session = await db.createSession(user.id);
  return { id: user.id, cookie: `__Secure-scoreline.session_token=${await sign(session.token)}` };
}

const ctx = { waitUntil: (p: Promise<unknown>) => void waits.push(p), passThroughOnException() {}, props: {}, exports: { Proxy: { fetch: async () => Response.json({ ok: true }, { headers: { "Cache-Control": "public, max-age=5", "CDN-Cache-Control": "max-age=15" } }) } } } as unknown as ExecutionContext;
const call = (path: string, cookie = "", init: RequestInit = {}) => handle(new Request(ORIGIN + path, { ...init, headers: { Cookie: cookie, Origin: ORIGIN, "User-Agent": "Mozilla/5.0 Test", ...init.headers } }), env, ctx, false);

describe("what an account keeps", () => {
  it("no user agent or address on a session", async () => {
    await account();
    expect(d1.rows('"session"')).toEqual([expect.objectContaining({ userAgent: null, ipAddress: null })]);
  });

  it("none of Google's tokens, at sign-up or on a later sign-in", async () => {
    const db = await adapter();
    const { id } = await account();
    const tokens = { accessToken: "a", refreshToken: "r", idToken: "i" };
    const google = await db.createAccount({ userId: id, providerId: "google", accountId: "g-1", scope: "openid", ...tokens });
    await db.updateAccount(google.id, tokens);
    expect(d1.rows('"account"')).toEqual([expect.objectContaining({ providerId: "google", accountId: "g-1", accessToken: null, refreshToken: null, idToken: null })]);
  });
});

describe("the database down", () => {
  it("still opens the app and the scores to someone signed in, and never calls them signed out", async () => {
    const { cookie } = await account();
    down = true;
    expect((await call("/game/7", cookie)).headers.get("x-scoreline-page")).toBe("app");
    expect((await call(SCORES, cookie)).status).toBe(200);
    expect(limit.mock.lastCall![0].key).toMatch(/^api:unverified:/);
    const me = await call("/api/me/settings", cookie);
    expect(me.status).toBe(503);
    expect((await call("/api/me/delete", cookie, { method: "POST" })).status).toBe(503);
    expect((await call("/api/auth/passkey/delete-passkey", cookie, { method: "POST" })).status).toBe(503);
    expect((await call("/api/admin/stats", cookie)).status).toBe(401);
  });

  it("takes no cookie this site didn't sign", async () => {
    down = true;
    for (const value of [await sign("token", "another-secret-another-secret-00"), "token.c2ln", "token", "%", `${(await sign("token")).replace("token", "nekot")}`]) {
      const cookie = `__Secure-scoreline.session_token=${value}`;
      expect((await call(SCORES, cookie)).status, value).toBe(401);
      expect((await call("/", cookie)).headers.get("x-scoreline-page"), value).toBe("landing");
    }
  });

  it("serves the landing, and answers what throws itself", async () => {
    down = true;
    expect((await call("/")).status).toBe(200);
    env = { ...env, ASSETS: { fetch: async () => Promise.reject(new Error("assets")) } } as unknown as Env;
    const page = await call("/privacy");
    expect(page.status).toBe(503);
    expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(log).toBeDefined();
  });

  it("a revoked session is signed out once the database says so", async () => {
    const { cookie } = await account();
    d1.sqlite.prepare(`DELETE FROM "session"`).run();
    expect(await getSession(new Request(ORIGIN, { headers: { Cookie: cookie } }), env)).toBeNull();
    expect((await call(SCORES, cookie)).status).toBe(401);
  });
});

describe("deleting an account", () => {
  it("leaves no row that names it, clears the cookies, and keeps the error report without its user", async () => {
    const gone = await account();
    const other = await account();
    for (const { id } of [gone, other]) {
      d1.sqlite.prepare(`INSERT INTO events (ts, day, name, user_id) VALUES (0, '2026-12-30', 'page_view', ?)`).run(id);
      d1.sqlite.prepare(`INSERT INTO client_errors (day, hash, ts, message, user_id) VALUES ('2026-12-30', ?, 0, 'Boom', ?)`).run(id === gone.id ? "h1" : "h2", id);
      expect((await call("/api/me/settings", id === gone.id ? gone.cookie : other.cookie, { method: "PUT", body: `{"settings":{"theme":"dark"}}` })).status).toBe(200);
    }
    expect((await call("/api/me/delete", gone.cookie, { method: "POST", headers: { Origin: "https://evil.example" } })).status).toBe(403);
    const response = await call("/api/me/delete", gone.cookie, { method: "POST" });
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie().join("\n")).toMatch(/session_token=;/);
    const tables = d1.rows("sqlite_master").filter((r) => r.type === "table").map((r) => String(r.name));
    for (const table of tables) expect(JSON.stringify(d1.rows(`"${table}"`)), table).not.toContain(gone.id);
    expect(d1.rows("client_errors")).toHaveLength(2);
    expect(d1.rows("events")).toHaveLength(1);
    expect(d1.rows("user_settings")).toHaveLength(1);
    expect((await call(SCORES, gone.cookie)).status).toBe(401);
    expect((await call(SCORES, other.cookie)).status).toBe(200);
  });
});

describe("answers and limits", () => {
  it("never lets a cache keep an account's answer or a signed-in feed", async () => {
    const { cookie } = await account();
    const session = await call("/api/auth/get-session", cookie);
    expect(session.status).toBe(200);
    expect(session.headers.get("cache-control")).toBe("no-store");
    const scores = await call(SCORES, cookie);
    expect(scores.headers.get("cache-control")).toBe("private, max-age=5");
    expect(scores.headers.get("cdn-cache-control")).toBeNull();
  });

  it("a Google callback with nothing to go on lands on the landing, which says so", async () => {
    env = { ...env, GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret" } as Env;
    const response = await call("/api/auth/callback/google?code=x&state=forged");
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toMatch(/^https:\/\/scoreline\.example\/\?error=/);
  });

  it("sends a sign-in only to this site", async () => {
    env = { ...env, GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret" } as Env;
    const start = (callbackURL: string, origin = ORIGIN) =>
      call("/api/auth/sign-in/social", "x=1", { method: "POST", body: JSON.stringify({ provider: "google", callbackURL }), headers: { "Content-Type": "application/json", Origin: origin } });
    expect((await start("/game/1")).status).toBe(200);
    for (const url of ["https://evil.example/", "//evil.example", "/\\evil.example"]) expect((await start(url)).status, url).toBe(403);
    expect((await start("/game/1", "https://evil.example")).status).toBe(403);
  });

  it("drops analytics past the limit, and counts no landing then", async () => {
    limit.mockResolvedValue({ success: false });
    expect((await call("/api/t", "", { method: "POST", body: JSON.stringify({ events: [{ name: "sign_in_start" }] }) })).status).toBe(204);
    expect((await call("/")).status).toBe(200);
    await Promise.all(waits);
    expect(d1.rows("events")).toEqual([]);
    limit.mockResolvedValue({ success: true });
  });

  it("knows an IPv6 client by its network", () => {
    const key = (ip: string) => clientKey(new Request(ORIGIN, { headers: { "CF-Connecting-IP": ip } }));
    expect(key("203.0.113.7")).toBe("203.0.113.7");
    expect(key("2001:db8:1:2:3:4:5:6")).toBe("2001:db8:1:2::/64");
    expect(key("2001:0db8:1:2::9")).toBe("2001:db8:1:2::/64");
    expect(key("2001:db8::1")).toBe("2001:db8:0:0::/64");
  });
});
