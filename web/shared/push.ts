/**
 * Web Push, as both sides see it: what the Worker sends (worker/push) and
 * public/sw.js shows, and the endpoint the page registers with
 * (src/state/push.ts). ARCHITECTURE.md § Push.
 */

/** A notification, before encryption. sw.js can't import this: keep the two in step. */
export interface PushMessage {
  readonly title: string;
  readonly body: string;
  /** The game: each alert replaces its last one, the open tab's too (src/data/notifier.ts). */
  readonly tag: string;
  /** The game's page, opened by a click. */
  readonly path: string;
}

/** GET: `PushInfo`. PUT `PushRegistration`. DELETE `{ endpoint }`. */
export const PUSH_PATH = "/api/me/push";

export interface PushInfo {
  readonly user: string;
  /** The server's public key (VAPID), or null while push is off. */
  readonly key: string | null;
}

export interface PushRegistration {
  readonly endpoint: string;
  readonly keys: { readonly p256dh: string; readonly auth: string };
  /** The address this one takes over from (the browser changed it). */
  readonly replaces?: string;
}
