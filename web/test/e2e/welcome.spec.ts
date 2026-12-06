/**
 * The welcome (features/welcome): a new account's setup, from the first
 * screen to the page it was going to. Each step's choices land in the
 * settings at once (the store's own key), the stage keeps drawing, the
 * keyboard moves on, the stage answers the pointer, Settings' Set Up Again
 * opens it, and every step passes
 * axe in light and dark. Screenshots of each step at 390 and 1440 go to
 * SCORELINE_SCREENSHOTS for review.
 *
 * Team lists come live through the local Worker, so the team step checks
 * structure (a list, a follow), not who's in it.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const OUT = process.env.SCORELINE_SCREENSHOTS ?? join("test-results", "screenshots");
mkdirSync(OUT, { recursive: true });

interface Stored {
  enabledLeagues?: string[];
  followed?: { id: string; name: string }[];
  scoringSlides?: boolean;
  theme?: string;
}
const stored = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem("scoreline.settings.v1") ?? "{}") as Stored);

async function axe(page: Page): Promise<string[]> {
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"]).analyze();
  return result.violations.map((v) => `${v.id} (${v.nodes.length}) ${v.nodes[0]?.target.join(" ")}: ${v.nodes[0]?.any[0]?.message ?? ""}`);
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // The harness's stand-in session has no account to sync: /api/me/settings answers 401.
  page.on("console", (m) => m.type() === "error" && !m.text().includes("Failed to load resource") && errors.push(m.text()));
  return errors;
}

/** The stage is drawing: its canvas has pixels that aren't blank. */
const stageDrawn = (page: Page) =>
  page.locator("canvas").evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d")!;
    const { data } = ctx.getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 40, 40);
    return data.some((v, i) => i % 4 === 3 && v > 0);
  });

test.describe("the welcome, step by step", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("sports, teams, alerts and the look, then the page it was going to", async ({ page }) => {
    test.setTimeout(90_000);
    const errors = collectErrors(page);
    await page.goto("/welcome?next=%2Fschedule");
    await expect(page.getByRole("heading", { name: "Welcome to Scoreline" })).toBeVisible();
    await expect.poll(() => stageDrawn(page)).toBe(true);

    // ⏎ moves on (keyboard actions don't animate: the page swaps at once).
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "What do you watch?" })).toBeVisible();
    await expect(page.locator("[data-instant]")).toHaveCount(1);

    // A sport on brings its main competition; its competitions come and go; a sport off takes all of them.
    await page.getByRole("button", { name: "Basketball" }).click();
    await expect.poll(async () => (await stored(page)).enabledLeagues).toContain("nba");
    await page.getByRole("group", { name: "Basketball competitions" }).getByRole("button", { name: "WNBA" }).click();
    await expect.poll(async () => (await stored(page)).enabledLeagues).toContain("wnba");
    await page.getByRole("button", { name: "Climbing" }).click();
    await expect.poll(async () => (await stored(page)).enabledLeagues).not.toContain("ifsc");
    await expect(page.getByRole("button", { name: "Climbing" })).toHaveAttribute("aria-pressed", "false");

    // Teams: the enabled leagues' lists; a follow stars it and stores it; a search finds one folded away.
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("heading", { name: "Who do you support?" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Not Now" })).toBeVisible();
    const first = page.getByRole("region", { name: "Premier League" }).getByRole("button").first();
    await expect(first).toBeVisible({ timeout: 30_000 });
    const name = (await first.textContent())!.trim();
    await first.click();
    await expect(first).toHaveAttribute("aria-pressed", "true");
    await expect.poll(async () => (await stored(page)).followed?.map((t) => t.name)).toEqual([name]);
    await page.getByRole("searchbox", { name: "Search teams" }).fill("Lakers");
    await expect(page.getByRole("button", { name: /Los Angeles Lakers/ })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: "Continue" })).toBeVisible();

    // Back keeps what's picked.
    await page.getByRole("button", { name: "Back" }).click();
    await expect(page.getByRole("button", { name: "Basketball" })).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Continue" }).click();

    // Alerts and the look: the banner's preview goes with its switch; the look applies at once.
    await expect(page.getByRole("heading", { name: "How should it tell you?" })).toBeVisible();
    await expect(page.getByText("GOAL")).toBeVisible();
    await page.getByRole("switch", { name: "Scoring banners" }).click();
    await expect.poll(async () => (await stored(page)).scoringSlides).toBe(false);
    await expect(page.getByText("GOAL")).toHaveCount(0);
    await page.getByRole("radio", { name: "Dark" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    // Done: what it set up, then the page it was going to.
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("heading", { name: "You're all set" })).toBeVisible();
    await expect(page.getByText(`Following ${name}.`)).toBeVisible();
    await page.getByRole("button", { name: "Open Scoreline" }).click();
    await expect(page).toHaveURL(/\/schedule$/);
    expect(errors).toEqual([]);
  });

  test("Skip leaves at once, keeping what's picked; Settings' Set Up Again comes back", async ({ page }) => {
    await page.goto("/welcome");
    await page.getByRole("button", { name: "Get Started" }).click();
    await page.getByRole("button", { name: "Basketball" }).click();
    await page.getByRole("button", { name: "Skip" }).click();
    await expect(page).toHaveURL(/\/$/);
    expect((await stored(page)).enabledLeagues).toContain("nba");
    await page.goto("/settings");
    await page.getByRole("link", { name: "Set Up Again" }).click();
    await expect(page).toHaveURL(/\/welcome\?next=%2Fsettings$/);
    await expect(page.getByRole("heading", { name: "Welcome to Scoreline" })).toBeVisible();
  });

  test("the stage answers the pointer: a player under it is a button's cursor, and a click is taken", async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto("/welcome");
    await expect(page.getByText("The pitch is live")).toBeVisible({ timeout: 10_000 });
    // The camera's down and the player's in the centre circle: somewhere round the stage's middle is him.
    const cursorAt = async (x: number, y: number) => {
      await page.mouse.move(x, y);
      return page.locator("canvas").evaluate((c) => (c as HTMLCanvasElement).style.cursor);
    };
    let found: { x: number; y: number } | null = null;
    for (let y = 300; y <= 620 && !found; y += 40) for (let x = 700; x <= 1100 && !found; x += 30) if ((await cursorAt(x, y)) === "pointer") found = { x, y };
    expect(found, "a player under the pointer").not.toBeNull();
    await page.mouse.click(found!.x, found!.y);
    await page.mouse.click(1150, 640);
    await page.waitForTimeout(600);
    expect(await cursorAt(1380, 860)).toBe("");
    expect(await stageDrawn(page)).toBe(true);
    expect(errors).toEqual([]);
  });

  test("with Reduce Motion, the same steps, the stage still drawn", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const errors = collectErrors(page);
    await page.goto("/welcome");
    await expect.poll(() => stageDrawn(page)).toBe(true);
    await page.getByRole("button", { name: "Get Started" }).click();
    await expect(page.getByRole("heading", { name: "What do you watch?" })).toBeVisible();
    await expect.poll(() => stageDrawn(page)).toBe(true);
    expect(errors).toEqual([]);
  });
});

for (const size of [
  { name: "390", width: 390, height: 844, mobile: true },
  { name: "1440", width: 1440, height: 900, mobile: false },
] as const) {
  for (const scheme of ["light", "dark"] as const) {
    test.describe(`${size.name} ${scheme}`, () => {
      test.use({ viewport: { width: size.width, height: size.height }, colorScheme: scheme, hasTouch: size.mobile, isMobile: size.mobile });

      test("every step, accessible", async ({ page }) => {
        test.setTimeout(90_000);
        await page.goto("/welcome");
        const steps = ["hello", "sports", "teams", "alerts", "done"];
        for (const [i, step] of steps.entries()) {
          await expect(page.locator(`[data-step="${step}"]`)).toBeVisible();
          if (step === "teams") await expect(page.getByRole("region", { name: "Premier League" }).getByRole("button").first()).toBeVisible({ timeout: 30_000 });
          // The players run to their spots and the panel settles.
          await page.waitForTimeout(1_800);
          expect(await axe(page), `${step}`).toEqual([]);
          await page.screenshot({ path: join(OUT, `welcome-${i}-${step}-${size.name}-${scheme}.png`) });
          if (step !== "done") await page.locator("footer").getByRole("button").last().click();
        }
      });
    });
  }
}
