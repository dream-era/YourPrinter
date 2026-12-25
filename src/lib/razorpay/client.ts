/**
 * src/lib/razorpay/client.ts
 * Builds a Razorpay SDK instance scoped to ONE shop, using that shop's own
 * Key ID + Key Secret (decrypted from shop_payment_settings). Every
 * payment operation goes through getShopRazorpayClient(shopId) — there is
 * no global/platform Razorpay client for taking student payments.
 */

import Razorpay from "razorpay";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import { decryptSecret } from "@/lib/security/encryption";

export class ShopPaymentNotActiveError extends Error {
  constructor(shopId: string, status: string) {
    super(`Shop ${shopId} payment settings are not active (status: ${status})`);
    this.name = "ShopPaymentNotActiveError";
  }
}

export class RazorpayTimeoutError extends Error {
  readonly operation: string;
  readonly timeoutMs: number;
  readonly code = "ETIMEDOUT";
  readonly isTimeout = true;

  constructor(operation: string, timeoutMs: number) {
    super(`Razorpay request timed out during ${operation} after ${timeoutMs}ms`);
    this.name = "RazorpayTimeoutError";
    this.operation = operation;
    this.timeoutMs = timeoutMs;
  }
}

/**
 * Returns true if an error represents a bounded timeout or transport timeout
 * where the remote Razorpay outcome may still be uncertain.
 */
export function isRazorpayTimeoutError(error: unknown): boolean {
  if (error instanceof RazorpayTimeoutError) return true;
  if (!error || typeof error !== "object") return false;
  const err = error as { name?: string; code?: string; message?: string; isTimeout?: boolean };
  if (err.isTimeout === true) return true;
  const code = typeof err.code === "string" ? err.code.toUpperCase() : "";
  if (
    code === "ETIMEDOUT" ||
    code === "ESOCKETTIMEDOUT" ||
    code === "ECONNABORTED" ||
    code === "UND_ERR_CONNECT_TIMEOUT" ||
    code === "UND_ERR_HEADERS_TIMEOUT"
  ) {
    return true;
  }
  if (err.name === "AbortError" || err.name === "TimeoutError") return true;
  const msg = typeof err.message === "string" ? err.message.toLowerCase() : "";
  return msg.includes("timed out") || msg.includes("timeout");
}

/**
 * Bounds any Razorpay SDK request so serverless routes never hang until Vercel
 * platform timeout; rejects with RazorpayTimeoutError on expiry.
 */
export async function withRazorpayTimeout<T>(
  promise: Promise<T>,
  operation: string,
  timeoutMs = 8000
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new RazorpayTimeoutError(operation, timeoutMs));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export interface ShopPaymentCredentials {
  keyId: string;
  keySecret: string;
  webhookSecret: string | null; // null if the owner hasn't set one yet — see migration 0016
  commissionBps: number;
}

/**
 * Fetches and decrypts a shop's Razorpay credentials.
 * Throws ShopPaymentNotActiveError if the shop hasn't completed onboarding
 * or verification failed — callers (order creation) should catch this and
 * surface a clear "this shop can't accept payments yet" error.
 */
export async function getShopPaymentCredentials(
  shopId: string
): Promise<ShopPaymentCredentials> {
  const supabase = getServiceRoleClient();

  const { data, error } = await supabase
    .from("shop_payment_settings")
    .select(
      "status, razorpay_key_id, razorpay_key_secret_enc, razorpay_key_secret_iv, razorpay_key_secret_tag, razorpay_webhook_secret_enc, razorpay_webhook_secret_iv, razorpay_webhook_secret_tag, commission_bps"
    )
    .eq("shop_id", shopId)
    .single();

  if (error || !data) {
    throw new ShopPaymentNotActiveError(shopId, "not_configured");
  }
  if (data.status !== "active") {
    throw new ShopPaymentNotActiveError(shopId, data.status);
  }
  if (
    !data.razorpay_key_id ||
    (!data.razorpay_key_id.startsWith("rzp_test_") &&
      !data.razorpay_key_id.startsWith("rzp_live_"))
  ) {
    throw new ShopPaymentNotActiveError(shopId, "invalid_key_id");
  }

  const keySecret = decryptSecret({
    ciphertext: data.razorpay_key_secret_enc,
    iv: data.razorpay_key_secret_iv,
    authTag: data.razorpay_key_secret_tag,
  });

  let webhookSecret: string | null = null;
  if (data.razorpay_webhook_secret_enc) {
    webhookSecret = decryptSecret({
      ciphertext: data.razorpay_webhook_secret_enc,
      iv: data.razorpay_webhook_secret_iv,
      authTag: data.razorpay_webhook_secret_tag,
    });
  }

  return {
    keyId: data.razorpay_key_id,
    keySecret,
    webhookSecret,
    commissionBps: data.commission_bps,
  };
}

/** Returns a Razorpay SDK client authenticated as the given shop. */
export async function getShopRazorpayClient(shopId: string): Promise<{
  client: Razorpay;
  credentials: ShopPaymentCredentials;
}> {
  const credentials = await getShopPaymentCredentials(shopId);
  const client = new Razorpay({
    key_id: credentials.keyId,
    key_secret: credentials.keySecret,
  });
  return { client, credentials };
}
