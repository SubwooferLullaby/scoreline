/**
 * Who else is from here, end to end on live rosters: a profile's hometown
 * links to the league's players from the same town, without the player it
 * came from, and each row opens that player. LeBron James and Stephen Curry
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
        await expect(page).toHaveURL(/\/hometown\/nba\/Akron%2C%20OH$/);
        await expect(page.getByRole("heading", { level: 1, name: "Akron, OH" })).toBeAttached();
        const curry = page.getByRole("link", { name: /^Stephen Curry/ });
        await expect(curry).toBeVisible({ timeout: 30_000 });
        await expect(page.getByText(/^Besides LeBron James, NBA players born in Akron, OH/)).toBeVisible();
        await expect(page.getByRole("link", { name: /^LeBron James/ })).toHaveCount(0);
        // Grouped by high school class: LeBron's 2003, Curry's 2006.
        await expect(page.getByText(/LeBron James: class of 2003\./)).toBeVisible();
        const curryYear = page.getByRole("heading", { level: 3, name: /^Class of 2006/ });
        await expect(curryYear).toContainText("3 years behind LeBron James · in high school at the same time");
        await page.screenshot({ path: join(OUT, `hometown-nba-${size.name}-${scheme}.png`), fullPage: true });
        await curry.click();
        await expect(page).toHaveURL(/\/player\/nba-3975$/);
        await expect(page.getByRole("heading", { level: 1, name: /Stephen Curry/ })).toBeAttached({ timeout: 30_000 });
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
  await expect(page).toHaveURL(/\/hometown\/college-football\//);
  await expect(page.getByText(/^Checking every FBS roster/)).toBeVisible();
  // Others from the town, or the player is the only one.
  const escaped = place.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  await expect(page.getByText(new RegExp(`FBS players from ${escaped}|The Only One`)).first()).toBeVisible({ timeout: 90_000 });
  if (await page.getByText(/FBS players from/).count()) await expect(page.getByRole("heading", { level: 3, name: /^Class (of \d{4}|Unknown)/ }).first()).toBeVisible();
  await page.screenshot({ path: join(OUT, "hometown-college-1440-light.png"), fullPage: true });
  // A reload reads the index from disk.
  await page.goto("/hometown/college-football/Miami%2C%20FL");
  await expect(page.getByText(/FBS players from Miami, FL|No Players/).first()).toBeVisible({ timeout: 5_000 });
});
