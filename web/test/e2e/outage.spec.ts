/**
 * A feed that refuses or fails never takes the page with it. In December 2026
 * the climbing service began to answer 401; the proxy passed it on, the app
 * read it as "signed out" and left for the landing, which sent it straight
 * back, and every game page flashed and said "Can't Load Game". So: a game
 * page loads once and stays, whatever a feed answers.
 */
import { expect, test, type Page } from "@playwright/test";

/** Real pages on the real network layer: `?demo` stands in for it, and would prove nothing. */
const PAGES = ["/", "/game/espn-401909869?league=nba"] as const;

/** Every document the page's main frame loads. */
function documents(page: Page): string[] {
  const seen: string[] = [];
  page.on("request", (r) => r.isNavigationRequest() && r.frame() === page.mainFrame() && seen.push(new URL(r.url()).pathname));
  return seen;
}

test("the proxy never passes on a feed's own 401", async ({ request }) => {
  // The service that began it. Should it open up again this is a 200, as good.
  expect((await request.get("/api/ifsc.results.info/api/v1/")).status()).not.toBe(401);
});

test("a feed's refusal is asked for once: the browser answers the next page load itself", async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  const answers: { status: number; cached: boolean }[] = [];
  cdp.on("Network.responseReceived", ({ response }) => {
    if (response.url.endsWith("/api/ifsc.results.info/api/v1/")) answers.push({ status: response.status, cached: response.fromDiskCache === true });
  });
  await page.goto("/");
  await expect.poll(() => answers.length, { timeout: 15_000 }).toBeGreaterThan(0);
  test.skip(answers[0]!.status !== 502, "The service answers again: nothing refuses.");
  // Longer than the ladder's first step: a refusal isn't on it.
  await page.waitForTimeout(7_000);
  expect(answers).toHaveLength(1);
  await page.goto("/");
  // More than one reader may ask as the page settles; none of it leaves the browser.
  await expect.poll(() => answers.length, { timeout: 15_000 }).toBeGreaterThan(1);
  await page.waitForTimeout(7_000);
  expect(answers.map((a) => a.cached)).toEqual(answers.map((_, i) => i > 0));
});

for (const path of PAGES) {
  for (const status of [403, 429, 502] as const) {
    test(`${path} with every feed answering ${status}: loads once and stays`, async ({ page }) => {
      let asked = 0;
      await page.route("**/api/*.*/**", (route) => {
        asked++;
        return route.fulfill({ status, json: { error: "refused" } });
      });
      const loads = documents(page);
      await page.goto(path);
      await page.waitForTimeout(6_000);
      expect(asked).toBeGreaterThan(0);
      expect(loads).toHaveLength(1);
      await expect(page.locator("#root, main").first()).toBeVisible();
    });
  }
}

test("told it's signed out while the gate says it isn't, the page leaves once, not round and round", async ({ page }) => {
  await page.route("**/api/*.*/**", (route) => route.fulfill({ status: 401, json: { error: "signed out" } }));
  const loads = documents(page);
  await page.goto(PAGES[1]).catch(() => {});
  await page.waitForTimeout(8_000);
  // The page, the landing it left for, and the page the gate sent it back to.
  expect(loads.length).toBeGreaterThan(1);
  expect(loads.length).toBeLessThanOrEqual(4);
  const settled = loads.length;
  await page.waitForTimeout(3_000);
  expect(loads.length).toBe(settled);
});
