/**
 * What a shared game link says to someone signed out. `/game/…` sends them to
 * the landing with the game in `?next=`, so the landing names it: the title
 * and description a chat app shows as the link's card, and a line above the
 * sign-in buttons. The game comes from ESPN's one-event scoreboard (5–25 KB)
 * through the same cached proxy as the app's own reads.
 *
 * Only a well-formed ESPN game in a competition the app knows is asked for,
 * and never for long: anything else, a slow answer or a failure is the
 * landing as it always is.
 */
import { safeNext } from "../shared/routes";
import { espnPath, leagueResolving } from "../src/data/leagues";

/** How long the landing waits for the game's name, milliseconds. */
const PATIENCE = 1200;

export interface GameCard {
  /** "Rockets at Warriors" (soccer: "Leeds v Everton", home first). */
  readonly title: string;
  /** "Final, 105–106. NBA on Scoreline." */
  readonly description: string;
  /** The game's own path, with its league. */
  readonly path: string;
}

/** The game a landing's `?next=` points at: its page, its upstream and its competition; null when it isn't an ESPN game. */
export function sharedGame(search: string): { path: string; upstream: string; league: string; soccer: boolean } | null {
  const next = safeNext(new URLSearchParams(search).get("next"));
  if (!next) return null;
  const url = new URL(next, "https://scoreline.invalid");
  const id = /^\/game\/espn-(\d{6,12})\/?$/.exec(url.pathname)?.[1];
  const hint = url.searchParams.get("league");
  const league = id && hint ? leagueResolving(hint) : undefined;
  const espn = league ? espnPath(league) : null;
  if (!id || !league || !espn) return null;
  return {
    path: `/game/espn-${id}?league=${encodeURIComponent(league.id)}`,
    upstream: `/api/site.api.espn.com/apis/site/v2/sports/${espn}/scoreboard/${id}`,
    league: league.name === league.id ? "Soccer" : league.name,
    soccer: league.sport === "soccer",
  };
}

type Fields = { readonly [key: string]: unknown };
const fields = (v: unknown): Fields => (typeof v === "object" && v !== null ? (v as Fields) : {});
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim().slice(0, 60) : null);

/** The card for ESPN's answer; null when it doesn't name two sides. */
export function gameCard(json: unknown, game: { path: string; league: string; soccer: boolean }): GameCard | null {
  const event = fields(json);
  const contest = fields((event.competitions as unknown[] | undefined)?.[0]);
  const sides = Array.isArray(contest.competitors) ? contest.competitors.map(fields) : [];
  const home = sides.find((s) => s.homeAway === "home");
  const away = sides.find((s) => s.homeAway === "away");
  const name = (s: Fields | undefined) => text(fields(s?.team).shortDisplayName) ?? text(fields(s?.team).displayName);
  const [h, a] = [name(home), name(away)];
  if (!home || !away || !h || !a) return null;
  const type = fields(fields(event.status ?? contest.status).type);
  const [first, second] = game.soccer ? [home, away] : [away, home];
  const on = when(text(event.date), contest.timeValid !== false && type.shortDetail !== "TBD");
  let said = on;
  if (type.state === "in") said = "Live now";
  else if (type.state === "post") {
    const score = [text(first.score), text(second.score)];
    said = type.completed === true && score[0] && score[1] ? `${text(type.shortDetail) ?? "Final"}, ${score[0]}–${score[1]}` : (text(type.description) ?? on);
  }
  return {
    title: game.soccer ? `${h} v ${a}` : `${a} ${contest.neutralSite === true ? "vs." : "at"} ${h}`,
    description: `${said ? `${said}. ` : ""}${game.league} on Scoreline, told play by play.`,
    path: game.path,
  };
}

/** "Thursday, December 31, 8:15 PM ET": the visitor's own time zone isn't known here. */
function when(date: string | null, timed: boolean): string | null {
  const at = date ? new Date(date) : null;
  if (!at || Number.isNaN(at.getTime())) return null;
  const zone = { timeZone: "America/New_York" } as const;
  const day = at.toLocaleDateString("en-US", { ...zone, weekday: "long", month: "long", day: "numeric" });
  return timed ? `${day}, ${at.toLocaleTimeString("en-US", { ...zone, hour: "numeric", minute: "2-digit" })} ET` : day;
}

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The landing with the game named in its title, its card and (at `<!-- game -->`) above the buttons. */
export function withGame(html: string, card: GameCard, origin: string): string {
  const title = escape(card.title);
  const description = escape(card.description);
  const url = escape(`${origin}${card.path}`);
  return html
    .replace(/<title>[^<]*<\/title>/, () => `<title>${title} · Scoreline</title>`)
    .replace(/(<meta (?:property="og:title"|name="twitter:title") content=")[^"]*"/g, (_, head: string) => `${head}${title}"`)
    .replace(/(<meta (?:property="og:description"|name="(?:twitter:)?description") content=")[^"]*"/g, (_, head: string) => `${head}${description}"`)
    .replace(/(<meta property="og:url" content=")[^"]*"/, (_, head: string) => `${head}${url}"`)
    .replace(/<!--\s*game\s*-->/, () => `<p class="shared">Sign in to open <strong>${title}</strong>.</p>`);
}

/** The card for a landing request, or null (nothing shared, too slow, no answer). `fetcher` is the cached proxy. */
export async function cardFor(search: string, origin: string, fetcher: (request: Request) => Promise<Response>): Promise<GameCard | null> {
  const game = sharedGame(search);
  if (!game) return null;
  let timer = 0 as unknown as ReturnType<typeof setTimeout>;
  try {
    const answer = (async () => {
      const response = await fetcher(new Request(`${origin}${game.upstream}`, { headers: { Accept: "application/json" } }));
      if (response.ok) return gameCard(await response.json(), game);
      await response.body?.cancel();
      return null;
    })();
    answer.catch(() => {});
    return await Promise.race([answer, new Promise<null>((done) => {
        timer = setTimeout(() => done(null), PATIENCE);
      })]);
  } catch (error) {
    console.log(JSON.stringify({ event: "card_failed", path: game.upstream, error: String(error) }));
    return null;
  } finally {
    clearTimeout(timer);
  }
}
