/**
 * PATCH /api/orders/[orderId]/status
 * Body: { status: "printing" | "ready" | "completed" | "cancelled" }
 *
 * This is the endpoint behind every staff dashboard button:
 * "Start Printing" -> accepted -> printing
 * "Mark Ready"      -> printing -> ready (generates the pickup code)
 * "Mark Picked Up"  -> ready -> completed
 *
 * Only shop owner/staff can call this — students never set status directly
 * (their side of "accepted" happens via payment verification/webhook, and
 * "completed" via the pickup-verify route instead of trusting client input).
 */

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import { getAuthenticatedUser } from "@/lib/auth/get-authenticated-user";
import { extractStaffTokenFromRequest, verifyStaffToken } from "@/lib/auth/staff-jwt";
import { hasShopPermission, requireShopPermission } from "@/lib/auth/require-shop-access";
import {
  assertTransition,
  InvalidTransitionError,
  timestampColumnFor,
  type OrderStatus,
} from "@/lib/orders/state-machine";
import { formatSimpleOrderLabel } from "@/lib/orders/order-number";
import { ensureActivePrintJob } from "@/lib/orders/print-jobs";
import { createNotification, notifyShopTeam } from "@/lib/notifications/create";
import {
  executeAtomicRefund,
  RefundConflictError,
  RefundGatewayError,
  RefundValidationError,
} from "@/lib/razorpay/refund";
import { runAfter } from "@/lib/async/after";
const bodySchema = z.object({
  status: z.enum(["printing", "ready", "completed", "cancelled"]),
  note: z.string().max(300).optional(),
});

const NOTIFICATION_COPY: Record<string, { type: any; title: string }> = {
  printing: { type: "order_printing", title: "Your print job has started" },
  ready: { type: "order_ready", title: "Your order is ready for pickup!" },
  completed: { type: "order_completed", title: "Order handed over — thanks!" },
  cancelled: { type: "order_cancelled", title: "Your order was cancelled" },
};

const SAFE_ORDER_SELECT_FULL =
  "id, shop_id, student_id, document_id, print_options, amount_paise, status, razorpay_order_id, razorpay_payment_id, paid_at, accepted_at, printing_started_at, ready_at, completed_at, cancelled_at, created_at, updated_at, daily_order_date, daily_order_number, refund_status, refunded_amount_paise, shop_notes, customer_notes, assigned_staff_id";

const SAFE_ORDER_SELECT_CORE =
  "id, shop_id, student_id, document_id, print_options, amount_paise, status, razorpay_order_id, razorpay_payment_id, paid_at, accepted_at, printing_started_at, ready_at, completed_at, cancelled_at, created_at, updated_at";

export async function PATCH(req: NextRequest, props: { params: Promise<{ orderId: string }> }) {
  const params = await props.params;
  if (!z.string().uuid().safeParse(params.orderId).success) {
    return NextResponse.json({ error: "Invalid order ID" }, { status: 400 });
  }

  // Authenticate caller before any service-role DB lookup.
  const user = await getAuthenticatedUser(req);
  const staffToken = !user ? extractStaffTokenFromRequest(req) : null;
  const staffPayload = staffToken ? verifyStaffToken(staffToken) : null;
  if (!user && !staffPayload) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid input", details: parsed.error.flatten() },
      { status: 400 }
    );
  }
  const nextStatus = parsed.data.status as OrderStatus;

  const supabase = getServiceRoleClient();

  const { data: order, error: fetchError } = await supabase
    .from("orders")
    .select(
      "id, shop_id, student_id, status, document_id, amount_paise, refunded_amount_paise, razorpay_payment_id, paid_at"
    )
    .eq("id", params.orderId)
    .maybeSingle();

  if (fetchError) {
    console.error("[PATCH /api/orders/[orderId]/status] Order lookup failed:", {
      orderId: params.orderId,
      code: fetchError.code,
      message: fetchError.message,
    });
    return NextResponse.json({ error: "Unable to load order right now." }, { status: 500 });
  }

  if (!order) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 });
  }

  const requiredPermission =
    nextStatus === "cancelled"
      ? "orders:cancel"
      : nextStatus === "completed"
        ? "orders:pickup_verify"
        : "orders:print";
  const authResult = await requireShopPermission(req, order.shop_id, requiredPermission);
  if (!authResult.ok) {
    return NextResponse.json({ error: authResult.error }, { status: authResult.status });
  }

  const currentStatus = order.status as OrderStatus;

  try {
    assertTransition(currentStatus, nextStatus);
  } catch (err) {
    if (err instanceof InvalidTransitionError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    throw err;
  }

  if (nextStatus === "completed" && !order.paid_at && !order.razorpay_payment_id) {
    return NextResponse.json(
      { error: "Unpaid or unverified orders cannot be marked as handed over" },
      { status: 409 }
    );
  }

  const update: Record<string, unknown> = { status: nextStatus };
  const timestampColumn = timestampColumnFor(nextStatus);
  if (timestampColumn) update[timestampColumn] = new Date().toISOString();

  let updatedOrder: Record<string, unknown> | null = null;

  // If cancelling a paid order that still has an unrefunded balance, atomically refund at Razorpay
  // and update order status together so concurrent requests cannot double-refund.
  if (nextStatus === "cancelled" && order.razorpay_payment_id && (order.amount_paise ?? 0) - (order.refunded_amount_paise ?? 0) > 0) {
    if (!hasShopPermission(authResult.role, "orders:refund")) {
      return NextResponse.json(
        { error: `Role '${authResult.role}' is not permitted to cancel and refund paid orders` },
        { status: 403 }
      );
    }

    try {
      await executeAtomicRefund({
        orderId: order.id,
        shopId: order.shop_id,
        reason: parsed.data.note ?? "Order cancelled by shop",
        initiatedBy: authResult.userId,
        cancelOrderIfNotCompleted: true,
      });
    } catch (err: unknown) {
      if (err instanceof RefundConflictError) {
        return NextResponse.json({ error: err.message }, { status: 409 });
      }
      if (err instanceof RefundValidationError) {
        return NextResponse.json({ error: err.message }, { status: err.status });
      }
      if (err instanceof RefundGatewayError) {
        return NextResponse.json(
          { error: `Cannot cancel paid order because refund failed: ${err.message}` },
          { status: 502 }
        );
      }
      console.error("[PATCH /api/orders/[orderId]/status] Unexpected cancel refund error:", {
        orderId: order.id,
        message: err instanceof Error ? err.message : String(err),
      });
      return NextResponse.json(
        { error: "Cannot cancel paid order because refund failed" },
        { status: 500 }
      );
    }

    let { data: refreshedOrder, error: reloadError } = await supabase
      .from("orders")
      .select(SAFE_ORDER_SELECT_FULL)
      .eq("id", params.orderId)
      .eq("shop_id", order.shop_id)
      .maybeSingle();
    if (reloadError?.code === "42703") {
      const fallback = await supabase
        .from("orders")
        .select(SAFE_ORDER_SELECT_CORE)
        .eq("id", params.orderId)
        .eq("shop_id", order.shop_id)
        .maybeSingle();
      refreshedOrder = fallback.data as typeof refreshedOrder;
      reloadError = fallback.error;
    }
    if (reloadError || !refreshedOrder) {
      return NextResponse.json({ error: "Failed to load cancelled order" }, { status: 500 });
    }
    updatedOrder = refreshedOrder as Record<string, unknown>;
  } else {
    let { data: directUpdated, error: updateError } = await supabase
      .from("orders")
      .update(update)
      .eq("id", params.orderId)
      .eq("shop_id", order.shop_id)
      .eq("status", currentStatus)
      .select(SAFE_ORDER_SELECT_FULL)
      .maybeSingle();

    if (updateError?.code === "42703") {
      const fallback = await supabase
        .from("orders")
        .update(update)
        .eq("id", params.orderId)
        .eq("shop_id", order.shop_id)
        .eq("status", currentStatus)
        .select(SAFE_ORDER_SELECT_CORE)
        .maybeSingle();
      directUpdated = fallback.data as typeof directUpdated;
      updateError = fallback.error;
    }

    if (updateError) {
      return NextResponse.json({ error: "Failed to update order" }, { status: 500 });
    }
    if (!directUpdated) {
      return NextResponse.json({ error: "Order status changed concurrently; please refresh" }, { status: 409 });
    }
    updatedOrder = directUpdated as Record<string, unknown>;
  }

  await runAfter(async () => {
    await supabase.from("order_status_history").insert({
      order_id: params.orderId,
      from_status: currentStatus,
      to_status: nextStatus,
      changed_by: authResult.userId,
      note: parsed.data.note ?? (nextStatus === "completed" ? "Handed over at counter" : null),
    });

    // "Start Printing" also queues the actual print job for the shop's agent
    // to pick up (see printq-print-agent). This is separate from order.status
    // because the physical print can still fail for hardware reasons after
    // the order has already moved to 'printing'.
    if (nextStatus === "printing") {
      const jobResult = await ensureActivePrintJob(supabase, {
        orderId: order.id,
        shopId: order.shop_id,
        documentId: order.document_id,
      });
      if (jobResult.error) {
        console.error("[PATCH /api/orders/[orderId]/status] Failed to queue print job:", {
          orderId: order.id,
          error: jobResult.error,
        });
      }
    }

    const copy = NOTIFICATION_COPY[nextStatus];
    if (copy) {
      const orderLabel = formatSimpleOrderLabel({
        id: order.id,
        daily_order_number: (updatedOrder as { daily_order_number?: string | null }).daily_order_number,
        status: nextStatus,
      });
      const displayOrderNumber = orderLabel.isSequential
        ? (updatedOrder as { daily_order_number?: string | null }).daily_order_number || orderLabel.label.replace(/^#/, "")
        : null;

      await Promise.allSettled([
        createNotification({
          userId: order.student_id,
          orderId: order.id,
          type: copy.type,
          title: copy.title,
          body:
            nextStatus === "ready"
              ? `${orderLabel.isSequential ? `Order ${orderLabel.label}` : "Your order"} is ready. Show your order number or receipt at the counter.`
              : undefined,
          data: {
            orderId: order.id,
            ...(displayOrderNumber ? { orderNumber: displayOrderNumber } : {}),
            status: nextStatus,
            url: `/customer/order/${order.id}`,
          },
        }),
        notifyShopTeam({
          shopId: order.shop_id,
          orderId: order.id,
          type: copy.type,
          title: `${orderLabel.isSequential ? `Order ${orderLabel.label}` : "Order"} moved to ${nextStatus}`,
          body: `Status updated from ${currentStatus} to ${nextStatus}.`,
          excludeUserId: authResult.userId,
          data: {
            orderId: order.id,
            ...(displayOrderNumber ? { orderNumber: displayOrderNumber } : {}),
            shopId: order.shop_id,
            status: nextStatus,
            shopNotification: true,
            url: `/shop/orders?orderId=${order.id}`,
          },
        }),
      ]);
    }
  });

  return NextResponse.json({ order: updatedOrder });
}
