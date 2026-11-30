/**
 * Back's label and when it shows (app/backTitles.ts, RootView.swift
 * `Page.backTitle`): every page names itself the same way, whoever built it.
 */
import { describe, expect, it } from "vitest";
import { backButton, backTitleFor, crumbsFor, type TrailEntry } from "../../src/app/backTitles";

describe("backTitleFor", () => {
  it("names each page as the Mac's Back does", () => {
    expect(backTitleFor("/")).toBe("Scores");
    expect(backTitleFor("/settings")).toBe("Settings");
    expect(backTitleFor("/settings/league/eng.1")).toBe("EPL");
    expect(backTitleFor("/settings/league/nope")).toBe("Settings");
    expect(backTitleFor("/game/espn-401873016", "?league=nfl")).toBe("Match");
    expect(backTitleFor("/standings/nba")).toBe("Table");
    expect(backTitleFor("/rankings/college-football")).toBe("Top 25");
    expect(backTitleFor("/bracket/mlb/2026")).toBe("Bracket");
    expect(backTitleFor("/schedule")).toBe("Schedule");
    expect(backTitleFor("/schedule/nfl")).toBe("Schedule");
    expect(backTitleFor("/schedule/eng.1", "?mode=results")).toBe("Results");
    expect(backTitleFor("/schedule/climbing")).toBe("Season");
    expect(backTitleFor("/schedule/tournaments")).toBe("Tournaments");
    expect(backTitleFor("/results/climbing/1489/5", "?category=Lead%20Women&event=Santiago")).toBe("Santiago");
    expect(backTitleFor("/results/tournament/esl", "?name=ESL%20Pro%20League")).toBe("ESL Pro League");
  });

  it("leaves teams and players to name themselves", () => {
    expect(backTitleFor("/team/espn-football-12")).toBeNull();
    expect(backTitleFor("/player/nba-1966")).toBeNull();
  });

  it("survives a malformed escape in a league path", () => {
    expect(backTitleFor("/settings/league/%E0%A4%A")).toBe("Settings");
  });
});

describe("backButton", () => {
  const trail: Record<number, TrailEntry> = {
    0: { path: "/", title: "Scores" },
    1: { path: "/schedule", title: "Schedule" },
    2: { path: "/game/espn-1", title: "Match" },
    3: { path: "/team/espn-football-12", title: "Chiefs" },
    4: { path: "/player/nfl-3139477", title: "Patrick Mahomes" },
    5: { path: "/game/espn-2", title: "Match", viaSidebar: true },
  };

  it("says the page it returns to", () => {
    expect(backButton(2, trail, null, false)).toEqual({ title: "Schedule", visible: true });
    expect(backButton(4, trail, null, false)).toEqual({ title: "Chiefs", visible: true });
  });

  it("goes to the scores from a page opened directly", () => {
    expect(backButton(0, {}, null, false)).toEqual({ title: "Scores", visible: true });
  });

  it("lets the opener's own word win", () => {
    expect(backButton(4, trail, "Kansas City", false).title).toBe("Kansas City");
  });

  it("says Back when it can't know", () => {
    expect(backButton(7, trail, null, false)).toEqual({ title: "Back", visible: true });
  });

  it("hides beside the sidebar only when the sidebar is where it leads", () => {
    // Opened directly, or from the scores: the sidebar is the way back.
    expect(backButton(0, {}, null, true).visible).toBe(false);
    expect(backButton(1, trail, null, true).visible).toBe(false);
    // A game picked in the sidebar while a team's page was open.
    expect(backButton(5, trail, null, true).visible).toBe(false);
    // A schedule's game, a roster's player: Back leads somewhere the sidebar isn't.
    expect(backButton(2, trail, null, true)).toEqual({ title: "Schedule", visible: true });
    expect(backButton(4, trail, null, true)).toEqual({ title: "Chiefs", visible: true });
  });
});

describe("crumbsFor", () => {
  const e = (path: string, title: string | null, viaSidebar?: boolean): TrailEntry => ({ path, title, viaSidebar });

  it("names a town and a soccer competition", () => {
    expect(backTitleFor("/hometown/nba/Akron%2C%20OH")).toBe("Akron, OH");
    expect(backTitleFor("/competition/eng.1/2026")).toBe("EPL");
  });

  it("is the path of pages that led here, oldest first, back to the scores", () => {
    const trail = { 0: e("/", "Scores"), 1: e("/game/1", "KC – BUF"), 2: e("/player/nfl-3139477", "Patrick Mahomes"), 3: e("/hometown/nfl/Tyler%2C%20TX", "Tyler, TX") };
    expect(crumbsFor(3, trail, null, false)).toEqual([
      { idx: 0, title: "Scores", path: "/" },
      { idx: 1, title: "KC – BUF", path: "/game/1" },
      { idx: 2, title: "Patrick Mahomes", path: "/player/nfl-3139477" },
    ]);
    // The opener's own word names the last step.
    expect(crumbsFor(3, trail, "Mahomes", false).at(-1)).toEqual({ idx: 2, title: "Mahomes", path: "/player/nfl-3139477" });
  });

  it("begins at a page the sidebar opened, and never at the empty pane beside it", () => {
    const trail = { 0: e("/", "Scores"), 1: e("/game/1", "KC – BUF", true), 2: e("/player/nfl-1", "A"), 3: e("/team/x", "Chiefs") };
    expect(crumbsFor(3, trail, null, true).map((c) => c.title)).toEqual(["KC – BUF", "A"]);
    expect(crumbsFor(1, trail, null, true)).toEqual([]);
    expect(crumbsFor(1, { 0: e("/", "Scores"), 1: e("/team/x", "Chiefs") }, null, true)).toEqual([]);
  });

  it("stops where the trail has no record, and has no path for a page opened directly", () => {
    expect(crumbsFor(0, { 0: e("/team/x", "Chiefs") }, null, false)).toEqual([]);
    expect(crumbsFor(3, { 2: e("/team/x", "Chiefs"), 3: e("/player/y", "Y") }, null, false)).toEqual([{ idx: 2, title: "Chiefs", path: "/team/x" }]);
  });

  it("never goes round in a circle, and always ends where Back goes", () => {
    const t = (...paths: string[]) => Object.fromEntries(paths.map((p, i) => [i, e(p, p.slice(1) || "Scores")]));
    const titles = (paths: string[]) => crumbsFor(paths.length - 1, t(...paths), null, false).map((c) => c.title);
    // Chiefs › Mahomes › Chiefs: Mahomes, where Back goes, after the game.
    expect(titles(["/", "/game", "/chiefs", "/mahomes", "/chiefs"])).toEqual(["Scores", "game", "mahomes"]);
    // Back to a page passed earlier: one step to it.
    expect(titles(["/", "/a", "/b", "/a", "/c"])).toEqual(["Scores", "a"]);
    // A circle inside the path folds too.
    expect(titles(["/", "/a", "/b", "/a", "/c", "/d"])).toEqual(["Scores", "a", "c"]);
    // No circle: every step.
    expect(titles(["/", "/a", "/b", "/c"])).toEqual(["Scores", "a", "b"]);
  });
});
