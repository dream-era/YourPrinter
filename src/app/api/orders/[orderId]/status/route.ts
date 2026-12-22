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
import { hasShopPermission, requireShopPermission } from "@/lib/auth/require-shop-access";
import {
  assertTransition,
  InvalidTransitionError,
  timestampColumnFor,
  type OrderStatus,
} from "@/lib/orders/state-machine";
import { getDisplayOrderNumber } from "@/lib/orders/order-number";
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

export async function PATCH(req: NextRequest, props: { params: Promise<{ orderId: string }> }) {
  const params = await props.params;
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
    .single();

  if (fetchError || !order) {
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
      const message = err instanceof Error ? err.message : "Refund failed at Razorpay";
      const status = err instanceof RefundGatewayError ? 502 : 500;
      return NextResponse.json(
        { error: `Cannot cancel paid order because refund failed: ${message}` },
        { status }
      );
    }

    const { data: refreshedOrder, error: reloadError } = await supabase
      .from("orders")
      .select()
      .eq("id", params.orderId)
      .single();
    if (reloadError || !refreshedOrder) {
      return NextResponse.json({ error: "Failed to load cancelled order" }, { status: 500 });
    }
    updatedOrder = refreshedOrder as Record<string, unknown>;
  } else {
    const { data: directUpdated, error: updateError } = await supabase
      .from("orders")
      .update(update)
      .eq("id", params.orderId)
      .eq("status", currentStatus)
      .select()
      .maybeSingle();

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
      await supabase.from("print_jobs").insert({
        order_id: order.id,
        shop_id: order.shop_id,
        document_id: order.document_id,
        status: "queued",
      });
    }

    const copy = NOTIFICATION_COPY[nextStatus];
    if (copy) {
      const displayOrderNumber = getDisplayOrderNumber({
        id: order.id,
        daily_order_number: (updatedOrder as { daily_order_number?: string | null }).daily_order_number,
      });

      await Promise.all([
        createNotification({
          userId: order.student_id,
          orderId: order.id,
          type: copy.type,
          title: copy.title,
          body:
            nextStatus === "ready"
              ? `Order #${displayOrderNumber} is ready. Show your order number or receipt at the counter.`
              : undefined,
          data: {
            orderId: order.id,
            orderNumber: displayOrderNumber,
            status: nextStatus,
            url: `/customer/order/${order.id}`,
          },
        }),
        notifyShopTeam({
          shopId: order.shop_id,
          orderId: order.id,
          type: copy.type,
          title: `Order #${displayOrderNumber} moved to ${nextStatus}`,
          body: `Status updated from ${currentStatus} to ${nextStatus}.`,
          excludeUserId: authResult.userId,
          data: {
            orderId: order.id,
            orderNumber: displayOrderNumber,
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
