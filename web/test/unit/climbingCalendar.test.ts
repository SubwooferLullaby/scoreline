/**
 * Climbing while the results service won't answer (data/climbingCalendar.ts):
 * the calendar kept by hand stands in on any failure and on nothing else, says
 * only what it knows, keeps the venue's days, and is empty once it's over.
 */
import { environmentManager, QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CALENDAR_SEASON, calendarID, climbingCalendar, isCalendarID } from "../../src/data/climbingCalendar";
import type { ClimbingBroadcast } from "../../src/data/climbingBroadcast";
import { dayKeyOf } from "../../src/data/days";
import { dayOnlyStatus, spokenEventStatus, statusLine } from "../../src/data/format";
import { eventHref, gameHref } from "../../src/data/gameHref";
import { getJSON } from "../../src/data/http";
import { leagueResolving } from "../../src/data/leagues";
import { matchesEdition } from "../../src/data/following";
import type { ScoreEvent } from "../../src/data/models";
import { calendarEvents, fetchClimbing } from "../../src/data/providers/ifsc";
import { calendarSeason, climbingSummary, clocked, nextEvent, parseSeasonEvents } from "../../src/data/seasons";
import { retrying } from "../../src/state/retry";
import { calendarAside, leagueResult } from "../../src/state/scores";
import { fixture, replay } from "./fixtures";

const ALL = ["boulder", "lead", "speed"];
const ifsc = leagueResolving("ifsc")!;
const at = (iso: string) => Date.parse(iso);
const DECEMBER = at("2026-12-30T12:00:00Z");
const AFTER = at("2027-09-26T22:00:00Z");
const titles = (events: readonly ScoreEvent[]) => events.map((e) => (e.content.kind === "field" ? e.content.title : ""));

describe("the calendar", () => {
  it("agrees with the service's own answer from October, but for how it writes Madrid", () => {
    const recorded = parseSeasonEvents(fixture("season-ifsc-2027.json"), DECEMBER);
    const pick = (e: (typeof recorded)[number]) => ({ kind: e.kind, start: e.startDay, end: e.endDay, startsAt: e.startsAt, endsAt: e.endsAt, place: e.place, country: e.countryCode, badge: e.badge, lanes: [...e.lanes].sort() });
    expect(calendarSeason(CALENDAR_SEASON, DECEMBER).map(pick)).toEqual(recorded.map(pick));
  });

  it("has IDs of its own, which lead to the season and never to a game page", () => {
    const ids = climbingCalendar(DECEMBER).map(calendarID);
    expect(new Set(ids).size).toBe(14);
    expect(ids).toContain("climbing-2027-los-angeles");
    for (const id of ids) expect(gameHref(id, "ifsc")).toBe("/schedule/climbing");
    expect(isCalendarID("ifsc-1544")).toBe(false);
    expect(gameHref("ifsc-1544")).toBe("/game/ifsc-1544");
    expect(eventHref(calendarEvents(DECEMBER, ALL)[0]!)).toBe("/schedule/climbing");
  });

  it("follows as the service's event does, so a follow outlives the outage", () => {
    expect(matchesEdition(calendarEvents(DECEMBER, ALL)[0]!, { source: "ifsc", key: "1544", name: "World Climbing Series Tokyo 2027" })).toBe(true);
  });

  it("is only for its own year", () => {
    expect(calendarSeason("2026", DECEMBER)).toEqual([]);
  });
});

describe("the scores list's row", () => {
  it("between competitions: the next one, its dates and place, no time", () => {
    const [e] = calendarEvents(DECEMBER, ALL);
    expect(e).toMatchObject({ state: "scheduled", content: { title: "Tokyo 2027", summary: "Tokyo, Japan" }, caption: "Season opener · Apr 9–11 · Boulder", detail: null });
    expect(spokenEventStatus(e!, DECEMBER)).toBe("Starts Apr 9");
    expect(statusLine(e!, DECEMBER)).toBe("Tokyo 2027, Starts Apr 9");
    expect(titles(calendarEvents(at("2027-04-12T12:00:00Z"), ALL))).toEqual(["Keqiao 2027"]);
    expect(calendarEvents(at("2027-08-01T12:00:00Z"), ALL)[0]!.caption).toBe("World Championships · Aug 13–21 · Boulder · Lead · Speed");
  });

  it("only in a discipline you follow", () => {
    expect(titles(calendarEvents(DECEMBER, ["lead"]))).toEqual(["Shanghai 2027"]);
    expect(calendarEvents(DECEMBER, [])).toEqual([]);
  });

  it("during one: underway, never live by itself, until its last venue day is over", () => {
    const now = at("2027-06-11T12:00:00Z");
    const [e] = calendarEvents(now, ALL);
    expect(titles([e!])).toEqual(["Innsbruck 2027"]);
    expect(e!.state).toBe("scheduled");
    expect(dayOnlyStatus(e!, now)).toBe("Underway");
    expect(spokenEventStatus(e!, now)).toBe("Underway");
    expect(titles(calendarEvents(at("2027-06-13T21:58:00Z"), ALL))).toEqual(["Innsbruck 2027"]);
    expect(titles(calendarEvents(at("2027-06-13T22:01:00Z"), ALL))).toEqual(["Chamonix 2027"]);
  });

  it("across the date line: the venue's days, on the venue's clock (the viewer is in New York)", () => {
    // 11 AM on the 8th in New York is midnight on the 9th in Tokyo.
    const before = at("2027-04-08T14:59:00Z");
    const [waiting] = calendarEvents(before, ALL);
    expect(dayKeyOf(waiting!.start)).toEqual({ year: 2027, month: 4, day: 9 });
    expect(dayOnlyStatus(waiting!, before)).toBe("Tomorrow");
    expect(dayOnlyStatus(calendarEvents(before + 60_000, ALL)[0]!, before + 60_000)).toBe("Underway");
    // Los Angeles' 7th hasn't begun at 1 AM in New York: today, not underway.
    const early = at("2027-09-07T05:00:00Z");
    expect(dayOnlyStatus(calendarEvents(early, ALL)[0]!, early)).toBe("Today");
  });

  it("after the last one: nothing", () => {
    expect(titles(calendarEvents(AFTER - 2 * 60_000, ALL))).toEqual(["Paris 2027"]);
    expect(calendarEvents(AFTER, ALL)).toEqual([]);
    expect(calendarSeason(CALENDAR_SEASON, AFTER)).toEqual([]);
  });
});

describe("the season's calendar", () => {
  it("moves with the clock: finished, underway, next", () => {
    const now = at("2027-06-11T12:00:00Z");
    const events = clocked(calendarSeason(CALENDAR_SEASON, now), now);
    expect(events.filter((e) => e.status === "live").map((e) => e.shortName)).toEqual(["Innsbruck"]);
    expect(nextEvent(events.filter((e) => e.status === "upcoming"), now)?.shortName).toBe("Chamonix");
    const on = events.find((e) => e.status === "live")!;
    expect(climbingSummary(on, null, null, on.startDay)).toMatchObject({ headline: "Underway · 🇦🇹 Innsbruck", subline: "Jun 9–13 · Boulder · Lead", live: false });
    // It never claims a round or a podium.
    expect(events.every((e) => e.rounds.length === 0 && e.categories.length === 0)).toBe(true);
  });
});

describe("when it's used", () => {
  let client: QueryClient;
  beforeAll(() => environmentManager.setIsServer(() => false));
  afterAll(() => environmentManager.setIsServer(() => typeof window === "undefined"));
  beforeEach(() => {
    vi.useFakeTimers({ now: DECEMBER });
    client = new QueryClient();
  });
  afterEach(() => {
    client.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function league(fetcher: typeof getJSON, now = DECEMBER, stream: ClimbingBroadcast | null = null) {
    const observer = new QueryObserver(client, { queryKey: ["ifsc"], queryFn: () => fetchClimbing([], fetcher, undefined, now), ...retrying() });
    const stop = observer.subscribe(() => {});
    expect(leagueResult(ifsc, observer.getCurrentResult(), stream, ALL, now)).toBeNull();
    await vi.advanceTimersByTimeAsync(0);
    return { read: () => leagueResult(ifsc, observer.getCurrentResult(), stream, ALL, now)!, refetch: () => observer.refetch(), stop };
  }
  const up = () => replay([[/\/api\/v1\/$/, fixture("ifsc-root.json")], [/\/seasons\/38$/, fixture("ifsc-season.json")], [/\/seasons\/40$/, fixture("ifsc-season-next.json")]]);

  it("not while the service answers", async () => {
    const { read, stop } = await league(up());
    expect(read().events.map((e) => e.id)).toEqual(["ifsc-1544"]);
    stop();
  });

  it.each([
    ["a 401", () => Promise.resolve(new Response('{"error":"Not Authorized!"}', { status: 401 }))],
    ["a timeout", () => Promise.reject(new DOMException("The operation timed out.", "TimeoutError"))],
    ["a page in place of JSON", () => Promise.resolve(new Response("<!doctype html>", { status: 200 }))],
    ["JSON that isn't a season", () => Promise.resolve(new Response("{}", { status: 200 }))],
  ])("on %s, with no failure left to report", async (_, answer) => {
    vi.stubGlobal("fetch", vi.fn(answer));
    const { read, stop } = await league(getJSON);
    expect(read()).toMatchObject({ failed: false, events: [{ id: "climbing-2027-tokyo" }] });
    stop();
  });

  it("when only the season ahead won't load", async () => {
    const some = replay([[/\/api\/v1\/$/, fixture("ifsc-root.json")], [/\/seasons\/38$/, fixture("ifsc-season.json")]]);
    const { read, stop } = await league(some);
    expect(read().events.map((e) => e.id)).toEqual(["climbing-2027-tokyo"]);
    stop();
  });

  it("gives way by itself once the service is back, without a blink between", async () => {
    let fetcher: typeof getJSON = () => Promise.reject(new Error("502"));
    const { read, stop } = await league((url, init) => fetcher(url, init));
    fetcher = up();
    const again = vi.advanceTimersByTimeAsync(5000);
    expect(read().events).toHaveLength(1);
    await again;
    expect(read().events.map((e) => e.id)).toEqual(["ifsc-1544"]);
    stop();
  });

  it("stands aside when every other league fails too: that's the connection", async () => {
    const { read, stop } = await league(() => Promise.reject(new Error("offline")));
    const [mlb, nfl] = [{ ...ifsc, id: "mlb" }, { ...ifsc, id: "nfl" }];
    const down = { events: [], failed: true };
    expect(calendarAside({ ifsc: read(), mlb: down, nfl: down }, [ifsc, mlb, nfl])).toBe(true);
    expect(calendarAside({ ifsc: read(), mlb: down, nfl: { events: [], failed: false } }, [ifsc, mlb, nfl])).toBe(false);
    expect(calendarAside({ ifsc: read(), mlb: down }, [ifsc, mlb, nfl])).toBe(false);
    expect(calendarAside({ ifsc: read() }, [ifsc])).toBe(false);
    stop();
  });

  it("past its last day, the failure says so again", async () => {
    vi.setSystemTime(AFTER);
    const { read, stop } = await league(() => Promise.reject(new Error("502")), AFTER);
    expect(read()).toEqual({ events: [], failed: true });
    stop();
  });

  it("goes live only on World Climbing's stream, keeping its place", async () => {
    const now = at("2027-04-10T06:00:00Z");
    vi.setSystemTime(now);
    const stream = { url: "https://www.youtube.com/watch?v=x", videoID: "x", title: "Boulder semi-finals | Tokyo 2027", isLive: true, start: now - 60_000 };
    const { read, stop } = await league(() => Promise.reject(new Error("502")), now, stream);
    expect(read().events[0]).toMatchObject({ state: "live", detail: "Live", content: { title: "Tokyo 2027", summary: "Tokyo, Japan" } });
    stop();
  });
});
