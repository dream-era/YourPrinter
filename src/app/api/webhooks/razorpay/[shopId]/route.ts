/**
 * POST /api/webhooks/razorpay/[shopId]
 *
 * Each shop's Razorpay dashboard is configured to send webhooks to its OWN
 * URL (this route, with its shopId in the path), signed with ITS OWN
 * webhook secret. This is the authoritative source of order state — the
 * client-side /api/payments/verify route is a fast-path UX nicety, but if
 * the client never calls it (closed tab, network drop), this webhook is
 * what actually marks the order paid.
 *
 * IMPORTANT: this route must read the RAW request body for signature
 * verification — do not call req.json() before verifying, since that can
 * alter whitespace/formatting and break the HMAC check.
 */

import { NextRequest, NextResponse } from "next/server";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import { getShopPaymentCredentials } from "@/lib/razorpay/client";
import { verifyHmacSignature } from "@/lib/security/encryption";
import { markOrderPaid } from "@/lib/orders/mark-paid";

import { checkRateLimit, getStrictLimiter } from "@/lib/security/rate-limit";
import { runAfter } from "@/lib/async/after";

export async function POST(req: NextRequest, props: { params: Promise<{ shopId: string }> }) {
  const params = await props.params;
  const { shopId } = params;
  
  const ip = req.headers.get("x-forwarded-for") || "unknown";
  const { allowed } = await checkRateLimit(getStrictLimiter(), `webhook:${shopId}:${ip}`);
  if (!allowed) {
    return NextResponse.json({ error: "Too many webhook requests" }, { status: 429 });
  }

  const rawBody = await req.text();
  const signature = req.headers.get("x-razorpay-signature");

  if (!signature) {
    return NextResponse.json({ error: "Missing signature header" }, { status: 400 });
  }

  let credentials;
  try {
    credentials = await getShopPaymentCredentials(shopId);
  } catch {
    // Don't leak whether the shop exists to an unauthenticated caller.
    return NextResponse.json({ error: "Webhook rejected" }, { status: 400 });
  }

  const isValid = credentials.webhookSecret 
    ? verifyHmacSignature(rawBody, signature, credentials.webhookSecret)
    : false;
  
  if (!isValid) {
    return NextResponse.json({ error: "Invalid webhook signature or missing webhook secret" }, { status: 400 });
  }

  let event: any;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid webhook JSON payload" }, { status: 400 });
  }

  const supabase = getServiceRoleClient();

  await runAfter(async () => {
    switch (event.event) {
      case "payment.captured": {
        const payment = event.payload?.payment?.entity;
        const razorpayOrderId = payment?.order_id;
        if (!razorpayOrderId || !payment?.id) break;
        if (payment.status && payment.status !== "captured") break;
        if (payment.currency && payment.currency !== "INR") break;

        const { data: order } = await supabase
          .from("orders")
          .select("id, shop_id, status, amount_paise, razorpay_order_id, document_id, student_id")
          .eq("razorpay_order_id", razorpayOrderId)
          .maybeSingle();

        if (
          order &&
          order.shop_id === shopId &&
          order.razorpay_order_id === razorpayOrderId &&
          typeof payment.amount === "number" &&
          payment.amount === order.amount_paise
        ) {
          await markOrderPaid({
            orderId: order.id,
            razorpayPaymentId: payment.id,
          });
        }
        break;
      }

      case "payment.failed": {
        const payment = event.payload?.payment?.entity;
        const razorpayOrderId = payment?.order_id;
        if (!razorpayOrderId) break;

        await supabase
          .from("orders")
          .update({ status: "failed" })
          .eq("razorpay_order_id", razorpayOrderId)
          .eq("shop_id", shopId)
          .eq("status", "pending_payment");
        break;
      }

      default:
        // Unhandled event types are acknowledged but ignored.
        break;
    }
  });

  // Razorpay expects a 2xx quickly — always acknowledge once verified,
  // even for event types we don't act on, or Razorpay will keep retrying.
  return NextResponse.json({ received: true });
}
