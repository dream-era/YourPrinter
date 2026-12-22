/**
 * POST /api/orders/[orderId]/refund
 * Body: { amountPaise?: number, reason?: string }
 * Omit amountPaise for a full refund of whatever hasn't already been refunded.
 *
 * Shop owner/staff only — this is the direct refund action (e.g. "we
 * printed it wrong, here's your money back"). For customer-initiated
 * disputes, see /api/orders/[orderId]/dispute + /api/disputes/[id]/resolve,
 * which calls this same underlying issueRefund() helper once approved.
 *
 * Cancels the order (if not already completed) in addition to refunding —
 * an order that's been refunded shouldn't stay in an active queue state.
 */

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import { requireShopPermission } from "@/lib/auth/require-shop-access";
import {
  executeAtomicRefund,
  RefundConflictError,
  RefundGatewayError,
  RefundValidationError,
} from "@/lib/razorpay/refund";
import { createNotification } from "@/lib/notifications/create";

const bodySchema = z.object({
  amountPaise: z.number().int().positive().optional(),
  reason: z.string().max(500).optional(),
});

export async function POST(req: NextRequest, props: { params: Promise<{ orderId: string }> }) {
  const params = await props.params;
  const body = await req.json().catch(() => ({}));
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid input", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const supabase = getServiceRoleClient();
  const { data: order, error: fetchError } = await supabase
    .from("orders")
    .select("id, shop_id")
    .eq("id", params.orderId)
    .single();

  if (fetchError || !order) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 });
  }

  const authResult = await requireShopPermission(req, order.shop_id, "orders:refund");
  if (!authResult.ok) {
    return NextResponse.json({ error: authResult.error }, { status: authResult.status });
  }

  let refundOutcome;
  try {
    refundOutcome = await executeAtomicRefund({
      orderId: order.id,
      shopId: order.shop_id,
      requestedAmountPaise: parsed.data.amountPaise,
      reason: parsed.data.reason,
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
      return NextResponse.json({ error: err.message }, { status: 502 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to complete refund" },
      { status: 500 }
    );
  }

  await createNotification({
    userId: refundOutcome.studentId,
    orderId: order.id,
    type: "order_cancelled",
    title: refundOutcome.refundStatus === "full" ? "Refund issued" : "Partial refund issued",
    body: `₹${(refundOutcome.amountRefundedPaise / 100).toFixed(2)} refunded to your original payment method.`,
  });

  return NextResponse.json({
    refundId: refundOutcome.refundId,
    amountRefundedPaise: refundOutcome.amountRefundedPaise,
    totalRefundedPaise: refundOutcome.totalRefundedPaise,
    refundStatus: refundOutcome.refundStatus,
  });
}
