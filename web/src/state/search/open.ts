/**
 * Whether the universal search is open, for the whole app: ⌘K, "/", the
 * header's Search button and the hotkeys all open the same palette
 * (features/search). Tiny, so the shell carries it without the palette's
 * code, which loads when the browser is idle or on intent (`preloadSearch`).
 */
import { useSyncExternalStore } from "react";

let open = false;
/** What was typed when it opened ("/" opens empty; a page may open it with a query). */
let initial = "";
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function openSearch(query = ""): void {
  initial = query;
  if (open) return emit();
  open = true;
  emit();
}

export function closeSearch(): void {
  if (!open) return;
  open = false;
  emit();
}

export function useSearchOpen(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => open,
    () => false,
  );
}

export const initialQuery = () => initial;

let loading: Promise<unknown> | null = null;
/** The palette's code, fetched ahead of the first open (idle, or hovering Search). */
export function preloadSearch(): Promise<unknown> {
  loading ??= import("../../features/search/SearchPalette");
  return loading;
}
