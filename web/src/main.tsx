/**
 * Entry: styles, then the app. Everything else starts in app/App.tsx.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./design/tokens.css";
import "./design/base.css";
import { App } from "./app/App";
import { startAnalytics } from "./state/analytics";

// First-party analytics (state/analytics.ts), before the app renders. What
// was tracked as the modules loaded (the first page view) waits in its queue.
startAnalytics();

// Development only: `/?demo` replays fixtures with live games (src/data/demo.ts).
if (import.meta.env.DEV) {
  const { installDemo } = await import("./data/demo");
  installDemo();
}

/** After the page has loaded, or now if it already has: this module can run after `load` (it awaits above in development). */
function afterLoad(run: () => void) {
  if (document.readyState === "complete") run();
  else window.addEventListener("load", run, { once: true });
}

// The offline shell and notification clicks (public/sw.js). Production only:
// in development it would cache what Vite serves fresh.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  afterLoad(() => void navigator.serviceWorker.register("/sw.js").catch(() => {}));
}

// Your settings follow your account (state/settingsSync.ts): read after the first paint, never in its way.
afterLoad(() => void import("./state/settingsSync").then((m) => m.startSettingsSync()));

// Alerts with no tab open (state/push.ts): on while alerts are, wherever the browser can.
afterLoad(() => void import("./state/push").then((m) => m.startPush()));

// A page open across a deploy asks for chunks the new deploy doesn't have
// (404s, worker/index.ts): load the new version once rather than fail. The
// flag stops a loop if the chunk is missing for another reason.
window.addEventListener("vite:preloadError", (event) => {
  try {
    if (sessionStorage.getItem("scoreline:reloaded-for-chunks")) return;
    sessionStorage.setItem("scoreline:reloaded-for-chunks", "1");
  } catch {
    return;
  }
  event.preventDefault();
  location.reload();
});
window.addEventListener("load", () => setTimeout(() => {
  try {
    sessionStorage.removeItem("scoreline:reloaded-for-chunks");
  } catch {
    // Storage blocked: nothing was set.
  }
}, 10_000), { once: true });

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
