/**
 * A tournament's full picture, one level below a match (Brackets.swift
 * `BracketPage`): the Swiss stage if there is one, then the playoff tree.
 * The originating match's teams are ringed (`?ring=`, competitor IDs).
 *
 *   /bracket/mlb/2026                          the MLB postseason, from ESPN's daily boards
 *   /bracket/nfl/2026                          a league's playoffs (data/playoffs.ts): nfl, nba, wnba, college-football
 *   /bracket/cs2/<slug>?name=…&ring=cs-793      a CS2 tournament (S-tier), from bo3.gg
 */
import { EditionStar } from "../settings/FollowStar";
import { useMemo } from "react";
import { useParams, useSearchParams } from "react-router";
import { EmptyState, ErrorState, StaleNote } from "../../design/components";
import { ringIDs, type Bracket } from "../../data/brackets";
import { FIRST_PLAYOFF, isPlayoffLeague, PLAYOFF_TITLE, type BracketSource } from "../../data/schedule";
import { loadState } from "../../state/retry";
import { useBracket } from "../../state/standings";
import { useDocumentTitle } from "../../app/useDocumentTitle";
import { NotFound } from "../../app/NotFound";
import { Section, SkeletonTable, TablePage } from "../standings/TablePage";
import { BracketView } from "./BracketView";
import { SwissLadder } from "./SwissLadder";
import styles from "./Brackets.module.css";

/** The source a bracket path names (`bracketPath` in data/schedule.ts), or null. */
function parseBracketSource(league: string | undefined, id: string | undefined, search: URLSearchParams): BracketSource | null {
  if (!league || !id) return null;
  if (league === "cs2") return { kind: "csTournament", slug: id, name: search.get("name") ?? "Tournament" };
  const year = Number(id);
  if (league === "mlb" && Number.isInteger(year)) return { kind: "espnPostseason", path: "baseball/mlb", year };
  if (isPlayoffLeague(league) && Number.isInteger(year) && (league !== "college-football" || year >= FIRST_PLAYOFF)) return { kind: "playoff", league, year };
  return null;
}

/** What the numbers are, and how settled the field is. */
function bracketCaption(source: BracketSource, bracket: Bracket): string {
  if (source.kind === "csTournament") return "Maps won in each match.";
  if (bracket.projected) return `If the season ended today, by ESPN's seeds.${source.kind === "playoff" && source.league === "nba" ? " The Play-In decides 7 and 8." : ""}`;
  if (source.kind === "espnPostseason" || source.league === "nba" || source.league === "wnba") return "Games won in each series.";
  return source.league === "college-football" ? `The ${source.year} season's 12 teams, by seed.` : `The ${source.year} season's playoffs, by seed.`;
}

export function BracketPage() {
  const { league, id } = useParams();
  const [search] = useSearchParams();
  const source = useMemo(() => parseBracketSource(league, id, search), [league, id, search]);
  const ring = useMemo(() => ringIDs((search.get("ring") ?? "").split(",").filter(Boolean)), [search]);
  const query = useBracket(source);
  const load = loadState(query);
  const fallback = source ? (source.kind === "espnPostseason" ? `${source.year} Postseason` : source.kind === "playoff" ? PLAYOFF_TITLE[source.league] : source.name) : "Bracket";
  const title = query.data?.title ?? fallback;
  useDocumentTitle(title);
  if (!source) return <NotFound />;
  const data = query.data;
  return (
    <TablePage title={title} trailing={source.kind === "csTournament" ? <EditionStar edition={{source:"cs2", key:source.slug, name:title}} /> : null} footer={load.stale ? <StaleNote updated={load.updated} /> : null}>
      {(layout) =>
        data ? (
          data.swiss == null && data.bracket == null ? (
            <EmptyState icon="trophy" title="No Bracket Yet" message="The bracket appears once the matchups are set." />
          ) : (
            <>
              {data.swiss ? (
                <Section title="Swiss Stage" caption={`${data.swiss.winsToAdvance} wins go through, ${data.swiss.winsToAdvance} losses go home.`}>
                  <SwissLadder stage={data.swiss} ring={ring} width={layout.page} />
                </Section>
              ) : null}
              {data.bracket ? (
                <Section
                  title={data.swiss == null ? "Bracket" : "Playoffs"}
                  caption={bracketCaption(source, data.bracket)}
                >
                  <BracketView bracket={data.bracket} ring={ring} />
                </Section>
              ) : null}
            </>
          )
        ) : load.failed ? (
          <ErrorState subject="Bracket" retriesAutomatically retrying={load.retrying} onRetry={() => void query.refetch()} />
        ) : (
          <div className={styles.loading}>
            <SkeletonTable rows={8} />
          </div>
        )
      }
    </TablePage>
  );
}
