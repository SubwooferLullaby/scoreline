/**
 * A league's leaders, one level below the scores or its page: the season's
 * best by category, five deep, each list opening to the rest in place. The
 * lists sit side by side as the page widens (one, two, three across). A
 * player opens their page; ties share a rank. Players on teams you follow
 * are lit, as in every table.
 *
 *     /leaders/nba
 */
import { memo, useMemo, useState } from "react";
import { useParams } from "react-router";
import { EmptyState, ErrorState, StaleNote, TeamLogo } from "../../design/components";
import { hasLeaders, spokenLeader, type Leader, type LeaderList } from "../../data/leaders";
import { leagueWithID } from "../../data/leagues";
import { useDocumentTitle } from "../../app/useDocumentTitle";
import { NotFound } from "../../app/NotFound";
import { loadState } from "../../state/retry";
import { useSettings } from "../../state/settings";
import { useLeaders } from "../../state/standings";
import { MoreButton } from "../profiles/ProfileParts";
import { PlayerLink } from "../profiles/ProfileLinks";
import { PlayerPhoto } from "../profiles/PlayerPhoto";
import { Section, SkeletonTable, TablePage } from "./TablePage";
import styles from "./LeadersPage.module.css";

/** Shown before the rest; soccer's two lists have the room for ten. */
const SHOWN = 5;
const SHOWN_SOCCER = 10;

const followedSelector = (s: { followed: readonly { id: string }[] }) => s.followed;

export function LeadersPage() {
  const { league: id } = useParams();
  const league = id ? leagueWithID(id) : undefined;
  const soccer = league?.sport === "soccer";
  const title = league ? `${league.shortName} ${soccer ? "Top Scorers" : "Leaders"}` : null;
  useDocumentTitle(title);
  const query = useLeaders(league);
  const load = loadState(query);
  const followed = useSettings(followedSelector);
  const mine = useMemo(() => new Set(followed.map((t) => t.id)), [followed]);
  if (!league || !hasLeaders(league)) return <NotFound />;
  const data = query.data;
  return (
    <TablePage title={title!} footer={load.stale ? <StaleNote updated={load.updated} /> : null}>
      {() =>
        data && data.groups.length > 0 ? (
          data.groups.map((group, i) => (
            <Section key={group.title} title={group.title || "This Season"} caption={i === 0 && data.season ? `The ${data.season.replace("-", "–")} season, from ESPN.` : undefined}>
              <div className={styles.grid} data-pair={group.lists.length === 2 || undefined}>
                {group.lists.map((list) => (
                  <Board key={list.key} list={list} shown={soccer ? SHOWN_SOCCER : SHOWN} mine={mine} linked={league.id !== "wnba"} />
                ))}
              </div>
            </Section>
          ))
        ) : load.failed ? (
          <ErrorState subject="Leaders" retriesAutomatically retrying={load.retrying} onRetry={() => void query.refetch()} />
        ) : load.loading ? (
          <SkeletonTable rows={15} />
        ) : (
          <EmptyState icon="list" title="No Leaders Yet" message="They appear once the season has been played for a while." />
        )
      }
    </TablePage>
  );
}

const Board = memo(function Board({ list, shown, mine, linked }: { list: LeaderList; shown: number; mine: ReadonlySet<string>; linked: boolean }) {
  const [all, setAll] = useState(false);
  const rows = all ? list.leaders : list.leaders.slice(0, shown);
  return (
    <section className={styles.board} aria-label={list.title}>
      <h3 className={styles.title}>{list.title}</h3>
      <ol className={styles.list}>
        {rows.map((l, i) => (
          <Row key={l.player.id} leader={l} repeat={i > 0 && rows[i - 1]!.rank === l.rank} mine={l.player.team != null && mine.has(l.player.team.id)} linked={linked} />
        ))}
      </ol>
      {!all && list.leaders.length > shown ? <MoreButton onClick={() => setAll(true)}>{`Top ${list.leaders.length}`}</MoreButton> : null}
    </section>
  );
});

const Row = memo(function Row({ leader, repeat, mine, linked }: { leader: Leader; repeat: boolean; mine: boolean; linked: boolean }) {
  const { player } = leader;
  return (
    <li>
      {/* The WNBA's players have no pages. */}
      <PlayerLink player={linked ? player : null} variant="plain" className={styles.row} dataset={{ mine }} label={spokenLeader(leader)} draggable={false}>
        {/* A shared rank is written once. */}
        <span className={styles.rank}>{repeat ? "" : leader.rank}</span>
        {/* Few soccer players have a photo: their club's crest says more than initials. */}
        {player.photo || !player.team?.logo ? <PlayerPhoto url={player.photo} name={player.name} tint={null} size={24} /> : <span className={styles.crest}><TeamLogo url={player.team.logo} size={18} /></span>}
        <span className={styles.name}>{player.name}</span>
        {leader.team ? <span className={styles.team}>{leader.team}</span> : null}
        <span className={styles.value}>{leader.value}</span>
      </PlayerLink>
    </li>
  );
});
