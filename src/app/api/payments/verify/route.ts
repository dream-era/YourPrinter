/**
 * POST /api/payments/verify
 *
 * Called by the client immediately after Razorpay's checkout widget
 * succeeds. This is a fast-path confirmation ONLY — the webhook handler
 * (app/api/webhooks/razorpay/[shopId]) is the source of truth for order
 * state, since webhooks are authoritative and this endpoint can be skipped
 * by a client that closes the tab mid-flow. Both paths converge on the same
 * "verify signature -> mark paid" logic.
 */

import { NextRequest, NextResponse } from "next/server";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import { formatSimpleOrderLabel } from "@/lib/orders/order-number";
import {
  getShopRazorpayClient,
  isRazorpayTimeoutError,
  ShopPaymentNotActiveError,
  withRazorpayTimeout,
} from "@/lib/razorpay/client";
import {
  EncryptionConfigurationError,
  SecretDecryptionError,
} from "@/lib/security/encryption";
import { verifyHmacSignature } from "@/lib/security/encryption";
import { verifyPaymentSchema } from "@/lib/validations/payment";
import { getAuthenticatedUser } from "@/lib/auth/get-authenticated-user";
import { markOrderPaid } from "@/lib/orders/mark-paid";

import { checkRateLimit, getStrictLimiter } from "@/lib/security/rate-limit";

export async function POST(req: NextRequest) {
  const user = await getAuthenticatedUser(req);
  if (!user) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const { allowed } = await checkRateLimit(getStrictLimiter(), `verify:${user.id}`);
  if (!allowed) {
    return NextResponse.json({ error: "Too many verification requests" }, { status: 429 });
  }

  const body = await req.json().catch(() => null);
  const parsed = verifyPaymentSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid input", details: parsed.error.flatten() },
      { status: 400 }
    );
  }
  const { orderId, razorpayOrderId, razorpayPaymentId, razorpaySignature } = parsed.data;

  const supabase = getServiceRoleClient();

  let { data: order, error: orderError } = await supabase
    .from("orders")
    .select(
      "id, shop_id, student_id, status, amount_paise, razorpay_order_id, razorpay_payment_id, document_id, daily_order_number, daily_order_date"
    )
    .eq("id", orderId)
    .single();

  if (orderError?.code === "42703") {
    const fallbackOrder = await supabase
      .from("orders")
      .select("id, shop_id, student_id, status, amount_paise, razorpay_order_id, razorpay_payment_id, document_id")
      .eq("id", orderId)
      .single();
    orderError = fallbackOrder.error;
    order = fallbackOrder.data
      ? { ...fallbackOrder.data, daily_order_number: null, daily_order_date: null }
      : null;
  }

  if (orderError || !order) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 });
  }
  if (order.student_id !== user.id) {
    return NextResponse.json({ error: "Not your order" }, { status: 403 });
  }
  if (!order.razorpay_order_id || order.razorpay_order_id !== razorpayOrderId) {
    return NextResponse.json({ error: "Order/payment mismatch" }, { status: 400 });
  }

  if (order.status === "failed" || order.status === "cancelled" || order.status === "expired") {
    return NextResponse.json(
      {
        error:
          order.status === "expired"
            ? "Order payment window has expired. Please create a replacement order."
            : `Order is already ${order.status} and cannot be paid`,
        status: order.status,
      },
      { status: 409 }
    );
  }

  // Signature must be verified using THIS shop's key secret, never a global secret.
  let razorpayClient: Awaited<ReturnType<typeof getShopRazorpayClient>>["client"];
  let credentials: Awaited<ReturnType<typeof getShopRazorpayClient>>["credentials"];
  try {
    ({ client: razorpayClient, credentials } = await getShopRazorpayClient(order.shop_id));
  } catch (err) {
    if (err instanceof ShopPaymentNotActiveError) {
      return NextResponse.json(
        { error: "This shop's payment setup is currently inactive." },
        { status: 422 }
      );
    }
    console.error("[POST /api/payments/verify] Failed to load shop payment credentials:", {
      shopId: order.shop_id,
      errorName: err instanceof Error ? err.name : typeof err,
      message: err instanceof Error ? err.message : String(err),
    });
    if (err instanceof SecretDecryptionError) {
      return NextResponse.json(
        { error: "This shop's saved Razorpay credentials need to be re-connected in Payment Settings." },
        { status: 422 }
      );
    }
    if (err instanceof EncryptionConfigurationError) {
      return NextResponse.json(
        { error: "Server payment encryption is not configured (ENCRYPTION_KEY missing or invalid)." },
        { status: 500 }
      );
    }
    return NextResponse.json({ error: "Unable to load shop payment configuration." }, { status: 500 });
  }

  const payload = `${razorpayOrderId}|${razorpayPaymentId}`;
  const isValid = verifyHmacSignature(payload, razorpaySignature, credentials.keySecret);

  if (!isValid) {
    return NextResponse.json({ error: "Invalid payment signature" }, { status: 400 });
  }

  // If the order was already confirmed by webhook/previous verify, reject conflicting payment IDs
  // and otherwise return its authoritative state without re-running Razorpay fetch or RPCs.
  if (order.status !== "pending_payment") {
    if (order.razorpay_payment_id && order.razorpay_payment_id !== razorpayPaymentId) {
      return NextResponse.json(
        { error: "Order has already been paid with a different payment reference." },
        { status: 409 }
      );
    }
    return NextResponse.json({
      status: order.status,
      alreadyProcessed: true,
      dailyOrderNumber: order.daily_order_number ?? null,
      dailyOrderDate: order.daily_order_date ?? null,
      orderNumber: order.daily_order_number || formatSimpleOrderLabel(order).label,
    });
  }

  // Never trust checkout signature alone: verify live Razorpay payment state = captured,
  // exact amount_paise, currency = INR, and matching Razorpay order_id.
  let fetchedPayment: {
    id?: string;
    status?: string;
    amount?: number | string;
    currency?: string;
    order_id?: string | null;
  };
  try {
    fetchedPayment = (await withRazorpayTimeout(
      razorpayClient.payments.fetch(razorpayPaymentId),
      "payments.fetch",
      8000
    )) as typeof fetchedPayment;
  } catch (err: unknown) {
    const timedOut = isRazorpayTimeoutError(err);
    console.error(
      "[payments/verify] Razorpay payment fetch failed:",
      err instanceof Error ? err.message : "unknown"
    );
    if (timedOut) {
      return NextResponse.json(
        {
          error: "Razorpay confirmation timed out. Your payment may still be complete; please retry verification.",
          retryable: true,
          uncertain: true,
          orderId: order.id,
        },
        { status: 504 }
      );
    }
    return NextResponse.json(
      { error: "Unable to verify payment status with Razorpay. Please retry shortly.", retryable: true },
      { status: 502 }
    );
  }

  if (!fetchedPayment || fetchedPayment.id !== razorpayPaymentId) {
    return NextResponse.json({ error: "Payment record mismatch at Razorpay" }, { status: 400 });
  }
  if (!fetchedPayment.order_id || fetchedPayment.order_id !== order.razorpay_order_id) {
    return NextResponse.json({ error: "Payment does not belong to this Razorpay order" }, { status: 400 });
  }
  if (typeof order.amount_paise !== "number" || order.amount_paise <= 0) {
    return NextResponse.json({ error: "Invalid stored order amount." }, { status: 400 });
  }
  if (fetchedPayment.status !== "captured") {
    const statusCode = fetchedPayment.status === "authorized" ? 402 : 409;
    return NextResponse.json(
      {
        error:
          fetchedPayment.status === "authorized"
            ? "Payment is authorized but not yet captured. Please wait a moment or ask the shop to enable automatic payment capture."
            : `Payment is in status '${fetchedPayment.status ?? "unknown"}' and cannot be confirmed.`,
        paymentStatus: fetchedPayment.status ?? "unknown",
      },
      { status: statusCode }
    );
  }
  if (String(fetchedPayment.currency || "").toUpperCase() !== "INR") {
    return NextResponse.json(
      { error: `Invalid payment currency '${fetchedPayment.currency ?? "unknown"}'; expected INR.` },
      { status: 400 }
    );
  }
  if (Number(fetchedPayment.amount) !== order.amount_paise) {
    return NextResponse.json(
      { error: "Captured payment amount does not match the order total." },
      { status: 400 }
    );
  }

  try {
    const result = await markOrderPaid({
      orderId: order.id,
      razorpayPaymentId,
      commissionBps: credentials.commissionBps,
    });

    return NextResponse.json({
      status: result.status,
      alreadyProcessed: !result.changed,
      dailyOrderNumber: result.dailyOrderNumber ?? null,
      dailyOrderDate: result.dailyOrderDate ?? null,
      orderNumber:
        result.dailyOrderNumber ||
        formatSimpleOrderLabel({ ...order, status: result.status }).label,
    });
  } catch (err: unknown) {
    console.error("[payments/verify] markOrderPaid failed:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json(
      { error: "Failed to finalize order confirmation" },
      { status: 500 }
    );
  }
}
