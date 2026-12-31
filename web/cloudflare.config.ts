import { bindings, defineConfig, exports, triggers } from "cf/config";
import * as entrypoint from "./worker/index.ts" with { type: "cf-worker" };

// Scoreline for the web: the React app as static assets, plus a Worker that
// decides every page (worker/gate.ts: the landing when signed out, the app
// when signed in), runs accounts (Better Auth on D1, worker/auth.ts) and
// proxies and caches the sports feeds (worker/proxy.ts).
//
// No accountId here on purpose: the repo is public, and the account is
// chosen at deploy time.
export default defineConfig({
	worker: {
		name: "scoreline-web",
		compatibilityDate: "2026-10-26",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint,
		// On the owner's personal account's zone (Cloudflare Registrar). www redirects to the apex.
		domains: ["scoreline.fyi", "www.scoreline.fyi"],
		// The old address stays up so its links still work: it answers a 301 to SITE_URL.
		workersDev: true,
		env: {
			// The static assets: the app's index.html, the landing and legal pages, the hashed bundles.
			ASSETS: bindings.assets(),
			// Accounts, sessions, passkeys, synced settings and first-party analytics (migrations/). Created by
			// name on the owner's personal account; deploy resolves the name.
			DB: bindings.d1({ name: "scoreline" }),
			// Signs session cookies and the cookie cache. `cf workers secrets update BETTER_AUTH_SECRET`;
			// locally `.dev.vars` (see .dev.vars.example), or a fixed development secret.
			BETTER_AUTH_SECRET: bindings.secret(),
			// "on": the app is behind sign-in (docs/LAUNCH.md). "off": anyone gets the app.
			REQUIRE_SIGN_IN: bindings.text("on"),
			// The site's origin. Every other host (workers.dev, www) answers a 301 here
			// (worker/index.ts `elsewhere`); localhost is exempt, so development runs as is.
			SITE_URL: bindings.text("https://scoreline.fyi"),
			// Per session on /api/* (the app polls: generous), and per client on /api/auth/*.
			// Namespace IDs are the account's own numbers for these limiters.
			API_LIMITER: bindings.rateLimit({ namespace: "7301", simple: { limit: 600, period: 60 } }),
			// (Sign-up is two requests, and a campus or a phone network shares an address.)
			AUTH_LIMITER: bindings.rateLimit({ namespace: "7302", simple: { limit: 60, period: 60 } }),
			// Analytics batches per account or client, and counted landing visits per client: what a stranger can write to D1.
			EVENTS_LIMITER: bindings.rateLimit({ namespace: "7303", simple: { limit: 60, period: 60 } }),
			// Push alerts (worker/push): the public half of this server's VAPID keys. Its private half is the secret
			// VAPID_PRIVATE_KEY (`node scripts/vapid-keys.mjs` makes both). Empty, or no secret: push is off, and the
			// app keeps to alerts from an open tab.
			VAPID_PUBLIC_KEY: bindings.text("BAjZNuiVSJwIKR-crK2E8vWSVL2chQG8eG6o-XpzCmUmqot9RWLMtbUJy6ORPFfEwzw8DPKpihGJFJ-LhsrVT7g"),
			// Who sees /admin: comma-separated emails and user IDs, set as secrets
			// at deploy time (never in the repo). worker/analytics.ts `isAdmin`.
			ADMIN_EMAILS: bindings.secret(),
			ADMIN_USER_IDS: bindings.secret(),
		},
		// Push alerts: which scoreboards are due, what changed, whom to tell. One small read when nothing is.
		triggers: [triggers.scheduled({ schedule: "* * * * *" })],
		assets: {
			// A file that isn't there is a 404. The app's routes (/game/123, /settings…) are the Worker's: it
			// answers them with index.html by name (worker/pages.ts), and React Router takes it from there.
			notFoundHandling: "none",
			// The Worker asks for pages by their file names (pages/landing.html), never redirected.
			htmlHandling: "none",
			// Files first, the Worker for everything that isn't one: a visit loads dozens of hashed
			// bundles, and a file the asset layer serves itself is free and unlimited, where every
			// Worker request counts against the plan. A bundle this deploy doesn't have isn't a file,
			// so the Worker answers its 404 (worker/index.ts `asset`): the asset layer's own would carry
			// public/_headers' year of caching, and a browser would never ask for it again.
			// The built pages are files too, so the Worker is asked first for them: it decides before
			// any HTML goes out, and a signed-out visitor never gets the app's shell.
			runWorkerFirst: ["/", "/index.html", "/pages/*", "/api/*"],
		},
		// Workers Caching sits in front of the proxy only. The default entrypoint
		// is the gate and must run on every request (a cached answer would skip
		// the session check), so it stays uncached; it hands allowed /api/*
		// requests to the `Proxy` entrypoint (worker/index.ts) through
		// ctx.exports, whose cache collapses bursts of identical polls and works on
		// workers.dev, where the Cache API inside the proxy is a no-op. The
		// proxy's CDN-Cache-Control sets each response's lifetime.
		exports: {
			Proxy: exports.worker({ cache: { enabled: true } }),
		},
		observability: {
			enabled: true,
			// Only what the Worker logs itself. Invocation logs and traces keep each request's address,
			// user agent and city, and the privacy page says none are stored.
			logs: { enabled: true, invocationLogs: false },
			traces: { enabled: false },
		},
	},
});
