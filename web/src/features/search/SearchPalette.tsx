/**
 * The universal search: one palette over every page, opened with ⌘K (Ctrl+K),
 * "/", or the Search button. It finds games, teams, players, competitions,
 * pages and commands (data/search: what matches and how it ranks), groups
 * them with the single best match first, and opens the one you pick.
 *
 *   ↑ ↓          move (the list scrolls with it; hovering moves it too)
 *   Return       open                ⌘Return   open in a new tab
 *   → (or ›)     a result's own pages: a team's schedule, roster, table…
 *   ← / ⌫ empty  back out of them    ⇧Return   follow or unfollow
 *   Tab ⇧Tab     narrow to Games, Teams, Players… (the chips)
 *   Esc          back out, then clear, then close
 *
 * Empty, it shows where you've been, what's live, the teams you follow, and
 * the main pages, so it's useful before a key is pressed. Typed, local
 * results answer at once and ESPN's players and teams join as they arrive,
 * without moving the row you're on. Resting on a result loads its page's
 * code, so opening it is instant.
 *
 * On a phone it's a full-screen sheet: the field at the top, 16px text (no
 * zoom), Cancel beside it, rows big enough for a thumb, and › on each row
 * that has pages of its own. Opening it never animates: it's used too often.
 */
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router";
import { Icon, TeamLogo } from "../../design/components";
import { competitors, type ScoreEvent } from "../../data/models";
import { KIND_TITLE, type SearchDoc, type SearchKind } from "../../data/search/docs";
import { actionsFor, groupHits, rank, rankActions, type Group, type Hit, type Scope } from "../../data/search/rank";
import { refreshAll } from "../../app/commands";
import { track } from "../../state/analytics";
import { closeSearch, initialQuery } from "../../state/search/open";
import { remember } from "../../state/search/recents";
import { useESPNSearch, useSearchIndex } from "../../state/search";
import { settings, useSettings } from "../../state/settings";
import { PlayerPhoto } from "../profiles/PlayerPhoto";
import { preloadRoute } from "./preload";
import styles from "./SearchPalette.module.css";
import { apple } from "../../design/keys";

const SCOPES: readonly { readonly value: Scope; readonly label: string }[] = [
  { value: "all", label: "All" },
  { value: "game", label: "Games" },
  { value: "team", label: "Teams" },
  { value: "player", label: "Players" },
  { value: "place", label: "Hometowns" },
  { value: "competition", label: "Competitions" },
  { value: "page", label: "Pages" },
];

const GO_TO = ["page:scores", "page:schedule", "page:following", "page:sports", "page:settings"];

export default function SearchPalette() {
  const navigate = useNavigate();
  const index = useSearchIndex();
  const [query, setQuery] = useState(initialQuery);
  const [scope, setScope] = useState<Scope>("all");
  const [parent, setParent] = useState<SearchDoc | null>(null);
  const [chosen, setChosen] = useState<{ readonly key: string | null; readonly search: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listID = useId();
  const followed = useSettings((s) => s.followed);
  const enabled = useSettings((s) => s.enabledLeagues);
  const typed = query.trim();
  const remote = useESPNSearch(typed, parent == null && (scope === "all" || scope === "player" || scope === "team"));

  // The groups on screen.
  const groups: Group[] = useMemo(() => {
    if (parent) {
      const actions = rankActions(actionsFor(parent), query);
      return actions.length
        ? [
            {
              kind: "page",
              title: parent.title,
              hits: actions.map((a) => ({
                doc: a.doc,
                score: 0,
                ranges: [],
                via: null,
              })),
            },
          ]
        : [];
    }
    if (!typed) return emptyGroups(index, scope);
    const docs = remote.data?.length ? [...index.docs, ...remote.data] : index.docs;
    return withShowAll(groupHits(rank(docs, typed, index.ctx, scope, index.rosters), scope === "all" ? 5 : 50), scope);
  }, [parent, query, typed, index, scope, remote.data]);
  const flat = useMemo(() => groups.flatMap((g) => g.hits), [groups]);

  // The row you're on stays the row you're on as results arrive; else, and for a new search, the first.
  const search = JSON.stringify([typed, scope, parent?.key ?? null]);
  const activeKey = chosen?.search === search ? chosen.key : null;
  const activeIndex = Math.max(0, activeKey ? flat.findIndex((h) => h.doc.key === activeKey) : 0);
  const active = flat[activeIndex] ?? null;
  const setActive = useCallback((i: number) => setChosen({ key: flat[i]?.doc.key ?? null, search }), [flat, search]);

  // Resting on a result loads its page's code.
  useEffect(() => {
    if (!active || active.doc.target.kind !== "href") return;
    const href = active.doc.target.href;
    const t = window.setTimeout(() => preloadRoute(href), 150);
    return () => window.clearTimeout(t);
  }, [active]);

  // Keep the row on screen as the keys move it.
  useLayoutEffect(() => {
    if (!active) return;
    document.getElementById(optionID(listID, activeIndex))?.scrollIntoView({ block: "nearest" });
  }, [active, activeIndex, listID]);
  // A new query shows its first results.
  useLayoutEffect(() => {
    list.current?.scrollTo({ top: 0 });
  }, [typed, scope, parent]);

  useOverlay(input);

  const choose = (hit: Hit, newTab = false) => {
    const doc = hit.doc;
    const target = doc.target;
    track("search", {
      kind: doc.kind,
      rank: flat.indexOf(hit) + 1,
      length: typed.length,
    });
    if (target.kind === "command" && target.id.startsWith("scope-")) {
      // "Show All 23 Players": the same search, narrowed to players.
      setScope(target.id.slice("scope-".length) as Scope);
      return;
    }
    if (target.kind === "command") {
      runCommand(target.id);
      closeSearch();
      return;
    }
    remember(parent ?? doc);
    if (newTab) {
      window.open(target.href, "_blank", "noopener");
      return;
    }
    closeSearch();
    navigate(target.href, { state: target.state });
  };

  const isFollowed = (doc: SearchDoc) => {
    const e = doc.entity;
    return e?.kind === "team" ? followed.some((t) => t.id === e.ref.id) : e?.kind === "competition" ? enabled.includes(e.league.id) : false;
  };
  const toggleFollow = (doc: SearchDoc) => {
    const e = doc.entity;
    if (e?.kind === "team")
      settings.toggleFollow({
        id: e.ref.id,
        name: e.ref.name,
        logo: e.ref.logo,
      });
    else if (e?.kind === "competition") settings.setEnabled(e.league.id, !enabled.includes(e.league.id));
  };
  const drill = (doc: SearchDoc) => {
    if (actionsFor(doc).length === 0) return false;
    setParent(doc);
    setQuery("");
    return true;
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    const move = (to: number) => {
      e.preventDefault();
      if (flat.length) setActive((to + flat.length) % flat.length);
    };
    switch (e.key) {
      case "ArrowDown":
        return move(activeIndex + 1);
      case "ArrowUp":
        return move(activeIndex - 1);
      case "PageDown":
        return move(Math.min(flat.length - 1, activeIndex + 5));
      case "PageUp":
        return move(Math.max(0, activeIndex - 5));
      case "Enter":
        e.preventDefault();
        if (!active) return;
        if (e.shiftKey && active.doc.entity && active.doc.entity.kind !== "player") return toggleFollow(active.doc);
        return choose(active, e.metaKey || e.ctrlKey);
      case "ArrowRight": {
        const atEnd = input.current?.selectionStart === query.length;
        if (atEnd && active && drill(active.doc)) e.preventDefault();
        return;
      }
      case "ArrowLeft":
      case "Backspace":
        if (parent && query === "") {
          e.preventDefault();
          setParent(null);
        }
        return;
      case "Tab": {
        e.preventDefault();
        if (parent) return;
        const i = SCOPES.findIndex((s) => s.value === scope);
        setScope(SCOPES[(i + (e.shiftKey ? -1 : 1) + SCOPES.length) % SCOPES.length]!.value);
        return;
      }
      case "Escape":
        e.preventDefault();
        e.stopPropagation();
        if (parent) setParent(null);
        else if (query) setQuery("");
        else closeSearch();
        return;
    }
  };

  const status = statusLine(typed, flat.length, index.indexing, remote.isFetching, parent);
  const placeholder = parent ? `Search ${parent.title}…` : scope === "all" ? "Search games, teams, players and more" : `Search ${SCOPES.find((s) => s.value === scope)!.label.toLowerCase()}`;

  return createPortal(
    <div className={styles.backdrop} onMouseDown={(e) => e.target === e.currentTarget && closeSearch()}>
      <div className={styles.panel} role="dialog" aria-modal="true" aria-label="Search">
        <div className={styles.field}>
          <div className={styles.box}>
            <Icon name="search" size={13} className={styles.fieldIcon} />
            {parent ? (
              <button type="button" className={styles.crumb} onClick={() => setParent(null)} title="Back to results (←)">
                {parent.title}
                <Icon name="xmark" size={8} />
              </button>
            ) : null}
            <input
              ref={input}
              className={styles.input}
              role="combobox"
              aria-expanded={flat.length > 0}
              aria-controls={listID}
              aria-activedescendant={active ? optionID(listID, activeIndex) : undefined}
              aria-autocomplete="list"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="go"
              placeholder={placeholder}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onKeyDown}
            />
            {query ? (
              <button type="button" className={styles.clear} onClick={() => (setQuery(""), input.current?.focus())} aria-label="Clear">
                <Icon name="xmark" size={9} />
              </button>
            ) : null}
          </div>
          <button type="button" className={styles.cancel} onClick={closeSearch}>
            Cancel
          </button>
          <kbd className={styles.esc}>esc</kbd>
        </div>
        {parent ? null : (
          <Scopes scope={scope} onChange={setScope} />
        )}
        <div ref={list} className={styles.results} id={listID} role="listbox" aria-label="Results">
          {groups.map((g, gi) => {
            const offset = groups.slice(0, gi).reduce((n, x) => n + x.hits.length, 0);
            return (
              <div key={`${g.kind}-${g.title}`} role="group" aria-labelledby={`${listID}-g${gi}`} className={styles.group}>
                <div className={styles.groupTitle} id={`${listID}-g${gi}`}>
                  {g.title}
                </div>
                {g.hits.map((hit, i) => (
                  <Row
                    key={hit.doc.key}
                    id={optionID(listID, offset + i)}
                    hit={hit}
                    active={offset + i === activeIndex}
                    followed={isFollowed(hit.doc)}
                    drillable={parent == null && actionsFor(hit.doc).length > 0}
                    event={hit.doc.eventID ? index.scores.event(hit.doc.eventID) : undefined}
                    onHover={() => setActive(offset + i)}
                    onChoose={(newTab) => choose(hit, newTab)}
                    onDrill={() => (drill(hit.doc), input.current?.focus())}
                  />
                ))}
              </div>
            );
          })}
          {typed && flat.length > 0 && (index.indexing || index.rostersLoading > 0) && !parent ? <div className={styles.pending}>{index.indexing ? "Still reading every team and roster: more may appear." : "Reading every roster: more players may appear."}</div> : null}
          {flat.length === 0 ? <NoResults query={typed} scope={scope} indexing={index.indexing || index.rostersLoading > 0 || remote.isFetching} onAll={() => setScope("all")} parent={parent} /> : null}
        </div>
        <div className={styles.footer} aria-hidden="true">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> Move
          </span>
          <span>
            <kbd>↵</kbd> Open
          </span>
          <span>
            <kbd>→</kbd> More
          </span>
          <span>
            <kbd>⇧</kbd>
            <kbd>↵</kbd> Follow
          </span>
          <span>
            <kbd>{apple ? "⌘" : "Ctrl"}</kbd>
            <kbd>↵</kbd> New Tab
          </span>
          <span>
            <kbd>tab</kbd> Filter
          </span>
        </div>
        <div className="visually-hidden" role="status" aria-live="polite">
          {status}
        </div>
      </div>
    </div>,
    document.body,
  );
}

const optionID = (list: string, i: number) => `${list}-o${i}`;

/** "Show All 23 Players" at the end of a group cut short, which narrows the search to that kind. */
function withShowAll(groups: Group[], scope: Scope): Group[] {
  if (scope !== "all") return groups;
  const shown = new Map<string, number>();
  for (const g of groups) for (const h of g.hits) shown.set(h.doc.kind, (shown.get(h.doc.kind) ?? 0) + 1);
  return groups.map((g) => {
    if (g.kind === "top" || g.total == null || g.total <= (shown.get(g.kind) ?? 0)) return g;
    const more: SearchDoc = {
      key: `more:${g.kind}`,
      kind: g.kind,
      title: `Show All ${g.total} ${KIND_TITLE[g.kind]}`,
      subtitle: null,
      names: [],
      keywords: [],
      image: { kind: "icon", icon: "ellipsis" },
      target: { kind: "command", id: `scope-${g.kind}` },
      sport: null,
      weight: 0,
    };
    return { ...g, hits: [...g.hits, { doc: more, score: 0, ranges: [], via: null }] };
  });
}

/** What the palette shows before a key is pressed. */
function emptyGroups(index: ReturnType<typeof useSearchIndex>, scope: Scope): Group[] {
  const hit = (doc: SearchDoc): Hit => ({
    doc,
    score: 0,
    ranges: [],
    via: null,
  });
  const inScope = (d: SearchDoc) => scope === "all" || d.kind === scope;
  const groups: Group[] = [];
  const recent = index.docs.filter((d) => index.recents.some((r) => r.key === d.key));
  const recentOrdered = index.recents.flatMap((r) => recent.find((d) => d.key === r.key) ?? []).filter(inScope);
  if (recentOrdered.length)
    groups.push({
      kind: "page",
      title: "Recent",
      hits: recentOrdered.slice(0, 6).map(hit),
    });
  const live = index.docs.filter((d) => d.kind === "game" && d.live && inScope(d)).sort((a, b) => Number(index.ctx.followed.has(b.key)) - Number(index.ctx.followed.has(a.key)));
  if (live.length)
    groups.push({
      kind: "game",
      title: "Live Now",
      hits: live.slice(0, 5).map(hit),
    });
  const seen = new Set(groups.flatMap((g) => g.hits.map((h) => h.doc.key)));
  const following = index.docs.filter((d) => index.ctx.followed.has(d.key) && !seen.has(d.key) && inScope(d) && (d.kind === "team" || d.kind === "competition"));
  const uniqueFollowing = [...new Map(following.map((d) => [d.key, d])).values()];
  if (uniqueFollowing.length)
    groups.push({
      kind: "team",
      title: "Following",
      hits: uniqueFollowing.slice(0, 8).map(hit),
    });
  if (scope === "all" || scope === "page") {
    const pages = GO_TO.flatMap((k) => index.docs.find((d) => d.key === k) ?? []);
    groups.push({ kind: "page", title: "Go To", hits: pages.map(hit) });
  }
  if (scope !== "all" && groups.length === 0) {
    const some = index.docs.filter((d) => d.kind === scope).slice(0, 12);
    if (some.length)
      groups.push({
        kind: scope as SearchKind,
        title: KIND_TITLE[scope as SearchKind],
        hits: some.map(hit),
      });
  }
  return groups;
}

function statusLine(typed: string, count: number, indexing: boolean, fetching: boolean, parent: SearchDoc | null): string {
  if (parent) return `${count} ${count === 1 ? "page" : "pages"} for ${parent.title}`;
  if (!typed) return "";
  if (count === 0) return indexing || fetching ? "Searching…" : `No results for ${typed}`;
  return `${count} ${count === 1 ? "result" : "results"}`;
}

function runCommand(id: string): void {
  switch (id) {
    case "theme-dark":
      return settings.set("theme", "dark");
    case "theme-light":
      return settings.set("theme", "light");
    case "theme-system":
      return settings.set("theme", "system");
    case "refresh":
      return void refreshAll();
    case "view-list":
      return settings.set("landingView", "list");
    case "view-tiles":
      return settings.set("landingView", "tiles");
  }
}

/**
 * The overlay's housekeeping: the field focused, the page behind it still,
 * the sheet sized to what the phone's keyboard leaves, and focus returned
 * where it was on close.
 */
function useOverlay(input: React.RefObject<HTMLInputElement | null>) {
  useLayoutEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    input.current?.focus({ preventScroll: true });
    // Opened empty: ready to type. Opened with keys already typed: the cursor after them.
    const end = input.current?.value.length ?? 0;
    input.current?.setSelectionRange(end, end);
    const root = document.documentElement;
    const overflow = root.style.overflow;
    root.style.overflow = "hidden";
    const vv = window.visualViewport;
    const fit = () => root.style.setProperty("--search-vh", `${vv ? vv.height : window.innerHeight}px`);
    fit();
    vv?.addEventListener("resize", fit);
    return () => {
      root.style.overflow = overflow;
      root.style.removeProperty("--search-vh");
      vv?.removeEventListener("resize", fit);
      before?.focus?.({ preventScroll: true });
    };
  }, [input]);
}

// MARK: - Rows

const Row = memo(function Row({
  id,
  hit,
  active,
  followed,
  drillable,
  event,
  onHover,
  onChoose,
  onDrill,
}: {
  readonly id: string;
  readonly hit: Hit;
  readonly active: boolean;
  readonly followed: boolean;
  readonly drillable: boolean;
  readonly event: ScoreEvent | undefined;
  readonly onHover: () => void;
  readonly onChoose: (newTab: boolean) => void;
  readonly onDrill: () => void;
}) {
  const doc = hit.doc;
  const live = event ? event.state === "live" : doc.live === true;
  return (
    <div
      id={id}
      role="option"
      aria-selected={active}
      className={styles.row}
      data-active={active || undefined}
      onPointerMove={(e) => e.pointerType === "mouse" && !active && onHover()}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => onChoose(e.metaKey || e.ctrlKey)}
    >
      <Thumb doc={doc} />
      <span className={styles.text}>
        <span className={styles.title}>
          <Highlighted text={doc.title} ranges={hit.ranges} />
          {hit.via && !hit.facet ? <span className={styles.via}>{hit.via}</span> : null}
        </span>
        <span className={styles.subtitle}>{event ? gameLine(event) : hit.facet ? [hit.via, doc.subtitle].filter(Boolean).join(" · ") : doc.subtitle}</span>
      </span>
      {live ? <span className={styles.live}>Live</span> : null}
      {followed ? <Icon name="star" size={10} className={styles.star} label="Following" /> : null}
      {active ? <kbd className={styles.enter}>↵</kbd> : null}
      {drillable ? (
        // A pointer's way in (the keys have →): not a control of its own, so the option stays one target.
        <span
          className={styles.more}
          data-more=""
          aria-hidden="true"
          title={`More for ${doc.title} (→)`}
          onClick={(e) => {
            e.stopPropagation();
            onDrill();
          }}
        >
          <Icon name="chevronRight" size={10} />
        </span>
      ) : null}
    </div>
  );
});

function Thumb({ doc }: { readonly doc: SearchDoc }) {
  const image = doc.image;
  // The site's own logo: the dark variant in dark mode, sized for the row, a quiet fallback when it's missing.
  if (image?.kind === "logo") return <TeamLogo url={image.src} size={22} className={styles.logo} />;
  if (image?.kind === "photo") return <PlayerPhoto url={image.src} name={doc.title} tint={image.tint} size={24} className={styles.photo} />;
  return (
    <span className={styles.icon} aria-hidden="true">
      <Icon name={image?.kind === "icon" ? image.icon : "search"} size={11} />
    </span>
  );
}

/** The title with what matched in bold. */
function Highlighted({ text, ranges }: { readonly text: string; readonly ranges: readonly (readonly [number, number])[] }): ReactNode {
  if (ranges.length === 0) return text;
  const out: ReactNode[] = [];
  let at = 0;
  ranges.forEach(([s, e], i) => {
    if (s > at) out.push(text.slice(at, s));
    out.push(<mark key={i}>{text.slice(s, e)}</mark>);
    at = e;
  });
  if (at < text.length) out.push(text.slice(at));
  return out;
}

/** A game's line, live from the scoreboard: "KC 17 – 10 BUF · Q2 7:12", "Final · 27–17", "Sun 1:00 PM". */
function gameLine(event: ScoreEvent): string {
  const [top, bottom] = competitors(event);
  if (event.state === "scheduled" || !top || !bottom) {
    const when = new Date(event.start);
    const day = new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(when);
    const time = new Intl.DateTimeFormat(undefined, {
      hour: "numeric",
      minute: "2-digit",
    }).format(when);
    return `${day} ${time}${event.caption ? ` · ${event.caption}` : ""}`;
  }
  const score = `${top.abbreviation} ${top.score ?? "–"} – ${bottom.score ?? "–"} ${bottom.abbreviation}`;
  return event.state === "live" ? `${score}${event.detail ? ` · ${event.detail}` : ""}` : `${event.detail ?? "Final"} · ${score}`;
}

/** The filters: one row that scrolls where it doesn't fit, faded at an edge with more past it. */
function Scopes({ scope, onChange }: { readonly scope: Scope; readonly onChange: (scope: Scope) => void }) {
  const row = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = row.current!;
    const mark = () => {
      el.dataset.before = String(el.scrollLeft > 1);
      el.dataset.after = String(el.scrollLeft < el.scrollWidth - el.clientWidth - 1);
    };
    mark();
    el.addEventListener("scroll", mark, { passive: true });
    const sizes = new ResizeObserver(mark);
    sizes.observe(el);
    return () => {
      el.removeEventListener("scroll", mark);
      sizes.disconnect();
    };
  }, []);
  useLayoutEffect(() => {
    row.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [scope]);
  return (
    <div ref={row} className={styles.scopes} role="tablist" aria-label="Show">
      {SCOPES.map((s) => (
        <button key={s.value} type="button" role="tab" aria-selected={scope === s.value} className={styles.scope} onMouseDown={(e) => e.preventDefault()} onClick={() => onChange(s.value)}>
          {s.label}
        </button>
      ))}
    </div>
  );
}

function NoResults({ query, scope, indexing, onAll, parent }: { readonly query: string; readonly scope: Scope; readonly indexing: boolean; readonly onAll: () => void; readonly parent: SearchDoc | null }) {
  if (!query && !parent) return null;
  if (indexing) return <div className={styles.empty}>Searching every team and player…</div>;
  return (
    <div className={styles.empty}>
      <strong>No Results</strong>
      <span>{parent ? `Nothing for ${parent.title} matches “${query}”.` : `Nothing matches “${query}”${scope === "all" ? "." : ` in ${KIND_TITLE[scope as SearchKind]}.`}`}</span>
      {scope !== "all" && !parent ? (
        <button type="button" className={styles.emptyAction} onMouseDown={(e) => e.preventDefault()} onClick={onAll}>
          Search Everything
        </button>
      ) : null}
    </div>
  );
}
