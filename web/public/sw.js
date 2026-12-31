/*
 * Scoreline's service worker: a minimal offline shell, and the hand-off for
 * notification clicks. Scores are never cached here: every /api/ request
 * goes to the network (the Worker and the browser's HTTP cache already hold
 * each kind of data for as long as it stays true).
 *
 * - Pages: network first; offline, the last good app shell (index.html), so
 *   the app opens and says it can't connect instead of the browser's error.
 *   Only the app's shell is kept: the Worker marks each page
 *   (`X-Scoreline-Page`, worker/headers.ts), and a page that isn't the app
 *   (the landing, a redirect to it, the legal pages) is never stored. The
 *   landing or a redirect to it means signed out: the kept shell is dropped,
 *   so a signed-out visitor offline never gets the app. Sign Out and Delete
 *   Account drop it too (src/state/account.ts).
 * - /assets/ (hashed, immutable) and the icons: cache first, filled as they
 *   load. The shell's own assets are fetched on install.
 * - A push (worker/push) is shown as an alert, unless the game's own page is
 *   open, visible and telling it: that page posts its own, when it gets there.
 * - A clicked alert focuses an open Scoreline tab and asks it to open the
 *   game (it navigates in place), or opens a new window on the game.
 */
const SHELL = "scoreline-shell-v2";
const ASSETS = "scoreline-assets-v1";
// More files than one build has (about 210): the shell's own are the oldest kept, so a smaller number
// dropped them first, and the app then opened blank offline.
const KEEP_ASSETS = 320;

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL);
      const response = await fetch("/", { cache: "no-cache" });
      if (!isAppShell(response)) return;
      await cache.put("/", response.clone());
      // The scripts and styles the shell loads first, so it opens offline.
      const html = await response.text();
      const urls = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
      const assets = await caches.open(ASSETS);
      await Promise.all([...urls, "/icon-192.png", "/icon-64.png", "/manifest.webmanifest"].map((url) => assets.add(url).catch(() => {})));
    })(),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key !== SHELL && key !== ASSETS) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

/** The app's own index.html, as the Worker serves it to a signed-in visitor. */
function isAppShell(response) {
  return response.ok && response.type === "basic" && response.headers.get("X-Scoreline-Page") === "app";
}

/** Signed out: the landing, or a redirect to it (a navigation's redirect comes back opaque). */
function isSignedOut(response) {
  return response.headers.get("X-Scoreline-Page") === "landing" || response.type === "opaqueredirect" || response.redirected;
}

async function trim(cache) {
  const keys = await cache.keys();
  for (const request of keys.slice(0, Math.max(0, keys.length - KEEP_ASSETS))) await cache.delete(request);
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;

  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request);
          // The site itself is failing or over a limit: the app opens from its shell and says it can't connect.
          if (response.status >= 500 || response.status === 429) return (await caches.match("/")) ?? response;
          if (isAppShell(response)) {
            const cache = await caches.open(SHELL);
            await cache.put("/", response.clone());
          } else if (isSignedOut(response)) {
            await caches.delete(SHELL);
          }
          return response;
        } catch {
          return (await caches.match("/")) ?? Response.error();
        }
      })(),
    );
    return;
  }

  if (url.pathname.startsWith("/assets/") || /^\/(icon-[\w-]+\.png|apple-touch-icon\.png|manifest\.webmanifest)$/.test(url.pathname)) {
    event.respondWith(
      (async () => {
        const hit = await caches.match(request);
        if (hit) return hit;
        const response = await fetch(request);
        if (response.ok) {
          const cache = await caches.open(ASSETS);
          await cache.put(request, response.clone());
          void trim(cache);
        }
        return response;
      })(),
    );
  }
});

/** Whether a page in view is telling this game (src/app/LiveServices.tsx answers). */
async function beingTold(tag) {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const answers = windows
    .filter((c) => c.visibilityState === "visible")
    .map(
      (c) =>
        new Promise((resolve) => {
          const { port1, port2 } = new MessageChannel();
          port1.onmessage = (event) => resolve(event.data === true);
          setTimeout(() => resolve(false), 500);
          c.postMessage({ type: "telling", tag }, [port2]);
        }),
    );
  return (await Promise.all(answers)).includes(true);
}

// The message is shared/push.ts's PushMessage.
self.addEventListener("push", (event) => {
  event.waitUntil(
    (async () => {
      let message = null;
      try {
        message = event.data.json();
      } catch {
        // Not one of ours to read; a push still has to show something.
      }
      const { title = "Scoreline", body = "", tag = "scoreline", path = "/" } = message ?? {};
      if (await beingTold(tag)) return;
      // The page said it just before it went out of view: shown again (a push must show something), without a sound.
      const there = await self.registration.getNotifications({ tag });
      const renotify = !there.some((n) => n.title === title && n.body === body);
      await self.registration.showNotification(title, { body, tag, renotify, silent: !renotify, icon: "/icon-192.png", data: { path } });
    })(),
  );
});

// The browser changed this subscription's address: tell the server, so alerts go on without a visit.
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      const old = event.oldSubscription;
      const next = event.newSubscription ?? (old && (await self.registration.pushManager.subscribe(old.options)));
      if (!next) return;
      const { endpoint, keys } = next.toJSON();
      await fetch("/api/me/push", {
        method: "PUT",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint, keys, ...(old ? { replaces: old.endpoint } : {}) }),
      });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const path = typeof event.notification.data?.path === "string" && event.notification.data.path.startsWith("/") ? event.notification.data.path : "/";
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const tab = windows.find((c) => new URL(c.url).origin === self.location.origin);
      if (tab) {
        await tab.focus();
        tab.postMessage({ type: "open", path });
        return;
      }
      await self.clients.openWindow(path);
    })(),
  );
});
