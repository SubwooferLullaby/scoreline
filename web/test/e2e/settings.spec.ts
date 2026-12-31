/**
 * Settings' forms: what can't be undone asks first and can't be hit twice by
 * accident (the account stood in, nothing is deleted); competitions reorder
 * by handle, by touch and by keys; switches and stars fit a finger; the
 * browser's bars follow the theme.
 */
import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const passkey = (id: string, name: string) => ({ id, name, createdAt: Date.UTC(2026, 9, 3), credentialID: id, backedUp: true });
const ACCOUNT = { user: { name: "Scoreline user", email: null, image: null }, passkeys: [passkey("a", "Phone"), passkey("b", "Laptop")], providers: [], methods: { passkey: true, google: false } };

async function withAccount(page: Page): Promise<string[]> {
  const writes: string[] = [];
  await page.route("**/api/me", (route) => route.fulfill({ json: ACCOUNT }));
  await page.route("**/api/me/delete", (route) => (writes.push("delete"), route.fulfill({ status: 500, json: {} })));
  await page.route("**/api/auth/**", (route) => (writes.push(new URL(route.request().url()).pathname), route.fulfill({ status: 500, json: {} })));
  return writes;
}

const withSettings = (page: Page, settings: object) => page.addInitScript((s) => localStorage.getItem("scoreline.settings.v1") ?? localStorage.setItem("scoreline.settings.v1", s), JSON.stringify(settings));
const order = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem("scoreline.settings.v1")!).enabledLeagues as string[]);

for (const width of [390, 1440]) {
  test(`deleting and removing ask first, at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const writes = await withAccount(page);
    await page.goto("/settings");

    // A double click on Delete Account… only asks.
    await page.getByRole("button", { name: "Delete Account…" }).dblclick();
    const ask = page.getByRole("alertdialog", { name: "Delete your account?" });
    await expect(ask).toBeVisible();
    expect(writes).toEqual([]);
    // Esc cancels (and isn't Back), and the keys return to the button that asked.
    await page.keyboard.press("Escape");
    await expect(ask).toBeHidden();
    await expect(page.getByRole("button", { name: "Delete Account…" })).toBeFocused();
    // Asked once, Cancel has the keys.
    await page.keyboard.press("Enter");
    await expect(ask.getByRole("button", { name: "Cancel" })).toBeFocused();
    const axe = await new AxeBuilder({ page }).include("main").withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
    expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(ask).toBeHidden();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.getByRole("button", { name: "Delete Account…" })).toBeFocused();

    await page.getByRole("button", { name: "Remove Laptop" }).dblclick();
    const remove = page.getByRole("alertdialog", { name: "Remove “Laptop”?" });
    await expect(remove).toBeVisible();
    expect(writes).toEqual([]);
    await remove.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(page.getByRole("alert")).toBeVisible();
    expect(writes).toHaveLength(1);

    // A failed delete says so under its own group.
    await page.getByRole("button", { name: "Delete Account…" }).click();
    await ask.getByRole("button", { name: "Delete Account", exact: true }).click();
    await expect(page.locator("section").filter({ has: ask }).getByRole("alert")).toBeVisible();
    expect(writes).toContain("delete");
  });
}

test("competitions reorder by handle and by keys", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await withSettings(page, { enabledLeagues: ["eng.1", "nfl", "mlb"] });
  await page.goto("/following");
  const grip = page.getByRole("button", { name: "Reorder Premier League" });
  await grip.focus();
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => order(page)).toEqual(["nfl", "eng.1", "mlb"]);
  await expect(grip).toBeFocused();
  await expect(page.getByText("Premier League, position 2 of 3")).toBeAttached();
  await page.waitForTimeout(500);
  const from = (await grip.boundingBox())!;
  const to = (await page.getByRole("button", { name: "Reorder NFL" }).boundingBox())!;
  await page.mouse.move(from.x + 10, from.y + 10);
  await page.mouse.down();
  await page.mouse.move(to.x + 10, to.y + 2, { steps: 12 });
  await page.mouse.up();
  await expect.poll(() => order(page)).toEqual(["eng.1", "nfl", "mlb"]);
});

test.describe("touch", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("a handle drags; a row's name still scrolls", async ({ page }) => {
    await withSettings(page, { enabledLeagues: ["eng.1", "nfl", "mlb"] });
    await page.goto("/following");
    const grip = page.getByRole("button", { name: "Reorder Premier League" });
    await expect(grip).toHaveCSS("touch-action", "none");
    await expect(page.getByRole("link", { name: /^Premier League/ })).not.toHaveCSS("touch-action", "none");
    const from = (await grip.boundingBox())!;
    const to = (await page.getByRole("button", { name: "Reorder NFL" }).boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    const x = from.x + from.width / 2;
    const y = (box: { y: number; height: number }) => box.y + box.height / 2;
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: y(from) }] });
    for (let i = 1; i <= 12; i++) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y(from) + ((y(to) + 6 - y(from)) * i) / 12 }] });
      await page.waitForTimeout(16);
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect.poll(() => order(page)).toEqual(["nfl", "eng.1", "mlb"]);
  });

  test("switches and stars fit a finger", async ({ page }) => {
    /** How far around its center a tap still lands on the control. */
    const reach = (name: string, role: string) =>
      page.getByRole(role as "switch", { name, exact: true }).evaluate((el) => {
        el.scrollIntoView({ block: "center" });
        const r = el.getBoundingClientRect();
        const cx = r.x + r.width / 2;
        const cy = r.y + r.height / 2;
        const hits = (x: number, y: number) => el.contains(document.elementFromPoint(x, y));
        return [hits(cx, cy - 21), hits(cx, cy + 21), hits(cx - 21, cy), hits(cx + 21, cy)];
      });
    await page.goto("/settings");
    await page.getByRole("switch", { name: "Live score" }).waitFor();
    expect(await reach("Live score", "switch")).toEqual([true, true, true, true]);
    await page.goto("/sports/soccer");
    await page.getByRole("button", { name: "Follow LaLiga", exact: true }).waitFor();
    expect(await reach("Follow LaLiga", "button")).toEqual([true, true, true, true]);
  });
});

for (const [theme, color] of [["dark", "#121214"], ["light", "#f2f2f5"]] as const) {
  test(`the browser's bars are ${theme} when Settings says so, whatever the system's scheme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme === "dark" ? "light" : "dark" });
    await withSettings(page, { theme });
    await page.goto("/settings");
    await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
    await expect.poll(() => page.locator('meta[name="theme-color"]').evaluateAll((m) => m.map((x) => (x as HTMLMetaElement).content))).toEqual([color, color]);
  });
}
