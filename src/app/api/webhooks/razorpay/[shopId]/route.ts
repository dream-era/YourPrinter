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
 * IMPORTANT:
 * 1. Read the RAW request body before parsing JSON for HMAC verification.
 * 2. Never return HTTP 200 or mark an event `processed` until the payment-state
 *    update (`markOrderPaid()` / `orders.update()`) completes synchronously.
 * 3. Transient DB/RPC failures mark the event `failed` and return HTTP 500 so
 *    Razorpay can safely retry.
 */

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import { getShopPaymentCredentials } from "@/lib/razorpay/client";
import { verifyHmacSignature } from "@/lib/security/encryption";
import { markOrderPaid } from "@/lib/orders/mark-paid";
import { executeAtomicRefund } from "@/lib/razorpay/refund";
import { recordAuditLog } from "@/lib/security/audit-log";

const uuidSchema = z.string().uuid();

const STALE_LOCK_MS = 60_000;
const CONCURRENT_POLL_ATTEMPTS = 5;
const CONCURRENT_POLL_DELAY_MS = 80;

// Serializes simultaneous deliveries of the same (shopId, eventId) inside a Node process.
const webhookEventMutexes = new Map<string, Promise<unknown>>();

async function withWebhookEventMutex<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = webhookEventMutexes.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  webhookEventMutexes.set(key, prev.then(() => gate, () => gate));

  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (webhookEventMutexes.get(key) === gate) {
      webhookEventMutexes.delete(key);
    }
  }
}

function isMissingWebhookTableError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  if (error.code === "42P01" || error.code === "PGRST205") return true;
  if (error.code === "23505") return false;
  const msg = error.message || "";
  return (
    msg.includes("Could not find the table") ||
    msg.includes('relation "public.razorpay_webhook_events" does not exist') ||
    msg.includes('relation "razorpay_webhook_events" does not exist')
  );
}

function isStaleProcessingLock(lockedAt: string | null | undefined, nowMs = Date.now()): boolean {
  if (!lockedAt) return true;
  const parsed = Date.parse(lockedAt);
  if (!Number.isFinite(parsed)) return true;
  return nowMs - parsed >= STALE_LOCK_MS;
}

type ClaimOutcome =
  | { state: "claimed"; attempts: number }
  | { state: "table_missing" }
  | { state: "duplicate" }
  | { state: "in_flight" }
  | { state: "error"; detail: string };

interface WebhookEventRow {
  id: string;
  status: string;
  attempts?: number | null;
  locked_at?: string | null;
}

async function claimWebhookEvent(params: {
  supabase: ReturnType<typeof getServiceRoleClient>;
  shopId: string;
  eventId: string;
  eventType: string;
  razorpayOrderId: string | null;
  razorpayPaymentId: string | null;
}): Promise<ClaimOutcome> {
  const { supabase, shopId, eventId, eventType, razorpayOrderId, razorpayPaymentId } = params;
  const nowIso = new Date().toISOString();

  const { error: insertError } = await supabase.from("razorpay_webhook_events").insert({
    shop_id: shopId,
    event_id: eventId,
    event_type: eventType,
    razorpay_order_id: razorpayOrderId,
    razorpay_payment_id: razorpayPaymentId,
    status: "processing",
    attempts: 1,
    locked_at: nowIso,
    last_error: null,
    processed_at: null,
    updated_at: nowIso,
  });

  if (!insertError) {
    return { state: "claimed", attempts: 1 };
  }
  if (insertError.code !== "23505") {
    if (isMissingWebhookTableError(insertError)) {
      return { state: "table_missing" };
    }
    return { state: "error", detail: insertError.message || "Event claim failed" };
  }

  // Unique conflict on (shop_id, event_id): inspect state and take over failed or stale locks via CAS.
  const tryTakeOverOrPoll = async (): Promise<ClaimOutcome> => {
    const { data: existingRaw, error: fetchError } = await supabase
      .from("razorpay_webhook_events")
      .select("id, status, attempts, locked_at")
      .eq("shop_id", shopId)
      .eq("event_id", eventId)
      .maybeSingle();

    if (fetchError) {
      return { state: "error", detail: fetchError.message || "Event lookup failed" };
    }
    const existing = existingRaw as WebhookEventRow | null;
    if (!existing) {
      return { state: "in_flight" };
    }

    if (existing.status === "processed") {
      return { state: "duplicate" };
    }

    const canTakeOver =
      existing.status === "failed" ||
      (existing.status === "processing" && isStaleProcessingLock(existing.locked_at));

    if (canTakeOver) {
      const claimNowIso = new Date().toISOString();
      const nextAttempts = (existing.attempts ?? 1) + 1;

      let casQuery = supabase
        .from("razorpay_webhook_events")
        .update({
          status: "processing",
          attempts: nextAttempts,
          locked_at: claimNowIso,
          last_error: null,
          updated_at: claimNowIso,
        })
        .eq("shop_id", shopId)
        .eq("event_id", eventId)
        .eq("status", existing.status);

      if (existing.locked_at) {
        casQuery = casQuery.eq("locked_at", existing.locked_at);
      }

      const { data: taken, error: casError } = await casQuery.select("id").maybeSingle();
      if (casError) {
        return { state: "error", detail: casError.message || "Event lease takeover failed" };
      }
      if (taken) {
        return { state: "claimed", attempts: nextAttempts };
      }
    }

    return { state: "in_flight" };
  };

  let outcome = await tryTakeOverOrPoll();
  if (outcome.state !== "in_flight") {
    return outcome;
  }

  // Sibling request from another worker may be finishing right now — poll briefly before returning 503.
  for (let i = 0; i < CONCURRENT_POLL_ATTEMPTS; i++) {
    await new Promise((resolve) => setTimeout(resolve, CONCURRENT_POLL_DELAY_MS));
    outcome = await tryTakeOverOrPoll();
    if (outcome.state !== "in_flight") {
      return outcome;
    }
  }

  return { state: "in_flight" };
}

async function resolveLostLeaseResponse(
  supabase: ReturnType<typeof getServiceRoleClient>,
  shopId: string,
  eventId: string,
  context: "finalize" | "failure"
): Promise<NextResponse> {
  const { data: currentRaw, error: readErr } = await supabase
    .from("razorpay_webhook_events")
    .select("status")
    .eq("shop_id", shopId)
    .eq("event_id", eventId)
    .maybeSingle();

  if (readErr) {
    console.error(`[webhooks/razorpay] Lost lease & state read failed (${context}):`, {
      shopId,
      eventId,
      error: readErr.message,
    });
    return NextResponse.json(
      { error: "Webhook event ownership lost; please retry." },
      { status: 503 }
    );
  }

  const currentStatus = (currentRaw as { status?: string } | null)?.status;
  if (currentStatus === "processed") {
    return NextResponse.json({ received: true, duplicate: true });
  }

  console.warn(`[webhooks/razorpay] Fenced stale worker (${context}):`, {
    shopId,
    eventId,
    currentStatus: currentStatus ?? "missing",
  });
  return NextResponse.json(
    { error: "Webhook event lease was superseded; please retry." },
    { status: 503 }
  );
}

async function processShopWebhookEvent(
  supabase: ReturnType<typeof getServiceRoleClient>,
  shopId: string,
  event: { event?: string; payload?: { payment?: { entity?: Record<string, unknown> } } }
): Promise<void> {
  switch (event.event) {
    case "payment.captured": {
      const payment = event.payload?.payment?.entity as
        | {
            id?: string;
            order_id?: string;
            status?: string;
            currency?: string;
            amount?: unknown;
          }
        | undefined;
      const razorpayOrderId = payment?.order_id;
      if (!razorpayOrderId || !payment?.id) return;
      if (payment.status && payment.status !== "captured") return;
      if (payment.currency && String(payment.currency).toUpperCase() !== "INR") return;

      const { data: order, error: orderLookupError } = await supabase
        .from("orders")
        .select(
          "id, shop_id, status, amount_paise, razorpay_order_id, razorpay_payment_id, document_id, student_id, refund_status"
        )
        .eq("razorpay_order_id", razorpayOrderId)
        .eq("shop_id", shopId)
        .maybeSingle();

      if (orderLookupError) {
        throw new Error(`Order lookup failed: ${orderLookupError.message}`);
      }

      if (!order) return;

      if (
        order.razorpay_payment_id &&
        order.razorpay_payment_id !== payment.id
      ) {
        console.warn("[webhooks/razorpay] Ignoring conflicting payment ID for already-paid order:", {
          shopId,
          orderId: order.id,
        });
        return;
      }

      const amountAndOrderMatch =
        order.shop_id === shopId &&
        order.razorpay_order_id === razorpayOrderId &&
        typeof payment.amount === "number" &&
        order.amount_paise > 0 &&
        payment.amount === order.amount_paise;

      if (!amountAndOrderMatch) {
        return;
      }

      if (order.status === "cancelled" || order.status === "failed") {
        if (order.refund_status !== "processed" && order.refund_status !== "processing") {
          await supabase
            .from("orders")
            .update({ razorpay_payment_id: payment.id })
            .eq("id", order.id)
            .is("razorpay_payment_id", null);

          const refundRes = await executeAtomicRefund({
            orderId: order.id,
            shopId,
            initiatedBy: "system:webhook_auto_refund",
            reason: `Auto-refund: payment captured for ${order.status} order`,
          });

          await recordAuditLog({
            eventType: "payment.auto_refund",
            shopId,
            targetId: order.id,
            metadata: {
              previousStatus: order.status,
              razorpayPaymentId: payment.id,
              refundId: refundRes.razorpayRefundId,
              amountPaise: refundRes.amountRefundedPaise,
            },
          });
        }
        return;
      }

      await markOrderPaid({
        orderId: order.id,
        razorpayPaymentId: payment.id,
      });
      return;
    }

    case "payment.failed": {
      const payment = event.payload?.payment?.entity as
        | { order_id?: string }
        | undefined;
      const razorpayOrderId = payment?.order_id;
      if (!razorpayOrderId) return;

      const { error: failedUpdateError } = await supabase
        .from("orders")
        .update({ status: "failed" })
        .eq("razorpay_order_id", razorpayOrderId)
        .eq("shop_id", shopId)
        .eq("status", "pending_payment");

      if (failedUpdateError) {
        throw new Error(`Failed-order update failed: ${failedUpdateError.message}`);
      }
      return;
    }

    default:
      // Verified unhandled event types are acknowledged without mutation.
      return;
  }
}

export async function POST(req: NextRequest, props: { params: Promise<{ shopId: string }> }) {
  const params = await props.params;
  const { shopId } = params;

  if (!uuidSchema.safeParse(shopId).success) {
    return NextResponse.json({ error: "Invalid shop identifier" }, { status: 400 });
  }

  const rawBody = await req.text();
  const signature = req.headers.get("x-razorpay-signature");
  const eventId = req.headers.get("x-razorpay-event-id")?.trim() || null;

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
  const paymentEntity = event?.payload?.payment?.entity;
  const eventType = String(event?.event || "unknown");

  const runCriticalSection = async (): Promise<NextResponse> => {
    let claimedAttempts: number | null = null;

    if (eventId) {
      const claim = await claimWebhookEvent({
        supabase,
        shopId,
        eventId,
        eventType,
        razorpayOrderId:
          typeof paymentEntity?.order_id === "string" ? paymentEntity.order_id : null,
        razorpayPaymentId:
          typeof paymentEntity?.id === "string" ? paymentEntity.id : null,
      });

      if (claim.state === "duplicate") {
        return NextResponse.json({ received: true, duplicate: true });
      }
      if (claim.state === "in_flight") {
        return NextResponse.json(
          { error: "Webhook event is already being processed; please retry shortly." },
          { status: 503 }
        );
      }
      if (claim.state === "error") {
        console.error("[webhooks/razorpay] Event claim error:", {
          shopId,
          eventId,
          detail: claim.detail,
        });
        return NextResponse.json(
          { error: "Temporary webhook tracking error; please retry." },
          { status: 500 }
        );
      }

      if (claim.state === "claimed") {
        claimedAttempts = claim.attempts;
      }
    }

    try {
      await processShopWebhookEvent(supabase, shopId, event);
    } catch (err: unknown) {
      const safeErrorMsg = (err instanceof Error ? err.message : String(err)).slice(0, 300);
      console.error("[webhooks/razorpay] Payment event processing failed:", {
        shopId,
        eventId,
        eventType,
        error: safeErrorMsg,
      });

      if (claimedAttempts !== null && eventId) {
        const failNowIso = new Date().toISOString();
        const { data: markedFailed, error: failUpdateError } = await supabase
          .from("razorpay_webhook_events")
          .update({
            status: "failed",
            last_error: safeErrorMsg,
            updated_at: failNowIso,
          })
          .eq("shop_id", shopId)
          .eq("event_id", eventId)
          .eq("status", "processing")
          .eq("attempts", claimedAttempts)
          .select("id")
          .maybeSingle();

        if (failUpdateError || !markedFailed) {
          return resolveLostLeaseResponse(supabase, shopId, eventId, "failure");
        }
      }

      return NextResponse.json(
        { error: "Webhook payment processing failed; please retry." },
        { status: 500 }
      );
    }

    if (claimedAttempts !== null && eventId) {
      const doneNowIso = new Date().toISOString();
      const { data: finalizedRow, error: finalizeError } = await supabase
        .from("razorpay_webhook_events")
        .update({
          status: "processed",
          processed_at: doneNowIso,
          updated_at: doneNowIso,
          last_error: null,
        })
        .eq("shop_id", shopId)
        .eq("event_id", eventId)
        .eq("status", "processing")
        .eq("attempts", claimedAttempts)
        .select("id")
        .maybeSingle();

      if (finalizeError) {
        console.error("[webhooks/razorpay] Event finalization error:", {
          shopId,
          eventId,
          error: finalizeError.message,
        });
        return NextResponse.json(
          { error: "Webhook finalization failed; please retry." },
          { status: 500 }
        );
      }

      if (!finalizedRow) {
        return resolveLostLeaseResponse(supabase, shopId, eventId, "finalize");
      }
    }

    return NextResponse.json({ received: true });
  };

  if (eventId) {
    return withWebhookEventMutex(`${shopId}:${eventId}`, runCriticalSection);
  }
  return runCriticalSection();
}
