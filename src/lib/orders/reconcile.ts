/**
 * src/lib/orders/reconcile.ts
 * Safety net for "student paid but the order never reached the shop".
 * Asks Razorpay (using THE SHOP'S OWN credentials) whether the order has a
 * captured payment for the exact amount, and if so confirms the order via
 * markOrderPaid(). Never marks anything paid on the client's say-so.
 */

import { getServiceRoleClient } from "@/lib/supabase/server";
import {
  getShopRazorpayClient,
  isRazorpayTimeoutError,
  ShopPaymentNotActiveError,
  withRazorpayTimeout,
} from "@/lib/razorpay/client";
import { markOrderPaid } from "@/lib/orders/mark-paid";

export type ReconcileOutcome =
  | { outcome: "marked_paid"; status: string; dailyOrderNumber?: string | null; dailyOrderDate?: string | null }
  | { outcome: "already_processed"; status: string; dailyOrderNumber?: string | null; dailyOrderDate?: string | null }
  | { outcome: "not_paid"; status: string }
  | { outcome: "authorized_not_captured"; status: string; detail: string }
  | { outcome: "no_razorpay_order"; status: string }
  | { outcome: "payment_not_configured"; status: string }
  | {
      outcome: "error";
      status: string;
      detail: string;
      errorKind?: "timeout" | "gateway" | "database" | "not_found";
      retryable?: boolean;
    };

export async function reconcileOrderPayment(orderId: string): Promise<ReconcileOutcome> {
  const supabase = getServiceRoleClient();

  let { data: order, error } = await supabase
    .from("orders")
    .select("id, shop_id, status, amount_paise, razorpay_order_id, daily_order_number, daily_order_date")
    .eq("id", orderId)
    .single();

  if (error?.code === "42703") {
    const fallbackOrder = await supabase
      .from("orders")
      .select("id, shop_id, status, amount_paise, razorpay_order_id")
      .eq("id", orderId)
      .single();
    error = fallbackOrder.error;
    order = fallbackOrder.data
      ? { ...fallbackOrder.data, daily_order_number: null, daily_order_date: null }
      : null;
  }

  if (error && error.code !== "PGRST116") {
    return {
      outcome: "error",
      status: "unknown",
      detail: "Unable to read order for reconciliation",
      errorKind: "database",
      retryable: true,
    };
  }

  if (!order) {
    return {
      outcome: "error",
      status: "unknown",
      detail: "Order not found",
      errorKind: "not_found",
      retryable: false,
    };
  }
  if (order.status !== "pending_payment") {
    return {
      outcome: "already_processed",
      status: order.status,
      dailyOrderNumber: order.daily_order_number ?? null,
      dailyOrderDate: order.daily_order_date ?? null,
    };
  }
  if (!order.razorpay_order_id) {
    return { outcome: "no_razorpay_order", status: order.status };
  }

  let client;
  let credentials;
  try {
    ({ client, credentials } = await getShopRazorpayClient(order.shop_id));
  } catch (err) {
    if (err instanceof ShopPaymentNotActiveError) {
      return { outcome: "payment_not_configured", status: order.status };
    }
    return {
      outcome: "error",
      status: order.status,
      detail: err instanceof Error ? err.message : "Unable to load shop payment configuration",
      errorKind: "gateway",
      retryable: true,
    };
  }

  try {
    const result: any = await withRazorpayTimeout(
      client.orders.fetchPayments(order.razorpay_order_id),
      "orders.fetchPayments",
      8000
    );
    const items: any[] = result?.items ?? [];

    const captured = items.find((p) => p.status === "captured");
    if (captured) {
      if (captured.currency && captured.currency !== "INR") {
        return {
          outcome: "error",
          status: order.status,
          detail: `Captured currency ${captured.currency} does not match expected INR`,
          errorKind: "gateway",
          retryable: false,
        };
      }
      if (captured.amount !== order.amount_paise) {
        return {
          outcome: "error",
          status: order.status,
          detail: `Captured amount ${captured.amount} does not match order amount ${order.amount_paise}`,
          errorKind: "gateway",
          retryable: false,
        };
      }
      try {
        const res = await markOrderPaid({
          orderId: order.id,
          razorpayPaymentId: captured.id,
          commissionBps: credentials.commissionBps,
        });
        return {
          outcome: res.changed ? "marked_paid" : "already_processed",
          status: res.status,
          dailyOrderNumber: res.dailyOrderNumber ?? null,
          dailyOrderDate: res.dailyOrderDate ?? null,
        };
      } catch (confirmErr: unknown) {
        return {
          outcome: "error",
          status: order.status,
          detail:
            confirmErr instanceof Error
              ? confirmErr.message
              : "Failed to finalize paid order confirmation",
          errorKind: "database",
          retryable: true,
        };
      }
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
    if (isRazorpayTimeoutError(err)) {
      return {
        outcome: "error",
        status: order.status,
        detail: "Razorpay status lookup timed out. Your order remains pending; please retry shortly.",
        errorKind: "timeout",
        retryable: true,
      };
    }
    return {
      outcome: "error",
      status: order.status,
      detail: err?.error?.description || err?.message || "Razorpay lookup failed",
      errorKind: "gateway",
      retryable: true,
    };
  }
}
