/**
 * A competition's page (LeagueSettingsView.swift, 34ba1dd): what's coming up
 * first (its games, competitions or tournaments, and the way into its full
 * schedule), what else it has (Explore), then its settings: following it,
 * and whether every match shows or only the teams picked here. For climbing
 * the picks are countries, whose athletes get called out. A soccer
 * competition's season has its own page (its first row): this one is
 * its settings.
 *
 * One list of teams, with one meaning: the star follows a team everywhere it
 * plays, and in Selected Teams a click picks it (a checkmark) for this
 * competition alone; otherwise a row opens its team.
 */
import { hasLeaders } from "../../data/leaders";
import { bracketPath, leadersPath, leagueBracket } from "../../data/schedule";
import { useParams } from "react-router";
import { competitionPath } from "../../data/soccerCompetition";
import { ChoiceRow, FormSection, GroupBox, PageHeader, SegmentedControl, ToggleRow, formStyles } from "../../design/components";
import { hasTable, leagueWithID } from "../../data/leagues";
import type { League } from "../../data/models";
import { PageBack } from "../../app/PageBack";
import { useDocumentTitle } from "../../app/useDocumentTitle";
import { NotFound } from "../../app/NotFound";
import { settings, useSettings, type Settings } from "../../state/settings";
import { LeagueHub } from "../schedule/LeagueHub";
import { NavRow } from "./NavRow";
import { TeamPicks } from "./PickList";
import styles from "./Settings.module.css";

const all = (s: Settings) => s;

export function LeaguePage() {
  const { id } = useParams();
  const league = id ? leagueWithID(id) : undefined;
  useDocumentTitle(league ? league.name : null);
  const filterOn = useSettings((s) => (league ? s.filteredLeagues.includes(league.id) : false));
  if (!league) return <NotFound />;
  const climbing = league.source.kind === "ifsc";
  return (
    <div className={styles.page}>
      <PageHeader title={league.name} leading={<PageBack />} />
      <div className={`${styles.column} ${styles.entrance}`}>
        {/* A soccer competition's season lives on its own page. */}
        {league.sport !== "soccer" ? (
          <div className={styles.hub}>
            <LeagueHub league={league} />
          </div>
        ) : null}
        <Explore league={league} />
        <InYourScores league={league} />
        <LeagueOptions league={league} />
        <TeamPicks key={`${league.id}-${filterOn || climbing}`} league={league} picking={filterOn || climbing} />
      </div>
    </div>
  );
}

/** What else the league has, beside its schedule. */
function Explore({ league }: { league: League }) {
  const soccer = league.sport === "soccer";
  const table = !soccer && hasTable(league);
  const bracket = leagueBracket(league.id, Date.now());
  const leaders = hasLeaders(league);
  if (!table && !soccer && !bracket && !leaders) return null;
  return (
    <FormSection title={soccer ? "Season" : "Explore"} icon={soccer ? "calendar" : "compass"}>
      <GroupBox>
        {soccer ? <NavRow to={competitionPath(league.id)} title="Fixtures and Results" /> : null}
        {table ? <NavRow to={`/standings/${league.id}`} title="Standings" /> : null}
        {league.id === "college-football" ? <NavRow to="/rankings/college-football" title="Top 25" /> : null}
        {leaders ? <NavRow to={leadersPath(league.id)} title={soccer ? "Top Scorers" : "League Leaders"} /> : null}
        {bracket ? <NavRow to={bracketPath(bracket.source)} title={`${bracket.title} Bracket`} /> : null}
      </GroupBox>
    </FormSection>
  );
}

/** Following the competition, and whether all of it shows or only the teams picked below. */
function InYourScores({ league }: { league: League }) {
  const on = useSettings((s) => s.enabledLeagues.includes(league.id));
  const filterOn = useSettings((s) => s.filteredLeagues.includes(league.id));
  const climbing = league.source.kind === "ifsc";
  const subtitle = league.kind === "circuit" ? "Every event on the scores list. A team or a single event can be followed on its own." : "Its matches on the scores list. Teams you follow show everywhere they play.";
  return (
    <FormSection
      title="In Your Scores"
      icon="list"
      caption={climbing ? undefined : filterOn ? `Only the teams checked below show under ${league.name}.` : `Every ${league.name} match shows. Star a team to follow it everywhere it plays.`}
    >
      <GroupBox>
        <ToggleRow title={`Follow ${league.name}`} subtitle={subtitle} checked={on} onChange={(v) => settings.setEnabled(league.id, v)} />
        {climbing ? null : (
          <ChoiceRow title="Show">
            <SegmentedControl
              label="Show"
              value={filterOn ? "mine" : "all"}
              onChange={(v) => settings.setFilterOn(league.id, v === "mine")}
              options={[
                { value: "all", label: "All Matches" },
                { value: "mine", label: "Selected Teams" },
              ]}
            />
          </ChoiceRow>
        )}
      </GroupBox>
    </FormSection>
  );
}

function LeagueOptions({ league }: { league: League }) {
  const s = useSettings(all);
  const climbing = league.source.kind === "ifsc";
  return (
    <>
      {league.id === "college-football" ? (
        <FormSection title="Options" icon="sliders">
          <GroupBox>
            <ToggleRow title="Top 25 games only" subtitle="Plus every team you follow" checked={s.collegeTop25Only} onChange={(v) => settings.set("collegeTop25Only", v)} />
          </GroupBox>
        </FormSection>
      ) : null}
      {climbing ? (
        <FormSection title="Disciplines" icon="climbing">
          <GroupBox>
            <ToggleRow title="Lead" subtitle="Height on one route, hold by hold" checked={s.climbingDisciplines.includes("lead")} onChange={() => settings.toggleDiscipline("lead")} />
            <ToggleRow title="Boulder" subtitle="Tops and zones on short problems" checked={s.climbingDisciplines.includes("boulder")} onChange={() => settings.toggleDiscipline("boulder")} />
            <ToggleRow title="Speed" subtitle="Head-to-head races up a standard wall" checked={s.climbingDisciplines.includes("speed")} onChange={() => settings.toggleDiscipline("speed")} />
          </GroupBox>
        </FormSection>
      ) : null}
      {league.source.kind === "counterStrike" ? (
        <FormSection title="Options" icon="sliders">
          <GroupBox>
            <ToggleRow title="Show co-streams" subtitle="Marks live matches this channel is streaming" checked={s.showCoStream} onChange={(v) => settings.set("showCoStream", v)} />
            <div className={formStyles.row} data-disabled={!s.showCoStream || undefined}>
              <label htmlFor="costreamer" className={formStyles.rowTitle} style={{ flex: 1 }}>
                Twitch channel
              </label>
              <input
                id="costreamer"
                className={styles.textField}
                defaultValue={s.coStreamer}
                placeholder="ohnepixel"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                disabled={!s.showCoStream}
                onBlur={(e) => settings.set("coStreamer", e.currentTarget.value.trim())}
                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
              />
            </div>
          </GroupBox>
        </FormSection>
      ) : null}
    </>
  );
}
