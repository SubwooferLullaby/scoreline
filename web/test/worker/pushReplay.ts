/**
 * ESPN as it answered over a recorded weekend, for the push cron: the
 * scoreboards at any moment of it, rebuilt around the recorder's own readings
 * of two games (test/fixtures/push-scoreboards.json: Chelsea–Man Utd with a
 * goal VAR took back, Cowboys–Cardinals decided in overtime), and a club's
 * fixtures. `shift` moves the weekend in time. Shared with test/e2e/push.spec.ts.
 */
import { readFileSync } from "node:fs";

/** When it was read, the state, home and away, the clock and the period. */
type Reading = readonly [number, "pre" | "in" | "post", string, string, string, number | null];
interface Side {
  readonly id: string;
  readonly abbreviation: string;
  readonly name: string;
}
interface Game {
  readonly id: string;
  readonly path: string;
  readonly date: string;
  readonly home: Side;
  readonly away: Side;
  readonly readings: readonly Reading[];
}

const here = (import.meta as unknown as { url: string }).url;
export const GAMES = (JSON.parse(readFileSync(new URL("../fixtures/push-scoreboards.json", here), "utf8")) as { games: Game[] }).games;

const eastern = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
const day = (ms: number) => eastern.format(ms).replaceAll("-", "");

function eventAt(game: Game, now: number, shift: number) {
  const reading = game.readings.findLast(([at]) => at + shift <= now) ?? game.readings[0]!;
  const [, state, home, away, clock, period] = reading;
  const soccer = game.path.startsWith("soccer/");
  const ordinal = ["", "1st", "2nd", "3rd", "4th", "OT"][period ?? 0];
  const start = Date.parse(game.date) + shift;
  const shortDetail = state === "post" ? (soccer ? "FT" : (period ?? 0) > 4 ? "Final/OT" : "Final") : state === "pre" ? "Scheduled" : soccer ? clock : `${clock} - ${ordinal}`;
  const [minutes = 0, seconds = 0] = clock.split(/[:']/).map(Number);
  const side = (team: Side, homeAway: string, score: string, other: string) => ({
    homeAway,
    score,
    winner: state === "post" && Number(score) > Number(other),
    team: { id: team.id, abbreviation: team.abbreviation, shortDisplayName: team.name, displayName: team.name },
  });
  return {
    id: game.id,
    date: new Date(start).toISOString(),
    status: { clock: soccer ? minutes * 60 : minutes * 60 + seconds, period: period ?? 0, type: { state, completed: state === "post", name: state === "pre" ? "STATUS_SCHEDULED" : "STATUS", shortDetail } },
    competitions: [{ competitors: [side(game.home, "home", home, away), side(game.away, "away", away, home)] }],
  };
}

/** What ESPN answers for a URL's path and query at `now`; null for anything else. */
export function espnAt(url: URL, now: number, shift = 0): unknown {
  const at = /^\/apis\/site\/v2\/sports\/(.+)\/scoreboard$/.exec(url.pathname);
  if (at) {
    const dates = url.searchParams.get("dates");
    const games = GAMES.filter((g) => g.path === at[1] && (!dates || dates === day(Date.parse(g.date) + shift)));
    return { events: games.map((g) => eventAt(g, now, shift)) };
  }
  const club = /^\/apis\/site\/v2\/sports\/soccer\/all\/teams\/(\d+)\/schedule$/.exec(url.pathname);
  if (club) {
    const fixtures = url.searchParams.get("fixture") === "true";
    const games = GAMES.filter((g) => g.path.startsWith("soccer/") && (g.home.id === club[1] || g.away.id === club[1]));
    const events = games.map((g) => ({ ...eventAt(g, now, shift), league: { slug: g.path.slice("soccer/".length) } }));
    return { events: events.filter((e) => (e.status.type.state === "pre") === fixtures) };
  }
  return null;
}
