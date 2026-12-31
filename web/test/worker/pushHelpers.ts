/**
 * A browser and its push service, for the push tests: a subscription with
 * real keys, and the other end of RFC 8291, written apart from the Worker's
 * so the two check each other.
 */
import { fromBase64url, toBase64url } from "../../worker/push/webpush";

export interface FakeBrowser {
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
  /** What a push says, as this browser would read it. Throws on one meant for another. */
  open(body: Uint8Array): Promise<string>;
}

const HMAC = { name: "HMAC", hash: "SHA-256" } as const;
const bytes = (text: string) => new TextEncoder().encode(text);

async function hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", key as BufferSource, HMAC, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data as BufferSource));
}
const join = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((p) => [...p]));

export async function fakeBrowser(endpoint: string): Promise<FakeBrowser> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
  const raw = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return {
    endpoint,
    p256dh: toBase64url(raw),
    auth: toBase64url(auth),
    async open(body) {
      const salt = body.slice(0, 16);
      const size = new DataView(body.buffer, body.byteOffset + 16, 4).getUint32(0);
      const length = body[20]!;
      const sender = body.slice(21, 21 + length);
      if (body.length > size) throw new Error("More than one record");
      const peer = await crypto.subtle.importKey("raw", sender as BufferSource, { name: "ECDH", namedCurve: "P-256" }, false, []);
      const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: peer } as unknown as Parameters<SubtleCrypto["deriveBits"]>[0], pair.privateKey, 256));
      const one = Uint8Array.of(1);
      const ikm = await hmac(await hmac(auth, shared), join(bytes("WebPush: info\0"), raw, sender, one));
      const prk = await hmac(salt, ikm);
      const cek = (await hmac(prk, join(bytes("Content-Encoding: aes128gcm\0"), one))).slice(0, 16);
      const nonce = (await hmac(prk, join(bytes("Content-Encoding: nonce\0"), one))).slice(0, 12);
      const key = await crypto.subtle.importKey("raw", cek as BufferSource, "AES-GCM", false, ["decrypt"]);
      const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce as BufferSource }, key, body.slice(21 + length) as BufferSource));
      const end = plain.lastIndexOf(2);
      return new TextDecoder().decode(plain.slice(0, end));
    },
  };
}

/** Checks a `vapid` header as a push service does; its claims. */
export async function readVapid(header: string): Promise<{ aud: string; exp: number; sub: string; key: string }> {
  const match = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header);
  if (!match) throw new Error(`Not a vapid header: ${header}`);
  const [, head, claims, signature, key] = match as unknown as [string, string, string, string, string];
  const publicKey = await crypto.subtle.importKey("raw", fromBase64url(key), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  const good = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, publicKey, fromBase64url(signature), bytes(`${head}.${claims}`));
  if (!good) throw new Error("Bad signature");
  return { ...(JSON.parse(new TextDecoder().decode(fromBase64url(claims))) as { aud: string; exp: number; sub: string }), key };
}
