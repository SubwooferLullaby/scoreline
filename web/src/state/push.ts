/**
 * Push: alerts with no tab open (ARCHITECTURE.md § Push). While alerts are on
 * and the browser allows them, this browser is subscribed to the account's
 * pushes (worker/push), which public/sw.js shows; otherwise it isn't.
 *
 * - **Nobody is asked here.** Permission comes from a click on an alerts
 *   control (state/notifications.ts); this follows the setting and the
 *   permission, so turning either off, anywhere, ends it.
 * - **It repairs itself.** On every visit it checks the subscription is still
 *   the browser's, the account's and the server's key's, and makes it again
 *   if not.
 * - **One of them posts.** While `usePush()` is true the pushes tell every
 *   alert and the open tab stands aside (app/LiveServices.tsx), but for a game
 *   whose page is telling it, which posts its own at its own time
 *   (state/presented.ts): sw.js asks the page, and lets that push go.
 * - Anywhere it can't work (no service worker, an iPhone's browser tab,
 *   signed out, push off on the server), the open tab's alerts carry on.
 *
 * `scoreline.push.v1` remembers what the server was last told, so a visit
 * with nothing to change writes nothing.
 */
import { useSyncExternalStore } from "react";
import { PUSH_PATH, type PushInfo, type PushRegistration } from "../../shared/push";
import { notificationPermission, subscribePermission } from "./notifications";
import { getSettings, subscribeSettings } from "./settings";

const NOTE_KEY = "scoreline.push.v1";
/** The server hears from a browser this often, so it knows which are still in use. */
const TELL_AGAIN = 24 * 3_600_000;
/** A tab left open checks this often, on coming back to it. */
const CHECK_AGAIN = 6 * 3_600_000;

interface Note {
  readonly user: string;
  readonly endpoint: string;
  readonly at: number;
}

function readNote(): Note | null {
  try {
    const raw = JSON.parse(globalThis.localStorage?.getItem(NOTE_KEY) ?? "null") as Partial<Note> | null;
    return raw && typeof raw.user === "string" && typeof raw.endpoint === "string" && typeof raw.at === "number" ? (raw as Note) : null;
  } catch {
    return null;
  }
}

let note = readNote();
const listeners = new Set<() => void>();

function remember(next: Note | null): void {
  note = next;
  try {
    if (next) localStorage.setItem(NOTE_KEY, JSON.stringify(next));
    else localStorage.removeItem(NOTE_KEY);
  } catch {
    // Storage blocked: it holds for this page.
  }
  for (const l of [...listeners]) l();
}

/** Whether pushes bring this browser's alerts. */
export const isPushOn = (): boolean => note != null;

export function usePush(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    isPushOn,
    () => false,
  );
}

// MARK: - The server

function call(method: "GET" | "PUT" | "DELETE", body?: PushRegistration | { readonly endpoint: string }): Promise<Response> {
  return fetch(PUSH_PATH, {
    method,
    credentials: "same-origin",
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
    headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body && JSON.stringify(body),
  });
}

// MARK: - The browser

const canPush = () => "serviceWorker" in navigator && "PushManager" in window;

const toBase64url = (buffer: ArrayBuffer | null) => (buffer ? btoa(String.fromCharCode(...new Uint8Array(buffer))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "") : "");
const fromBase64url = (text: string) => Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));

async function subscription(push: PushManager, current: PushSubscription | null, key: string): Promise<PushSubscription> {
  if (current && toBase64url(current.options.applicationServerKey) === key) return current;
  // Made for another key: the server can't use it.
  await current?.unsubscribe();
  return push.subscribe({ userVisibleOnly: true, applicationServerKey: fromBase64url(key) });
}

async function sync(): Promise<void> {
  if (!canPush()) return remember(null);
  // Production registers it after load (main.tsx); development has none, and this waits for good.
  const { pushManager: push } = await navigator.serviceWorker.ready;
  const current = await push.getSubscription();
  if (!wanted()) return current || note ? end(current) : undefined;

  const answer = await call("GET");
  if (!answer.ok) {
    void answer.body?.cancel();
    // Signed out. Any other failure: as it was, until the next check.
    if (answer.status === 401) {
      await current?.unsubscribe();
      remember(null);
    }
    return;
  }
  const { user, key } = (await answer.json()) as PushInfo;
  if (!key) return remember(null);
  let mine: PushSubscription;
  try {
    mine = await subscription(push, current, key);
  } catch {
    // This browser won't (Brave with its push service off, a private window): the open tab's alerts it is.
    return remember(null);
  }
  const { endpoint } = mine;
  if (note?.user === user && note.endpoint === endpoint && Date.now() - note.at < TELL_AGAIN) return;
  const keys = { p256dh: toBase64url(mine.getKey("p256dh")), auth: toBase64url(mine.getKey("auth")) };
  const told = await call("PUT", { endpoint, keys, ...(note && note.endpoint !== endpoint ? { replaces: note.endpoint } : {}) });
  void told.body?.cancel();
  // Alerts may have been turned off while it was on its way.
  if (!wanted()) return end(mine);
  if (told.ok) remember({ user, endpoint, at: Date.now() });
  else if (told.status < 500 || told.status === 503) remember(null);
}

async function end(current: PushSubscription | null): Promise<void> {
  const endpoint = current?.endpoint ?? note?.endpoint;
  remember(null);
  // Either half is enough to end it: the server drops a browser whose address no longer answers.
  await Promise.allSettled([endpoint ? call("DELETE", { endpoint }).then((r) => r.body?.cancel()) : null, current?.unsubscribe()]);
}

// MARK: - Following the setting

const wanted = () => !left && getSettings().notifyFollowed && notificationPermission() === "granted";

let started = false;
let left = false;
let was = false;
let checkedAt = 0;
let running: Promise<void> = Promise.resolve();

function check(): void {
  if (left) return;
  const now = wanted();
  if (now === was && Date.now() - checkedAt < CHECK_AGAIN) return;
  was = now;
  checkedAt = Date.now();
  running = running.then(sync).catch(() => {
    // Offline, or the server didn't answer: again on coming back to the tab.
    checkedAt = 0;
  });
}

/** Starts following once per page (src/main.tsx, after load). */
export function startPush(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  subscribeSettings(check);
  subscribePermission(check);
  // Another tab's news.
  window.addEventListener("storage", (event) => {
    if (event.key !== NOTE_KEY) return;
    note = readNote();
    for (const l of [...listeners]) l();
  });
  was = !wanted();
  check();
}

/** Sign Out and Delete Account (state/account.ts), while the session still answers: this browser hears no more. Never holds them up for long. */
export async function leavePush(): Promise<void> {
  left = true;
  if (!canPush()) return remember(null);
  const ending = (async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    const current = (await registration?.pushManager.getSubscription()) ?? null;
    if (current || note) await end(current);
  })().catch(() => {});
  await Promise.race([ending, new Promise((done) => setTimeout(done, 4_000))]);
}
