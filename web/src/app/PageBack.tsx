/**
 * The page header's Back button, the same on every page: it names the page
 * it returns to ("‹ Schedule", "‹ Chiefs"; RootView's `backTitle`) and, beside
 * the sidebar, shows only when it leads somewhere the sidebar isn't
 * (navigation.ts `useBack`). Esc does the same from anywhere.
 *
 * Two or more clicks deep it becomes the path that led here, like a file
 * path: "‹ Scores › LeBron James", the page's own title beside it. Each step
 * goes back to that page; the oldest steps fold into "…" (one step shows on
 * a phone, three beside the sidebar).
 */
import { BackButton, Icon, Menu } from "../design/components";
import type { Crumb } from "./backTitles";
import { useSplit } from "./layout";
import { useBack, useCrumbs, useGoBack } from "./navigation";
import styles from "./PageBack.module.css";

export function PageBack() {
  const back = useBack();
  const goBack = useGoBack();
  const { crumbs, go } = useCrumbs();
  const split = useSplit();
  if (!back.visible) return null;
  if (crumbs.length < 2) return <BackButton to={back.title} onClick={() => goBack()} />;
  const shown = split ? 3 : 1;
  const folded = crumbs.slice(0, Math.max(0, crumbs.length - shown));
  const visible = crumbs.slice(folded.length);
  const last = visible[visible.length - 1]!;
  return (
    <nav className={styles.path} aria-label="Path">
      <ol>
        <li>
          <button type="button" className={styles.chevron} onClick={() => goBack()} title={`Back to ${back.title} (Esc)`} aria-label={`Back to ${back.title}`}>
            <Icon name="chevronLeft" size={11} />
          </button>
        </li>
        {folded.length > 0 ? (
          <li>
            <Menu
              label={`${folded.length} more ${folded.length === 1 ? "page" : "pages"} back`}
              trigger={<span className={styles.more}>…</span>}
              triggerClassName={styles.moreTrigger}
              entries={folded.map((c) => ({ kind: "item", label: c.title, onSelect: () => go(c) }))}
            />
            <Separator />
          </li>
        ) : null}
        {visible.map((c) => (
          <li key={c.idx}>
            <Step crumb={c} last={c === last} onGo={go} />
            {c === last ? null : <Separator />}
          </li>
        ))}
      </ol>
    </nav>
  );
}

function Step({ crumb, last, onGo }: { readonly crumb: Crumb; readonly last: boolean; readonly onGo: (c: Crumb) => void }) {
  return (
    <button type="button" className={styles.step} data-last={last || undefined} onClick={() => onGo(crumb)} title={last ? `Back to ${crumb.title} (Esc)` : `Back to ${crumb.title}`}>
      {crumb.title}
    </button>
  );
}

function Separator() {
  return (
    <span className={styles.separator} aria-hidden="true">
      <Icon name="chevronRight" size={8} />
    </span>
  );
}
