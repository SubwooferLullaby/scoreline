/**
 * What a provider reads through, apart from how the page does it (http.ts),
 * so the Worker's alerts (worker/push) can run the same parsers: this module
 * and theirs know nothing of the browser.
 */
export type Fetcher = (upstreamURL: string, init?: { signal?: AbortSignal }) => Promise<unknown>;

/** Resolves a path that may be relative ("/api/v1/events/1") against a base. */
export function resolveURL(path: string, base: string): string {
  return new URL(path, base).href;
}
