/**
 * "/": on a phone, the scores themselves; beside the sidebar, the quiet
 * "no game selected" pane (Mail's "No Message Selected"). While games are
 * live, it offers the first few, in the list's order, a click from open.
 */
import { Link } from "react-router";
import { EmptyState, LiveStatus, TeamLogo } from "../design/components";
import type { ScoreEvent } from "../data/models";
import { eventHref } from "../data/gameHref";
import { useScoreboard } from "../state/scores";
import { ScoresPage } from "../features/scores/ScoresPage";
import { screenedLine } from "../features/scores/ScoresList";
import { useSplit } from "./layout";
import styles from "./IndexRoute.module.css";

/** How many live games the pane offers. */
const OFFERED = 3;

export function IndexRoute() {
  const split = useSplit();
  if (!split) return <ScoresPage variant="page" />;
  return <NoGameSelected />;
}

function NoGameSelected() {
  // The sidebar's list polls; this reads the same queries.
  const { sections, status } = useScoreboard({ poll: false });
  const seen = new Set<string>();
  const live: ScoreEvent[] = [];
  for (const section of sections) {
    for (const e of section.events) {
      if (e.state !== "live" || seen.has(e.id)) continue;
      seen.add(e.id);
      live.push(e);
    }
  }
  const offered = live.slice(0, OFFERED);
  return (
    <div className={styles.none}>
      <EmptyState
        className={styles.message}
        level={1}
        icon="sportscourt"
        title="No Game Selected"
        message={
          <>
            Pick a game from the list. <span className={styles.keys}>Use ↑ and ↓ to move through the games and Return to open one.</span>
          </>
        }
      />
      {offered.length > 0 ? (
        <nav className={styles.live} aria-label="Live now">
          <h2 className={styles.liveTitle}>Live now</h2>
          <ul>
            {offered.map((e) => (
              <li key={e.id}>
                <LiveGame event={e} stale={status === "offline"} />
              </li>
            ))}
          </ul>
        </nav>
      ) : null}
    </div>
  );
}

function LiveGame({ event, stale }: { event: ScoreEvent; stale: boolean }) {
  const live = <LiveStatus clock={event.clock} fallback={event.detail ?? "Live"} size={10.5} animated={!stale} />;
  const { content } = event;
  return (
    <Link to={eventHref(event)} state={{ from: "Scores" }} className={styles.game} aria-label={screenedLine(event)}>
      {content.kind === "match" ? (
        <>
          <span className={styles.team}>
            <span className={styles.name}>{content.top.name}</span>
            <TeamLogo url={content.top.logo} size={18} />
          </span>
          <span className={styles.middle}>
            <span className={styles.score}>{content.top.score != null && content.bottom.score != null ? `${content.top.score}–${content.bottom.score}` : "v"}</span>
            {live}
          </span>
          <span className={styles.team}>
            <TeamLogo url={content.bottom.logo} size={18} />
            <span className={styles.name}>{content.bottom.name}</span>
          </span>
        </>
      ) : (
        <span className={styles.event}>
          <span className={styles.title}>{content.title}</span>
          {live}
        </span>
      )}
    </Link>
  );
}
