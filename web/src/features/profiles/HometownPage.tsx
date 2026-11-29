/**
 * Who else is from here (data/profiles/hometowns.ts): a profile's hometown,
 * clicked, lists everyone on the league's rosters from the same town, each a
 * link to their page. The player it was opened from is left out and named in
 * the caption. Building a league's index reads all its rosters, so the first
 * town in a league counts them in; the next is instant.
 *
 *     /hometown/nfl/Akron%2C%20OH
 */
import { memo, useMemo } from "react";
import { useLocation, useParams } from "react-router";
import { EmptyState, ErrorState } from "../../design/components";
import { HOMETOWN_LEAGUES, isCollegePath, townieRef, townies, type HometownIndex, type Townie } from "../../data/profiles/hometowns";
import type { ProfileNavState } from "../../data/profiles/routes";
import { useHometownIndex, useHometownProgress } from "../../state/hometowns";
import { loadState } from "../../state/retry";
import { useDocumentTitle } from "../../app/useDocumentTitle";
import { NotFound } from "../../app/NotFound";
import { Section, SkeletonTable, TablePage } from "../standings/TablePage";
import { LinkOrigin, linkNameClass, PlayerLink } from "./ProfileLinks";
import { lightInkOn } from "./ProfileParts";
import { PlayerPhoto } from "./PlayerPhoto";
import styles from "./HometownPage.module.css";

export function HometownPage() {
  const { league: leagueID = "", place: raw = "" } = useParams();
  const place = decodeURIComponent(raw).trim();
  const league = HOMETOWN_LEAGUES[leagueID];
  const nav = (useLocation().state as ProfileNavState | null) ?? null;
  const from = nav?.player ?? null;
  useDocumentTitle(place || "Hometown");
  const path = league?.path ?? null;
  const index = useHometownIndex(path);
  const progress = useHometownProgress(path);
  const load = loadState(index);
  const college = path != null && isCollegePath(path);
  const list = useMemo(() => (index.data ? townies(index.data, place, from?.id ?? null) : []), [index.data, place, from?.id]);
  if (!league || !path || !place) return <NotFound />;

  const born = college ? "from" : "born in";
  const others = from?.name ? `Besides ${from.name}, ` : "";
  return (
    <TablePage title={place}>
      {() =>
        index.data ? (
          list.length > 0 ? (
            <LinkOrigin name={place}>
              <Section title={`${list.length} ${list.length === 1 ? "Player" : "Players"}`} caption={`${others}${others ? league.players : capitalized(league.players)} ${born} ${place}, on this season's rosters. From ESPN.`}>
                <TownieRows index={index.data} players={list} path={path} />
              </Section>
              {index.data.missing > 0 ? <p className={styles.note}>{`Couldn't read ${index.data.missing} ${index.data.missing === 1 ? "team's roster" : "teams' rosters"}.`}</p> : null}
            </LinkOrigin>
          ) : (
            <EmptyState
              icon="person"
              title={from?.name ? "The Only One" : "No Players"}
              message={from?.name ? `${from.name} is the only ${singular(league.players)} ${born} ${place} on this season's rosters.` : `No ${league.players} on this season's rosters are ${born} ${place}.`}
            />
          )
        ) : load.failed ? (
          <ErrorState subject="Rosters" retriesAutomatically retrying={load.retrying} onRetry={() => void index.refetch()} />
        ) : (
          <Section title="Players" caption={progress ? `Checking every ${league.name} roster · ${progress.done} of ${progress.total}` : `Checking every ${league.name} roster…`}>
            <SkeletonTable rows={4} />
          </Section>
        )
      }
    </TablePage>
  );
}

const capitalized = (text: string) => text.slice(0, 1).toUpperCase() + text.slice(1);
const singular = (players: string) => players.replace(/ players$/, " player");

const TownieRows = memo(function TownieRows({ index, players, path }: { readonly index: HometownIndex; readonly players: readonly Townie[]; readonly path: string }) {
  return (
    <ul className={styles.list}>
      {players.map((p) => (
        <li key={p.id}>
          <TownieRow index={index} player={p} path={path} />
        </li>
      ))}
    </ul>
  );
});

function TownieRow({ index, player, path }: { readonly index: HometownIndex; readonly player: Townie; readonly path: string }) {
  const ref = townieRef(index, player, path);
  const team = ref.team;
  const tint = team?.color ? `#${team.color}` : null;
  const sub = [team?.name, player.position].filter(Boolean).join(" · ");
  return (
    <PlayerLink player={ref} variant="row" label={[player.name, team?.name, player.position].filter(Boolean).join(", ")}>
      <span className={styles.row}>
        <PlayerPhoto url={ref.photo} name={player.name} tint={tint} size={28} lightInk={lightInkOn(tint)} />
        <span className={styles.text}>
          <span className={`${styles.name} ${linkNameClass}`}>{player.name}</span>
          {sub ? <span className={styles.sub}>{sub}</span> : null}
        </span>
        <span className={styles.spacer} />
        {team?.logo ? <img className={styles.logo} src={team.logo} alt="" width={18} height={18} loading="lazy" decoding="async" /> : null}
      </span>
    </PlayerLink>
  );
}
