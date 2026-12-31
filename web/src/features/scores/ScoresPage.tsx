/**
 * The scores page (ScoresView.swift): the header (title, live count, List |
 * Tiles, Schedule, Refresh, Settings), the games as a list or as tiles, and
 * the freshness footer. It's the whole page on a phone and the sidebar
 * beside the detail pane on wider screens.
 *
 * Keyboard (as on the Mac): ↑/↓ move through the games (←/→ too in Tiles),
 * Return opens the highlighted one, P shows it in the tab (the Mac's ⌘P,
 * Show in Menu Bar), Esc goes back (AppShell). Keyboard moves never
 * animate; the pointer's hover takes the highlight back. R, comma and S are
 * the app's (app/commands.ts).
 */
import { useIsFetching } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { matchPath, useLocation, useNavigate } from "react-router";
import { Button, Chip, EmptyState, ErrorCopy, ErrorState, Icon, IconButton, SegmentedControl, Skeleton } from "../../design/components";
import { plural, updatedAgo } from "../../data/format";
import type { NavState } from "../../app/layout";
import { isTyping } from "../../app/navigation";
import { onIdle, warmGamePage, warmGames, warmSettings } from "../../app/warm";
import { useNow } from "../../state/clock";
import { pin } from "../../state/pin";
import { useScoreboard } from "../../state/scores";
import { settings, type LandingView } from "../../state/settings";
import { MY_TEAMS } from "../../data/scoreboard";
import { useWidth } from "../../design/useWidth";
import { COMPACT_LAYOUT, resolvePanel, scoresGridNext, type PanelLayout } from "../../data/listLayout";
import { useOnline } from "../../design/components/States";
import { FIRST_HOLD_LIMIT, HOLD_LIMIT, holdSections, lateLast, listShape, readListShape, writeListShape } from "./held";
import { ScoresList } from "./ScoresList";
import { TileBoard } from "./TileBoard";
import { openSearch, preloadSearch } from "../../state/search/open";
import { useSidebarHidden } from "../../app/sidebar";
import styles from "./ScoresPage.module.css";
import { command } from "../../design/keys";

type Direction = "up" | "down" | "left" | "right";
const KEYS: Readonly<Record<string, Direction>> = { ArrowDown: "down", ArrowUp: "up", ArrowLeft: "left", ArrowRight: "right" };

export function ScoresPage({ variant }: { readonly variant: "page" | "sidebar" }) {
  const scores = useScoreboard();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const selectedID = decodeID(matchPath("/game/:id", pathname)?.params.id);
  const view = scores.settings.landingView;
  const root = useRef<HTMLDivElement>(null);
  const [highlight, setHighlight] = useState<{ id: string | null; keyboard: boolean }>({ id: null, keyboard: false });
  // A click on the switcher stacks the new view in; the keyboard switches instantly.
  const [arrival, setArrival] = useState(0);
  // Its keys answer on its own page, or beside a page while the sidebar's showing.
  const sidebarHidden = useSidebarHidden();
  const active = variant === "sidebar" ? !sidebarHidden : pathname === "/";

  const onHover = useCallback((id: string) => setHighlight((h) => (h.id === id && !h.keyboard ? h : { id, keyboard: false })), []);

  // The page a click is likely to open, loaded ahead of it (app/warm.ts): once
  // the list has rows, at idle, the game page and the games live now; and the
  // row the pointer, the keys or a finger is on.
  const hasRows = scores.sections.some((s) => s.events.length > 0);
  const liveKey = scores.sections.flatMap((s) => s.events.filter((e) => e.state === "live").map((e) => e.id)).join();
  useEffect(() => {
    if (!hasRows) return;
    const ids = new Set(liveKey.split(","));
    return onIdle(() => {
      warmGamePage();
      warmGames(scores.sections.flatMap((s) => s.events.filter((e) => ids.has(e.id))));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasRows, liveKey]);
  const highlighted = highlight.id != null ? scores.event(highlight.id) : undefined;
  useEffect(() => {
    if (highlighted) warmGames([highlighted]);
  }, [highlighted]);

  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target)) return;
      // An open menu has the keys.
      if ((event.target as HTMLElement | null)?.closest?.('[role="menu"]')) return;
      const container = root.current;
      if (!container) return;
      const focused = document.activeElement as HTMLElement | null;
      const focusInList = focused != null && container.contains(focused);
      // Beside a detail page, keys aimed at a control there stay there.
      if (variant === "sidebar" && focused && focused !== document.body && !focusInList) return;
      const direction = KEYS[event.key];
      if (direction) {
        const from = focusInList && focused?.dataset.navId ? focused.dataset.navId : highlight.id;
        const next = nextCell(container, from, direction, view);
        if (!next) return;
        event.preventDefault();
        setHighlight({ id: next.id, keyboard: true });
        // Instantly, and clear of the sticky header (scroll-margin).
        next.element.scrollIntoView({ block: "nearest", behavior: "instant" as ScrollBehavior });
        if (focusInList) next.element.focus({ preventScroll: true });
        return;
      }
      if ((event.key === "p" || event.key === "P") && !event.repeat && highlight.id && container.querySelector(`[data-nav-id="${CSS.escape(highlight.id)}"]`)) {
        event.preventDefault();
        pin.toggle(highlight.id);
        return;
      }
      if ((event.key === "Enter" || event.key === " ") && highlight.id && !(focused && (focused.tagName === "A" || focused.tagName === "BUTTON"))) {
        event.preventDefault();
        // The row's own link, its league with it.
        const row = container.querySelector<HTMLAnchorElement>(`a[data-nav-id="${CSS.escape(highlight.id)}"]`);
        navigate(row?.getAttribute("href") ?? `/game/${encodeURIComponent(highlight.id)}`, { state: { viaKeyboard: true } satisfies NavState });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, highlight.id, navigate, variant, view]);

  const scrolled = useScrolled(root);
  const width = useWidth(root);
  const layout = usePanelLayout(width);
  const stale = scores.status === "offline";
  const followedIDs = scores.settings.followed.map((t) => t.id);
  // Every league failed and none has a game to show: one "Can't Load Scores" (ScoresView's
  // error state), not a column of per-league errors.
  const nothingLoaded = scores.status === "offline" && scores.sections.every((s) => s.events.length === 0);
  // Until every league has answered, or one takes too long, each section stands in its place (held.ts).
  const [shape] = useState(readListShape);
  const { complete, settled } = useHold(scores.status !== "loading", scores.settled, shape ? HOLD_LIMIT : FIRST_HOLD_LIMIT);
  // On a first visit, whatever isn't in at the swap.
  const [late, setLate] = useState<ReadonlySet<string> | null>(null);
  if (settled && !late) {
    const followed = [MY_TEAMS, ...scores.settings.enabledLeagues, ...scores.settings.editions.map((e) => e.source)];
    setLate(new Set(shape || complete ? [] : followed.filter((id) => !scores.results[id] && !scores.sections.some((s) => s.id === id))));
  }
  const sections = useMemo(() => lateLast(holdSections(scores.sections, scores.settings, shape, settled), late ?? new Set()), [scores.sections, scores.settings, shape, settled, late]);
  useEffect(() => {
    // Only a full answer is worth remembering: a league that never answered didn't have nothing on.
    if (complete && scores.status === "ready") writeListShape(listShape(scores.sections, scores.settings.enabledLeagues));
  }, [complete, scores.status, scores.sections, scores.settings.enabledLeagues]);
  const nothingYet = view === "tiles" ? scores.sections.length === 0 : sections.length === 0;
  const empty = (nothingYet && scores.quietLeagues.length === 0) || nothingLoaded;

  // A click stacks the new view in; the keyboard switches instantly.
  const switchView = (next: LandingView, viaKeyboard: boolean) => {
    if (next === view) return;
    setArrival(viaKeyboard ? 0 : (n) => n + 1);
    settings.set("landingView", next);
  };

  return (
    <div className={styles.page} data-variant={variant} ref={root}>
      <span className={styles.sentinel} data-sentinel aria-hidden="true" />
      <header className={styles.header} data-scrolled={scrolled}>
        {/* On its own page the title is the h1; beside a page, the sidebar's heading. */}
        {variant === "page" ? <h1 className={styles.title}>Scores</h1> : <h2 className={styles.title}>Scores</h2>}
        {scores.liveCount > 0 ? (
          <span className={styles.liveCount}>
            <Chip tone="live" label={`${plural(scores.liveCount, "game")} in progress`} title={`${plural(scores.liveCount, "game")} in progress`}>
              {scores.liveCount} Live
            </Chip>
          </span>
        ) : null}
        <div className={styles.controls}>
          <SegmentedControl
            label="View"
            value={view}
            onChange={switchView}
            iconsOnly
            options={[
              { value: "list", label: "List", icon: "list" },
              { value: "tiles", label: "Tiles", icon: "tiles" },
            ]}
          />
          <IconButton icon="search" label="Search" shortcut={command("K")} onClick={() => openSearch()} onPointerEnter={preloadSearch} onFocus={preloadSearch} />
          <IconButton icon="calendar" label="Schedule" shortcut="S" onClick={() => navigate("/schedule")} />
          {/* Sports: every sport, one search, and Following a row away (34ba1dd). */}
          <IconButton icon="sportscourt" label="Sports" onClick={() => navigate("/sports")} />
          <RefreshButton onRefresh={scores.refresh} />
          <IconButton icon="sliders" label="Settings" shortcut="," onClick={() => navigate("/settings")} onPointerEnter={warmSettings} onFocus={warmSettings} />
        </div>
      </header>

      <div className={[styles.content, arrival > 0 ? "stack-in" : null].filter(Boolean).join(" ")} key={view}>
        {scores.settings.enabledLeagues.length === 0 && scores.settings.followed.length === 0 && scores.settings.editions.length === 0 ? (
          <EmptyState
            icon="sportscourt"
            title="No Sports Yet"
            message="Choose the competitions and teams you follow and their scores will live here."
            actions={<Button onClick={() => navigate("/sports")}>Choose Sports</Button>}
          />
        ) : empty ? (
          scores.status === "offline" ? (
            <ErrorState subject="Scores" retriesAutomatically onRetry={() => void scores.refresh()} />
          ) : scores.status === "ready" ? (
            <EmptyState icon="calendar" title="No Matches Right Now" message="Your selections are saved. Browse the schedule for upcoming matches and results." actions={<Button onClick={() => navigate("/schedule")}>Schedule</Button>} />
          ) : (
            <SkeletonTiles />
          )
        ) : view === "tiles" ? (
          <TileBoard
            board={scores.board}
            collapsed={scores.settings.collapsed}
            followed={followedIDs}
            quietLeagues={scores.quietLeagues}
            screened={scores.screened}
            hasFollowed={followedIDs.length > 0}
            highlight={highlight}
            selectedID={selectedID}
            stale={stale}
            complete={complete}
            settled={settled}
            onHover={onHover}
          />
        ) : (
          <ScoresList
            // The first visit's placeholders are swapped whole: nothing in them moves.
            key={!shape && !settled ? "placeholders" : "scores"}
            sections={sections}
            settled={settled}
            collapsed={scores.settings.collapsed}
            quietLeagues={scores.quietLeagues}
            screened={scores.screened}
            hasFollowed={followedIDs.length > 0}
            highlight={highlight}
            selectedID={selectedID}
            layout={layout}
            stale={stale}
            onHover={onHover}
          />
        )}
      </div>

      <Footer lastUpdated={scores.lastUpdated} stale={stale} fetching={scores.fetching} />
    </div>
  );
}

/**
 * `complete`: every league, and each followed team's next game, has answered.
 * `settled`: the held places are given back, then or `limit` ms after the
 * first answer. Once true it stays: a late league, or one added later, just
 * arrives.
 */
function useHold(begun: boolean, answered: boolean, limit: number): { readonly complete: boolean; readonly settled: boolean } {
  const schedules = useIsFetching({ queryKey: ["nextGames"] });
  const complete = answered && schedules === 0;
  const [settled, setSettled] = useState(false);
  if (complete && !settled) setSettled(true);
  useEffect(() => {
    if (!begun || settled) return;
    const timer = setTimeout(() => setSettled(true), limit);
    return () => clearTimeout(timer);
  }, [begun, settled, limit]);
  return { complete, settled };
}

function decodeID(id: string | undefined): string | null {
  if (!id) return null;
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
}

/** Refresh: one turn of the arrow per click; background polls show nothing. */
function RefreshButton({ onRefresh }: { onRefresh: () => Promise<void> }) {
  const [turns, setTurns] = useState(0);
  return (
    <IconButton
      icon="refresh"
      label="Refresh"
      shortcut="R"
      turns={turns}
      className={styles.refresh}
      onClick={() => {
        setTurns((t) => t + 1);
        void onRefresh();
      }}
    />
  );
}

/**
 * "Updated just now", re-read every 30 seconds; after a failed refresh, it leads with a
 * glyph. Not a live region: the list never announces (Announcer's policy:
 * game pages only), or a screen reader would hear the minute turn on every page.
 */
function Footer({ lastUpdated, stale, fetching }: { lastUpdated: number | null; stale: boolean; fetching: boolean }) {
  const now = useNow(30_000);
  const online = useOnline();
  const text =
    lastUpdated == null ? (fetching ? "Updating…" : "") : stale ? ErrorCopy.stale(lastUpdated, online) : updatedAgo(lastUpdated, now);
  return (
    <footer className={styles.footer}>
      {/* Only beside its words: with nothing ever loaded, the error state above already says it. */}
      {stale && text ? <Icon name={online ? "warning" : "wifiSlash"} size={9.5} /> : null}
      <span>{text}</span>
    </footer>
  );
}

/** Whether content has scrolled under the sticky header (a sentinel leaves the top). */
function useScrolled(root: React.RefObject<HTMLDivElement | null>): boolean {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const sentinel = root.current?.querySelector("[data-sentinel]");
    if (!sentinel) return;
    const scroller = root.current?.closest("aside") ?? null;
    const observer = new IntersectionObserver(([entry]) => setScrolled(!entry?.isIntersecting), { root: scroller, threshold: 0 });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [root]);
  return scrolled;
}

/**
 * The next game for an arrow key, from what's on screen: the list steps
 * through rows; tiles move to the nearest tile in the next row (↑/↓) or in
 * reading order (←/→). Read only on a key press.
 */
/** The list's arrangement from its width, with the Mac's hysteresis (PanelLayout.resolve from the last one). */
function usePanelLayout(width: number): PanelLayout {
  const last = useRef(COMPACT_LAYOUT);
  last.current = resolvePanel(width, last.current);
  return last.current;
}

function nextCell(container: HTMLElement, current: string | null, direction: Direction, view: LandingView): { id: string; element: HTMLElement } | null {
  // The list two up: around the grid by section, as the Mac's ScoresGrid (no geometry needed).
  if (view === "list" && container.querySelector('[data-columns="2"]')) {
    const sections = [...container.querySelectorAll<HTMLElement>("[data-columns]")].map((rows) => [...rows.querySelectorAll<HTMLElement>("[data-nav-id]")].map((e) => e.dataset.navId!));
    const id = scoresGridNext(current, direction, sections, 2);
    const element = id ? container.querySelector<HTMLElement>(`[data-nav-id="${CSS.escape(id)}"]`) : null;
    return id && element ? { id, element } : null;
  }
  const cells = [...container.querySelectorAll<HTMLElement>("[data-nav-id]")].map((element) => ({
    id: element.dataset.navId!,
    element,
    rect: element.getBoundingClientRect(),
  }));
  if (cells.length === 0) return null;
  const index = cells.findIndex((c) => c.id === current);
  const forward = direction === "down" || direction === "right";
  if (index < 0) return forward ? cells[0]! : cells[cells.length - 1]!;
  if (view === "list" || direction === "left" || direction === "right") {
    if (view === "list" && (direction === "left" || direction === "right")) return null;
    return cells[Math.min(Math.max(index + (forward ? 1 : -1), 0), cells.length - 1)]!;
  }
  const here = cells[index]!;
  const rows = [...new Set(cells.map((c) => Math.round(c.rect.top)))].sort((a, b) => a - b);
  const row = rows.indexOf(Math.round(here.rect.top));
  const target = rows[row + (forward ? 1 : -1)];
  if (target == null) return here;
  const center = here.rect.left + here.rect.width / 2;
  const candidates = cells.filter((c) => Math.round(c.rect.top) === target);
  candidates.sort((a, b) => Math.abs(a.rect.left + a.rect.width / 2 - center) - Math.abs(b.rect.left + b.rect.width / 2 - center) || a.rect.left - b.rect.left);
  return candidates[0] ?? here;
}

function SkeletonTiles() {
  return (
    <div aria-label="Loading scores" role="status">
      <Skeleton width={60} height={8} className={styles.skeletonTitle} />
      <div className={styles.skeletonTiles}>
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className={styles.skeletonTile} data-large={i === 0}>
            <Skeleton circle width={i === 0 ? 34 : 28} height={i === 0 ? 34 : 28} />
            <Skeleton width={i === 0 ? 48 : 30} height={i === 0 ? 14 : 10} />
            <Skeleton circle width={i === 0 ? 34 : 28} height={i === 0 ? 34 : 28} />
          </div>
        ))}
      </div>
    </div>
  );
}
