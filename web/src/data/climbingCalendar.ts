/**
 * World Climbing's 2027 calendar, kept by hand: what climbing shows while the
 * results service (ifsc.results.info) isn't answering. The moment it does,
 * its own calendar takes over and nothing here is read.
 *
 * Facts only: where, when and which disciplines. Never a round, a start time
 * or a result; those come from the service or from World Climbing's streams.
 *
 * Sources: Lacrux's article on World Climbing's calendar announcement
 * (11 Oct 2026), read 2026-12-30 and checked against the service's own answer
 * from October 2026 (test/fixtures/season-ifsc-2027.json; the event IDs are
 * from there, so a competition followed here stays followed when the service
 * is back). They differ once: Lacrux and Wikipedia end Wujiang on 4 May; the
 * service, Gripped and allsportdb on 2 May, which is what's here.
 *
 * To update: correct a line below, or replace the list with the next season's
 * and change `CALENDAR_SEASON`. `utc` is the venue's offset on those days.
 * Once the last competition is over the calendar is empty: nothing beats stale.
 */
import { dayKeyFromISO } from "./days";
import type { ClimbingCompetition } from "./providers/ifsc";

export const CALENDAR_SEASON = "2027";

interface Entry {
  readonly id: number;
  readonly city: string;
  readonly place: string;
  /** ISO alpha-2, for the flag. */
  readonly country: string;
  readonly from: string;
  readonly to: string;
  readonly utc: string;
  readonly lanes: readonly string[];
  readonly worlds?: true;
}

const EVENTS: readonly Entry[] = [
  { id: 1544, city: "Tokyo", place: "Tokyo, Japan", country: "JP", from: "04-09", to: "04-11", utc: "+09:00", lanes: ["boulder"] },
  { id: 1545, city: "Keqiao", place: "Keqiao, China", country: "CN", from: "04-16", to: "04-18", utc: "+08:00", lanes: ["boulder"] },
  { id: 1546, city: "Shanghai", place: "Shanghai, China", country: "CN", from: "04-23", to: "04-25", utc: "+08:00", lanes: ["lead", "speed"] },
  { id: 1547, city: "Wujiang", place: "Wujiang, China", country: "CN", from: "04-30", to: "05-02", utc: "+08:00", lanes: ["speed"] },
  { id: 1548, city: "Gunsan", place: "Gunsan, South Korea", country: "KR", from: "05-07", to: "05-09", utc: "+09:00", lanes: ["speed"] },
  { id: 1549, city: "Bern", place: "Bern, Switzerland", country: "CH", from: "05-28", to: "05-30", utc: "+02:00", lanes: ["boulder"] },
  { id: 1550, city: "Manchester", place: "Manchester, Great Britain", country: "GB", from: "06-04", to: "06-06", utc: "+01:00", lanes: ["lead", "speed"] },
  { id: 1551, city: "Innsbruck", place: "Innsbruck, Austria", country: "AT", from: "06-09", to: "06-13", utc: "+02:00", lanes: ["boulder", "lead"] },
  { id: 1552, city: "Chamonix", place: "Chamonix, France", country: "FR", from: "07-09", to: "07-11", utc: "+02:00", lanes: ["lead", "speed"] },
  { id: 1553, city: "Madrid", place: "Alcobendas, Spain", country: "ES", from: "07-16", to: "07-17", utc: "+02:00", lanes: ["lead"] },
  { id: 1554, city: "Brno", place: "Brno, Czechia", country: "CZ", from: "08-13", to: "08-21", utc: "+02:00", lanes: ["boulder", "lead", "speed"], worlds: true },
  { id: 1555, city: "Koper", place: "Koper, Slovenia", country: "SI", from: "09-03", to: "09-04", utc: "+02:00", lanes: ["lead"] },
  { id: 1556, city: "Los Angeles", place: "Los Angeles, USA", country: "US", from: "09-07", to: "09-12", utc: "-07:00", lanes: ["boulder", "speed"] },
  { id: 1557, city: "Paris", place: "Paris, France", country: "FR", from: "09-24", to: "09-26", utc: "+02:00", lanes: ["boulder"] },
];

const COMPETITIONS: readonly ClimbingCompetition[] = EVENTS.map((e) => ({
  eventID: e.id,
  name: `World Climbing ${e.worlds ? "Championship" : "Series"} ${e.city} ${CALENDAR_SEASON}`,
  shortName: e.city,
  place: e.place,
  countryCode: e.country,
  startDay: dayKeyFromISO(`${CALENDAR_SEASON}-${e.from}`)!,
  endDay: dayKeyFromISO(`${CALENDAR_SEASON}-${e.to}`)!,
  // The venue's first midnight to its last minute, as the service writes them.
  startsAt: Date.parse(`${CALENDAR_SEASON}-${e.from}T00:00:00${e.utc}`),
  endsAt: Date.parse(`${CALENDAR_SEASON}-${e.to}T23:59:00${e.utc}`),
  timeZone: null,
  lanes: e.lanes,
  badge: e.worlds ? "World Championships" : null,
  link: null,
  infoSheet: null,
}));

/** The season's competitions, or none once the last is over. */
export function climbingCalendar(now: number): readonly ClimbingCompetition[] {
  return now <= COMPETITIONS[COMPETITIONS.length - 1]!.endsAt! ? COMPETITIONS : [];
}

/** "climbing-2027-los-angeles": never one of the service's IDs ("ifsc-1556"), whose game pages only it can fill. */
export function calendarID(c: ClimbingCompetition): string {
  return `climbing-${CALENDAR_SEASON}-${c.shortName.toLowerCase().replaceAll(" ", "-")}`;
}

export const isCalendarID = (id: string): boolean => id.startsWith("climbing-");
