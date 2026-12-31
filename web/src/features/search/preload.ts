/**
 * A search result's page code, loaded while the result is rested on, so
 * Return opens it at once. The same dynamic imports the router's lazy
 * routes make (App.tsx), so each module loads once; a path it doesn't know
 * loads nothing.
 */
const PAGES: readonly (readonly [RegExp, () => Promise<unknown>])[] = [
  [/^\/game\//, () => import("../game/GamePage")],
  [/^\/team\//, () => import("../profiles/TeamPage")],
  [/^\/player\//, () => import("../profiles/PlayerPage")],
  [/^\/hometown\//, () => import("../profiles/HometownPage")],
  [/^\/schedule/, () => import("../schedule/SchedulePage")],
  [/^\/standings\//, () => import("../standings/StandingsPage")],
  [/^\/leaders\//, () => import("../standings/LeadersPage")],
  [/^\/rankings\//, () => import("../standings/RankingsPage")],
  [/^\/competition\//, () => import("../brackets/SoccerCompetitionPage")],
  [/^\/(sports\/competition|settings\/league)\//, () => import("../settings/LeaguePage")],
  [/^\/sports/, () => import("../settings/SportsPage")],
  [/^\/following/, () => import("../settings/FollowingPage")],
  [/^\/settings/, () => import("../settings/SettingsPage")],
];

export function preloadRoute(href: string): void {
  const path = href.split(/[?#]/)[0]!;
  PAGES.find(([re]) => re.test(path))?.[1]().catch(() => {});
}
