/**
 * src/lib/orders/reconcile.ts
 * Safety net for "student paid but the order never reached the shop".
 * Asks Razorpay (using THE SHOP'S OWN credentials) whether the order has a
 * captured payment for the exact amount, and if so confirms the order via
 * markOrderPaid(). Never marks anything paid on the client's say-so.
 */

import { getServiceRoleClient } from "@/lib/supabase/server";
import { getShopRazorpayClient, ShopPaymentNotActiveError } from "@/lib/razorpay/client";
import { markOrderPaid } from "@/lib/orders/mark-paid";

export type ReconcileOutcome =
  | { outcome: "marked_paid"; status: string; dailyOrderNumber?: string | null; dailyOrderDate?: string | null }
  | { outcome: "already_processed"; status: string; dailyOrderNumber?: string | null; dailyOrderDate?: string | null }
  | { outcome: "not_paid"; status: string }
  | { outcome: "authorized_not_captured"; status: string; detail: string }
  | { outcome: "no_razorpay_order"; status: string }
  | { outcome: "payment_not_configured"; status: string }
  | { outcome: "error"; status: string; detail: string };

export async function reconcileOrderPayment(orderId: string): Promise<ReconcileOutcome> {
  const supabase = getServiceRoleClient();

  const { data: order, error } = await supabase
    .from("orders")
    .select("id, shop_id, status, amount_paise, razorpay_order_id")
    .eq("id", orderId)
    .single();

  if (error || !order) {
    return { outcome: "error", status: "unknown", detail: "Order not found" };
  }
  if (order.status !== "pending_payment") {
    return { outcome: "already_processed", status: order.status };
  }
  if (!order.razorpay_order_id) {
    return { outcome: "no_razorpay_order", status: order.status };
  }

  let client;
  try {
    ({ client } = await getShopRazorpayClient(order.shop_id));
  } catch (err) {
    if (err instanceof ShopPaymentNotActiveError) {
      return { outcome: "payment_not_configured", status: order.status };
    }
    return { outcome: "error", status: order.status, detail: (err as Error).message };
  }

  try {
    const result: any = await client.orders.fetchPayments(order.razorpay_order_id);
    const items: any[] = result?.items ?? [];

    const captured = items.find((p) => p.status === "captured");
    if (captured) {
      if (captured.currency && captured.currency !== "INR") {
        return {
          outcome: "error",
          status: order.status,
          detail: `Captured currency ${captured.currency} does not match expected INR`,
        };
      }
      if (captured.amount !== order.amount_paise) {
        return {
          outcome: "error",
          status: order.status,
          detail: `Captured amount ${captured.amount} does not match order amount ${order.amount_paise}`,
        };
      }
      const res = await markOrderPaid({ orderId: order.id, razorpayPaymentId: captured.id });
      return {
        outcome: res.changed ? "marked_paid" : "already_processed",
        status: res.status,
        dailyOrderNumber: res.dailyOrderNumber ?? null,
        dailyOrderDate: res.dailyOrderDate ?? null,
      };
    }

    const authorized = items.find((p) => p.status === "authorized");
    if (authorized) {
      return {
        outcome: "authorized_not_captured",
        status: order.status,
        detail:
          "Payment is authorized but not captured. In the shop's Razorpay dashboard set Payment Capture to Automatic (or capture it manually); uncaptured payments are auto-refunded.",
      };
    }

    return { outcome: "not_paid", status: order.status };
  } catch (err: any) {
    return {
      outcome: "error",
      status: order.status,
      detail: err?.error?.description || err?.message || "Razorpay lookup failed",
    };
  }
}
