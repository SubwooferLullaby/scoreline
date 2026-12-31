/**
 * Who else is from here (data/profiles/hometowns.ts): a profile's hometown,
 * clicked, lists everyone on this season's NFL, NBA, MLB and FBS rosters from
 * the same town, each a link to their page. The player it was opened from is
 * in the list, marked, as a file browser marks the folder you came from.
 *
 * Grouped by the year they'd have finished high school (estimated: ESPN
 * doesn't say), newest first, each class against the player's own: the same
 * class, in high school at the same time, or years apart. Or by league. A
 * scope bar narrows it to one league, with each league's count; the More
 * menu groups, and shows only who was in school with the player. All of it
 * lives in the URL (`?league=nba&group=league&with=1`), so a view can be
 * shared and Back returns to it.
 *
 * Every league's rosters are read once (an index each, kept for a day), all
 * at once, and the page fills in as each league arrives.
 *
 *     /hometown/Akron%2C%20OH
 */
import { memo, useMemo } from "react";
import { useLocation, useParams, useSearchParams } from "react-router";
import { EmptyState, Icon, Menu, SegmentedControl, type MenuEntry, TeamLogo } from "../../design/components";
import {
  entryKey,
  groupEntries,
  HOMETOWN_LEAGUES,
  inSchoolTogether,
  parsePlace,
  rosterSeason,
  townEntries,
  townieRef,
  usesClassYears,
  yearRelation,
  type TownEntry,
  type TownGroup,
  type TownGrouping,
  type TownSelf,
} from "../../data/profiles/hometowns";
import { leagueForPath } from "../../data/profiles/models";
import type { ProfileNavState } from "../../data/profiles/routes";
import { useHometownIndexes, useHometownProgress } from "../../state/hometowns";
import { useDocumentTitle } from "../../app/useDocumentTitle";
import { NotFound } from "../../app/NotFound";
import { Section, SkeletonTable, TablePage } from "../standings/TablePage";
import { LinkOrigin, linkNameClass, PlayerLink } from "./ProfileLinks";
import { lightInkOn } from "./ProfileParts";
import { PlayerPhoto } from "./PlayerPhoto";
import styles from "./HometownPage.module.css";

const LEAGUES = Object.keys(HOMETOWN_LEAGUES);
const PATHS = LEAGUES.map((l) => HOMETOWN_LEAGUES[l]!.path);

export function HometownPage() {
  const params = useParams();
  const place = decodeURIComponent(params.place ?? "").trim();
  const [search, setSearch] = useSearchParams();
  // Older links name a league in the path: it's the scope they open with.
  const scope = search.get("league") ?? (params.league && params.league in HOMETOWN_LEAGUES ? params.league : null);
  const grouping: TownGrouping = search.get("group") === "league" ? "league" : "class";
  const withSelf = search.get("with") === "1";
  const nav = (useLocation().state as ProfileNavState | null) ?? null;
  const from = nav?.player ?? null;
  const self: TownSelf | null = useMemo(() => {
    const league = from?.source.kind === "espn" ? leagueForPath(from.source.path) : null;
    return from && league && league in HOMETOWN_LEAGUES ? { league, id: from.id } : null;
  }, [from]);
  useDocumentTitle(place || "Hometown");

  const queries = useHometownIndexes(PATHS);
  const loaded = LEAGUES.flatMap((league, i) => (queries[i]?.data ? [{ league, index: queries[i]!.data! }] : []));
  const loadedKey = loaded.map((l) => l.league).join(",");
  const pending = LEAGUES.filter((_, i) => !queries[i]?.data && !queries[i]?.isError);
  const failed = LEAGUES.filter((_, i) => !queries[i]?.data && queries[i]?.isError);

  const shown = parsePlace(place);
  const classes = shown != null && usesClassYears(shown);
  const season = rosterSeason();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `loaded` is rebuilt each render; its leagues say when it changed.
  const all = useMemo(() => townEntries(loaded, place, self), [loadedKey, place, self]);
  const ownYear = useMemo(() => groupEntries(all, "class", { season, classes, self }).own, [all, season, classes, self]);
  const scoped = all.filter((e) => (scope == null || e.league === scope) && (!withSelf || entryKey(e) === (self ? entryKey(self) : "") || inSchoolTogether(e, ownYear, season, classes)));
  const { groups } = groupEntries(scoped, grouping, { season, classes, self, all });

  if (!place || !shown) return <NotFound />;

  const update = (change: Record<string, string | null>) =>
    setSearch(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [k, v] of Object.entries(change)) if (v == null) next.delete(k);
        else next.set(k, v);
        return next;
      },
      { replace: true, state: nav },
    );

  const counts = new Map(LEAGUES.map((l) => [l, all.filter((e) => e.league === l).length]));
  const others = all.filter((e) => !self || entryKey(e) !== entryKey(self));
  const done = pending.length === 0;
  const name = from?.name ?? null;

  const more: MenuEntry[] = [
    {
      kind: "section",
      title: "Group By",
      items: [
        { kind: "item", label: classes ? "High School Class" : "Birth Year", checked: grouping === "class", onSelect: () => update({ group: null }) },
        { kind: "item", label: "League", checked: grouping === "league", onSelect: () => update({ group: "league" }) },
      ],
    },
    ...(name && classes && ownYear != null
      ? ([
          {
            kind: "section",
            title: "Show",
            items: [
              { kind: "item", label: "Everyone", checked: !withSelf, onSelect: () => update({ with: null }) },
              { kind: "item", label: `In High School with ${name}`, checked: withSelf, onSelect: () => update({ with: "1" }) },
            ],
          },
        ] satisfies MenuEntry[])
      : []),
  ];

  const scopeOptions = [
    { value: "all", label: "All" },
    ...LEAGUES.filter((l) => l === scope || !queries[LEAGUES.indexOf(l)]?.data || (counts.get(l) ?? 0) > 0).map((l) => {
      const info = HOMETOWN_LEAGUES[l]!;
      const loading = pending.includes(l);
      return { value: l, label: loading ? info.name : `${info.name} ${counts.get(l) ?? 0}` };
    }),
  ];

  return (
    <TablePage title={place} trailing={<Menu label="Group and Filter" align="end" triggerClassName={styles.more} trigger={<Icon name="ellipsis" size={12} />} entries={more} />}
      footer={
        done && classes && grouping === "class" && groups.length > 0 ? (
          <p className={styles.method}>A pro's class comes from the birth date, a college player's from the year in school, which a redshirt can shift a year.</p>
        ) : null
      }
    >
      {(layout) => (
        <LinkOrigin name={place}>
          <Section title={done ? `${all.length} ${all.length === 1 ? "Player" : "Players"}` : "Players"} caption={intro(place, classes, name, ownYear)}>
            <div className={styles.toolbar}>
              <SegmentedControl label="League" value={scope ?? "all"} options={scopeOptions} onChange={(v) => update({ league: v === "all" ? null : v })} />
              {withSelf && name ? (
                <button type="button" className={styles.filter} onClick={() => update({ with: null })} aria-label={`Show everyone, not only who was in high school with ${name}`}>
                  <span>{`In High School with ${name}`}</span>
                  <Icon name="xmark" size={9} />
                </button>
              ) : null}
            </div>
            {/* One line either way: what's still being read, then how the years were found. */}
            {pending.length > 0 ? <Progress league={pending.at(-1)!} /> : <p className={styles.note}>{classes ? "High school classes are estimated. From ESPN." : "ESPN gives no birth year for college players."}</p>}
            {failed.length > 0 ? <p className={styles.note}>{`Couldn't read the ${failed.map((l) => HOMETOWN_LEAGUES[l]!.name).join(" and ")} rosters. They'll be tried again.`}</p> : null}
          </Section>
          {done && others.length === 0 ? (
            <EmptyState
              icon="person"
              title={name ? "The Only One" : "No Players"}
              message={name ? `${name} is the only player on this season's NFL, NBA, MLB and FBS rosters from ${place}.` : `No one on this season's NFL, NBA, MLB and FBS rosters is from ${place}.`}
            />
          ) : groups.length === 0 && done ? (
            <EmptyState icon="person" title="No Players" message={withSelf && name ? `No one from ${place} was in high school with ${name}.` : `No ${scope ? HOMETOWN_LEAGUES[scope]?.players : "players"} from ${place}.`} />
          ) : groups.length === 0 ? (
            <Section title="Checking Rosters">
              <SkeletonTable rows={4} />
            </Section>
          ) : (
            // Most classes are a player or two: beside the sidebar they read down two columns, as the polls do.
            <div className={styles.groups} data-columns={layout.split && grouping === "class" && groups.length > 1 ? 2 : 1}>
              {groups.map((g) => (
                <GroupSection key={g.key} group={g} grouping={grouping} classes={classes} name={name} self={self} badges={scope == null} />
              ))}
            </div>
          )}
        </LinkOrigin>
      )}
    </TablePage>
  );
}

/** Who's in the list, and the profile's player's own year. */
function intro(place: string, classes: boolean, name: string | null, own: number | null): string {
  const theirs = name && own != null ? ` ${name}: ${classes ? `class of ${own}` : `born ${own}`}.` : "";
  return `Everyone on this season's NFL, NBA, MLB and FBS rosters born in or from ${place}.${theirs}`;
}

/** "Checking every FBS roster · 40 of 138": the slowest league still reading (the others read a fraction as many, and their counts join the bar as they land). */
function Progress({ league }: { readonly league: string }) {
  const info = HOMETOWN_LEAGUES[league]!;
  const progress = useHometownProgress(info.path);
  return (
    <p className={styles.note} role="status">
      {progress ? `Checking every ${info.name} roster · ${progress.done} of ${progress.total}` : `Checking every ${info.name} roster…`}
    </p>
  );
}

const GroupSection = memo(function GroupSection({ group, grouping, classes, name, self, badges }: { readonly group: TownGroup; readonly grouping: TownGrouping; readonly classes: boolean; readonly name: string | null; readonly self: TownSelf | null; readonly badges: boolean }) {
  const relation = grouping === "class" ? yearRelation(group.apart, name, classes, group.own) : null;
  const together = grouping === "class" && classes && group.apart != null && Math.abs(group.apart) <= 3;
  // A class of one says so itself.
  const count = group.entries.length > 1 ? `${group.entries.length} players` : null;
  return (
    <Section title={group.title} caption={[relation, count].filter(Boolean).join(" · ") || undefined} className={together ? styles.together : undefined}>
      <ul className={styles.list}>
        {group.entries.map((e) => (
          <li key={entryKey(e)}>
            <TownRow entry={e} badge={badges && grouping === "class"} self={self != null && entryKey(e) === entryKey(self)} />
          </li>
        ))}
      </ul>
    </Section>
  );
});

const CLASS = ["FR", "SO", "JR", "SR"];

function TownRow({ entry, badge, self }: { readonly entry: TownEntry; readonly badge: boolean; readonly self: boolean }) {
  const info = HOMETOWN_LEAGUES[entry.league]!;
  const player = entry.townie;
  const college = entry.league === "college-football";
  const ref = townieRef(entry.index, player, info.path);
  const team = ref.team;
  const tint = team?.color ? `#${team.color}` : null;
  // College: the year in school; a pro: the college they went to, where townies may have met since.
  const extra = college ? (player.years != null ? (CLASS[player.years - 1] ?? null) : null) : player.college;
  const sub = [team?.name, player.position, extra].filter(Boolean).join(" · ");
  return (
    <PlayerLink player={ref} variant="row" label={[player.name, info.name, team?.name, player.position, self ? "opened from here" : null].filter(Boolean).join(", ")}>
      <span className={styles.row} data-self={self || undefined}>
        <PlayerPhoto url={ref.photo} name={player.name} tint={tint} size={28} lightInk={lightInkOn(tint)} />
        <span className={styles.text}>
          <span className={`${styles.name} ${linkNameClass}`}>{player.name}</span>
          {sub ? <span className={styles.sub}>{sub}</span> : null}
        </span>
        <span className={styles.spacer} />
        {self ? <span className={styles.selfTag}>Opened From</span> : badge ? <span className={styles.league}>{info.name}</span> : null}
        {team?.logo ? <TeamLogo url={team.logo} size={18} className={styles.logo} /> : null}
      </span>
    </PlayerLink>
  );
}
