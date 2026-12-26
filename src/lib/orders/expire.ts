import { getServiceRoleClient } from "@/lib/supabase/admin";
import { reconcileOrderPayment } from "@/lib/orders/reconcile";
import { createNotification } from "@/lib/notifications/create";
import { PAYMENT_EXPIRATION_MS } from "@/lib/policies/constants";

export type ExpireOrderOutcome =
  | { outcome: "expired"; status: "expired"; expiredAt: string }
  | { outcome: "recovered_paid"; status: string }
  | { outcome: "not_expired"; status: string; expiresAt: string }
  | { outcome: "already_processed"; status: string }
  | { outcome: "uncertain_skipped"; status: string; detail: string }
  | { outcome: "not_found" };

export function computeOrderExpiresAtIso(createdAt: string, paymentExpiresAt?: string | null): string {
  if (paymentExpiresAt) {
    const parsed = Date.parse(paymentExpiresAt);
    if (Number.isFinite(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  const createdMs = Date.parse(createdAt);
  const baseMs = Number.isFinite(createdMs) ? createdMs : Date.now();
  return new Date(baseMs + PAYMENT_EXPIRATION_MS).toISOString();
}

/**
 * Payment-aware 30-minute unpaid order expiration.
 * Never expires before 30 minutes, never expires a captured payment, and never
 * expires when Razorpay reconciliation fails/times out (uncertain outcome).
 */
export async function expireStalePendingOrder(orderId: string): Promise<ExpireOrderOutcome> {
  const supabase = getServiceRoleClient();

  let { data: order, error } = await supabase
    .from("orders")
    .select("id, shop_id, student_id, status, razorpay_order_id, razorpay_payment_id, created_at, payment_expires_at, expired_at")
    .eq("id", orderId)
    .maybeSingle();

  if (error?.code === "42703") {
    const fallback = await supabase
      .from("orders")
      .select("id, shop_id, student_id, status, razorpay_order_id, razorpay_payment_id, created_at")
      .eq("id", orderId)
      .maybeSingle();
    error = fallback.error;
    order = fallback.data
      ? { ...fallback.data, payment_expires_at: null, expired_at: null }
      : null;
  }

  if (error) {
    return {
      outcome: "uncertain_skipped",
      status: "unknown",
      detail: `Failed to read order: ${error.message}`,
    };
  }

  if (!order) {
    return { outcome: "not_found" };
  }

  if (order.status !== "pending_payment" && order.status !== "payment_outcome_unknown") {
    return { outcome: "already_processed", status: order.status };
  }

  const expiresAtIso = computeOrderExpiresAtIso(order.created_at, order.payment_expires_at);
  if (Date.now() < Date.parse(expiresAtIso)) {
    return { outcome: "not_expired", status: order.status, expiresAt: expiresAtIso };
  }

  // Authoritative payment reconciliation BEFORE expiring.
  if (order.razorpay_order_id) {
    const reconcile = await reconcileOrderPayment(order.id);
    if (reconcile.outcome === "marked_paid" || reconcile.outcome === "already_processed") {
      return { outcome: "recovered_paid", status: reconcile.status };
    }
    if (reconcile.outcome === "error" || reconcile.outcome === "authorized_not_captured") {
      return {
        outcome: "uncertain_skipped",
        status: order.status,
        detail: reconcile.detail,
      };
    }
  }

  const nowIso = new Date().toISOString();
  let { data: updated, error: updateErr } = await supabase
    .from("orders")
    .update({ status: "expired", expired_at: nowIso })
    .eq("id", order.id)
    .in("status", ["pending_payment", "payment_outcome_unknown"])
    .is("paid_at", null)
    .select("id")
    .maybeSingle();

  if (updateErr?.code === "42703") {
    const fallbackUpdate = await supabase
      .from("orders")
      .update({ status: "expired" })
      .eq("id", order.id)
      .in("status", ["pending_payment", "payment_outcome_unknown"])
      .is("paid_at", null)
      .select("id")
      .maybeSingle();
    updated = fallbackUpdate.data;
    updateErr = fallbackUpdate.error;
  }

  if (updateErr) {
    return {
      outcome: "uncertain_skipped",
      status: order.status,
      detail: updateErr.message,
    };
  }

  if (!updated) {
    // Lost race to concurrent payment confirmation or another expiration worker.
    return { outcome: "already_processed", status: "accepted" };
  }

  await supabase.from("order_status_history").insert({
    order_id: order.id,
    from_status: order.status,
    to_status: "expired",
    changed_by: null,
    note: "Unpaid order expired after 30-minute payment window",
  });

  // Notify student only (never notify the shop for unpaid/expired orders).
  await createNotification({
    userId: order.student_id,
    orderId: order.id,
    type: "order_cancelled",
    title: "Payment Window Expired",
    body: "Your unpaid order expired after 30 minutes. You can place a new order anytime with the same document.",
    data: {
      orderId: order.id,
      status: "expired",
      url: `/customer/order/${order.id}`,
    },
  }).catch(() => {});

  return { outcome: "expired", status: "expired", expiredAt: nowIso };
}
