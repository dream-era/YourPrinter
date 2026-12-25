/**
 * Shared helpers for per-shop daily sequential order numbers (Asia/Kolkata).
 */

export function getIstDateString(input: Date | string = new Date()): string {
  const date = typeof input === "string" ? new Date(input) : input;
  const safeDate = Number.isNaN(date.getTime()) ? new Date() : date;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(safeDate);
}

export function formatDailyOrderNumber(seq: number): string {
  const normalized = Math.max(1, Math.trunc(seq));
  return String(normalized).padStart(2, "0");
}

export function getDisplayOrderNumber(order: {
  id: string;
  daily_order_number?: string | null;
  order_number?: string | null;
}): string {
  const daily = order.daily_order_number?.trim();
  if (daily) return daily;
  const legacy = order.order_number?.trim();
  if (legacy) return legacy;
  return order.id.slice(0, 8).toUpperCase();
}

export function normalizeOrderSearchQuery(input: string): string {
  return input.trim().replace(/^#+/, "").trim();
}

export interface SimpleOrderLabel {
  label: string;
  isSequential: boolean;
  isUnpaid: boolean;
}

/**
 * Formats a human-friendly order label for shop and student lists:
 * confirmed orders show `#01`, `#02`, etc.; unpaid/incomplete checkouts
 * show `Pending` or `Unpaid` instead of raw UUID hex fragments.
 */
export function formatSimpleOrderLabel(order: {
  id?: string;
  daily_order_number?: string | null;
  order_number?: string | null;
  orderNumber?: string | null;
  status?: string | null;
}): SimpleOrderLabel {
  const daily = order.daily_order_number?.trim();
  if (daily) {
    return { label: `#${daily}`, isSequential: true, isUnpaid: false };
  }

  const numericCandidate = (order.order_number ?? order.orderNumber)?.trim();
  if (numericCandidate && /^\d{1,6}$/.test(numericCandidate)) {
    return { label: `#${numericCandidate.padStart(2, "0")}`, isSequential: true, isUnpaid: false };
  }

  if (order.status === "pending_payment") {
    return { label: "Pending", isSequential: false, isUnpaid: true };
  }

  if (order.status === "failed") {
    return { label: "Unpaid", isSequential: false, isUnpaid: true };
  }

  if (order.status === "cancelled") {
    return { label: "Cancelled", isSequential: false, isUnpaid: false };
  }

  const legacy = order.order_number?.trim();
  if (legacy) {
    return { label: `#${legacy}`, isSequential: false, isUnpaid: false };
  }

  return { label: "Order", isSequential: false, isUnpaid: false };
}
