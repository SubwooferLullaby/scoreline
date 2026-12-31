/** A shared game's card (worker/gameCard.ts): only real games are asked for, the words, and nothing from upstream reaching the page as HTML. */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { cardFor, gameCard, sharedGame, withGame } from "../../worker/gameCard";

const next = (path: string) => `?next=${encodeURIComponent(path)}`;
const NBA = sharedGame(next("/game/espn-401910225?league=nba"))!;
const event = (over: object = {}, type: object = {}) => ({
  date: "2027-01-01T01:15Z",
  competitions: [{ competitors: [{ homeAway: "home", score: "106", team: { shortDisplayName: "Warriors" } }, { homeAway: "away", score: "105", team: { shortDisplayName: "Rockets" } }], ...over }],
  status: { type: { state: "post", completed: true, shortDetail: "Final/OT", ...type } },
});

describe("a shared game's card", () => {
  it("asks only for an ESPN game in a competition the app knows", () => {
    expect(NBA.upstream).toBe("/api/site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard/401910225");
    expect(sharedGame(next("/game/espn-401879182?league=eng.1"))?.upstream).toContain("/soccer/eng.1/scoreboard/401879182");
    for (const path of ["/game/espn-401910225", "/game/espn-401910225?league=nope", "/game/espn-1/../../x?league=nba", "/game/cs2-12?league=cs2", "/schedule/nba", "//evil.example/game/espn-401910225?league=nba", "/game/espn-401910225?league=../../x"]) {
      expect(sharedGame(next(path)), path).toBeNull();
    }
    expect(sharedGame("")).toBeNull();
  });

  it("says who's playing and how it stands", () => {
    expect(gameCard(event(), NBA)).toMatchObject({ title: "Rockets at Warriors", description: "Final/OT, 105–106. NBA on Scoreline, told play by play." });
    expect(gameCard(event({}, { state: "in", completed: false }), NBA)?.description).toMatch(/^Live now\. /);
    expect(gameCard(event({}, { state: "pre", completed: false }), NBA)?.description).toMatch(/^Thursday, December 31, 8:15 PM ET\. /);
    expect(gameCard(event({}, { state: "pre", completed: false, shortDetail: "TBD" }), NBA)?.description).toMatch(/^Thursday, December 31\. /);
    expect(gameCard(event({}, { completed: false, description: "Postponed" }), NBA)?.description).toMatch(/^Postponed\. /);
    expect(gameCard(event({ neutralSite: true }), NBA)?.title).toBe("Rockets vs. Warriors");
    // Soccer puts the home side first, name and score.
    expect(gameCard(event(), { ...NBA, soccer: true })).toMatchObject({ title: "Warriors v Rockets", description: expect.stringContaining("106–105") });
    for (const junk of [null, [], {}, { competitions: [{}] }]) expect(gameCard(junk, NBA)).toBeNull();
  });

  it("fills the landing's title, card and line, escaped", () => {
    const html = withGame(readFileSync("pages/landing.html", "utf8"), { title: '<b>"A" & $1</b>', description: "x", path: "/game/espn-401910225?league=nba" }, "https://scoreline.fyi");
    const safe = "&lt;b&gt;&quot;A&quot; &amp; $1&lt;/b&gt;";
    expect(html).toContain(`<title>${safe} · Scoreline</title>`);
    expect(html).toContain(`<meta property="og:title" content="${safe}" />`);
    expect(html).toContain(`<meta name="twitter:title" content="${safe}" />`);
    expect(html).toContain('<meta property="og:url" content="https://scoreline.fyi/game/espn-401910225?league=nba" />');
    expect(html).toContain(`Sign in to open <strong>${safe}</strong>.`);
    expect(html).not.toContain("<b>");
  });

  it("is the plain landing when the feed fails, or takes too long", async () => {
    const ask = (f: () => Promise<Response>) => cardFor(next("/game/espn-401910225?league=nba"), "https://scoreline.fyi", f);
    expect((await ask(async () => Response.json(event())))?.title).toBe("Rockets at Warriors");
    expect(await ask(async () => new Response("no", { status: 502 }))).toBeNull();
    expect(await ask(async () => new Response("<html>"))).toBeNull();
    expect(await ask(() => Promise.reject(new Error("down")))).toBeNull();
    vi.useFakeTimers();
    const slow = ask(() => new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(1300);
    expect(await slow).toBeNull();
    vi.useRealTimers();
  });
});
