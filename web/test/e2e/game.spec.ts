/**
 * The MLB game page, live, any time of day: the `?demo` harness replays the
 * bottom of the 9th of World Series Game 3 (src/data/demo.ts; `mlb=<n>`
 * starts n entries into Yandy Díaz's at-bat). At 390, 1024 and 1440 pixels,
 * light and dark: the hero, At the Plate with the play theater, This At-Bat
 * and its live count, the line score, the docked scorebar as the hero
 * scrolls away, and linked focus from a scoring play to its inning. Saves
 * screenshots to SCORELINE_SCREENSHOTS.
 */
import { expect, test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const OUT = process.env.SCORELINE_SCREENSHOTS ?? join("test-results", "screenshots");
mkdirSync(OUT, { recursive: true });

const WIDTHS = [
  { name: "390", width: 390, height: 844, mobile: true },
  { name: "1024", width: 1024, height: 768, mobile: false },
  { name: "1440", width: 1440, height: 900, mobile: false },
] as const;

for (const size of WIDTHS) {
  for (const scheme of ["light", "dark"] as const) {
    test.describe(`${size.name} ${scheme} MLB game`, () => {
      test.use({ viewport: { width: size.width, height: size.height }, colorScheme: scheme, isMobile: size.mobile, hasTouch: size.mobile, deviceScaleFactor: 2 });

      test("live MLB page: hero, at the plate, at-bat, line score, docked bar, linked focus", async ({ page }) => {
        const errors: string[] = [];
        page.on("pageerror", (e) => errors.push(e.message));
        page.on("console", (m) => m.type() === "error" && !m.text().includes("Failed to load resource") && errors.push(m.text()));

        await page.goto("/game/espn-401908044?demo&mlb=6");
        // The hero is the page's heading: the game in words.
        await expect(page.getByRole("heading", { level: 1, name: /Brewers \d+, Rays \d+/ })).toBeAttached({ timeout: 20_000 });
        await expect(page.getByRole("heading", { name: /At the Plate/ })).toBeVisible();
        // The live count beside the title, read with it.
        await expect(page.getByRole("heading", { name: /This At-Bat\s?, \d and \d/ })).toBeVisible();
        await expect(page.getByRole("img", { name: /Brewers: \d+ runs/ })).toBeAttached();
        // The play theater draws on a canvas in the Live View, its own module above At the Plate.
        await expect(page.locator('[data-section="liveView"] canvas').first()).toBeAttached();
        await page.waitForTimeout(1500);
        await page.screenshot({ path: join(OUT, `${size.name}-${scheme}-mlb-live.png`) });

        // Scrolling the hero away docks the scorebar (an overlay: it never moves the page).
        const bar = page.locator('button[title="Back to top"]').locator("..");
        await expect(bar).toHaveCSS("visibility", "hidden");
        await page.evaluate(() => {
          const main = document.getElementById("main");
          (main && main.scrollHeight > main.clientHeight ? main : window).scrollTo(0, 700);
        });
        await expect(bar).toHaveCSS("opacity", "1");
        await page.waitForTimeout(400);
        await page.screenshot({ path: join(OUT, `${size.name}-${scheme}-mlb-docked.png`) });

        // Linked focus: pointing at a scoring play lights its inning in the line score (pointer devices only).
        if (!size.mobile) {
          await page.evaluate(() => {
            const main = document.getElementById("main");
            (main && main.scrollHeight > main.clientHeight ? main : window).scrollTo(0, 0);
          });
          await page.waitForTimeout(300);
          const play = page.getByRole("button", { name: /^5th, Chourio/ });
          await play.scrollIntoViewIfNeeded();
          await play.hover();
          await expect(page.getByRole("img", { name: /Brewers: \d+ runs/ }).locator('[data-lit="true"]')).toHaveCount(1);
          await page.waitForTimeout(300);
          await page.screenshot({ path: join(OUT, `${size.name}-${scheme}-mlb-linked.png`) });
        }

        expect(errors, errors.join("\n")).toEqual([]);
      });
    });
  }
}

/**
 * A finished series' Game 3 (the real World Series feed): the hero and the
 * Series module say the series as it stood after Game 3, from the games'
 * own results, never how the series ended (ESPN's line: "TB wins 3–2").
 */
test.describe("1440 MLB series game", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("Game 3 of a finished series says the series after Game 3", async ({ page }) => {
    await page.goto("/game/espn-401908044?league=mlb");
    const after = /Game 3 · (\S+ leads [0-3]–[0-2]|Series tied 1–1)/;
    const hero = page.locator('[class*="_heroWrap_"] [class*="_caption_"]').first();
    await expect(hero).toHaveText(new RegExp(`^World Series · ${after.source}$`), { timeout: 20_000 });
    await expect(page.locator('[data-section="bracket"]')).toContainText(after);
    await expect(page.getByText(/wins \d–\d/)).toHaveCount(0);
    await page.locator('[class*="_heroWrap_"]').first().screenshot({ path: join(OUT, "1440-light-mlb-series-game3.png") });
  });
});

/** The hero beside the sidebar: in the header's row, between its corner buttons; under Back on a phone, or under a path. */
test("the hero takes the header's empty row", async ({ browser }) => {
  for (const [width, lifted] of [[1440, true], [1024, true], [390, false]] as const) {
    const page = await (await browser.newContext({ viewport: { width, height: 844 }, reducedMotion: "reduce" })).newPage();
    await page.goto("/game/espn-401908044?demo&mlb=6");
    const card = page.locator('[class*="_heroWrap_"] [class*="_card_"]').first();
    await expect(page.locator("[data-section]").first()).toBeVisible({ timeout: 30_000 });
    const box = (await card.boundingBox())!;
    const share = (await page.getByRole("button", { name: "Open in Browser" }).boundingBox())!;
    if (lifted) {
      const toggle = (await page.locator('[aria-controls="sidebar"]').first().boundingBox())!;
      expect(Math.abs(box.y - share.y)).toBeLessThan(2);
      expect(box.x).toBeGreaterThan(toggle.x + toggle.width);
      expect(box.x + box.width).toBeLessThan(share.x);
      // The header lies over it: the hero's own buttons still take the click.
      await card.getByRole("button", { name: /^Follow/ }).first().click({ trial: true });
    } else expect(box.y).toBeGreaterThan(share.y + share.height);
    await page.context().close();
  }
});

test("the College Football Playoff: found by search, each game a click away", async ({ page, context }) => {
  const board = readFileSync(join(import.meta.dirname, "..", "fixtures", "playoffs-cfp-2025.json"), "utf8");
  await context.route("**/api/site.api.espn.com/**/college-football/scoreboard**week=999**", (route) => route.fulfill({ contentType: "application/json", body: board }));
  await page.goto("/");
  await page.getByRole("button", { name: /^Search/ }).first().click();
  const search = page.getByRole("combobox").first();
  await search.pressSequentially("college football playoffs", { delay: 30 });
  await expect(page.getByRole("option").first()).toContainText("College Football Playoff");
  await search.press("Enter");
  await expect(page).toHaveURL(/\/bracket\/college-football\/\d{4}$/);
  await expect(page.getByRole("link", { name: "Championship: Indiana 27, Miami 21. Indiana won. Final." })).toBeVisible();
  await expect(page.locator('a[class*="_cell_"]')).toHaveCount(11);
  // Pointing at a team lights it on every card it reached, and its way between them.
  await page.locator('[class*="_side_"][title="Miami"]').first().hover();
  await expect(page.locator('[class*="_side_"][data-lit]')).toHaveCount(4);
  await expect(page.locator('path[class*="_lit_"]')).toHaveCount(3);
  await page.getByRole("link", { name: /^First Round: Oklahoma 24, Alabama 34/ }).click();
  await expect(page).toHaveURL(/\/game\/espn-401779840/);
});

test("a scrolled game's score sits in the header's row, clear of its buttons; its link copies", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL: baseURL!, viewport: { width: 1440, height: 900 }, permissions: ["clipboard-read", "clipboard-write"] });
  const page = await context.newPage();
  await page.goto("/game/espn-401909869?demo&league=nba");
  const share = page.locator("main").getByRole("button", { name: "Copy Link" });
  await expect(share).toBeVisible({ timeout: 25_000 });
  await expect(page.locator('main [data-section="box"]')).toBeVisible({ timeout: 25_000 });
  await page.evaluate(() => document.getElementById("main")!.scrollTo(0, 500));
  const bar = page.locator('[class*="DockedScorebar"], [class*="_host_"]').first();
  await expect(bar).toBeVisible();
  const [b, s] = [(await bar.boundingBox())!, (await share.boundingBox())!];
  expect(b.x + b.width).toBeLessThanOrEqual(s.x);
  expect(Math.abs(b.y + b.height / 2 - (s.y + s.height / 2))).toBeLessThan(4);
  await share.click();
  await expect(page.locator("main").getByRole("button", { name: "Link Copied" })).toBeVisible();
  expect(new URL(await page.evaluate(() => navigator.clipboard.readText())).pathname).toBe("/game/espn-401909869");
  await context.close();
});
