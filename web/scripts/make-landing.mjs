#!/usr/bin/env node
/**
 * The landing's screenshots (public/landing): a live NFL game page from the
 * dev server's `?demo` harness, on a desktop and on a phone, light and dark.
 * Text draws in Inter (from Google Fonts, standing in for the system font),
 * so the pictures look the same from any machine.
 *
 *     pnpm dev                                      # one server, in another shell
 *     node scripts/make-landing.mjs                 # writes the four .webp files
 *     node scripts/make-landing.mjs --frames <dir>  # a frame a second as PNGs, to pick a moment from
 *     node scripts/make-og.mjs                      # then the link card, drawn from the desktop one
 *
 * SCORELINE_URL names another server. The sizes here are the ones
 * pages/landing.html gives its images, and its alt text says what they show.
 */
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "landing");
const BASE = process.env.SCORELINE_URL ?? "http://localhost:5173";
const frames = process.argv[2] === "--frames" ? process.argv[3] : null;
/** How far into the recording the replay starts: the Texans' tying touchdown. */
const PLAY = 10;

/** Each picture: its window, its scale, and the moment it's taken (ms after the touchdown's slide has left the score). */
const SHOTS = {
  game: { viewport: { width: 1180, height: 720 }, deviceScaleFactor: 2, after: 500 },
  phone: { viewport: { width: 390, height: 536 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, after: 2700 },
};

/** The families the app asks for by name, each drawn as Inter. Its emoji (flags) still come from the machine. */
const FAMILIES = ["SF Pro Text", "SF Pro Rounded", "Helvetica Neue"];
const browser = await chromium.launch({ args: ["--force-color-profile=srgb"] });
// Asked by the browser itself, so Google answers with the fonts it can use.
const asking = await browser.newPage();
const face = await (await asking.goto("https://fonts.googleapis.com/css2?family=Inter:ital,opsz,wght@0,14..32,100..900;1,14..32,100..900&display=block")).text();
await asking.close();
const fonts = FAMILIES.map((name) => face.replaceAll("'Inter'", `"${name}"`)).join("\n");

/** In the page: `after` ms from the slide's leaving, every timer and frame stops, so the replay holds still for the camera. */
function holdAfterSlide(after) {
  const { requestAnimationFrame, setTimeout, setInterval } = window;
  const unlessHeld = (f) => (...args) => window.held || f(...args);
  window.requestAnimationFrame = (f) => requestAnimationFrame(unlessHeld(f));
  window.setTimeout = (f, ...rest) => setTimeout(unlessHeld(f), ...rest);
  window.setInterval = (f, ...rest) => setInterval(unlessHeld(f), ...rest);
  window.holding = new Promise((resolve, reject) => {
    setTimeout(() => reject(new Error("The touchdown never came.")), 60_000);
    let shown = false;
    const watch = setInterval(() => {
      const up = [...document.querySelectorAll("span")].some((e) => e.textContent === "TOUCHDOWN");
      if (shown && !up) {
        clearInterval(watch);
        setTimeout(() => {
          window.held = true;
          resolve();
        }, after);
      }
      shown = up;
    }, 20);
  });
}

async function take(name, theme) {
  const { after, ...device } = SHOTS[name];
  const context = await browser.newContext({ ...device, colorScheme: theme, locale: "en-US", timezoneId: "America/New_York", bypassCSP: true });
  await context.addCookies([{ name: "scoreline_dev_session", value: "1", url: BASE }]);
  const page = await context.newPage();
  if (!frames) await page.addInitScript(holdAfterSlide, after);
  // The recording's plays are too old for the demo's clock, so its timeline would stand empty: hidden, as Customize hides it.
  await page.addInitScript(() => localStorage.setItem("scoreline.settings.v1", JSON.stringify({ hiddenModules: ["football.timeline"] })));
  await page.goto(`${BASE}/game/espn-401873016?demo&nfl=${PLAY}`, { waitUntil: "domcontentloaded" });
  await page.addStyleTag({ content: fonts });
  await page.evaluate((names) => Promise.all(names.flatMap((n) => ["400", "600", "700", "italic 800"].map((w) => document.fonts.load(`${w} 16px "${n}"`)))), FAMILIES);
  await page.locator("canvas").first().waitFor();
  const start = Date.now();
  if (frames) {
    for (let s = 1; s <= 30; s++) {
      await page.waitForTimeout(Math.max(start + s * 1000 - Date.now(), 0));
      await page.screenshot({ path: join(frames, `${name}-${theme}-${String(s).padStart(2, "0")}.png`), scale: "css" });
    }
  } else {
    await page.evaluate(() => window.holding);
    // The score's fade back is CSS, which goes on.
    await page.waitForTimeout(600);
    const png = (await page.screenshot()).toString("base64");
    // Chromium's own encoder: no image library to install.
    const webp = await page.evaluate(async (data) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height });
      canvas.getContext("2d").drawImage(image, 0, 0);
      return canvas.toDataURL("image/webp", 0.82).split(",")[1];
    }, png);
    const file = join(OUT, `${name}-${theme}.webp`);
    writeFileSync(file, Buffer.from(webp, "base64"));
    console.log(`${name}-${theme}.webp: ${(statSync(file).size / 1024).toFixed(0)} KB`);
  }
  await context.close();
}

if (frames) mkdirSync(frames, { recursive: true });
try {
  for (const name of Object.keys(SHOTS)) for (const theme of frames ? ["light"] : ["light", "dark"]) await take(name, theme);
} finally {
  await browser.close();
}
