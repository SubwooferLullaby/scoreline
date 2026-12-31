/**
 * A soccer competition's season (SoccerCompetition.swift): its bracket once
 * there's one to draw, then one round or phase at a time, chosen as the
 * schedule's weeks are, its matches by day in the schedule's own rows.
 *
 *     /competition/uefa.champions      /competition/eng.league_cup/2025?ring=364,363
 */
import { useMemo, useState } from "react";
import { useParams, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { getJSON } from "../../data/http";
import { leagueWithID } from "../../data/leagues";
import { loadSoccerCompetition, type CompetitionStage } from "../../data/soccerCompetition";
import { compareDays, dayID, dayKeyOf, dayRangeLabel, type DayKey } from "../../data/days";
import { itemEvent, type ScheduleItem } from "../../data/schedule";
import { EmptyState, ErrorState, IconButton, StaleNote } from "../../design/components";
import { loadState, retrying } from "../../state/retry";
import { settings, useSettings } from "../../state/settings";
import { NotFound } from "../../app/NotFound";
import { useDocumentTitle } from "../../app/useDocumentTitle";
import { AgendaSkeleton, DayHeader, MoreButton } from "../schedule/AgendaParts";
import { PeriodPicker } from "../schedule/ScheduleNavigators";
import { ScheduleRow, type RowDetail } from "../schedule/ScheduleRow";
import rows from "../schedule/ScheduleRow.module.css";
import { SectionLink } from "../seasons/parts";
import { Section, TablePage, type PageLayout } from "../standings/TablePage";
import { BracketView } from "./BracketView";
import styles from "./SoccerCompetitionPage.module.css";

export function SoccerCompetitionPage() {
  const { slug, year: rawYear } = useParams();
  const [search] = useSearchParams();
  const ring = useMemo(() => new Set(search.get("ring")?.split(",").filter(Boolean) ?? []), [search]);
  const year = rawYear == null ? null : Number(rawYear);
  const valid = !!slug && /^[a-z0-9._-]+$/.test(slug) && (year == null || (Number.isInteger(year) && year >= 1900 && year <= 2200));
  const [selected, setSelected] = useState<string | null>(null);
  const [turns, setTurns] = useState(0);
  const query = useQuery({
    queryKey: ["soccerCompetition", slug, year],
    queryFn: ({ signal }) => loadSoccerCompetition(slug!, year, getJSON, signal),
    enabled: valid, staleTime: 60_000,
    ...retrying({ every: 60_000 }),
  });
  const data = query.data, load = loadState(query);
  const league = leagueWithID(slug ?? "");
  const following = useSettings((s) => s.enabledLeagues.includes(slug ?? ""));
  const title = data?.title ?? league?.name ?? "Competition";
  useDocumentTitle(data ? `${data.title} ${data.seasonLabel}` : title);
  if (!valid) return <NotFound />;
  const stages = data?.stages ?? [];
  const index = Math.max(0, stages.findIndex((s) => s.id === (stages.some((x) => x.id === selected) ? selected : data?.currentStage)));
  const stage = stages[index];
  const step = (by: number) => setSelected(stages[index + by]?.id ?? null);
  return (
    <TablePage
      title={title}
      trailing={
        <>
          {league ? (
            <IconButton
              icon={following ? "star" : "starOutline"}
              label={following ? `Unfollow ${league.name}` : `Follow ${league.name}`}
              active={following}
              className={following ? styles.following : undefined}
              onClick={() => settings.setEnabled(league.id, !following)}
            />
          ) : null}
          <IconButton
            icon="refresh"
            label="Refresh"
            turns={turns}
            onClick={() => {
              setTurns((n) => n + 1);
              void query.refetch();
            }}
          />
        </>
      }
      footer={load.stale ? <StaleNote updated={load.updated} /> : null}
    >
      {(layout) =>
        data ? (
          <>
            <div className={styles.season}>
              <p className={styles.seasonText}>
                {`${data.seasonLabel} season`}
                {data.undrawnFrom ? `. The bracket starts at the ${data.undrawnFrom}, once that's drawn.` : null}
              </p>
              {league ? (
                <SectionLink to={`/sports/competition/${league.id}`} title={`${league.name} overview`}>
                  Overview
                </SectionLink>
              ) : null}
            </div>
            {data.bracket ? (
              <Section title="Bracket" caption="The score in each tie, over both legs or a whole series where there's more than one game.">
                <BracketView bracket={data.bracket} ring={ring} />
              </Section>
            ) : null}
            {stage ? (
              <section className={styles.stage} aria-label={stage.name}>
                <PeriodPicker
                  noun="round"
                  title={stage.name}
                  detail={stageDates(stage)}
                  sections={[{ title: "", options: stages.map((s) => ({ id: s.id, title: s.name, detail: stageDates(s) ?? "" })) }]}
                  selected={stage.id}
                  previousEnabled={index > 0}
                  nextEnabled={index < stages.length - 1}
                  onSelect={setSelected}
                  onPrevious={() => step(-1)}
                  onNext={() => step(1)}
                />
                <StageMatches key={stage.id} stage={stage} detail={ROW_DETAIL[layout.page]} />
              </section>
            ) : null}
          </>
        ) : load.failed ? (
          <ErrorState subject="Competition" retriesAutomatically retrying={load.retrying} onRetry={() => void query.refetch()} />
        ) : (
          <div className={styles.loading}>
            <AgendaSkeleton days={2} rows={4} />
          </div>
        )
      }
    </TablePage>
  );
}

/** What a row has room for, from the page's width (`rowDetail`'s thresholds, 380 and 460pt). */
const ROW_DETAIL: Readonly<Record<PageLayout["page"], RowDetail>> = { compact: "compact", medium: "records", large: "lane", xlarge: "lane" };

/** "Sep 8 – Jan 27": the days a round's matches are played on. */
function stageDates(stage: CompetitionStage): string | null {
  const first = stage.games[0], last = stage.games.at(-1);
  return first && last ? dayRangeLabel(first.day, last.day) : null;
}

/** The round's matches under their days, soonest first (they come sorted). */
function StageMatches({ stage, detail }: { stage: CompetitionStage; detail: RowDetail }) {
  const days = useMemo(() => {
    const byDay = new Map<string, { day: DayKey; items: ScheduleItem[] }>();
    for (const item of stage.games) {
      const id = dayID(item.day);
      const entry = byDay.get(id);
      if (entry) entry.items.push(item);
      else byDay.set(id, { day: item.day, items: [item] });
    }
    return [...byDay.values()];
  }, [stage]);
  const today = dayKeyOf(Date.now());
  // A long round under way (the league phase runs September to January) opens on what's next, what's been a click above it.
  const [whole, setWhole] = useState(false);
  const next = days.findIndex(({ day }) => compareDays(day, today) >= 0);
  const hidden = whole || next <= 0 ? 0 : next;
  const played = days.slice(0, hidden).reduce((n, d) => n + d.items.length, 0);
  if (days.length === 0) return <EmptyState icon="trophy" title="Not Drawn Yet" message={`${stage.name} fixtures appear once the draw is made.`} />;
  return (
    <>
      {hidden > 0 ? <MoreButton onClick={() => setWhole(true)}>Show {played} Earlier {played === 1 ? "Match" : "Matches"}</MoreButton> : null}
      {days.slice(hidden).map(({ day, items }) => (
    <div key={dayID(day)}>
      <DayHeader day={day} today={today} />
      <div className={rows.rows} data-detail={detail}>
        {items.map((item) => (
          <ScheduleRow key={item.id} item={item} event={itemEvent(item)} keyboard={false} detail={detail} showsCompetition={false} onHover={ignore} />
        ))}
      </div>
    </div>
      ))}
    </>
  );
}

const ignore = () => {};
