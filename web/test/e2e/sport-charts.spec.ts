/**
 * The sports' own charts and tables on a page: the box score's columns keep
 * their room at every width, wells and legends share the section's edges, and
 * the shot chart's replay track scrubs sideways while a swipe up or down
 * across it still scrolls the page.
 */
import { expect, test, type Page } from "@playwright/test";

const NBA = "/game/espn-401909869?demo&league=nba";

/** Gaps between neighboring cells' text in the team's line, in CSS pixels. */
const totalsGaps = (page: Page) =>
  page.locator('[data-section="box"] [role="listitem"][aria-label^="Team:"]').evaluate((row) => {
    const cells = [...row.children].filter((c) => c.textContent).map((c) => {
      const range = document.createRange();
      range.selectNodeContents(c);
      return range.getBoundingClientRect();
    });
    return cells.slice(1).map((r, i) => r.left - cells[i]!.right);
  });

for (const width of [390, 820, 1100, 1440, 1900]) {
  test(`${width}: the box score's team line keeps its columns apart`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(NBA);
    await expect(page.locator('[data-section="box"] [aria-label^="Team:"]')).toBeAttached({ timeout: 20_000 });
    await expect.poll(async () => Math.min(...(await totalsGaps(page)))).toBeGreaterThan(5);
  });
}

for (const width of [375, 402, 430]) {
  test(`${width}: this at-bat's pitches are all named or all in code, and none is cut`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/game/espn-401908044?demo&mlb=8");
    const names = page.getByRole("group", { name: /this at-bat/ }).locator("[title]");
    await expect(names.first()).toBeAttached({ timeout: 20_000 });
    const read = await names.evaluateAll((els) => els.map((e) => ({ text: e.textContent!, cut: e.scrollWidth > e.clientWidth })));
    expect(new Set(read.map((n) => /^[A-Z]{2}$/.test(n.text))).size).toBe(1);
    expect(read.filter((n) => n.cut)).toEqual([]);
  });
}

test("balls in play: the well and its legend start on the section's edge", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/game/espn-401908044?demo&mlb=8");
  const chart = page.locator('[data-section="battedBalls"] [role="img"]');
  await expect(chart).toBeAttached({ timeout: 20_000 });
  const [well, section] = await chart.evaluate((el) => [el.firstElementChild!.getBoundingClientRect(), el.parentElement!.getBoundingClientRect()].map((r) => ({ left: r.left, width: r.width })));
  expect(well!.left).toBeCloseTo(section!.left, 0);
  expect(well!.width).toBeCloseTo(section!.width, 0);
});

test.describe("touch", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("the replay track: a swipe up scrolls the page, a swipe across scrubs, a tap seeks", async ({ page }) => {
    await page.goto(NBA);
    const slider = page.getByRole("slider", { name: "Replay" });
    await expect(slider).toHaveAttribute("aria-valuetext", /^Live, /, { timeout: 20_000 });
    await slider.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(400);
    const cdp = await page.context().newCDPSession(page);
    const swipe = async (dx: number, dy: number) => {
      const box = (await slider.boundingBox())!;
      const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] });
      for (let i = 1; i <= 8; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from.x + (dx * i) / 8, y: from.y + (dy * i) / 8 }] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };
    const top = (await slider.boundingBox())!.y;
    await swipe(0, -160);
    await expect.poll(async () => (await slider.boundingBox())!.y, "the page scrolled").toBeLessThan(top - 60);
    await expect(slider, "and the game stays live").toHaveAttribute("aria-valuetext", /^Live, /);

    await swipe(-60, 0);
    await expect(slider, "across, it scrubs").not.toHaveAttribute("aria-valuetext", /^Live, /);
    const held = await slider.getAttribute("aria-valuenow");
    await slider.tap();
    await expect(slider, "a tap seeks there").not.toHaveAttribute("aria-valuenow", held!);
  });
});
