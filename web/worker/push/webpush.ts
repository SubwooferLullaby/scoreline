/**
 * Web Push on WebCrypto, no library: a message encrypted to one browser
 * (RFC 8291, over RFC 8188's aes128gcm), signed as this server's (VAPID,
 * RFC 8292), and handed to that browser's push service (RFC 8030).
 *
 * Only the browser can read a message: its push service (Google, Mozilla,
 * Apple, Microsoft) carries it encrypted. test/worker/webpush.test.ts runs
 * RFC 8291's own example and decrypts what this sends.
 */

type Bytes = Uint8Array<ArrayBuffer>;

const utf8 = (text: string): Bytes => new TextEncoder().encode(text) as Bytes;

export function fromBase64url(text: string): Bytes {
  const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/").replace(/=+$/, ""));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

export function toBase64url(bytes: Uint8Array | ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function concat(...parts: readonly Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

// MARK: - Encryption (RFC 8291)

/** What a browser gives to be written to: its public key and a shared secret, base64url. */
export interface Recipient {
  readonly p256dh: string;
  readonly auth: string;
}

const ECDH = { name: "ECDH", namedCurve: "P-256" } as const;
/** One record holds the whole message (push services take 4096 bytes at most). */
const RECORD_SIZE = 4096;
const HEADER = 86;
const TAG = 16;
export const MAX_PLAINTEXT = RECORD_SIZE - HEADER - TAG - 1;

async function hkdf(secret: Bytes, salt: Bytes, info: Bytes, length: number): Promise<Bytes> {
  const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8));
}

/** A recipient's keys, checked: a point on P-256 (65 bytes, uncompressed) and 16 bytes. Throws otherwise. */
export async function readRecipient(to: Recipient): Promise<{ publicKey: CryptoKey; raw: Bytes; auth: Bytes }> {
  const raw = fromBase64url(to.p256dh);
  const auth = fromBase64url(to.auth);
  if (raw.length !== 65 || raw[0] !== 4 || auth.length !== 16) throw new Error("Not a push subscription's keys");
  return { publicKey: await crypto.subtle.importKey("raw", raw, ECDH, false, []), raw, auth };
}

/** The body to post for one browser. Every message has its own key pair and salt; only the RFC's example passes them. */
export async function encrypt(plaintext: Uint8Array, to: Recipient, fixed?: { sender: CryptoKeyPair; salt: Bytes }): Promise<Bytes> {
  if (plaintext.length > MAX_PLAINTEXT) throw new Error("Too long for a push message");
  const recipient = await readRecipient(to);
  const sender = fixed?.sender ?? ((await crypto.subtle.generateKey(ECDH, true, ["deriveBits"])) as CryptoKeyPair);
  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const senderPublic = new Uint8Array((await crypto.subtle.exportKey("raw", sender.publicKey)) as ArrayBuffer);
  // The runtime's types call the peer's key `$public`; the runtime itself takes the standard name.
  const agreement = { name: "ECDH", public: recipient.publicKey } as unknown as Parameters<SubtleCrypto["deriveBits"]>[0];
  const shared = new Uint8Array(await crypto.subtle.deriveBits(agreement, sender.privateKey, 256));
  const ikm = await hkdf(shared, recipient.auth, concat(utf8("WebPush: info\0"), recipient.raw, senderPublic), 32);
  const [cek, nonce] = await Promise.all([hkdf(ikm, salt, utf8("Content-Encoding: aes128gcm\0"), 16), hkdf(ikm, salt, utf8("Content-Encoding: nonce\0"), 12)]);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  // 0x02 ends the last (only) record.
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, concat(plaintext, Uint8Array.of(2))));
  const size = new Uint8Array(4);
  new DataView(size.buffer).setUint32(0, RECORD_SIZE);
  return concat(salt, size, Uint8Array.of(senderPublic.length), senderPublic, sealed);
}

// MARK: - Who's sending (VAPID, RFC 8292)

export interface VapidKeys {
  /** The public key as browsers take it (65 bytes, base64url). */
  readonly publicKey: string;
  /** The private key's 32 bytes, base64url. */
  readonly privateKey: string;
}

export interface Vapid {
  readonly publicKey: string;
  /** The Authorization header for a push service. */
  authorization(endpoint: string, now: number): Promise<string>;
}

const HOUR = 3_600_000;

/** `subject`: whom a push service can reach about this server, a URL. Throws when the two keys aren't a pair. */
export async function vapid(keys: VapidKeys, subject: string): Promise<Vapid> {
  const point = fromBase64url(keys.publicKey);
  if (point.length !== 65 || point[0] !== 4) throw new Error("VAPID_PUBLIC_KEY isn't a P-256 public key");
  const algorithm = { name: "ECDSA", namedCurve: "P-256" } as const;
  const jwk = { kty: "EC", crv: "P-256", x: toBase64url(point.slice(1, 33)), y: toBase64url(point.slice(33)) };
  const signing = await crypto.subtle.importKey("jwk", { ...jwk, d: keys.privateKey }, algorithm, false, ["sign"]);
  const hash = { name: "ECDSA", hash: "SHA-256" } as const;
  // A private key beside another pair's public one can import; only a signature tells.
  const probe = utf8("scoreline");
  const verifying = await crypto.subtle.importKey("jwk", jwk, algorithm, false, ["verify"]);
  if (!(await crypto.subtle.verify(hash, verifying, await crypto.subtle.sign(hash, signing, probe), probe))) throw new Error("The VAPID keys aren't a pair");

  // One token per push service, good for hours (the RFC allows 24), so a goal signs once and not once a phone.
  const tokens = new Map<string, { header: string; until: number }>();
  return {
    publicKey: keys.publicKey,
    async authorization(endpoint, now) {
      const audience = new URL(endpoint).origin;
      const kept = tokens.get(audience);
      if (kept && kept.until > now) return kept.header;
      const part = (value: object) => toBase64url(utf8(JSON.stringify(value)));
      const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: audience, exp: Math.floor((now + 12 * HOUR) / 1000), sub: subject })}`;
      const signature = await crypto.subtle.sign(hash, signing, utf8(unsigned));
      const header = `vapid t=${unsigned}.${toBase64url(signature)}, k=${keys.publicKey}`;
      tokens.set(audience, { header, until: now + 11 * HOUR });
      return header;
    },
  };
}

// MARK: - Push services

/**
 * The push services browsers use. The Worker posts to an address a visitor
 * gave it, so it takes only these: anything else could aim it at someone.
 */
const SERVICES: readonly RegExp[] = [
  /^fcm\.googleapis\.com$/, // Chrome, Brave, Opera, Samsung Internet
  /^([a-z0-9-]+\.)*push\.services\.mozilla\.com$/, // Firefox
  /^([a-z0-9-]+\.)*push\.apple\.com$/, // Safari
  /^([a-z0-9-]+\.)*notify\.windows\.com$/, // Edge
];
const MAX_ENDPOINT = 1024;

/** An https address at a known push service. In development, the test's own on localhost too. */
export function isPushEndpoint(value: unknown, dev = false): value is string {
  if (typeof value !== "string" || value.length > MAX_ENDPOINT) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  if (dev && url.protocol === "http:" && url.hostname === "localhost") return true;
  return url.protocol === "https:" && url.port === "" && SERVICES.some((s) => s.test(url.hostname));
}

export interface Delivery {
  readonly to: Recipient & { readonly endpoint: string };
  readonly payload: Uint8Array;
  /** Seconds the push service holds it for a phone that's off. */
  readonly ttl: number;
  /** While undelivered, a newer message with the same topic replaces it. */
  readonly topic: string;
}

const SEND_TIMEOUT_MS = 10_000;

/** Encrypts and signs one message, ready to post: `post` makes the request at once. */
export async function prepare({ to, payload, ttl, topic }: Delivery, as: Vapid, now: number): Promise<{ post(): Promise<number> }> {
  const [body, authorization] = await Promise.all([encrypt(payload, to), as.authorization(to.endpoint, now)]);
  return {
    /** The push service's status: 201 taken, 404 or 410 the subscription is over. Throws when it can't be reached. */
    async post() {
      const response = await fetch(to.endpoint, {
        method: "POST",
        headers: {
          Authorization: authorization,
          "Content-Encoding": "aes128gcm",
          "Content-Type": "application/octet-stream",
          TTL: String(ttl),
          // Scores are for now: a dozing phone is woken for one.
          Urgency: "high",
          Topic: topic.replace(/[^\w-]/g, "").slice(0, 32),
        },
        body,
        // Only ever to the address that was checked.
        redirect: "manual",
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      await response.body?.cancel();
      return response.status;
    },
  };
}
