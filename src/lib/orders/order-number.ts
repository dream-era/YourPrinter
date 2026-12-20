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
