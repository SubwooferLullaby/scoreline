/**
 * Push alerts end to end (worker/push), the platform stood in for: the real
 * migrations and SQL on SQLite, a recorded weekend of ESPN's scoreboards run
 * past the cron a minute at a time, and push services that decrypt what they
 * get. What's asked of ESPN and when, whose phone hears what, and that
 * nothing is ever told twice or late.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { alertsFor, alertTeams } from "../../src/data/following";
import type { ScoreEvent } from "../../src/data/models";
import type { PushMessage } from "../../shared/push";
import type { SignedIn } from "../../worker/auth";
import { me } from "../../worker/me";
import { runPush } from "../../worker/push";
import { PAGE } from "../../worker/push/send";
import { DEVICES, lookFor, pushSigner, teamsIn } from "../../worker/push/subscriptions";
import { changes, daysToRead, nextLook, type Seen } from "../../worker/push/watch";
import { toBase64url } from "../../worker/push/webpush";
import { testD1, type TestD1 } from "./d1";
import { fakeBrowser, readVapid, type FakeBrowser } from "./pushHelpers";
import { espnAt } from "./pushReplay";

const signedIn = vi.hoisted(() => ({ user: null as string | null }));
vi.mock("../../worker/auth", async (original) => ({
  ...(await original<typeof import("../../worker/auth")>()),
  getSession: async (): Promise<SignedIn | null> =>
    signedIn.user ? { user: { id: signedIn.user, name: "Scoreline user", email: null, emailVerified: false, image: null }, session: { id: "s", expiresAt: new Date() }, headers: new Headers() } : null,
}));

const MINUTE = 60_000;
const at = (iso: string) => Date.parse(iso);
const CHELSEA = "espn-soccer-363";
const COWBOYS = "espn-football-6";
const team = (id: string) => ({ id, name: id, logo: null });

/** The platform and everyone on it. */
class World {
  readonly d1: TestD1 = testD1();
  now = at("2026-10-31T00:00:00Z");
  upstream: string[] = [];
  /** Endpoint → what it was sent, decrypted. */
  heard = new Map<string, PushMessage[]>();
  headers: Headers[] = [];
  browsers = new Map<string, FakeBrowser>();
  status = new Map<string, number>();
  queries = 0;
  espnDown = false;
  /** What ESPN says instead, for a scoreboard's path and query; undefined for the usual answer. */
  instead: (path: string) => unknown = () => undefined;
  /** Requests out an invocation gets before the runtime refuses. */
  allowance = Infinity;
  env!: Env;

  async start(keys = true): Promise<this> {
    const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const jwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
    const { db } = this.d1;
    const counted = {
      prepare: (sql: string) => db.prepare(sql),
      batch: (s: D1PreparedStatement[]) => {
        this.queries += 1;
        return db.batch(s);
      },
    } as unknown as D1Database;
    this.env = {
      DB: counted,
      SITE_URL: "https://scoreline.fyi",
      ...(keys ? { VAPID_PUBLIC_KEY: toBase64url((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer), VAPID_PRIVATE_KEY: jwk.d } : {}),
    } as unknown as Env;
    vi.stubGlobal("caches", { default: { match: async () => undefined, put: async () => {} } });
    vi.stubGlobal("fetch", (input: string, init?: RequestInit) => this.fetch(input, init));
    vi.spyOn(console, "log").mockImplementation(() => {});
    return this;
  }

  private async fetch(input: string, init?: RequestInit): Promise<Response> {
    const url = new URL(input);
    if (url.hostname === "site.api.espn.com") {
      this.upstream.push(url.pathname.replace("/apis/site/v2/sports/", "") + url.search);
      if (this.espnDown) return new Response("", { status: 503 });
      const other = this.instead(this.upstream.at(-1)!);
      return Response.json(other === undefined ? espnAt(url, this.now) : other);
    }
    if (this.allowance-- <= 0) throw new Error("Too many subrequests by single Worker invocation.");
    const browser = this.browsers.get(input);
    if (!browser) throw new Error(`Posted to ${input}`);
    this.headers.push(new Headers(init?.headers));
    const status = this.status.get(input) ?? 201;
    if (status === 201) this.heard.set(input, [...(this.heard.get(input) ?? []), JSON.parse(await browser.open(init?.body as Uint8Array)) as PushMessage]);
    return new Response(null, { status });
  }

  private readonly ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;

  tick(): Promise<void> {
    return runPush(this.env, this.ctx, this.now, this.now);
  }

  /** The cron, every minute up to `until`. */
  async run(until: string | number): Promise<void> {
    const end = typeof until === "number" ? until : at(until);
    for (; this.now < end; this.now += MINUTE) await this.tick();
  }

  api(user: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = { Origin: "https://scoreline.fyi" }): Promise<Response> {
    signedIn.user = user;
    return me(new Request(`https://scoreline.fyi${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), this.env, path);
  }

  addUser(id: string) {
    this.d1.addUser(id, `${id}@example.com`, new Date(this.now));
  }

  async settings(user: string, settings: object): Promise<void> {
    expect((await this.api(user, "PUT", "/api/me/settings", { settings })).status).toBe(200);
  }

  async browser(name: string): Promise<FakeBrowser> {
    const browser = await fakeBrowser(`https://fcm.googleapis.com/fcm/send/${name}`);
    this.browsers.set(browser.endpoint, browser);
    return browser;
  }

  /** Someone with settings and one browser that asked for alerts. */
  async person(id: string, settings: object): Promise<string> {
    this.addUser(id);
    await this.settings(id, settings);
    const { endpoint, p256dh, auth } = await this.browser(id);
    expect((await this.api(id, "PUT", "/api/me/push", { endpoint, keys: { p256dh, auth } })).status).toBe(200);
    return endpoint;
  }

  said(endpoint: string): string[] {
    return (this.heard.get(endpoint) ?? []).map((m) => `${m.title} · ${m.body}`);
  }
}

let world: World;
beforeEach(async () => {
  vi.restoreAllMocks();
  world = await new World().start();
});

describe("a recorded weekend", () => {
  it("tells each game's start, scores and final once, in the tab's own words", async () => {
    const phone = await world.person("ann", { followed: [team(CHELSEA), team(COWBOYS)] });
    await world.run("2026-11-02T00:00:00Z");
    expect(world.said(phone)).toMatchInlineSnapshot(`
      [
        "Chelsea 0–0 Man Utd · Started",
        "Chelsea 1–0 Man Utd · Goal · 51st minute",
        "Chelsea 2–0 Man Utd · Goal · 65th minute",
        "Chelsea 2–0 Man Utd · Full time",
        "Cardinals 0–0 Cowboys · Started",
        "Cardinals 0–6 Cowboys · Cowboys scored · 2:40 left in the 1st",
        "Cardinals 0–7 Cowboys · Cowboys scored · 2:33 left in the 1st",
        "Cardinals 0–14 Cowboys · Cowboys scored · 5:16 left in the 2nd",
        "Cardinals 3–14 Cowboys · Cardinals scored · 1:13 left in the 2nd",
        "Cardinals 3–17 Cowboys · Cowboys scored · 6:37 left in the 3rd",
        "Cardinals 9–17 Cowboys · Cardinals scored · 0:57 left in the 3rd",
        "Cardinals 10–17 Cowboys · Cardinals scored · 0:57 left in the 3rd",
        "Cardinals 10–24 Cowboys · Cowboys scored · 14:20 left in the 4th",
        "Cardinals 17–24 Cowboys · Cardinals scored · 10:47 left in the 4th",
        "Cardinals 17–27 Cowboys · Cowboys scored · 3:54 left in the 4th",
        "Cardinals 24–27 Cowboys · Cardinals scored · 2:11 left in the 4th",
        "Cardinals 24–30 Cowboys · Cowboys scored · 1:09 left in the 4th",
        "Cardinals 30–30 Cowboys · Cardinals scored · 0:06 left in the 4th",
        "Cardinals 33–30 Cowboys · Final, overtime",
      ]
    `);
    const messages = world.heard.get(phone)!;
    expect(messages[0]).toMatchObject({ tag: "espn-401879248", path: "/game/espn-401879248?league=eng.1" });
    expect(messages.at(-1)).toMatchObject({ tag: "espn-401873024", path: "/game/espn-401873024?league=nfl" });

    const headers = world.headers[0]!;
    expect(headers.get("Content-Encoding")).toBe("aes128gcm");
    expect(headers.get("Topic")).toBe("espn-401879248");
    expect(headers.get("Urgency")).toBe("high");
    expect(await readVapid(headers.get("Authorization")!)).toMatchObject({ aud: "https://fcm.googleapis.com", sub: "https://scoreline.fyi" });
  });

  it("reads a scoreboard every minute only while a followed game is on", async () => {
    await world.person("ann", { followed: [team(CHELSEA), team(COWBOYS)] });
    await world.run("2026-11-02T00:00:00Z");
    const count = (pattern: RegExp) => world.upstream.filter((u) => pattern.test(u)).length;
    // 48 hours: the NFL once an hour, but for the 3 h 45 min from six minutes before kickoff to the final.
    expect(count(/^football\/nfl\/scoreboard$/)).toBeGreaterThan(220);
    expect(count(/^football\/nfl\/scoreboard$/)).toBeLessThan(280);
    // The Premier League only for Chelsea's match (and not once it's over); their fixtures every six hours, in two pages.
    expect(count(/^soccer\/eng\.1\/scoreboard\?dates=20261031$/)).toBeGreaterThan(110);
    expect(count(/^soccer\/eng\.1\/scoreboard/)).toBeLessThan(130);
    expect(count(/^soccer\/all\/teams\/363\/schedule/)).toBeLessThanOrEqual(18);
    // And nothing else, for anyone.
    expect(count(/./)).toBe(count(/^football\/nfl\/scoreboard$|^soccer\/(eng\.1|all\/teams\/363)\//));
  });
});

describe("nothing to do", () => {
  it("costs one read and asks ESPN nothing", async () => {
    world.queries = 0;
    await world.tick();
    expect(world.queries).toBe(1);
    expect(world.upstream).toEqual([]);
  });

  it("stops looking once nobody follows a team in the league", async () => {
    await world.person("ann", { followed: [team(COWBOYS)] });
    await world.run(world.now + 3 * MINUTE);
    expect(world.d1.rows("push_looks")).toHaveLength(1);
    await world.settings("ann", { followed: [team(CHELSEA)] });
    await world.run(world.now + 70 * MINUTE);
    expect(world.d1.rows("push_looks").map((r) => r.id)).toEqual([CHELSEA]);
    await world.settings("ann", { followed: [] });
    await world.run(world.now + 7 * 60 * MINUTE);
    expect(world.d1.rows("push_looks")).toEqual([]);
  });

  it("without keys: no reads, no key to subscribe with, and settings and deletion as before", async () => {
    world = await new World().start(false);
    // A production build (Vitest runs as development, where a stand-in pair applies).
    expect(await pushSigner(world.env, false)).toBeNull();
    world.addUser("ann");
    expect(await (await world.api("ann", "GET", "/api/me/push")).json()).toEqual({ user: "ann", key: null });
    const { endpoint, p256dh, auth } = await world.browser("ann");
    expect((await world.api("ann", "PUT", "/api/me/push", { endpoint, keys: { p256dh, auth } })).status).toBe(503);
    await world.settings("ann", { followed: [team(COWBOYS)] });
    world.queries = 0;
    await world.tick();
    expect(world.queries).toBe(0);
  });
});

describe("once, and never late", () => {
  const kickoff = "2026-11-01T18:00:00Z";

  it("two runs at once tell a change once between them", async () => {
    const phone = await world.person("ann", { followed: [team(COWBOYS)] });
    await world.run(kickoff);
    for (; world.now < at("2026-11-01T22:00:00Z"); world.now += MINUTE) await Promise.all([world.tick(), world.tick(), world.tick()]);
    const said = world.said(phone);
    expect(said.length).toBeGreaterThan(12);
    expect(new Set(said).size).toBe(said.length);
  });

  it("an outage isn't told afterwards; what comes next is", async () => {
    const phone = await world.person("ann", { followed: [team(COWBOYS)] });
    await world.run("2026-11-01T18:10:00Z");
    const before = world.said(phone);
    expect(before).toEqual([expect.stringMatching(/Started$/)]);
    // The cron stops for an hour: 7–0 and 14–0 go by.
    world.now = at("2026-11-01T19:10:30Z");
    await world.run("2026-11-01T19:14:00Z");
    expect(world.said(phone)).toEqual(before);
    await world.run("2026-11-01T19:25:00Z");
    expect(world.said(phone).at(-1)).toBe("Cardinals 3–14 Cowboys · Cardinals scored · 1:13 left in the 2nd");
  });

  it("a few failed reads lose nothing", async () => {
    const phone = await world.person("ann", { followed: [team(COWBOYS)] });
    await world.run("2026-11-01T18:32:00Z");
    world.espnDown = true;
    await world.run("2026-11-01T18:35:00Z");
    world.espnDown = false;
    await world.run("2026-11-01T18:38:00Z");
    expect(world.said(phone).at(-1)).toMatch(/^Cardinals 0–7 Cowboys · Cowboys scored/);
  });

  it.each([["nothing", {}], ["null", null], ["no games", { events: [] }]])("a scoreboard that answers %s for a minute is read again the next, and loses nothing", async (_, answer) => {
    const phone = await world.person("ann", { followed: [team(COWBOYS), team(CHELSEA)] });
    await world.run("2026-11-01T18:32:00Z");
    world.instead = (path) => (path.includes("scoreboard") ? answer : undefined);
    await world.run("2026-11-01T18:33:00Z");
    world.instead = () => undefined;
    await world.run("2026-11-01T18:38:00Z");
    expect(world.said(phone).at(-1)).toMatch(/^Cardinals 0–7 Cowboys · Cowboys scored/);
  });

  it("a soccer match missing from its scoreboard for a minute is still watched", async () => {
    const phone = await world.person("ann", { followed: [team(CHELSEA)] });
    for (; !world.said(phone).length; world.now += MINUTE) await world.tick();
    world.instead = (path) => (path.includes("eng.1/scoreboard") ? { events: [] } : undefined);
    await world.run(world.now + MINUTE);
    world.instead = () => undefined;
    await world.run("2026-11-01T00:00:00Z");
    expect(world.said(phone).at(-1)).toBe("Chelsea 2–0 Man Utd · Full time");
  });

  it("a game gone from its scoreboard for long says nothing of what happened meanwhile, and what comes next", async () => {
    const phone = await world.person("ann", { followed: [team(COWBOYS)] });
    await world.run("2026-11-01T18:10:00Z");
    world.instead = () => ({ events: [] });
    await world.run("2026-11-01T19:05:00Z");
    world.instead = () => undefined;
    await world.run("2026-11-01T19:10:00Z");
    expect(world.said(phone)).toEqual([expect.stringMatching(/Started$/)]);
    await world.run("2026-11-01T19:25:00Z");
    expect(world.said(phone).at(-1)).toBe("Cardinals 3–14 Cowboys · Cardinals scored · 1:13 left in the 2nd");
  });

  it("a team let go of mid-game and followed again after it doesn't send the final", async () => {
    // Someone else's team keeps the league looked at throughout.
    await world.person("bob", { followed: [team("espn-football-2")] });
    const phone = await world.person("ann", { followed: [team(COWBOYS)] });
    await world.run("2026-11-01T18:10:00Z");
    await world.settings("ann", { followed: [] });
    await world.run("2026-11-02T00:00:00Z");
    await world.settings("ann", { followed: [team(COWBOYS)] });
    await world.run("2026-11-02T00:10:00Z");
    expect(world.said(phone)).toEqual([expect.stringMatching(/Started$/)]);
  });

  it("following a team mid-game says nothing about what already happened", async () => {
    await world.run("2026-11-01T19:20:00Z");
    const phone = await world.person("ann", { followed: [team(COWBOYS)] });
    await world.run("2026-11-01T19:26:00Z");
    expect(world.said(phone)).toEqual([]);
    await world.run("2026-11-01T20:06:00Z");
    expect(world.said(phone)).toEqual([expect.stringMatching(/^Cardinals 3–17 Cowboys/)]);
  });

  it("someone else following a team mid-game doesn't quiet it for the rest", async () => {
    const phone = await world.person("ann", { followed: [team(COWBOYS)] });
    await world.run("2026-11-01T18:34:00Z");
    await world.person("bob", { followed: [team("espn-football-22")] });
    await world.run("2026-11-01T18:36:00Z");
    expect(world.said(phone).at(-1)).toMatch(/Cowboys scored/);
  });
});

describe("whose phone", () => {
  it("follows each account's own settings", async () => {
    const both = [team(CHELSEA), team(COWBOYS)];
    const all = await world.person("all", { followed: both });
    const muted = await world.person("muted", { followed: both, mutedTeams: [COWBOYS] });
    const off = await world.person("off", { followed: both, notifyFollowed: false });
    const other = await world.person("other", { followed: [team("espn-football-2")] });
    await world.run("2026-11-01T18:40:00Z");
    expect(world.said(all).some((s) => s.includes("Cowboys"))).toBe(true);
    expect(world.said(muted).some((s) => s.includes("Chelsea"))).toBe(true);
    expect(world.said(muted).some((s) => s.includes("Cowboys"))).toBe(false);
    expect(world.said(off)).toEqual([]);
    expect(world.said(other)).toEqual([]);
  });

  it("a change of settings counts from the next minute", async () => {
    const phone = await world.person("ann", { followed: [team(COWBOYS)] });
    await world.run("2026-11-01T18:10:00Z");
    await world.settings("ann", { followed: [team(COWBOYS)], mutedTeams: [COWBOYS] });
    await world.run("2026-11-01T19:10:00Z");
    expect(world.said(phone)).toHaveLength(1);
    await world.settings("ann", { followed: [team(COWBOYS)], mutedTeams: [] });
    await world.run("2026-11-01T19:25:00Z");
    expect(world.said(phone)).toHaveLength(2);
  });

  it("someone who follows both sides hears it once", async () => {
    const phone = await world.person("ann", { followed: [team(COWBOYS), team("espn-football-22")] });
    await world.run("2026-11-01T18:35:00Z");
    expect(world.said(phone)).toHaveLength(2);
  });

  it("drops a browser its push service has let go, and keeps one that failed", async () => {
    const [here, gone, busy] = await Promise.all(["here", "gone", "busy"].map((id) => world.person(id, { followed: [team(COWBOYS)] })));
    world.status.set(gone!, 410);
    world.status.set(busy!, 503);
    await world.run("2026-11-01T18:10:00Z");
    expect(world.d1.rows("push_subscriptions").map((r) => r.endpoint).sort()).toEqual([busy, here].sort());
  });

  it("reaches everyone once, over as many pages as it takes, and through a run cut short", async () => {
    const people = PAGE * 2 + 7;
    const phones: string[] = [];
    for (let i = 0; i < people; i++) phones.push(await world.person(`fan-${String(i).padStart(3, "0")}`, { followed: [team(COWBOYS)] }));
    await world.run("2026-11-01T18:00:00Z");
    // The runtime refuses after 55 requests: the rest wait for the next minute.
    world.allowance = 55;
    for (; world.heard.size === 0; world.now += MINUTE) await world.tick();
    expect(world.heard.size).toBe(55);
    world.allowance = Infinity;
    await world.tick();
    expect(phones.map((p) => world.said(p).length)).toEqual(phones.map(() => 1));
    expect(world.d1.rows("push_alerts")).toEqual([]);
  });

  it("followers whose browsers are gone don't end the list early", async () => {
    const gone = [3, 5, 30, 31];
    const phones: string[] = [];
    for (let i = 0; i < PAGE * 2 + 7; i++) phones.push(await world.person(`fan-${String(i).padStart(3, "0")}`, { followed: [team(COWBOYS)] }));
    // Gone since the day's tidying, so their follows are still there.
    await world.run("2026-11-01T17:00:00Z");
    for (const i of gone) world.d1.sqlite.prepare(`delete from push_subscriptions where endpoint = ?`).run(phones[i]!);
    await world.run("2026-11-01T18:10:00Z");
    expect(phones.map((p) => world.said(p).length)).toEqual(phones.map((_, i) => (gone.includes(i) ? 0 : 1)));
  });

  it("an alert that replaces one still going out starts with whoever that one hadn't reached, and reaches everyone once", async () => {
    const phones: string[] = [];
    for (let i = 0; i < PAGE * 2 + 7; i++) phones.push(await world.person(`fan-${String(i).padStart(3, "0")}`, { followed: [team(COWBOYS)] }));
    await world.run("2026-11-01T18:10:00Z");
    // Twenty requests a run: the touchdown reaches twenty before the extra point replaces it, which starts with the next twenty.
    const with7 = () => phones.filter((p) => world.said(p).some((s) => s.includes("0–7"))).length;
    const told = () => phones.filter((p) => world.said(p).length > 1).length;
    for (; with7() === 0; world.now += MINUTE) {
      world.allowance = 20;
      await world.tick();
    }
    expect([with7(), told()]).toEqual([20, 40]);
    world.allowance = Infinity;
    await world.tick();
    expect(phones.map((p) => world.said(p).filter((s) => s.includes("0–7")).length)).toEqual(phones.map(() => 1));
    expect(world.d1.rows("push_alerts")).toEqual([]);
  });

  it("an alert that can't get out in ten minutes is dropped", async () => {
    const phone = await world.person("ann", { followed: [team(COWBOYS)] });
    await world.run("2026-11-01T18:00:00Z");
    world.allowance = 0;
    await world.run("2026-11-01T18:20:00Z");
    world.allowance = Infinity;
    await world.run("2026-11-01T18:25:00Z");
    expect(world.said(phone)).toEqual([]);
    expect(world.d1.rows("push_alerts")).toEqual([]);
  });
});

describe("/api/me/push", () => {
  it("needs a session, and this site's origin to write", async () => {
    world.addUser("ann");
    const { endpoint, p256dh, auth } = await world.browser("ann");
    const body = { endpoint, keys: { p256dh, auth } };
    expect((await world.api(null, "GET", "/api/me/push")).status).toBe(401);
    expect((await world.api(null, "PUT", "/api/me/push", body)).status).toBe(401);
    expect((await world.api("ann", "PUT", "/api/me/push", body, { Origin: "https://evil.example" })).status).toBe(403);
    expect((await world.api("ann", "PUT", "/api/me/push", body, {})).status).toBe(403);
    expect((await world.api("ann", "POST", "/api/me/push", body)).status).toBe(405);
    expect(world.d1.rows("push_subscriptions")).toEqual([]);
    expect((await world.api("ann", "PUT", "/api/me/push", body)).status).toBe(200);
    expect(await (await world.api("ann", "GET", "/api/me/push")).json()).toEqual({ user: "ann", key: (world.env as { VAPID_PUBLIC_KEY: string }).VAPID_PUBLIC_KEY });
  });

  it("takes only a push service's address and a browser's keys", async () => {
    world.addUser("ann");
    const { endpoint, p256dh, auth } = await world.browser("ann");
    const refused = async (body: unknown) => expect((await world.api("ann", "PUT", "/api/me/push", body)).status, JSON.stringify(body)).toBe(400);
    await refused({ endpoint: "https://10.0.0.1/admin", keys: { p256dh, auth } });
    await refused({ endpoint: "https://evil.example/", keys: { p256dh, auth } });
    await refused({ endpoint });
    await refused({ endpoint, keys: { p256dh: "AAAA", auth } });
    await refused({ endpoint, keys: { p256dh, auth }, replaces: "x".repeat(5000) });
    await refused([]);
    expect(world.d1.rows("push_subscriptions")).toEqual([]);
  });

  it(`keeps ${DEVICES} browsers an account, letting go of the one unseen the longest`, async () => {
    world.addUser("ann");
    vi.useFakeTimers({ toFake: ["Date"] });
    for (let i = 0; i <= DEVICES; i++) {
      vi.setSystemTime(world.now + i * 1000);
      const { endpoint, p256dh, auth } = await world.browser(`device-${i}`);
      await world.api("ann", "PUT", "/api/me/push", { endpoint, keys: { p256dh, auth } });
    }
    vi.useRealTimers();
    const kept = world.d1.rows("push_subscriptions").map((r) => String(r.endpoint));
    expect(kept).toHaveLength(DEVICES);
    expect(kept.some((e) => e.endsWith("/device-0"))).toBe(false);
  });

  it("a new address takes over from the old; a browser that changes accounts changes hands", async () => {
    const old = await world.person("ann", { followed: [team(COWBOYS)] });
    const { endpoint, p256dh, auth } = await world.browser("moved");
    await world.api("ann", "PUT", "/api/me/push", { endpoint, keys: { p256dh, auth }, replaces: old });
    expect(world.d1.rows("push_subscriptions")).toMatchObject([{ endpoint, user_id: "ann" }]);
    world.addUser("bob");
    await world.api("bob", "PUT", "/api/me/push", { endpoint, keys: { p256dh, auth } });
    expect(world.d1.rows("push_subscriptions")).toMatchObject([{ endpoint, user_id: "bob" }]);
    // Only your own can be taken away.
    await world.api("ann", "DELETE", "/api/me/push", { endpoint });
    expect(world.d1.rows("push_subscriptions")).toHaveLength(1);
    await world.api("bob", "DELETE", "/api/me/push", { endpoint });
    expect(world.d1.rows("push_subscriptions")).toEqual([]);
  });

  it("goes with the account", async () => {
    await world.person("ann", { followed: [team(COWBOYS)] });
    const bob = await world.person("bob", { followed: [team(COWBOYS)] });
    expect((await world.api("ann", "POST", "/api/me/delete")).status).toBe(200);
    expect(world.d1.rows("push_subscriptions").map((r) => r.endpoint)).toEqual([bob]);
    expect(world.d1.rows("push_follows").map((r) => r.user_id)).toEqual(["bob"]);
    // A session cached elsewhere can't put it back.
    const { endpoint, p256dh, auth } = await world.browser("late");
    expect((await world.api("ann", "PUT", "/api/me/push", { endpoint, keys: { p256dh, auth } })).status).toBe(401);
  });
});

describe("the rules", () => {
  const game = (state: ScoreEvent["state"], home: string | null, away: string | null, start = 0): ScoreEvent =>
    ({
      id: "espn-1",
      state,
      start,
      detail: state === "final" ? "FT" : "10'",
      content: { kind: "match", top: { id: "a", name: "Arsenal", abbreviation: "ARS", score: home }, bottom: { id: "b", name: "Chelsea", abbreviation: "CHE", score: away } },
      ref: { kind: "espn", path: "soccer/eng.1", id: "1", sport: "soccer" },
      clock: null,
    }) as unknown as ScoreEvent;
  const seen = (event: ScoreEvent, told: string | null = null) => new Map<string, Seen>([[event.id, { event, version: 1, told }]]);

  it("the teams an account hears about are the tab's own rule", () => {
    const settings = { followed: [team(CHELSEA), team(COWBOYS), team("cs-7")], mutedTeams: [CHELSEA], notifyFollowed: true };
    expect(alertTeams(settings)).toEqual([COWBOYS, "cs-7"]);
    expect(teamsIn(JSON.stringify(settings))).toEqual([COWBOYS, "cs-7"]);
    expect(teamsIn(JSON.stringify({ ...settings, notifyFollowed: false }))).toEqual([]);
    expect(alertsFor({ ...game("live", "1", "0"), content: { kind: "match", top: { id: CHELSEA }, bottom: { id: COWBOYS } } } as unknown as ScoreEvent, settings as never)).toBe(true);
    // Whatever was stored.
    for (const bad of ["", "null", "[]", '{"followed":7}', '{"followed":[null,{"id":4}]}']) expect(teamsIn(bad), bad).toEqual([]);
    expect(teamsIn(JSON.stringify({ followed: [team("espn-football-1 or 1=1"), team("nonsense")] }))).toEqual([]);
  });

  it("where a team's games show up", () => {
    expect(["espn-football-6", "espn-ncaaf-61", "espn-baseball-1", "espn-basketball-2", "espn-wnba-3", "cs-7", CHELSEA, "country-SLO"].map(lookFor)).toEqual(["nfl", "college-football", "mlb", "nba", "wnba", "cs2", CHELSEA, null]);
  });

  it("a first look, a stale one and an unchanged one say nothing", () => {
    expect(changes(new Map(), [game("live", "1", "0")], "eng.1", true, 0)).toMatchObject([{ before: null, alert: null }]);
    expect(changes(new Map(), [game("final", "1", "0")], "eng.1", true, 0)).toEqual([]);
    expect(changes(seen(game("live", "0", "0")), [game("live", "1", "0")], "eng.1", false, 0)).toMatchObject([{ alert: null }]);
    expect(changes(seen(game("live", "1", "0")), [game("live", "1", "0")], "eng.1", true, 0)).toEqual([]);
  });

  it("basketball says its start and its final, not every basket", () => {
    const nba = (state: ScoreEvent["state"], home: string, away: string) => ({ ...game(state, home, away), ref: { kind: "espn", path: "basketball/nba", id: "1", sport: "basketball" } }) as unknown as ScoreEvent;
    const says = (before: ScoreEvent, after: ScoreEvent) => changes(seen(before), [after], "nba", true, 0)[0]?.alert?.body ?? null;
    expect(says(nba("scheduled", "0", "0"), nba("live", "0", "0"))).toBe("Started");
    expect(says(nba("live", "10", "8"), nba("live", "12", "8"))).toBeNull();
    expect(says(nba("live", "100", "98"), nba("final", "102", "98"))).not.toBeNull();
  });

  it("a feed that flickers isn't repeated", () => {
    const [full] = changes(seen(game("live", "1", "0")), [game("final", "1", "0")], "eng.1", true, 0);
    expect(full?.alert?.body).toBe("Full time");
    const told = `${full!.alert!.title}\n${full!.alert!.body}`;
    expect(changes(seen(game("live", "1", "0"), told), [game("final", "1", "0")], "eng.1", true, 0)).toMatchObject([{ alert: null }]);
  });

  it("looks every minute from six before a start to the final, else hourly", () => {
    const now = at("2026-11-01T12:00:00Z");
    const inMinutes = (games: ScoreEvent[]) => (nextLook(games, now) - now) / MINUTE;
    expect(inMinutes([])).toBe(60);
    expect(inMinutes([game("scheduled", null, null, now + 30 * MINUTE)])).toBe(24);
    expect(inMinutes([game("scheduled", null, null, now + 5 * MINUTE)])).toBe(0.5);
    expect(inMinutes([game("scheduled", null, null, now - 60 * MINUTE)])).toBe(0.5); // delayed
    expect(inMinutes([game("scheduled", null, null, now - 5 * 60 * MINUTE)])).toBe(60);
    expect(inMinutes([game("live", "0", "0", now - 60 * MINUTE)])).toBe(0.5);
    expect(inMinutes([game("final", "1", "0", now - 90 * MINUTE)])).toBe(60);
  });

  it("a late game keeps its evening's scoreboard past midnight in New York", () => {
    expect(daysToRead([], at("2026-11-01T20:00:00Z"))).toEqual(["20261101"]);
    expect(daysToRead([], at("2026-11-02T04:30:00Z"))).toEqual(["20261101", "20261102"]);
    expect(daysToRead([at("2026-11-02T03:30:00Z")], at("2026-11-02T06:00:00Z"))).toEqual(["20261101", "20261102"]);
  });
});
