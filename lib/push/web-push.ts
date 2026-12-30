// lib/push/web-push.ts — Web Push protocol, no new dependency.
// Implements VAPID (RFC 8292, ES256 JWT) + message encryption
// (RFC 8291, aes128gcm content encoding) with node:crypto only, so
// package.json stays untouched. Server-only: VAPID_PRIVATE_KEY must
// never reach the browser (only NEXT_PUBLIC_VAPID_PUBLIC_KEY does).
//
// Env (names only; values set in Vercel per environment):
//   NEXT_PUBLIC_VAPID_PUBLIC_KEY  base64url uncompressed P-256 point
//   VAPID_PRIVATE_KEY             base64url 32-byte private scalar
//   VAPID_SUBJECT                 mailto: or https: contact URI
// Generate a pair once, e.g. `npx web-push generate-vapid-keys`
// (one-off CLI; the library is not a runtime dependency).
// Unconfigured = graceful no-op everywhere (see lib/push/send.ts).
import crypto from "node:crypto";

export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export function vapidConfig(): VapidConfig | null {
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT;
  if (!publicKey || !privateKey || !subject) return null;
  try {
    if (Buffer.from(publicKey, "base64url").length !== 65) return null;
    if (Buffer.from(privateKey, "base64url").length !== 32) return null;
  } catch {
    return null;
  }
  return { publicKey, privateKey, subject };
}

export function isPushConfigured(): boolean {
  return vapidConfig() !== null;
}

function hmac(key: Buffer, data: Buffer): Buffer {
  return crypto.createHmac("sha256", key).update(data).digest();
}

/**
 * RFC 8291 aes128gcm encryption of `payload` for one subscription.
 * `salt`/`ephemeral` are injectable only so tests can be deterministic.
 */
export function encryptPayload(
  payload: Buffer,
  p256dhB64Url: string,
  authB64Url: string,
  opts?: { salt?: Buffer; ephemeralPrivateKey?: Buffer }
): Buffer {
  const uaPublic = Buffer.from(p256dhB64Url, "base64url");
  const authSecret = Buffer.from(authB64Url, "base64url");
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) {
    throw new Error("Invalid subscription p256dh key");
  }
  const ecdh = crypto.createECDH("prime256v1");
  if (opts?.ephemeralPrivateKey) ecdh.setPrivateKey(opts.ephemeralPrivateKey);
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey(null, "uncompressed");
  const ecdhSecret = ecdh.computeSecret(uaPublic);
  const salt = opts?.salt ?? crypto.randomBytes(16);

  // IKM via HKDF(auth_secret, ecdh_secret, "WebPush: info" || ua || as)
  const prkKey = hmac(authSecret, ecdhSecret);
  const keyInfo = Buffer.concat([
    Buffer.from("WebPush: info\0", "utf8"), uaPublic, asPublic,
  ]);
  const ikm = hmac(prkKey, Buffer.concat([keyInfo, Buffer.from([1])]));

  const prk = hmac(salt, ikm);
  const cek = hmac(
    prk,
    Buffer.concat([Buffer.from("Content-Encoding: aes128gcm\0", "utf8"), Buffer.from([1])])
  ).subarray(0, 16);
  const nonce = hmac(
    prk,
    Buffer.concat([Buffer.from("Content-Encoding: nonce\0", "utf8"), Buffer.from([1])])
  ).subarray(0, 12);

  // Single record: payload + 0x02 final-record delimiter.
  const plaintext = Buffer.concat([payload, Buffer.from([2])]);
  const cipher = crypto.createCipheriv("aes-128-gcm", cek, nonce);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  const header = Buffer.alloc(16 + 4 + 1);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16); // record size
  header[20] = asPublic.length;   // key id length
  return Buffer.concat([header, asPublic, ciphertext, tag]);
}

function vapidJwt(endpoint: string, config: VapidConfig): string {
  const aud = new URL(endpoint).origin;
  const header = Buffer.from(
    JSON.stringify({ typ: "JWT", alg: "ES256" }), "utf8"
  ).toString("base64url");
  const claims = Buffer.from(
    JSON.stringify({
      aud,
      exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
      sub: config.subject,
    }),
    "utf8"
  ).toString("base64url");
  const signingInput = `${header}.${claims}`;
  const pub = Buffer.from(config.publicKey, "base64url");
  const key = crypto.createPrivateKey({
    key: {
      kty: "EC",
      crv: "P-256",
      d: config.privateKey,
      x: pub.subarray(1, 33).toString("base64url"),
      y: pub.subarray(33, 65).toString("base64url"),
    },
    format: "jwk",
  });
  const signature = crypto.sign("sha256", Buffer.from(signingInput, "utf8"), {
    key,
    dsaEncoding: "ieee-p1363",
  });
  return `${signingInput}.${signature.toString("base64url")}`;
}

export interface PushSubscriptionKeys {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export type PushSendResult =
  | { ok: true; status: number }
  | { ok: false; status: number | null; gone: boolean; error: string };

/** Send one encrypted push message. Never throws. */
export async function sendWebPush(
  subscription: PushSubscriptionKeys,
  payload: { title: string; body?: string | null; link?: string | null; tag?: string },
  config: VapidConfig
): Promise<PushSendResult> {
  try {
    const body = encryptPayload(
      Buffer.from(JSON.stringify(payload), "utf8"),
      subscription.p256dh,
      subscription.auth
    );
    const res = await fetch(subscription.endpoint, {
      method: "POST",
      headers: {
        Authorization: `vapid t=${vapidJwt(subscription.endpoint, config)}, k=${config.publicKey}`,
        TTL: "86400",
        Urgency: "normal",
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        "Content-Length": String(body.length),
      },
      body: new Uint8Array(body),
      signal: AbortSignal.timeout(10000),
    });
    if (res.status >= 200 && res.status < 300) {
      return { ok: true, status: res.status };
    }
    return {
      ok: false,
      status: res.status,
      // 404/410: subscription expired/unsubscribed — prune it.
      gone: res.status === 404 || res.status === 410,
      error: `Push service returned ${res.status}`,
    };
  } catch (e) {
    return {
      ok: false,
      status: null,
      gone: false,
      error: e instanceof Error ? e.message : "Push send failed",
    };
  }
}
