/**
 * The universal search, end to end on live data: ⌘K and "/" open it over
 * any page, a team is found from its nickname as the team lists load, →
 * opens its own pages, ESPN's search finds a player, Esc backs out and
 * hands focus back, and axe finds nothing in it. On a phone it's a
 * full-screen sheet with a 16px field (no zoom) and Cancel. Screenshots go
 * to SCORELINE_SCREENSHOTS for review.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const OUT = process.env.SCORELINE_SCREENSHOTS ?? join("test-results", "screenshots");
mkdirSync(OUT, { recursive: true });

const SIZES = [
  { name: "390", width: 390, height: 844, mobile: true },
  { name: "1440", width: 1440, height: 900, mobile: false },
] as const;

const palette = (page: Page) => page.getByRole("dialog", { name: "Search" });
const field = (page: Page) => palette(page).getByRole("combobox");
const active = (page: Page) => palette(page).locator('[role="option"][aria-selected="true"]');

async function axe(page: Page): Promise<string[]> {
  // Photos finish fading in first: initials halfway out have no contrast to judge.
  const fading = () => document.querySelector('[role="dialog"]')!.getAnimations({ subtree: true }).filter((a) => a instanceof CSSTransition && a.playState === "running").length;
  await expect.poll(() => page.evaluate(fading)).toBe(0);
  const result = await new AxeBuilder({ page })
    .include('[role="dialog"]')
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"])
    .disableRules(["label-content-name-mismatch"])
    .analyze();
  return result.violations.map((v) => `${v.id} (${v.nodes.length}) ${v.nodes[0]?.target.join(" ")}: ${v.nodes[0]?.any[0]?.message ?? ""}`);
}

for (const size of SIZES) {
  for (const scheme of ["light", "dark"] as const) {
    test.describe(`search ${size.name} ${scheme}`, () => {
      test.use({ viewport: { width: size.width, height: size.height }, colorScheme: scheme, isMobile: size.mobile, hasTouch: size.mobile });

      test("finds a team, its pages and a player", async ({ page }) => {
        test.setTimeout(120_000);
        const errors: string[] = [];
        page.on("pageerror", (e) => errors.push(e.message));
        await page.goto("/");
        const button = page.getByRole("button", { name: "Search" }).first();
        await expect(button).toBeVisible({ timeout: 30_000 });

        if (size.mobile) await button.tap();
        else await page.keyboard.press("ControlOrMeta+k");
        await expect(palette(page)).toBeVisible();
        await expect(field(page)).toBeFocused();
        // Before a key: somewhere to go.
        await expect(palette(page).getByRole("group", { name: "Go To" })).toBeVisible();
        await page.screenshot({ path: join(OUT, `search-empty-${size.name}-${scheme}.png`) });

        if (size.mobile) {
          // The whole screen, and a field Safari won't zoom into.
          const box = await palette(page).boundingBox();
          expect(box?.width).toBe(size.width);
          expect(box?.height).toBeGreaterThan(size.height - 2);
          expect(await field(page).evaluate((el) => getComputedStyle(el).fontSize)).toBe("16px");
          await expect(palette(page).getByRole("button", { name: "Cancel" })).toBeVisible();
        }

        // A nickname: the Lakers, first.
        await field(page).fill("lakers");
        await expect(active(page)).toContainText("Los Angeles Lakers", { timeout: 30_000 });
        await expect(palette(page).getByRole("group", { name: "Best Match" })).toBeVisible();
        await page.screenshot({ path: join(OUT, `search-lakers-${size.name}-${scheme}.png`) });

        // → (or › on a phone): the team's own pages, narrowed by typing.
        if (size.mobile) await active(page).locator("[data-more]").tap();
        else await field(page).press("ArrowRight");
        await expect(palette(page).getByRole("button", { name: /^Los Angeles Lakers/ })).toBeVisible();
        await expect(palette(page).getByRole("option", { name: /Results/ })).toBeVisible();
        expect(await axe(page), "axe in a result's pages").toEqual([]);
        await field(page).fill("sched");
        await expect(active(page)).toContainText("Schedule");
        await field(page).press("Enter");
        await expect(palette(page)).toHaveCount(0);
        await expect(page).toHaveURL(/\/schedule\/team\/espn-basketball-13/);

        // A player, from ESPN's search; "/" opens it where there's a keyboard.
        if (size.mobile) {
          await page.goto("/");
          await page.getByRole("button", { name: "Search" }).first().tap();
        } else {
          // Over another page (Sports would take it: its own field has focus).
          await page.goto("/schedule");
          await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 30_000 });
          await page.keyboard.press("/");
        }
        await expect(field(page)).toBeFocused();
        // Recent: the Lakers' schedule was the last thing opened.
        await expect(palette(page).getByRole("group", { name: "Recent" })).toContainText("Los Angeles Lakers");
        await field(page).pressSequentially("lebron", { delay: 30 });
        const lebron = palette(page).getByRole("option", { name: /^LeBron James/ });
        await expect(lebron).toBeVisible({ timeout: 20_000 });
        await page.screenshot({ path: join(OUT, `search-lebron-${size.name}-${scheme}.png`) });
        await expect(lebron.locator("[data-loaded]")).toHaveAttribute("data-loaded", "true", { timeout: 15_000 });
        expect(await axe(page), "axe with results").toEqual([]);
        if (size.mobile) await lebron.tap();
        else await lebron.click();
        await expect(page).toHaveURL(/\/player\/nba-1966$/);

        // Nothing matches: say so, and offer every kind back from a narrowed search.
        await page.goto("/");
        await expect(page.getByRole("button", { name: "Search" }).first()).toBeVisible({ timeout: 30_000 });
        if (size.mobile) await page.getByRole("button", { name: "Search" }).first().tap();
        else await page.keyboard.press("ControlOrMeta+k");
        await field(page).fill("zzqxj");
        if (!size.mobile) await field(page).press("Tab");
        await expect(palette(page).getByText("No Results", { exact: true })).toBeVisible({ timeout: 20_000 });

        // Esc backs out: the query first, then the palette, focus back where it was.
        if (size.mobile) {
          await palette(page).getByRole("button", { name: "Cancel" }).tap();
        } else {
          await field(page).press("Escape");
          await expect(field(page)).toHaveValue("");
          await field(page).press("Escape");
        }
        await expect(palette(page)).toHaveCount(0);
        await expect(page).toHaveURL(/\/$/);
        expect(errors).toEqual([]);
      });
    });
  }
}

test.describe("search keys", () => {
  test("stand aside while typing, and run commands", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/sports");
    const sportsField = page.getByRole("searchbox").first();
    await expect(sportsField).toBeVisible({ timeout: 30_000 });
    await sportsField.click();
    await page.keyboard.type("a/b");
    await expect(palette(page)).toHaveCount(0);
    await expect(sportsField).toHaveValue("a/b");
    // ⌘K works from a field too.
    await page.keyboard.press("ControlOrMeta+k");
    await expect(palette(page)).toBeVisible();
    await field(page).fill("> dark");
    await expect(active(page)).toContainText("Dark");
    await field(page).press("Enter");
    await expect(palette(page)).toHaveCount(0);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  });

  test("keep what's typed while its code is on its way", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // The palette's code held back a second (development serves it by its source path).
    await page.route(/SearchPalette\.(tsx|module\.css)/, async (route) => {
      await new Promise((r) => setTimeout(r, 1000));
      await route.continue();
    });
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Search" }).first()).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press("ControlOrMeta+k");
    // "s" alone would open the Schedule.
    await page.keyboard.type("sixers");
    await expect(field(page)).toHaveValue("sixers", { timeout: 10_000 });
    await expect(page).toHaveURL(/\/$/);
    await expect(active(page)).toContainText("Philadelphia 76ers", { timeout: 30_000 });
  });

  test("reach every roster: a player, a town and who's from it", async ({ page }) => {
    // Every FBS roster on a cold start: the longest wait.
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Search" }).first()).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press("ControlOrMeta+k");
    await field(page).fill("brock boyd");
    await expect(palette(page).getByRole("option", { name: /^Brock Boyd.*Ohio State/ })).toBeVisible({ timeout: 180_000 });
    // A town: itself, then who's from it, each saying so.
    await field(page).fill("huntington beach");
    const town = palette(page).getByRole("option", { name: /^Huntington Beach, CA.*Hometown · \d+ players/ });
    await expect(town).toBeVisible({ timeout: 30_000 });
    await expect(palette(page).getByRole("option", { name: /Huntington Beach, CA · .* · (NFL|NBA|MLB|College Football)/ }).first()).toBeVisible();
    // More players than fit: Show All narrows to them.
    await field(page).fill("boyd");
    const all = palette(page).getByRole("option", { name: /^Show All \d+ Players/ });
    await expect(all).toBeVisible();
    await all.click();
    await expect(palette(page).getByRole("tab", { name: "Players" })).toHaveAttribute("aria-selected", "true");
    await expect(palette(page).getByRole("option", { name: /^Brock Boyd/ })).toBeVisible();
    // The town opens its hometown page.
    await field(page).fill("huntington beach");
    await palette(page).getByRole("tab", { name: "All" }).click();
    await town.click();
    await expect(page).toHaveURL(/\/hometown\/Huntington%20Beach%2C%20CA$/);
  });
});
