/**
 * Push alerts in the browser (ARCHITECTURE.md § Push), in two halves.
 *
 * - **The switch,** against a stood-in `/api/me/push`: turning alerts on asks
 *   the browser and subscribes, a visit with nothing new writes nothing, a
 *   lost subscription is made again, turning them off ends it, and each state
 *   says what's true, an iPhone's too.
 * - **The whole way,** when the dev server and this run both have
 *   `VITE_PUSH_UPSTREAM=http://localhost:5298` in their environment: a real account subscribes, the
 *   Worker's cron reads a recorded game from here (test/worker/pushReplay.ts),
 *   the fake push service here decrypts what the Worker posts, and that
 *   message goes to the real public/sw.js, which shows it, or lets it go
 *   while the game's page is telling it.
 *
 * Headless Chromium has no push service, so `PushManager` is a stand-in.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { fakeBrowser, readVapid, type FakeBrowser } from "../worker/pushHelpers";
import { espnAt, GAMES } from "../worker/pushReplay";

const OUT = process.env.SCORELINE_SCREENSHOTS ?? join("test-results", "screenshots");
mkdirSync(OUT, { recursive: true });

// The full browser: Playwright's headless shell shows no notifications.
test.use({ channel: "chromium" });

const KEY = "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8";
const COWBOYS = { id: "espn-football-6", name: "Cowboys", logo: null };

/** The service worker as production registers it, a browser that says yes when asked, and a push service that gives out `browser`'s address. */
async function standIn(page: Page, browser: FakeBrowser, permission: NotificationPermission = "default") {
  await page.context().grantPermissions(["notifications"]);
  await page.addInitScript(
    ({ endpoint, p256dh, auth, permission }) => {
      void navigator.serviceWorker?.register("/sw.js");
      const bytes = (text: string) => Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0)).buffer;
      let answer = (localStorage.getItem("test.permission") as NotificationPermission | null) ?? permission;
      Object.defineProperty(Notification, "permission", { get: () => answer });
      Notification.requestPermission = async () => {
        answer = "granted";
        localStorage.setItem("test.permission", answer);
        return answer;
      };
      const current = () => {
        const key = localStorage.getItem("test.subscription");
        if (!key) return null;
        return {
          endpoint,
          options: { applicationServerKey: bytes(key), userVisibleOnly: true },
          getKey: (name: string) => bytes(name === "auth" ? auth : p256dh),
          unsubscribe: async () => (localStorage.removeItem("test.subscription"), true),
        } as unknown as PushSubscription;
      };
      PushManager.prototype.getSubscription = async () => current();
      PushManager.prototype.subscribe = async (options) => {
        const key = new Uint8Array(options!.applicationServerKey as ArrayBuffer);
        localStorage.setItem("test.subscription", btoa(String.fromCharCode(...key)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, ""));
        return current()!;
      };
    },
    { endpoint: browser.endpoint, p256dh: browser.p256dh, auth: browser.auth, permission },
  );
}

const alerts = (page: Page) => page.getByRole("switch", { name: "Alerts for my teams" });
const section = (page: Page) => page.locator("section").filter({ has: page.getByText("Alerts for my teams") });

test.describe("the switch", () => {
  test.use({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });

  test("asks, subscribes, repairs and ends", async ({ page }) => {
    const browser = await fakeBrowser("https://fcm.googleapis.com/fcm/send/e2e");
    await standIn(page, browser);
    const calls: { method: string; body: unknown }[] = [];
    let key: string | null = KEY;
    await page.route("**/api/me/push", async (route) => {
      const request = route.request();
      if (request.method() !== "GET") calls.push({ method: request.method(), body: request.postDataJSON() });
      await route.fulfill({ json: request.method() === "GET" ? { user: "ann", key } : { registered: true } });
    });
    await page.goto("/settings");
    await expect(alerts(page)).toHaveAttribute("aria-checked", "false");
    await expect(page.getByTestId("notification-permission")).toContainText("Not Asked Yet");
    await page.waitForTimeout(1_000);
    expect(calls).toEqual([]);

    await alerts(page).click();
    await expect(alerts(page)).toHaveAttribute("aria-checked", "true");
    await expect(section(page)).toContainText("Alerts arrive even when Scoreline is closed.");
    expect(calls).toEqual([{ method: "PUT", body: { endpoint: browser.endpoint, keys: { p256dh: browser.p256dh, auth: browser.auth } } }]);
    await section(page).scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(OUT, "push-settings-on.png") });

    // Nothing new: nothing written.
    const checked = () => page.waitForResponse((r) => r.url().endsWith("/api/me/push") && r.request().method() === "GET");
    let visit = checked();
    await page.reload();
    await visit;
    await page.waitForTimeout(500);
    expect(calls).toHaveLength(1);

    // The browser lost it: made again. (Its address is the same here, so the server has nothing to learn.)
    await page.evaluate(() => localStorage.removeItem("test.subscription"));
    visit = checked();
    await page.reload();
    await visit;
    await expect.poll(() => page.evaluate(() => localStorage.getItem("test.subscription"))).toBe(KEY);

    // Another account on this browser: the server hears whose it is now.
    await page.evaluate(() => localStorage.setItem("scoreline.push.v1", JSON.stringify({ user: "bob", endpoint: "https://fcm.googleapis.com/fcm/send/old", at: Date.now() })));
    await page.reload();
    await expect.poll(() => calls.length).toBe(2);
    expect(calls[1]).toMatchObject({ method: "PUT", body: { endpoint: browser.endpoint, replaces: "https://fcm.googleapis.com/fcm/send/old" } });

    await alerts(page).click();
    await expect(alerts(page)).toHaveAttribute("aria-checked", "false");
    await expect.poll(() => calls.at(-1)).toEqual({ method: "DELETE", body: { endpoint: browser.endpoint } });
    await expect.poll(() => page.evaluate(() => [localStorage.getItem("test.subscription"), localStorage.getItem("scoreline.push.v1")])).toEqual([null, null]);

    // Push off on the server: the switch works as it did, for an open tab.
    key = null;
    await alerts(page).click();
    await expect(alerts(page)).toHaveAttribute("aria-checked", "true");
    await expect(section(page)).toContainText("Alerts arrive while Scoreline is open in a tab");
    expect(await page.evaluate(() => localStorage.getItem("test.subscription"))).toBeNull();
  });
});

for (const [name, userAgent] of [
  ["iPhone", "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1"],
  ["iPad", "Mozilla/5.0 (iPad; CPU OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1"],
] as const) {
  test.describe(`${name}, in a browser tab`, () => {
    test.use({ viewport: { width: 390, height: 844 }, userAgent, colorScheme: "light", hasTouch: true });

    test("says to add Scoreline to the Home Screen, in Settings and the welcome", async ({ page }) => {
      await page.addInitScript(() => {
        Reflect.deleteProperty(window, "Notification");
        Reflect.deleteProperty(window, "PushManager");
      });
      await page.goto("/settings");
      await expect(alerts(page)).toBeDisabled();
      await expect(page.getByTestId("notification-permission")).toContainText("Add to Home Screen");
      await expect(section(page)).toContainText(`To get alerts on your ${name}, add Scoreline to your Home Screen: tap Share, then Add to Home Screen.`);
      await section(page).scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(OUT, `push-settings-${name}.png`) });

      await page.goto("/welcome");
      const forward = page.getByRole("button", { name: /^(Get Started|Continue|Not Now)$/ });
      while (!(await page.getByText("Score alerts").isVisible())) {
        await forward.first().click();
        await page.waitForTimeout(400);
      }
      await expect(page.getByText(`On ${name}, add Scoreline to your Home Screen first: tap Share, then Add to Home Screen.`)).toBeVisible();
      await page.screenshot({ path: join(OUT, `push-welcome-${name}.png`) });
    });
  });
}

// MARK: - The whole way

/** Has the page tell a game, as its broadcast does: through the very module the app loaded (state/presented.ts). */
const present = (page: Page, id: string | null) =>
  page.evaluate(async (id) => {
    const url = performance.getEntriesByType("resource").find((r) => r.name.includes("/src/state/presented.ts"))!.name;
    const { presentEvent } = (await import(/* @vite-ignore */ url)) as { presentEvent(event: { id: string } | null): void };
    presentEvent(id == null ? null : { id });
  }, id);

const PORT = 5298;
const replaying = process.env.VITE_PUSH_UPSTREAM === `http://localhost:${PORT}`;

test.describe("the whole way", () => {
  test.skip(!replaying, `needs VITE_PUSH_UPSTREAM=http://localhost:${PORT}, here and on the dev server`);
  test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1440, height: 900 } });

  const game = GAMES.find((g) => g.path === "football/nfl")!;
  /** The recorded kickoff is about now; `clock` is where in the recording ESPN has got to. */
  const shift = Date.now() - Date.parse(game.date);
  let clock = Date.now();
  let status = 201;
  const reads: string[] = [];
  const posts: { path: string; authorization: string; body: Uint8Array }[] = [];
  let server: Server;

  test.beforeAll(async () => {
    server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (c: Buffer) => chunks.push(c));
      request.on("end", () => {
        const path = request.url ?? "";
        if (request.method === "POST") {
          posts.push({ path, authorization: String(request.headers.authorization), body: new Uint8Array(Buffer.concat(chunks)) });
          return response.writeHead(status).end();
        }
        reads.push(path);
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify(espnAt(new URL(path.replace("/api/", "https://")), clock, shift) ?? { events: [] }));
      });
    });
    await new Promise<void>((resolve) => server.listen(PORT, resolve));
  });
  test.afterAll(() => new Promise((resolve) => server.close(resolve)));

  /** The dev server's D1, through its Local Explorer. */
  async function sql(request: APIRequestContext, statement: string): Promise<unknown[][]> {
    const explorer = "/cdn-cgi/local/explorer/api/d1/database";
    const list = (await (await request.get(explorer)).json()) as { result: { name: string; uuid: string }[] };
    const response = await request.post(`${explorer}/${list.result.find((db) => db.name === "DB")!.uuid}/raw`, { data: { sql: statement } });
    const body = (await response.json()) as { success: boolean; result?: { results: { rows: unknown[][] } }[] };
    expect(body.success, statement).toBe(true);
    return body.result?.at(-1)?.results.rows ?? [];
  }

  test("a recorded touchdown, from the scoreboard to the notification", async ({ page, context, request }) => {
    test.setTimeout(120_000);
    const browser = await fakeBrowser(`http://localhost:${PORT}/push/e2e`);
    await standIn(page, browser);
    await page.addInitScript((team) => {
      if (!localStorage.getItem("scoreline.settings.v1")) localStorage.setItem("scoreline.settings.v1", JSON.stringify({ schemaVersion: 2, enabledLeagues: ["nfl"], followed: [team] }));
    }, COWBOYS);
    /** The cron's next minute, now. */
    const minute = async () => {
      await sql(request, `update push_looks set look_at = 0`);
      const run = await request.get("/cdn-cgi/local/scheduled");
      expect(run.ok()).toBe(true);
    };
    const messages = () => Promise.all(posts.map(async (p) => JSON.parse(await browser.open(p.body)) as { title: string; body: string; tag: string; path: string }));

    // An account, by passkey, and alerts turned on in Settings.
    const cdp = await context.newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    await cdp.send("WebAuthn.addVirtualAuthenticator", {
      options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
    });
    await page.goto("/settings");
    await page.getByRole("button", { name: "Get Started" }).click();
    await page.getByRole("button", { name: "Skip" }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await alerts(page).click();
    await expect(section(page)).toContainText("Alerts arrive even when Scoreline is closed.");
    await expect.poll(() => sql(request, `select team_id from push_follows`)).toEqual([[COWBOYS.id]]);

    // Before kickoff: noted, nothing said. Then the kickoff and a touchdown, each once.
    clock = Date.parse(game.date) + shift - 60_000;
    await minute();
    expect(reads.at(-1)).toBe("/api/site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard");
    expect(posts).toEqual([]);
    clock = Date.parse(game.date) + shift + 10 * 60_000;
    await minute();
    await minute();
    clock = Date.parse(game.date) + shift + 34 * 60_000;
    await minute();
    await minute();
    expect(await messages()).toEqual([
      { title: "Cardinals 0–0 Cowboys", body: "Started", tag: `espn-${game.id}`, path: `/game/espn-${game.id}?league=nfl` },
      { title: "Cardinals 0–6 Cowboys", body: "Cowboys scored · 2:40 left in the 1st", tag: `espn-${game.id}`, path: `/game/espn-${game.id}?league=nfl` },
    ]);
    expect(await readVapid(posts[0]!.authorization)).toMatchObject({ aud: `http://localhost:${PORT}` });

    // To the service worker, as the browser would hand it over: shown, replacing the game's last.
    const registrations: { registrationId: string }[] = [];
    cdp.on("ServiceWorker.workerRegistrationUpdated", (event) => registrations.push(...event.registrations));
    await cdp.send("ServiceWorker.enable");
    await expect.poll(() => registrations.length).toBeGreaterThan(0);
    const origin = new URL(page.url()).origin;
    const push = async (message: object) => cdp.send("ServiceWorker.deliverPushMessage", { origin, registrationId: registrations[0]!.registrationId, data: JSON.stringify(message) });
    const shown = () =>
      page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => ({ title: n.title, body: n.body, tag: n.tag, path: (n.data as { path: string }).path })));
    const [started, scored] = await messages();
    await push(started!);
    await expect.poll(shown).toEqual([started]);
    await push(scored!);
    await expect.poll(shown).toEqual([scored]);

    // A game its own page is telling: that push is let go; another game's isn't.
    await present(page, "espn-told");
    await push({ ...scored!, tag: "espn-told" });
    await push({ ...scored!, tag: "espn-other" });
    await expect.poll(async () => (await shown()).map((n) => n.tag).sort()).toEqual([`espn-${game.id}`, "espn-other"].sort());
    await present(page, null);

    // The push service lets the browser go: so does the Worker.
    status = 410;
    clock = Date.parse(game.date) + shift + 60 * 60_000;
    await minute();
    expect(posts).toHaveLength(3);
    expect(await sql(request, `select endpoint from push_subscriptions`)).toEqual([]);
    status = 201;

    // And the account takes the rest with it.
    await page.reload();
    await page.getByRole("button", { name: "Delete Account…" }).click();
    await page.getByRole("button", { name: "Delete Account", exact: true }).click();
    await expect(page).toHaveURL(/\/$/);
    expect(await sql(request, `select team_id from push_follows`)).toEqual([]);
    expect(await page.evaluate(() => [localStorage.getItem("test.subscription"), localStorage.getItem("scoreline.push.v1")])).toEqual([null, null]);
    await sql(request, `delete from push_looks`);
    await sql(request, `delete from push_games`);
  });
});
