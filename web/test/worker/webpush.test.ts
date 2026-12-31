/**
 * Web Push's encryption and signature (worker/push/webpush.ts): RFC 8291's
 * own example byte for byte, a message only its browser can open, a VAPID
 * header a push service accepts, and the addresses the Worker will post to.
 */
import { describe, expect, it } from "vitest";
import { encrypt, fromBase64url, isPushEndpoint, MAX_PLAINTEXT, toBase64url, vapid, type VapidKeys } from "../../worker/push/webpush";
import { fakeBrowser, readVapid } from "./pushHelpers";

const text = (s: string) => new TextEncoder().encode(s);

async function vapidPair(): Promise<VapidKeys> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
  return { publicKey: toBase64url((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer), privateKey: jwk.d! };
}

describe("encryption (RFC 8291)", () => {
  it("makes the RFC's example (section 5, appendix A)", async () => {
    const publicKey = fromBase64url("BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8");
    const jwk = { kty: "EC", crv: "P-256", x: toBase64url(publicKey.slice(1, 33)), y: toBase64url(publicKey.slice(33)) };
    const curve = { name: "ECDH", namedCurve: "P-256" };
    const sender = {
      publicKey: await crypto.subtle.importKey("raw", publicKey, curve, true, []),
      privateKey: await crypto.subtle.importKey("jwk", { ...jwk, d: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw" }, curve, false, ["deriveBits"]),
    };
    const body = await encrypt(
      text("When I grow up, I want to be a watermelon"),
      { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" },
      { sender, salt: fromBase64url("DGv6ra1nlYgDCS1FRnbzlw") },
    );
    expect(toBase64url(body)).toBe(
      "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
    );
  });

  it("only its browser can read it, and no two are alike", async () => {
    const [me, someoneElse] = await Promise.all([fakeBrowser("https://fcm.googleapis.com/a"), fakeBrowser("https://fcm.googleapis.com/b")]);
    const say = "Arsenal 2–1 Chelsea · Goal ⚽";
    const [one, two] = await Promise.all([encrypt(text(say), me), encrypt(text(say), me)]);
    expect(await me.open(one)).toBe(say);
    expect(await me.open(two)).toBe(say);
    expect(toBase64url(one)).not.toBe(toBase64url(two));
    await expect(someoneElse.open(one)).rejects.toThrow();
  });

  it("fills a record and no more", async () => {
    const me = await fakeBrowser("https://fcm.googleapis.com/a");
    expect((await encrypt(new Uint8Array(MAX_PLAINTEXT), me)).length).toBe(4096);
    await expect(encrypt(new Uint8Array(MAX_PLAINTEXT + 1), me)).rejects.toThrow();
  });

  it("refuses keys that aren't a browser's", async () => {
    const { p256dh, auth } = await fakeBrowser("https://fcm.googleapis.com/a");
    const offCurve = toBase64url(Uint8Array.from({ length: 65 }, (_, i) => (i === 0 ? 4 : 7)));
    for (const bad of [{ p256dh: "", auth }, { p256dh, auth: "short" }, { p256dh: offCurve, auth }]) await expect(encrypt(text("x"), bad)).rejects.toThrow();
  });
});

describe("the server's signature (RFC 8292)", () => {
  it("names the push service, us and when it ends, signed; one token a service", async () => {
    const keys = await vapidPair();
    const as = await vapid(keys, "https://scoreline.fyi");
    const now = Date.UTC(2026, 11, 31);
    const header = await as.authorization("https://fcm.googleapis.com/fcm/send/abc", now);
    const claims = await readVapid(header);
    expect(claims).toMatchObject({ aud: "https://fcm.googleapis.com", sub: "https://scoreline.fyi", key: keys.publicKey });
    expect(claims.exp * 1000).toBeGreaterThan(now);
    expect(claims.exp * 1000).toBeLessThanOrEqual(now + 24 * 3_600_000);
    expect(await as.authorization("https://fcm.googleapis.com/fcm/send/other", now + 60_000)).toBe(header);
    expect((await readVapid(await as.authorization("https://web.push.apple.com/x", now))).aud).toBe("https://web.push.apple.com");
    // Renewed before it ends.
    expect(await as.authorization("https://fcm.googleapis.com/fcm/send/abc", now + 11.5 * 3_600_000)).not.toBe(header);
  });

  it("refuses two keys that aren't a pair", async () => {
    const [a, b] = await Promise.all([vapidPair(), vapidPair()]);
    await expect(vapid({ publicKey: a.publicKey, privateKey: b.privateKey }, "https://scoreline.fyi")).rejects.toThrow();
    await expect(vapid({ publicKey: "nope", privateKey: a.privateKey }, "https://scoreline.fyi")).rejects.toThrow();
  });
});

describe("where the Worker will post", () => {
  it("to the browsers' push services", () => {
    for (const url of [
      "https://fcm.googleapis.com/fcm/send/abc:def",
      "https://updates.push.services.mozilla.com/wpush/v2/gAAA",
      "https://web.push.apple.com/QGuQ",
      "https://wns2-by3p.notify.windows.com/w/?token=BQYAAA",
    ])
      expect(isPushEndpoint(url), url).toBe(true);
  });

  it("and nowhere else", () => {
    for (const url of [
      "http://fcm.googleapis.com/fcm/send/abc",
      "https://fcm.googleapis.com:8443/x",
      "https://user:pass@fcm.googleapis.com/x",
      "https://fcm.googleapis.com.evil.example/x",
      "https://evil.example/fcm.googleapis.com",
      "https://evilpush.apple.com/x",
      "https://storage.googleapis.com/x",
      "https://127.0.0.1/x",
      "https://localhost/x",
      "http://localhost:5299/push/1",
      "file:///etc/passwd",
      "not a url",
      `https://fcm.googleapis.com/${"x".repeat(1100)}`,
      null,
      42,
    ])
      expect(isPushEndpoint(url), String(url)).toBe(false);
    expect(isPushEndpoint("http://localhost:5299/push/1", true)).toBe(true);
    expect(isPushEndpoint("http://169.254.169.254/latest", true)).toBe(false);
  });
});
