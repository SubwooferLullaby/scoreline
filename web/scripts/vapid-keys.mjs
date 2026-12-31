/**
 * Push alerts' keys (worker/push): makes this server's VAPID pair, stores the
 * private half as the Worker's secret VAPID_PRIVATE_KEY, and prints the public
 * half for cloudflare.config.ts. The private half is never printed or written
 * to disk. Run it once: new keys end every subscription made with the old
 * ones, and each browser subscribes again on its next visit.
 *
 *     CLOUDFLARE_ACCOUNT_ID=<id> node scripts/vapid-keys.mjs
 */
import { spawnSync } from "node:child_process";

if (!process.env.CLOUDFLARE_ACCOUNT_ID) {
  console.error("Set CLOUDFLARE_ACCOUNT_ID (the private notes have it).");
  process.exit(1);
}

const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const publicKey = Buffer.from(await crypto.subtle.exportKey("raw", pair.publicKey)).toString("base64url");
const { d } = await crypto.subtle.exportKey("jwk", pair.privateKey);

const NODE_OPTIONS = "--experimental-strip-types --disable-warning=ExperimentalWarning";
const stored = spawnSync("pnpm", ["exec", "cf", "workers", "secrets", "update", "VAPID_PRIVATE_KEY", "--worker", "scoreline-web", "--type", "secret_text", "--text", d], {
  env: { ...process.env, NODE_OPTIONS },
  stdio: ["inherit", "pipe", "pipe"],
  encoding: "utf8",
});
if (stored.status !== 0) {
  // The command's own words, without the key should it have quoted it.
  console.error(`${stored.stdout}${stored.stderr}`.replaceAll(d, "<key>"));
  console.error("The secret wasn't stored; nothing has changed.");
  process.exit(1);
}
console.log(`VAPID_PRIVATE_KEY is stored. In cloudflare.config.ts:\n\n\tVAPID_PUBLIC_KEY: bindings.text("${publicKey}"),\n\nThen commit that line and deploy.`);
