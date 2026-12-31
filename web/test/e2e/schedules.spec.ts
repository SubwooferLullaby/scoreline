/**
 * Schedules and results (features/schedule): every page type at 390, 1024
 * and 1440 pixels, light and dark, with a screenshot of each for review in
 * SCORELINE_SCREENSHOTS, and the interactions that make them work: folding a
 * day, the arrow keys, ⌥2 to Results, stepping rounds, the section menu.
 *
 * Live feeds through the local Worker: assertions check structure, not
 * today's games.
 */
import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const OUT = process.env.SCORELINE_SCREENSHOTS ?? join("test-results", "screenshots");
mkdirSync(OUT, { recursive: true });

const WIDTHS = [
  { name: "390", width: 390, height: 844, mobile: true },
  { name: "1024", width: 1024, height: 768, mobile: false },
  { name: "1440", width: 1440, height: 900, mobile: false },
] as const;
const SCHEMES = ["light", "dark"] as const;

const ARSENAL = "/schedule/team/espn-soccer-359?name=Arsenal&logo=https%3A%2F%2Fa.espncdn.com%2Fi%2Fteamlogos%2Fsoccer%2F500%2F359.png";

const PAGES = [
  { name: "schedule-all", path: "/schedule" },
  { name: "schedule-nfl-week", path: "/schedule/nfl" },
  { name: "schedule-epl-days", path: "/schedule/eng.1" },
  { name: "schedule-team", path: ARSENAL },
  { name: "results-epl-rounds", path: "/schedule/eng.1?mode=results" },
  { name: "results-mlb-days", path: "/schedule/mlb?mode=results" },
  { name: "results-team", path: `${ARSENAL}&mode=results` },
  // A competition's page leads with its schedule (a soccer competition's season has its own page, 34ba1dd).
  { name: "league-hub", path: "/sports/competition/nfl" },
] as const;

/** Waits for a schedule page to settle: rows, a note, an empty or an error state. */
async function settle(page: Page) {
  await page.waitForFunction(
    () => document.querySelectorAll("main [data-nav-id], main [data-day]").length > 0 || document.querySelector('main [role="alert"]') != null || document.querySelector("main h2") != null,
    null,
    { timeout: 30_000 },
  );
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(700);
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && !m.text().includes("Failed to load resource") && errors.push(m.text()));
  return errors;
}

for (const size of WIDTHS) {
  for (const scheme of SCHEMES) {
    test.describe(`${size.name} ${scheme}`, () => {
      test.use({
        viewport: { width: size.width, height: size.height },
        colorScheme: scheme,
        hasTouch: size.mobile,
        isMobile: size.mobile,
        deviceScaleFactor: size.mobile ? 2 : 1,
      });

      test("every schedule and results page", async ({ page }) => {
        test.setTimeout(180_000); // every page, from live feeds, in one go
        const errors = collectErrors(page);
        for (const p of PAGES) {
          await page.goto(p.path);
          await settle(page);
          // The mode switch says which way the page faces (a league page leads with both).
          const results = p.path.includes("mode=results");
          if (p.path.startsWith("/schedule")) await expect(page.getByRole("radio", { name: results ? "Results" : "Upcoming" })).toHaveAttribute("aria-checked", "true");
          else await expect(page.getByRole("link", { name: "Full Schedule" })).toBeVisible();
          await page.screenshot({ path: join(OUT, `${p.name}-${size.name}-${scheme}.png`) });
        }
        expect(errors).toEqual([]);
      });
    });
  }
}

test.describe("interactions", () => {
  test.use({ viewport: { width: 1024, height: 768 }, colorScheme: "light" });

  test("fold a day, move with the keys, switch to Results with ⌥2", async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto("/schedule");
    await settle(page);
    // A folded day opens by click, and its rows arrive.
    const folded = page.locator('main button[aria-expanded="false"][aria-controls^="day-rows-"]').first();
    if ((await folded.count()) > 0) {
      const controls = await folded.getAttribute("aria-controls");
      await folded.click();
      await expect(page.locator(`#${controls}`)).toBeVisible();
      await page.waitForTimeout(900);
      // Folding it again by keyboard is instant.
      await page.locator(`main button[aria-controls="${controls}"]`).press("Enter");
      await expect(page.locator(`#${controls}`)).toHaveCount(0);
    }
    // ↓ lights a row with the keyboard's accent.
    await page.locator("main").click({ position: { x: 5, y: 300 } });
    await page.keyboard.press("ArrowDown");
    await expect(page.locator('main [data-nav-id][data-keyboard="true"]')).toHaveCount(1);
    // ⌥2 faces Results, in place.
    await page.keyboard.press("Alt+Digit2");
    await expect(page).toHaveURL(/mode=results/);
    await expect(page.getByRole("radio", { name: "Results" })).toHaveAttribute("aria-checked", "true");
    expect(errors).toEqual([]);
  });

  test("a result's scorers sit on their own side's line, or under the teams where a row is too narrow for both", async ({ page }) => {
    await page.setViewportSize({ width: 1680, height: 900 });
    await page.goto("/schedule/eng.1?mode=results");
    await settle(page);
    // Each side's line (crest, name, score) and its scorers share one row: their middles meet.
    const rows = await page.evaluate(() =>
      [...document.querySelectorAll('main [class*="_sides_"]')].map((block) =>
        [...block.children].slice(0, 4).map((el) => {
          const r = el.getBoundingClientRect();
          return r.top + r.height / 2;
        }),
      ),
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const [top, topSide, bottom, bottomSide] of rows) {
      expect(Math.abs(top! - topSide!)).toBeLessThanOrEqual(1);
      expect(Math.abs(bottom! - bottomSide!)).toBeLessThanOrEqual(1);
      expect(bottom!).toBeGreaterThan(top!);
    }
    // A narrower row: no side lines, and every story starts at the teams' edge, below both, uncut.
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.locator('main [class*="_sides_"]')).toHaveCount(0);
    const stories = await page.evaluate(() =>
      [...document.querySelectorAll('main [data-nav-id] [class*="_caption_"]')].map((el) => {
        const teams = el.parentElement!.querySelector('[class*="_teams_"]')!.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        return { inset: r.left - teams.left, below: r.top - teams.bottom, cut: el.scrollWidth - el.clientWidth };
      }),
    );
    expect(stories.length).toBeGreaterThan(0);
    for (const story of stories) {
      expect(Math.abs(story.inset)).toBeLessThanOrEqual(1);
      expect(story.below).toBeGreaterThanOrEqual(-1);
      expect(story.cut).toBeLessThanOrEqual(1);
    }
  });

  test("step back a round and come back to the latest", async ({ page }) => {
    await page.setViewportSize({ width: 600, height: 900 });
    await page.goto("/schedule/eng.1?mode=results");
    await settle(page);
    const picker = page.getByRole("button", { name: "Choose a round" });
    await expect(picker).toBeVisible();
    const latest = await picker.textContent();
    await page.getByRole("button", { name: "Previous round" }).click();
    await expect(picker).not.toHaveText(latest ?? "");
    await page.keyboard.press("t");
    await expect(picker).toHaveText(latest ?? "");
  });

  test("a section's menu opens its schedule", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("aside [data-nav-id]").first()).toBeVisible({ timeout: 30_000 });
    const section = page.locator("aside h2[data-has-menu='true']").first();
    await section.hover();
    await section.locator("[data-section-menu] button").click();
    await page.getByRole("menuitem", { name: "Schedule" }).click();
    await expect(page).toHaveURL(/\/schedule/);
    await settle(page);
  });
});

/**
 * A CS2 tournament day at 1440 (the All scope folds it to one row): its
 * name has the lane's room too, so it isn't cut beside an empty stretch, and
 * the two matches it names are the live and next ones, not the day's first
 * (finished) ones. bo3.gg answered with today's matches, two of them played.
 */
test.describe("1440 CS2 tournament day", () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  const TOURNAMENT = "PGL Major Singapore 2026 Stage 1";

  test("the day's name in full, its live and next matches named first", async ({ page }) => {
    const errors = collectErrors(page);
    const day = new Date();
    day.setHours(0, 0, 0, 0);
    const base = day.getTime();
    const iso = (t: number) => new Date(t).toISOString().replace("Z", "+00:00");
    const match = (id: number, at: number, status: string, a: [number, string], b: [number, string], score: [number, number] | null) => ({
      id,
      slug: `m-${id}`,
      status,
      start_date: iso(at),
      tournament_id: 900,
      tournament: { id: 900, name: TOURNAMENT },
      bo_type: 3,
      team1: { id: a[0], name: a[1] },
      team2: { id: b[0], name: b[1] },
      team1_score: score?.[0] ?? 0,
      team2_score: score?.[1] ?? 0,
      winner_team_id: score ? (score[0] > score[1] ? a[0] : b[0]) : null,
    });
    const results = [
      match(9001, base + 60_000, "finished", [91, "Wildcard"], [92, "Chinggis Warriors"], [2, 1]),
      match(9002, base + 120_000, "finished", [93, "Imperial"], [94, "Liquid"], [0, 2]),
      match(9003, base + 180_000, "current", [95, "Lynn Vision"], [96, "HEROIC"], [1, 0]),
      match(9004, Math.max(base + 240_000, Math.min(Date.now() + 1_800_000, base + 86_340_000)), "upcoming", [97, "M80"], [98, "100 Thieves"], null),
    ];
    await page.route(/\/api\/api\.bo3\.gg\/api\/v1\/matches\?.*finished/, (route) => route.fulfill({ json: { results, total: { count: results.length } } }));
    await page.goto("/schedule");
    await settle(page);
    const row = page.locator("main button[aria-expanded]").filter({ hasText: TOURNAMENT }).first();
    await expect(row).toBeVisible({ timeout: 20_000 });
    // The name in full: nothing cut off (its text fits its box).
    const title = row.locator('[class*="_fieldTitle_"]');
    const cut = await title.evaluate((e) => e.scrollWidth > e.clientWidth + 1);
    expect(cut, "the tournament's name is cut").toBe(false);
    await expect(title).toHaveText(TOURNAMENT);
    // What's on now and next comes first.
    await expect(row).toContainText("4 matches · LV v HER, M80 v 1T …");
    await row.screenshot({ path: join(OUT, "1440-light-schedule-cs2-day.png") });
    expect(errors, errors.join("\n")).toEqual([]);
  });
});
