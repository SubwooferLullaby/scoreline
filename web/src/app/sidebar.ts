/**
 * The sidebar, shown or hidden: the toggle at the page's top left, or ⌘\
 * (Ctrl+\), as in Notion and the Mac's own sidebars. It's this browser's
 * arrangement, not a preference that syncs, so it lives on its own key.
 *
 * Hiding slides the sidebar out and the page left with it; showing slides
 * both back. Transforms only: the page lays out once at its new width,
 * then both panes move from where they were seen (a FLIP), glued at the
 * seam, so a toggle midway turns back from where it is. From the keyboard
 * it changes at once (keyboard actions never animate); with Reduce Motion
 * the sidebar fades instead of moving.
 */
import { useEffect, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { EASE_OUT } from "../design/motion";

const KEY = "scoreline.sidebar";

/** Showing is an entrance (Motion.standard); hiding, an exit, a little faster. */
const SHOW_MS = 300;
const HIDE_MS = 250;
const FADE_MS = 150;
const EASE = `cubic-bezier(${EASE_OUT.join(", ")})`;

let hidden = read();
const listeners = new Set<() => void>();

function read(): boolean {
  try {
    return localStorage.getItem(KEY) === "hidden";
  } catch {
    return false;
  }
}

function set(next: boolean) {
  hidden = next;
  try {
    if (next) localStorage.setItem(KEY, "hidden");
    else localStorage.removeItem(KEY);
  } catch {
    // Private windows may refuse storage: the sidebar still toggles, for this visit.
  }
  listeners.forEach((l) => l());
}

export function useSidebarHidden(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => hidden,
    () => false,
  );
}

/** The two panes the shell marks (AppShell.tsx). */
const panes = () => ({
  sidebar: document.querySelector<HTMLElement>("[data-pane='sidebar']"),
  page: document.querySelector<HTMLElement>("[data-pane='page']"),
});

export function toggleSidebar(viaKeyboard: boolean): void {
  const { sidebar, page } = panes();
  const next = !hidden;
  if (!sidebar || !page) return set(next);
  // Where each pane is seen now (mid-slide included), before the layout changes.
  const width = sidebar.getBoundingClientRect().width;
  const pageFrom = page.getBoundingClientRect().left;
  // A hidden sidebar keeps its place in the layout, out of sight: it's seen past the window's edge.
  const sliding = sidebar.getAnimations().length > 0;
  const sidebarFrom = sidebar.getBoundingClientRect().left - (hidden && !sliding ? width : 0);
  for (const el of [sidebar, page]) el.getAnimations().forEach((a) => a.cancel());
  // Focus inside a sidebar that's going away moves to the page.
  if (next && sidebar.contains(document.activeElement)) document.querySelector<HTMLElement>("main")?.focus({ preventScroll: true });
  flushSync(() => set(next));
  if (viaKeyboard || width === 0) return;

  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    sidebar.animate(next ? [{ opacity: 1, visibility: "visible" }, { opacity: 0, visibility: "visible" }] : [{ opacity: 0 }, { opacity: 1 }], { duration: FADE_MS, easing: EASE });
    return;
  }
  const options = { duration: next ? HIDE_MS : SHOW_MS, easing: EASE };
  // The page from where it was to where it now lays out.
  const dx = pageFrom - page.getBoundingClientRect().left;
  if (Math.abs(dx) > 0.5) page.animate([{ transform: `translateX(${dx}px)` }, { transform: "none" }], options);
  // The sidebar from where it was: out past the window's edge when hiding (held visible until it's gone), in to its place when showing.
  const sx = sidebarFrom - sidebar.getBoundingClientRect().left;
  sidebar.animate(
    next
      ? [
          { transform: `translateX(${sx}px)`, visibility: "visible" },
          { transform: `translateX(${-width}px)`, visibility: "visible" },
        ]
      : [{ transform: `translateX(${sx}px)` }, { transform: "none" }],
    options,
  );
}

/** ⌘\ (Ctrl+\) shows or hides the sidebar, beside a page only. */
export function useSidebarKeys(split: boolean): void {
  useEffect(() => {
    if (!split) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "\\" || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.repeat || event.defaultPrevented) return;
      event.preventDefault();
      toggleSidebar(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [split]);
}
