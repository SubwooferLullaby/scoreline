/**
 * Who else is from here, end to end on live rosters: a profile's hometown
 * links to every NFL, NBA, MLB and FBS player from the same town, the player
 * it came from marked among them, by high school class or league, a scope
 * bar for one league; each row opens that player. LeBron James and Stephen Curry
 * were both born in Akron, OH. College reads every FBS roster, so it gets
 * the longest wait. Screenshots go to SCORELINE_SCREENSHOTS for review.
 */
import { expect, test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const OUT = process.env.SCORELINE_SCREENSHOTS ?? join("test-results", "screenshots");
mkdirSync(OUT, { recursive: true });

const SIZES = [
  { name: "390", width: 390, height: 844, mobile: true },
  { name: "1440", width: 1440, height: 900, mobile: false },
] as const;

for (const size of SIZES) {
  for (const scheme of ["light", "dark"] as const) {
    test.describe(`hometown ${size.name} ${scheme}`, () => {
      test.use({ viewport: { width: size.width, height: size.height }, colorScheme: scheme, isMobile: size.mobile, hasTouch: size.mobile });

      test("a hometown's players", async ({ page }) => {
        const errors: string[] = [];
        page.on("pageerror", (e) => errors.push(e.message));
        await page.goto("/player/nba-1966");
        const town = page.getByRole("link", { name: "Akron, OH" });
        await expect(town).toBeVisible({ timeout: 30_000 });
        await town.click();
        await expect(page).toHaveURL(/\/hometown\/Akron%2C%20OH$/);
        await expect(page.getByRole("heading", { level: 1, name: "Akron, OH" })).toBeAttached();
        const curry = page.getByRole("link", { name: /^Stephen Curry/ });
        await expect(curry).toBeVisible({ timeout: 30_000 });
        await expect(page.getByText(/^Everyone on this season's NFL, NBA, MLB and FBS rosters born in or from Akron, OH/)).toBeVisible();
        // The player it was opened from is in the list, marked.
        await expect(page.getByRole("link", { name: /^LeBron James.*opened from here/ })).toBeVisible();
        // Grouped by high school class: LeBron's 2003, Curry's 2006.
        await expect(page.getByText(/LeBron James: class of 2003\./)).toBeVisible();
        const curryYear = page.getByRole("region", { name: "Class of 2006" });
        await expect(curryYear).toContainText("3 years behind LeBron James · in high school at the same time");
        // Every league's rosters read, the scope bar narrows to one: the URL keeps it.
        const scope = page.getByRole("radiogroup", { name: "League" });
        await expect(scope.getByRole("radio", { name: /^NBA \d+$/ })).toBeVisible({ timeout: 90_000 });
        await expect(scope.getByRole("radio", { name: /…$/ })).toHaveCount(0, { timeout: 90_000 });
        await scope.getByRole("radio", { name: /^NBA \d+$/ }).click();
        await expect(page).toHaveURL(/\?league=nba$/);
        // Grouped by league instead, from the More menu.
        await page.getByRole("button", { name: "Group and Filter" }).click();
        await page.getByRole("menuitemradio", { name: "League" }).click();
        await expect(page).toHaveURL(/group=league/);
        await expect(page.getByRole("region", { name: "NBA" })).toBeVisible();
        // Only who was in high school with LeBron: Curry, and LeBron himself.
        await page.getByRole("button", { name: "Group and Filter" }).click();
        await page.getByRole("menuitemradio", { name: "In High School with LeBron James" }).click();
        await expect(page.getByRole("link", { name: /^Bronny James/ })).toHaveCount(0);
        await page.screenshot({ path: join(OUT, `hometown-nba-${size.name}-${scheme}.png`), fullPage: true });
        await curry.click();
        await expect(page).toHaveURL(/\/player\/nba-3975$/);
        await expect(page.getByRole("heading", { level: 1, name: /Stephen Curry/ })).toBeAttached({ timeout: 30_000 });
        // Two clicks deep, Back is the path that led here: LeBron James › Akron, OH (on a phone the first folds into "…").
        const path = page.getByRole("navigation", { name: "Path" });
        await expect(path.getByRole("button", { name: "Akron, OH", exact: true })).toBeVisible();
        await page.screenshot({ path: join(OUT, `path-${size.name}-${scheme}.png`) });
        if (size.mobile) {
          await path.getByRole("button", { name: /more page/ }).click();
          await page.getByRole("menuitem", { name: "LeBron James" }).click();
        } else {
          await path.getByRole("button", { name: "LeBron James", exact: true }).click();
        }
        await expect(page).toHaveURL(/\/player\/nba-1966$/);
        expect(errors).toEqual([]);
      });
    });
  }
}

test("a college hometown reads every FBS roster, and the next town is instant", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/player/college-football-5159175");
  const town = page.locator("dt", { hasText: "Hometown" }).locator("xpath=following-sibling::dd[1]").getByRole("link");
  await expect(town).toBeVisible({ timeout: 30_000 });
  const place = (await town.textContent())!;
  await town.click();
  await expect(page).toHaveURL(/\/hometown\/[^/]+$/);
  await expect(page.getByText(/^Checking every FBS roster/)).toBeVisible();
  // Others from the town, or the player is the only one.
  const escaped = place.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  await expect(page.getByText(new RegExp(`rosters born in or from ${escaped}|The Only One`)).first()).toBeVisible({ timeout: 90_000 });
  await expect(page.getByRole("radiogroup", { name: "League" }).getByRole("radio", { name: /…$/ })).toHaveCount(0, { timeout: 100_000 });
  await page.screenshot({ path: join(OUT, "hometown-college-1440-light.png"), fullPage: true });
  // A reload reads the index from disk.
  // An older link names the league: it opens scoped to it.
  await page.goto("/hometown/college-football/Miami%2C%20FL");
  await expect(page.getByRole("radio", { name: /^FBS \d+$/ })).toHaveAttribute("aria-checked", "true", { timeout: 5_000 });
  await expect(page.getByRole("region", { name: /^Class of \d{4}$/ }).first()).toBeVisible();
  await page.screenshot({ path: join(OUT, "hometown-miami-1440-light.png"), fullPage: true });
});
