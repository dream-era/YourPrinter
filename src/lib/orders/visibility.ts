export const UNPAID_OR_UNVERIFIED_ORDER_STATUSES = [
  "pending_payment",
  "failed",
  "payment_failed",
  "expired",
  "payment_outcome_unknown",
] as const;

export const PAID_SHOP_VISIBLE_STATUSES = [
  "accepted",
  "printing",
  "ready",
  "completed",
  "cancelled",
] as const;

export const PRINTABLE_ORDER_STATUSES = ["accepted", "printing"] as const;

const UNPAID_SET = new Set<string>(UNPAID_OR_UNVERIFIED_ORDER_STATUSES);
const PAID_VISIBLE_SET = new Set<string>(PAID_SHOP_VISIBLE_STATUSES);
const PRINTABLE_SET = new Set<string>(PRINTABLE_ORDER_STATUSES);

/**
 * Returns true only for orders with authoritative payment confirmation.
 * Unpaid, failed, expired, uncertain, and unpaid-cancelled orders are hidden from shops.
 */
export function isOrderVisibleToShop(order: {
  status?: string | null;
  paid_at?: string | null;
}): boolean {
  const status = order?.status ?? "";
  if (!status || UNPAID_SET.has(status) || !PAID_VISIBLE_SET.has(status)) {
    return false;
  }
  if (status === "cancelled" && !order.paid_at) {
    return false;
  }
  return true;
}

/**
 * Returns true only when an order has been paid/accepted and is eligible for printing.
 */
export function isOrderPrintable(order: { status?: string | null }): boolean {
  return PRINTABLE_SET.has(order?.status ?? "");
}
