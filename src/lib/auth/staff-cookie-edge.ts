/**
 * Edge-compatible HS256 verification for the `staff_session` cookie using Web Crypto.
 * Used exclusively by Next.js middleware before Node API / Server Component handlers
 * re-verify `shop_staff.active` in Postgres.
 */

function base64UrlToUint8Array(input: string): Uint8Array {
  const padLength = (4 - (input.length % 4)) % 4;
  const base64 = (input + "=".repeat(padLength)).replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export interface EdgeStaffPayload {
  staffId: string;
  userId: string;
  shopId: string;
  role: "manager" | "printer_operator" | "cashier";
  exp?: number;
}

export async function verifyStaffTokenEdge(token: string | undefined): Promise<EdgeStaffPayload | null> {
  if (!token) return null;
  const secret = process.env.STAFF_JWT_SECRET;
  if (!secret) return null;

  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;

    const [encodedHeader, encodedPayload, encodedSig] = parts;
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"]
    );

    const dataBytes = new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`);
    const sigBytes = base64UrlToUint8Array(encodedSig);
    const sigBuffer = new ArrayBuffer(sigBytes.byteLength);
    new Uint8Array(sigBuffer).set(sigBytes);
    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      sigBuffer,
      dataBytes
    );
    if (!valid) return null;

    const payloadJson = new TextDecoder().decode(base64UrlToUint8Array(encodedPayload));
    const payload = JSON.parse(payloadJson) as EdgeStaffPayload;
    if (!payload?.staffId || !payload?.userId || !payload?.shopId || !payload?.role) {
      return null;
    }
    if (typeof payload.exp === "number" && payload.exp * 1000 < Date.now()) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}
