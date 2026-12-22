/**
 * POST /api/disputes/[disputeId]/resolve
 * Body: { action: "refund" | "reject", amountPaise?: number, note?: string }
 * Owner/staff only. "refund" reuses the same issueRefund() helper as the
 * direct refund route — a dispute resolution and a manual refund end up in
 * the same `refunds` table either way.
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
  action: z.enum(["refund", "reject"]),
  amountPaise: z.number().int().positive().optional(),
  note: z.string().max(500).optional(),
});

export async function POST(req: NextRequest, props: { params: Promise<{ disputeId: string }> }) {
  const params = await props.params;
  const body = await req.json().catch(() => null);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid input", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const supabase = getServiceRoleClient();
  const { data: dispute, error: fetchError } = await supabase
    .from("disputes")
    .select("id, order_id, shop_id, raised_by, status")
    .eq("id", params.disputeId)
    .single();

  if (fetchError || !dispute) {
    return NextResponse.json({ error: "Dispute not found" }, { status: 404 });
  }

  const authResult = await requireShopPermission(req, dispute.shop_id, "disputes:resolve");
  if (!authResult.ok) {
    return NextResponse.json({ error: authResult.error }, { status: authResult.status });
  }

  if (dispute.status !== "open") {
    return NextResponse.json({ error: "This dispute has already been resolved" }, { status: 409 });
  }

  if (parsed.data.action === "reject") {
    const { data: updated, error: rejectErr } = await supabase
      .from("disputes")
      .update({
        status: "resolved_rejected",
        resolution_note: parsed.data.note,
        resolved_by: authResult.userId,
        resolved_at: new Date().toISOString(),
      })
      .eq("id", dispute.id)
      .eq("status", "open")
      .select()
      .maybeSingle();

    if (rejectErr || !updated) {
      return NextResponse.json(
        { error: "Dispute could not be rejected (may already be resolved)" },
        { status: rejectErr ? 500 : 409 }
      );
    }

    await createNotification({
      userId: dispute.raised_by,
      orderId: dispute.order_id,
      type: "order_cancelled",
      title: "Your dispute was reviewed",
      body: parsed.data.note ?? "The shop was unable to approve a refund for this order.",
    });

    return NextResponse.json({ dispute: updated });
  }

  // action === "refund"
  let refundOutcome;
  try {
    refundOutcome = await executeAtomicRefund({
      orderId: dispute.order_id,
      shopId: dispute.shop_id,
      requestedAmountPaise: parsed.data.amountPaise,
      reason: `Dispute resolution: ${parsed.data.note ?? ""}`,
      initiatedBy: authResult.userId,
      disputeId: dispute.id,
      resolutionNote: parsed.data.note,
      cancelOrderIfNotCompleted: false,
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
      { error: err instanceof Error ? err.message : "Failed to complete dispute refund" },
      { status: 500 }
    );
  }

  await createNotification({
    userId: dispute.raised_by,
    orderId: dispute.order_id,
    type: "order_cancelled",
    title: "Refund issued for your dispute",
    body: `₹${(refundOutcome.amountRefundedPaise / 100).toFixed(2)} refunded to your original payment method.`,
  });

  return NextResponse.json({ dispute: refundOutcome.updatedDispute });
}
