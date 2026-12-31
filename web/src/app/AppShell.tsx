/**
 * The frame every page sits in: on phones one column, from 760px a sidebar
 * with the scores beside the selected page (AppShell.module.css). The
 * sidebar stays mounted across pages, so the list keeps its scroll, its
 * highlight and its polling, as the Mac app keeps Scores built under every
 * page. On a phone the window scrolls and Back restores where the list was;
 * beside the sidebar the detail pane remembers each page's place itself
 * (`useDetailScrollMemory`). Esc goes back from anywhere but the scores; R,
 * comma and S refresh, open Settings and open the Schedule (`useAppCommands`).
 * ⌘K (Ctrl+K) or / opens the universal search over any page (features/search).
 * The sidebar hides and comes back from the toggle at the page's top left,
 * or ⌘\ (Ctrl+\) (sidebar.ts); hidden, it stays mounted, out of sight.
 * What runs beside every page (the tab's live score, alerts) loads after
 * the first paint (LiveServices).
 */
import { lazy, Suspense, useEffect, useRef } from "react";
import { Outlet, ScrollRestoration } from "react-router";
import { ScoresPage } from "../features/scores/ScoresPage";
import { useAppCommands } from "./commands";
import { isTyping, markSidebarNavigation, useGoBack, useTrail } from "./navigation";
import { useSplit } from "./layout";
import { useDetailScrollMemory } from "./scrollMemory";
import { toggleSidebar, useSidebarHidden, useSidebarKeys } from "./sidebar";
import { IconButton } from "../design/components";
import { onIdle } from "./warm";
import { bufferKey, closeSearch, isSearchOpen, openSearch, preloadSearch, useSearchOpen } from "../state/search/open";
import styles from "./AppShell.module.css";
import { command } from "../design/keys";

const LiveServices = lazy(() => import("./LiveServices"));
const SearchPalette = lazy(() => import("../features/search/SearchPalette"));

/** The shell's frame alone (the sidebar's glass beside an empty pane): what a deep link shows while its page's code arrives. */
export function ShellFrame() {
  const split = useSplit();
  const hidden = useSidebarHidden();
  return (
    <div className={styles.shell} data-split={split} data-sidebar={split ? (hidden ? "hidden" : "shown") : undefined}>
      {split ? <div className={styles.sidebar} /> : null}
      <div className={styles.pane}>
        <div className={styles.detail} />
      </div>
    </div>
  );
}

export function AppShell() {
  const split = useSplit();
  const goBack = useGoBack();
  const detail = useRef<HTMLElement>(null);

  // Beside the sidebar, the detail pane scrolls on its own: a new page starts at its top, Back lands where it was.
  useDetailScrollMemory(detail, split);
  useAppCommands();
  useSidebarKeys(split);
  const hidden = useSidebarHidden() && split;
  useSearchKeys();
  const searching = useSearchOpen();
  // Every page visited, for Back's label (navigation.ts).
  useTrail();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Read where we are now, not at the last render: a navigation may not have committed yet.
      if (event.key !== "Escape" || window.location.pathname === "/" || event.defaultPrevented || isTyping(event.target)) return;
      event.preventDefault();
      goBack(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [goBack]);

  return (
    <div className={styles.shell} data-split={split} data-sidebar={split ? (hidden ? "hidden" : "shown") : undefined}>
      {split ? (
        <>
          {/* The sidebar comes first: a keyboard can skip its games to the page beside it. */}
          {hidden ? null : (
            <a
              className={styles.skip}
              href="#main"
              onClick={(e) => {
                e.preventDefault();
                detail.current?.focus({ preventScroll: true });
              }}
            >
              Skip to Page
            </a>
          )}
          <aside
            className={styles.sidebar}
            id="sidebar"
            data-pane="sidebar"
            aria-label="Scores"
            onClickCapture={markSidebarNavigation}
            onKeyDownCapture={(e) => {
              if (e.key === "Enter") markSidebarNavigation();
            }}
          >
            <ScoresPage variant="sidebar" />
          </aside>
        </>
      ) : null}
      <div className={styles.pane} data-pane="page">
        {split ? (
          <IconButton
            icon="sidebar"
            className={styles.toggle}
            label={hidden ? "Show Sidebar" : "Hide Sidebar"}
            shortcut={command("\\")}
            aria-expanded={!hidden}
            aria-controls="sidebar"
            onClick={(e) => toggleSidebar(e.detail === 0)}
          />
        ) : null}
        <main className={styles.detail} id="main" ref={detail} tabIndex={-1}>
          <Outlet />
        </main>
      </div>
      {/* On a phone the window scrolls: Back lands where you left the list, a new page at its top. */}
      <ScrollRestoration />
      <Suspense fallback={null}>
        <LiveServices />
      </Suspense>
      {searching ? (
        <Suspense fallback={null}>
          <SearchPalette />
        </Suspense>
      ) : null}
    </div>
  );
}

/**
 * The search's keys: ⌘K (Ctrl+K) anywhere, even in a field, opens it or
 * closes it; "/" opens it unless you're typing or in a menu. Its code loads
 * when the browser is next idle, so the first open is instant.
 */
function useSearchKeys() {
  useEffect(() => onIdle(() => void preloadSearch().catch(() => {}), 4000), []);
  // Between opening and the palette's first paint (its code on its way), keys typed are the query's, not the page's:
  // without this the "s" of "mahomes" would open the Schedule.
  useEffect(() => {
    const hold = (event: KeyboardEvent) => {
      if (!isSearchOpen() || document.querySelector('[role="dialog"][aria-label="Search"]')) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "Escape") closeSearch();
      else if (event.key.length === 1 || event.key === "Backspace") bufferKey(event.key);
      else return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener("keydown", hold, { capture: true });
    return () => window.removeEventListener("keydown", hold, { capture: true });
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing) return;
      const command = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k";
      const slash = event.key === "/" && !event.metaKey && !event.ctrlKey && !event.altKey;
      if (!command && !slash) return;
      const target = event.target as HTMLElement | null;
      const inPalette = target?.closest?.('[aria-label="Search"][role="dialog"]') != null;
      if (command) {
        event.preventDefault();
        if (inPalette) closeSearch();
        else openSearch();
        return;
      }
      if (inPalette || isTyping(target) || target?.closest?.('[role="menu"], [role="dialog"], [role="listbox"]')) return;
      event.preventDefault();
      openSearch();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
