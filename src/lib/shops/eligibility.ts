/**
 * src/lib/shops/eligibility.ts
 *
 * Single source of truth for evaluating whether a shop is eligible to accept
 * student print orders and deriving safe, user-facing unavailability reasons
 * (never exposing payment secrets or internal verification payloads).
 */

export type RazorpayMode = "test" | "live" | null;

export interface ShopEligibilityInput {
  shopStatus: string | null | undefined;
  paymentStatus: string | null | undefined;
  razorpayKeyId?: string | null | undefined;
  pricingConfigured: boolean;
}

export interface ShopEligibilityResult {
  shopActive: boolean;
  paymentReady: boolean;
  paymentStatus: string;
  paymentMode: RazorpayMode;
  pricingReady: boolean;
  orderReady: boolean;
  unavailableReason: string | null;
}

export function detectRazorpayKeyMode(keyId: string | null | undefined): RazorpayMode {
  if (!keyId || typeof keyId !== "string") return null;
  if (keyId.startsWith("rzp_test_")) return "test";
  if (keyId.startsWith("rzp_live_")) return "live";
  return null;
}

export function evaluateShopEligibility(input: ShopEligibilityInput): ShopEligibilityResult {
  const shopStatus = input.shopStatus ?? "pending";
  const paymentStatus = input.paymentStatus ?? "not_configured";
  const paymentMode = detectRazorpayKeyMode(input.razorpayKeyId);

  const shopActive = shopStatus === "active";
  const hasValidKey =
    input.razorpayKeyId === undefined ? true : paymentMode !== null;
  const paymentReady = shopActive && paymentStatus === "active" && hasValidKey;
  const pricingReady = Boolean(input.pricingConfigured);
  const orderReady = paymentReady && pricingReady;

  let unavailableReason: string | null = null;
  if (shopStatus === "disabled") {
    unavailableReason = "This shop is currently offline and not accepting orders.";
  } else if (shopStatus !== "active") {
    unavailableReason = "This shop is completing onboarding verification and is not live yet.";
  } else if (paymentStatus === "failed") {
    unavailableReason =
      "This shop's Razorpay credential verification failed. Please choose another shop.";
  } else if (paymentStatus === "disabled") {
    unavailableReason = "Payments are currently disabled for this shop.";
  } else if (paymentStatus !== "active") {
    unavailableReason =
      "This shop is currently completing payment setup and cannot accept orders yet.";
  } else if (!hasValidKey) {
    unavailableReason =
      "This shop's Razorpay Key ID is invalid. Please choose another shop.";
  } else if (!pricingReady) {
    unavailableReason = "This shop has not configured pricing yet.";
  }

  return {
    shopActive,
    paymentReady,
    paymentStatus,
    paymentMode,
    pricingReady,
    orderReady,
    unavailableReason,
  };
}
