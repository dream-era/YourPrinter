/**
 * src/lib/security/encryption.ts
 *
 * AES-256-GCM encryption for secrets stored at rest — specifically each
 * shop's own Razorpay Key Secret and (optional) Webhook Secret.
 *
 * KEY FORMAT: 64-character HEX string (32 bytes). This matches the
 * convention already live in this project's Vercel environment —
 * generate with:
 *   openssl rand -hex 32
 *
 * Env var: ENCRYPTION_KEY
 * (If you have an old MASTER_ENCRYPTION_KEY base64 value lying around from
 * an earlier version of this file, it will NOT work here — that was a
 * different encoding entirely. Generate a fresh hex key and re-run the
 * payment-settings connection flow for every shop; there's no way to
 * migrate a base64 key into this format, since they're not the same bytes.)
 *
 * This key must differ between dev/staging/prod, must be set for ALL
 * Vercel environments (Production, Preview, Development), and must never
 * be committed to source control.
 */

import crypto from "crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH_BYTES = 12; // recommended for GCM
const KEY_LENGTH_BYTES = 32; // AES-256

export class EncryptionConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EncryptionConfigurationError";
  }
}

export class SecretDecryptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretDecryptionError";
  }
}

function parseHexKey(rawKey: string, varName: string): Buffer {
  const key = rawKey.trim().replace(/^["']|["']$/g, "");
  if (!/^[0-9a-fA-F]{64}$/.test(key)) {
    throw new EncryptionConfigurationError(
      `${varName} must be a 64-character hex string (32 bytes). Got ${key.length} characters. Regenerate with \`openssl rand -hex 32\`.`
    );
  }

  const buf = Buffer.from(key, "hex");
  if (buf.length !== KEY_LENGTH_BYTES) {
    throw new EncryptionConfigurationError(
      `${varName} decoded to ${buf.length} bytes, expected ${KEY_LENGTH_BYTES}. Regenerate with \`openssl rand -hex 32\`.`
    );
  }
  return buf;
}

function getKey(): Buffer {
  const rawKey = process.env.ENCRYPTION_KEY;
  const trimmed = rawKey ? rawKey.trim().replace(/^["']|["']$/g, "") : "";
  if (!trimmed) {
    throw new EncryptionConfigurationError(
      "ENCRYPTION_KEY is not set. Generate one with `openssl rand -hex 32` and add it to your environment."
    );
  }
  return parseHexKey(trimmed, "ENCRYPTION_KEY");
}

/**
 * Optional comma-separated list of previous 64-char hex keys used ONLY as a
 * decryption fallback during planned zero-downtime key rotation.
 * Primary encryption always uses ENCRYPTION_KEY.
 */
function getPreviousKeys(): Buffer[] {
  const rawPrev = process.env.ENCRYPTION_KEY_PREVIOUS;
  if (!rawPrev || !rawPrev.trim()) return [];
  const entries = rawPrev
    .split(",")
    .map((k) => k.trim().replace(/^["']|["']$/g, ""))
    .filter(Boolean);
  return entries.map((entry, idx) =>
    parseHexKey(entry, `ENCRYPTION_KEY_PREVIOUS[${idx}]`)
  );
}

/** Masks a public Razorpay Key ID (e.g. rzp_test_••••1234) for UI display. */
export function maskKeyId(keyId: string | null | undefined): string | null {
  if (!keyId || typeof keyId !== "string") return null;
  const trimmed = keyId.trim();
  if (!trimmed) return null;
  const prefixMatch = trimmed.match(/^(rzp_(?:test|live)_)/);
  const prefix = prefixMatch ? prefixMatch[1] : "";
  const suffix = trimmed.slice(-4);
  if (trimmed.length <= prefix.length + 4) return trimmed;
  return `${prefix}••••${suffix}`;
}

export interface EncryptedPayload {
  ciphertext: string; // base64
  iv: string; // base64
  authTag: string; // base64
}

/**
 * Encrypts a plaintext secret. Returns three base64 strings to be stored
 * in separate columns (ciphertext / iv / authTag).
 */
export function encryptSecret(plaintext: string): EncryptedPayload {
  const key = getKey();
  const iv = crypto.randomBytes(IV_LENGTH_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);

  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return {
    ciphertext: encrypted.toString("base64"),
    iv: iv.toString("base64"),
    authTag: authTag.toString("base64"),
  };
}

/**
 * Decrypts a secret previously encrypted with encryptSecret(). Throws if
 * the auth tag doesn't match (tampered ciphertext or wrong key) — callers
 * should treat any thrown error here as "these credentials are unusable",
 * not retry with fallback logic.
 */
function decryptWithKey(payload: EncryptedPayload, key: Buffer): string {
  const iv = Buffer.from(payload.iv, "base64");
  const authTag = Buffer.from(payload.authTag, "base64");
  const ciphertext = Buffer.from(payload.ciphertext, "base64");

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]);

  return decrypted.toString("utf8");
}

/**
 * Decrypts a secret previously encrypted with encryptSecret(). Throws
 * EncryptionConfigurationError if ENCRYPTION_KEY / ENCRYPTION_KEY_PREVIOUS is
 * missing or invalid, and SecretDecryptionError if the auth tag doesn't match
 * across the primary key and any configured rotation keys.
 */
export function decryptSecret(payload: EncryptedPayload): string {
  const primaryKey = getKey();
  const previousKeys = getPreviousKeys();

  try {
    return decryptWithKey(payload, primaryKey);
  } catch (primaryErr: unknown) {
    for (const oldKey of previousKeys) {
      try {
        return decryptWithKey(payload, oldKey);
      } catch {
        // Try next rotated key
      }
    }
    const reason =
      primaryErr instanceof Error ? primaryErr.message : "Authentication tag verification failed";
    throw new SecretDecryptionError(
      `Stored payment credentials could not be decrypted (${reason}).`
    );
  }
}

/**
 * Verifies a Razorpay-style HMAC-SHA256 signature — used for both
 * client-side payment verification and webhook signature verification.
 * Returns false on any malformed input rather than throwing, since this
 * runs on untrusted request bodies.
 */
export function verifyHmacSignature(
  payload: string,
  signature: string,
  secret: string
): boolean {
  try {
    const expected = crypto
      .createHmac("sha256", secret)
      .update(payload)
      .digest("hex");
    const a = Buffer.from(expected);
    const b = Buffer.from(signature);
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}
