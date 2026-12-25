/**
 * Pure Node.js RFC 8291 (aes128gcm) + RFC 8292 (VAPID ES256) Web Push sender.
 * Sends encrypted push messages without needing native/external dependencies,
 * never exposes VAPID_PRIVATE_KEY, and flags 404/410 expired subscriptions.
 */

import crypto from "node:crypto";
import { getAppBaseUrl } from "@/lib/config/app-url";

export interface PushSubscriptionRecord {
  id?: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface WebPushPayload {
  title: string;
  body: string;
  url?: string;
  orderId?: string;
  tag?: string;
  type?: string;
}

export interface WebPushSendResult {
  ok: boolean;
  status: number;
  expired: boolean;
  error?: string;
}

export function getVapidPublicKey(): string {
  return (process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || "").trim();
}

function getVapidPrivateKey(): string {
  return (process.env.VAPID_PRIVATE_KEY || "").trim();
}

function getVapidSubject(): string {
  const raw = (process.env.VAPID_SUBJECT || "").trim();
  if (raw) return raw;
  const appUrl = getAppBaseUrl();
  if (appUrl.startsWith("https://")) return appUrl;
  return "mailto:notifications@yourprinter.app";
}

export function validateVapidConfiguration(): { valid: boolean; reason?: string } {
  const publicKey = getVapidPublicKey();
  const privateKey = getVapidPrivateKey();
  const subject = getVapidSubject();

  if (!publicKey || !privateKey) {
    return { valid: false, reason: "NEXT_PUBLIC_VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are not configured." };
  }

  const pubBuf = Buffer.from(publicKey, "base64url");
  if (pubBuf.length !== 65 || pubBuf[0] !== 0x04) {
    return { valid: false, reason: "NEXT_PUBLIC_VAPID_PUBLIC_KEY must be an uncompressed 65-byte P-256 base64url key." };
  }

  const privBuf = Buffer.from(privateKey, "base64url");
  if (privBuf.length !== 32) {
    return { valid: false, reason: "VAPID_PRIVATE_KEY must be a 32-byte base64url P-256 key." };
  }

  if (!subject.startsWith("mailto:") && !subject.startsWith("https://")) {
    return { valid: false, reason: "VAPID_SUBJECT must start with mailto: or https://." };
  }

  return { valid: true };
}

export function isWebPushConfigured(): boolean {
  return validateVapidConfiguration().valid;
}

/**
 * Generates an ES256 VAPID Authorization header for a push endpoint origin.
 */
export function buildVapidAuthHeader(params: {
  endpoint: string;
  publicKey?: string;
  privateKey?: string;
  subject?: string;
  expSeconds?: number;
}): string {
  const publicKey = (params.publicKey ?? getVapidPublicKey()).trim();
  const privateKey = (params.privateKey ?? getVapidPrivateKey()).trim();
  const subject = params.subject ?? getVapidSubject();

  if (!publicKey || !privateKey) {
    throw new Error("VAPID keys are not configured");
  }

  const pubBuf = Buffer.from(publicKey, "base64url");
  if (pubBuf.length !== 65 || pubBuf[0] !== 0x04) {
    throw new Error("Invalid VAPID public key format");
  }

  const keyObject = crypto.createPrivateKey({
    key: {
      kty: "EC",
      crv: "P-256",
      x: pubBuf.subarray(1, 33).toString("base64url"),
      y: pubBuf.subarray(33, 65).toString("base64url"),
      d: privateKey,
    },
    format: "jwk",
  });

  const audience = new URL(params.endpoint).origin;
  const exp = Math.floor(Date.now() / 1000) + (params.expSeconds ?? 12 * 3600);

  const headerB64 = Buffer.from(
    JSON.stringify({ typ: "JWT", alg: "ES256" })
  ).toString("base64url");
  const claimsB64 = Buffer.from(
    JSON.stringify({ aud: audience, exp, sub: subject })
  ).toString("base64url");
  const signingInput = `${headerB64}.${claimsB64}`;

  const sig = crypto.sign("sha256", Buffer.from(signingInput), {
    key: keyObject,
    dsaEncoding: "ieee-p1363",
  });

  const jwt = `${signingInput}.${sig.toString("base64url")}`;
  return `vapid t=${jwt}, k=${publicKey}`;
}

/**
 * Encrypts a UTF-8 push payload per RFC 8291 (`Content-Encoding: aes128gcm`).
 */
export function encryptWebPushPayload(params: {
  payload: string | Buffer;
  p256dh: string;
  auth: string;
}): Buffer {
  const clientPublic = Buffer.from(params.p256dh, "base64url");
  const authSecret = Buffer.from(params.auth, "base64url");

  if (clientPublic.length !== 65 || clientPublic[0] !== 0x04) {
    throw new Error("Invalid subscription p256dh key");
  }
  if (authSecret.length !== 16) {
    throw new Error("Invalid subscription auth secret");
  }

  const serverEcdh = crypto.createECDH("prime256v1");
  serverEcdh.generateKeys();
  const serverPublic = serverEcdh.getPublicKey(); // 65 bytes uncompressed
  const sharedSecret = serverEcdh.computeSecret(clientPublic);

  const prkKey = crypto
    .createHmac("sha256", authSecret)
    .update(sharedSecret)
    .digest();

  const keyInfo = Buffer.concat([
    Buffer.from("WebPush: info\x00", "utf8"),
    clientPublic,
    serverPublic,
    Buffer.from([0x01]),
  ]);
  const ikm = crypto.createHmac("sha256", prkKey).update(keyInfo).digest();

  const salt = crypto.randomBytes(16);
  const prk = crypto.createHmac("sha256", salt).update(ikm).digest();

  const cek = crypto
    .createHmac("sha256", prk)
    .update(Buffer.concat([Buffer.from("Content-Encoding: aes128gcm\x00", "utf8"), Buffer.from([0x01])]))
    .digest()
    .subarray(0, 16);

  const nonce = crypto
    .createHmac("sha256", prk)
    .update(Buffer.concat([Buffer.from("Content-Encoding: nonce\x00", "utf8"), Buffer.from([0x01])]))
    .digest()
    .subarray(0, 12);

  const plaintextBuf =
    typeof params.payload === "string"
      ? Buffer.from(params.payload, "utf8")
      : params.payload;
  const paddedRecord = Buffer.concat([plaintextBuf, Buffer.from([0x02])]);

  const cipher = crypto.createCipheriv("aes-128-gcm", cek, nonce);
  const encrypted = Buffer.concat([cipher.update(paddedRecord), cipher.final()]);
  const authTag = cipher.getAuthTag();

  const rsHeader = Buffer.alloc(4);
  rsHeader.writeUInt32BE(4096, 0);
  const idLenHeader = Buffer.from([serverPublic.length]);

  return Buffer.concat([salt, rsHeader, idLenHeader, serverPublic, encrypted, authTag]);
}

/**
 * Sends a single encrypted Web Push notification to a device subscription.
 */
export async function sendWebPushNotification(
  subscription: PushSubscriptionRecord,
  payload: WebPushPayload
): Promise<WebPushSendResult> {
  if (!isWebPushConfigured()) {
    return { ok: false, status: 0, expired: false, error: "Web Push not configured" };
  }

  try {
    const body = encryptWebPushPayload({
      payload: JSON.stringify(payload),
      p256dh: subscription.p256dh,
      auth: subscription.auth,
    });

    const authorization = buildVapidAuthHeader({
      endpoint: subscription.endpoint,
    });

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);
    let res: Response;
    try {
      res = await fetch(subscription.endpoint, {
        method: "POST",
        headers: {
          Authorization: authorization,
          TTL: "120",
          Urgency: "high",
          "Content-Encoding": "aes128gcm",
          "Content-Type": "application/octet-stream",
          "Content-Length": String(body.length),
        },
        body: new Uint8Array(body),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeoutId);
    }

    const expired = res.status === 404 || res.status === 410;
    return {
      ok: res.ok,
      status: res.status,
      expired,
      error: res.ok ? undefined : `Push service responded HTTP ${res.status}`,
    };
  } catch (err: unknown) {
    return {
      ok: false,
      status: 0,
      expired: false,
      error: err instanceof Error ? err.message : "Push delivery failed",
    };
  }
}
