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
import { getAuthenticatedUser } from "@/lib/auth/get-authenticated-user";
import { extractStaffTokenFromRequest, verifyStaffToken } from "@/lib/auth/staff-jwt";
import { requireShopPermission } from "@/lib/auth/require-shop-access";
import {
  executeAtomicRefund,
  RefundConflictError,
  RefundGatewayError,
  RefundValidationError,
} from "@/lib/razorpay/refund";
import { createNotification } from "@/lib/notifications/create";

const bodySchema = z
  .object({
    amountPaise: z.number().int().positive().max(10_000_000).optional(),
    fullRefund: z.boolean().optional(),
    reason: z
      .string()
      .trim()
      .min(3, "Refund reason must be at least 3 characters")
      .max(500, "Refund reason cannot exceed 500 characters")
      .optional(),
  })
  .strict()
  .refine(
    (data) => {
      if (data.amountPaise !== undefined) {
        return data.fullRefund !== true;
      }
      if (data.fullRefund === true) {
        return true;
      }
      return typeof data.reason === "string" && data.reason.length >= 3 && data.fullRefund !== false;
    },
    {
      message:
        "Specify amountPaise for a partial refund or set fullRefund: true with a refund reason.",
    }
  );

export async function POST(req: NextRequest, props: { params: Promise<{ orderId: string }> }) {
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

  let rawBodyText = "";
  try {
    rawBodyText = await req.text();
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  if (!rawBodyText.trim()) {
    return NextResponse.json({ error: "Refund request body is required" }, { status: 400 });
  }

  let rawBody: unknown;
  try {
    rawBody = JSON.parse(rawBodyText);
  } catch {
    return NextResponse.json({ error: "Malformed JSON payload" }, { status: 400 });
  }
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return NextResponse.json({ error: "Invalid refund payload" }, { status: 400 });
  }

  const supabase = getServiceRoleClient();
  const { data: order, error: fetchError } = await supabase
    .from("orders")
    .select("id, shop_id")
    .eq("id", params.orderId)
    .maybeSingle();

  if (fetchError) {
    console.error("[POST /api/orders/[orderId]/refund] Order lookup failed:", {
      orderId: params.orderId,
      code: fetchError.code,
      message: fetchError.message,
    });
    return NextResponse.json({ error: "Unable to load order right now." }, { status: 500 });
  }

  if (!order) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 });
  }

  const authResult = await requireShopPermission(req, order.shop_id, "orders:refund");
  if (!authResult.ok) {
    return NextResponse.json({ error: authResult.error }, { status: authResult.status });
  }

  const parsed = bodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid input", details: parsed.error.flatten() },
      { status: 400 }
    );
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
    console.error("[POST /api/orders/[orderId]/refund] Unexpected refund error:", {
      orderId: order.id,
      message: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json(
      { error: "Failed to complete refund" },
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
