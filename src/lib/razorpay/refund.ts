/**
 * lib/razorpay/refund.ts
 * Issues a refund (full or partial) through the shop's own Razorpay
 * account — same account that received the payment, per the per-shop model.
 * Uses DB `reserve_order_refund` RPC (FOR UPDATE lock + partial unique index)
 * plus a per-process mutex fallback so concurrent requests can never issue
 * duplicate refunds or exceed the captured payment amount.
 */

import { getServiceRoleClient } from "@/lib/supabase/admin";
import { getShopRazorpayClient } from "@/lib/razorpay/client";

export class RefundConflictError extends Error {
  status = 409;
  constructor(message: string) {
    super(message);
    this.name = "RefundConflictError";
  }
}

export class RefundValidationError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "RefundValidationError";
    this.status = status;
  }
}

export class RefundGatewayError extends Error {
  status = 502;
  constructor(message: string) {
    super(message);
    this.name = "RefundGatewayError";
  }
}

export interface IssueRefundParams {
  orderId: string;
  shopId: string;
  paymentId: string; // razorpay_payment_id on the order
  amountPaise: number; // amount to refund, in paise
  reason?: string;
  initiatedBy: string; // profiles.id
}

export interface IssueRefundResult {
  refundId: string; // our internal refunds.id
  razorpayRefundId: string | null;
  status: "completed" | "failed";
}

export interface AtomicRefundParams {
  orderId: string;
  shopId: string;
  requestedAmountPaise?: number;
  reason?: string;
  initiatedBy: string;
  disputeId?: string;
  resolutionNote?: string;
  cancelOrderIfNotCompleted?: boolean;
}

export interface AtomicRefundResult {
  refundId: string;
  razorpayRefundId: string | null;
  amountRefundedPaise: number;
  totalRefundedPaise: number;
  refundStatus: "partial" | "full";
  studentId: string;
  orderStatus: string;
  updatedDispute?: Record<string, unknown> | null;
}

// Per-order async serialization inside the same Node process (covers concurrent
// requests and tests even before migration 0035 RPC/unique index is applied).
const orderRefundQueues = new Map<string, Promise<unknown>>();

async function withOrderRefundLock<T>(orderId: string, fn: () => Promise<T>): Promise<T> {
  const prev = orderRefundQueues.get(orderId) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  orderRefundQueues.set(orderId, prev.then(() => gate, () => gate));

  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (orderRefundQueues.get(orderId) === gate) {
      orderRefundQueues.delete(orderId);
    }
  }
}

function isMissingReserveRpcError(err: { code?: string; message?: string } | null): boolean {
  if (!err) return false;
  if (err.code === "PGRST202" || err.code === "42883") return true;
  return Boolean(
    err.message?.includes("reserve_order_refund") &&
      (err.message.includes("does not exist") || err.message.includes("Could not find the function"))
  );
}

function mapReserveRpcException(err: { message?: string; code?: string }): Error {
  const msg = err.message || "";
  if (msg.includes("ORDER_NOT_FOUND")) return new RefundValidationError("Order not found", 404);
  if (msg.includes("DISPUTE_NOT_FOUND")) return new RefundValidationError("Dispute not found", 404);
  if (msg.includes("FORBIDDEN_SHOP_MISMATCH")) return new RefundValidationError("Forbidden", 403);
  if (msg.includes("DISPUTE_ALREADY_RESOLVED")) {
    return new RefundConflictError("This dispute has already been resolved");
  }
  if (msg.includes("ORDER_NOT_PAID")) {
    return new RefundValidationError("This order was never paid — nothing to refund", 400);
  }
  if (msg.includes("ORDER_ALREADY_FULLY_REFUNDED")) {
    return new RefundConflictError("This order has already been fully refunded");
  }
  if (msg.includes("REFUND_EXCEEDS_REMAINING")) {
    return new RefundValidationError("Refund amount exceeds what remains unrefunded", 400);
  }
  if (err.code === "23505" || msg.includes("uq_refunds_one_processing_per_order")) {
    return new RefundConflictError("A refund is already in progress for this order");
  }
  return new Error(msg || "Failed to reserve refund slot");
}

function looksLikeGatewayTimeout(err: unknown): boolean {
  const msg = (
    (err as { message?: string; code?: string })?.code ||
    (err as { message?: string })?.message ||
    ""
  ).toLowerCase();
  return (
    msg.includes("timeout") ||
    msg.includes("timed out") ||
    msg.includes("etimedout") ||
    msg.includes("econnaborted") ||
    msg.includes("econnreset") ||
    msg.includes("504")
  );
}

export async function issueRefund(
  params: IssueRefundParams
): Promise<IssueRefundResult> {
  const supabase = getServiceRoleClient();

  const { data: refundRow, error: insertError } = await supabase
    .from("refunds")
    .insert({
      order_id: params.orderId,
      shop_id: params.shopId,
      amount_paise: params.amountPaise,
      reason: params.reason,
      initiated_by: params.initiatedBy,
      status: "processing",
    })
    .select()
    .single();

  if (insertError) {
    if (insertError.code === "23505") {
      throw new RefundConflictError("A refund is already in progress for this order");
    }
    throw new Error("Failed to record refund attempt");
  }
  if (!refundRow) {
    throw new Error("Failed to record refund attempt");
  }

  return completeGatewayRefund(supabase, {
    refundId: refundRow.id,
    orderId: params.orderId,
    shopId: params.shopId,
    paymentId: params.paymentId,
    amountPaise: params.amountPaise,
    reason: params.reason,
  });
}

async function completeGatewayRefund(
  supabase: ReturnType<typeof getServiceRoleClient>,
  params: {
    refundId: string;
    orderId: string;
    shopId: string;
    paymentId: string;
    amountPaise: number;
    reason?: string;
  }
): Promise<IssueRefundResult> {
  try {
    const { client } = await getShopRazorpayClient(params.shopId);
    let razorpayRefundId: string | null = null;

    try {
      const razorpayRefund = await client.payments.refund(params.paymentId, {
        amount: params.amountPaise,
        receipt: params.refundId,
        notes: {
          printq_order_id: params.orderId,
          printq_refund_id: params.refundId,
          reason: (params.reason ?? "").slice(0, 200),
        },
      });
      razorpayRefundId = razorpayRefund.id;
    } catch (gatewayErr: unknown) {
      // If Razorpay timed out / connection dropped after accepting, check if refund already exists for this receipt.
      if (looksLikeGatewayTimeout(gatewayErr) && typeof client.payments.fetchMultipleRefund === "function") {
        try {
          const existingList = (await client.payments.fetchMultipleRefund(params.paymentId, {
            count: 20,
          })) as { items?: Array<{ id: string; receipt?: string | null; status?: string; notes?: Record<string, string> }> };
          const matched = existingList?.items?.find(
            (r) =>
              r.status !== "failed" &&
              (r.receipt === params.refundId || r.notes?.printq_refund_id === params.refundId)
          );
          if (matched?.id) {
            razorpayRefundId = matched.id;
          }
        } catch {
          // Recovery lookup best-effort; fall through to failure mark below
        }
      }
      if (!razorpayRefundId) {
        throw gatewayErr;
      }
    }

    const { error: refundUpdateError } = await supabase
      .from("refunds")
      .update({ razorpay_refund_id: razorpayRefundId, status: "completed" })
      .eq("id", params.refundId);

    if (refundUpdateError) {
      throw new Error(`Refund succeeded at Razorpay but failed to update refund record: ${refundUpdateError.message}`);
    }

    return {
      refundId: params.refundId,
      razorpayRefundId,
      status: "completed",
    };
  } catch (err: unknown) {
    const { error: failErr } = await supabase
      .from("refunds")
      .update({ status: "failed" })
      .eq("id", params.refundId);
    if (failErr) {
      console.error("[refund] Failed to mark refund row as failed:", failErr.message);
    }
    const rawMsg =
      (err as { error?: { description?: string }; message?: string })?.error?.description ||
      (err as { message?: string })?.message ||
      "Refund failed at Razorpay";
    throw new RefundGatewayError(rawMsg);
  }
}

export async function executeAtomicRefund(
  params: AtomicRefundParams
): Promise<AtomicRefundResult> {
  return withOrderRefundLock(params.orderId, async () => {
    const supabase = getServiceRoleClient();

    let reservation: {
      refundId: string;
      amountToRefund: number;
      paymentId: string;
      studentId: string;
      orderStatus: string;
      orderAmountPaise: number;
      previousRefundedPaise: number;
    } | null = null;

    // Path 1: Postgres FOR UPDATE RPC + partial unique index (preferred in prod once 0035 is applied).
    if (typeof (supabase as { rpc?: unknown }).rpc === "function") {
      const { data: rpcRows, error: rpcError } = await supabase.rpc("reserve_order_refund", {
        p_order_id: params.orderId,
        p_shop_id: params.shopId,
        p_requested_amount_paise: params.requestedAmountPaise ?? null,
        p_reason: params.reason ?? null,
        p_initiated_by: params.initiatedBy,
        p_dispute_id: params.disputeId ?? null,
      });

      if (!rpcError && rpcRows) {
        const row = (Array.isArray(rpcRows) ? rpcRows[0] : rpcRows) as
          | {
              refund_id: string;
              amount_paise: number;
              payment_id: string;
              student_id: string;
              order_status: string;
              order_amount_paise: number;
              previous_refunded_paise: number;
            }
          | undefined;
        if (row) {
          reservation = {
            refundId: row.refund_id,
            amountToRefund: row.amount_paise,
            paymentId: row.payment_id,
            studentId: row.student_id,
            orderStatus: row.order_status,
            orderAmountPaise: row.order_amount_paise,
            previousRefundedPaise: row.previous_refunded_paise,
          };
        }
      } else if (rpcError && !isMissingReserveRpcError(rpcError)) {
        throw mapReserveRpcException(rpcError);
      }
    }

    // Path 2: Pre-0035 fallback serialized by withOrderRefundLock + partial unique index handling.
    if (!reservation) {
      const { data: order, error: orderErr } = await supabase
        .from("orders")
        .select("id, shop_id, student_id, status, amount_paise, refunded_amount_paise, razorpay_payment_id")
        .eq("id", params.orderId)
        .single();

      if (orderErr || !order) {
        throw new RefundValidationError("Order not found", 404);
      }
      if (order.shop_id !== params.shopId) {
        throw new RefundValidationError("Forbidden", 403);
      }
      if (!order.razorpay_payment_id) {
        throw new RefundValidationError("This order was never paid — nothing to refund", 400);
      }

      if (params.disputeId) {
        const { data: dispute, error: dispErr } = await supabase
          .from("disputes")
          .select("id, status")
          .eq("id", params.disputeId)
          .eq("order_id", params.orderId)
          .single();
        if (dispErr || !dispute) {
          throw new RefundValidationError("Dispute not found", 404);
        }
        if (dispute.status !== "open") {
          throw new RefundConflictError("This dispute has already been resolved");
        }
      }

      const prevRefunded = Number(order.refunded_amount_paise ?? 0);
      const remaining = Number(order.amount_paise ?? 0) - prevRefunded;
      if (remaining <= 0) {
        throw new RefundConflictError("This order has already been fully refunded");
      }

      const amountToRefund = params.requestedAmountPaise ?? remaining;
      if (amountToRefund <= 0 || amountToRefund > remaining) {
        throw new RefundValidationError(
          `Cannot refund ₹${(amountToRefund / 100).toFixed(2)} — only ₹${(remaining / 100).toFixed(2)} remains unrefunded`,
          400
        );
      }

      const { data: inFlight } = await supabase
        .from("refunds")
        .select("id")
        .eq("order_id", order.id)
        .eq("status", "processing")
        .maybeSingle();

      if (inFlight) {
        throw new RefundConflictError("A refund is already in progress for this order");
      }

      const { data: insertedRefund, error: insertErr } = await supabase
        .from("refunds")
        .insert({
          order_id: order.id,
          shop_id: order.shop_id,
          amount_paise: amountToRefund,
          reason: params.reason,
          initiated_by: params.initiatedBy,
          status: "processing",
        })
        .select()
        .single();

      if (insertErr) {
        if (insertErr.code === "23505") {
          throw new RefundConflictError("A refund is already in progress for this order");
        }
        throw new Error("Failed to record refund attempt");
      }
      if (!insertedRefund) {
        throw new Error("Failed to record refund attempt");
      }

      reservation = {
        refundId: insertedRefund.id,
        amountToRefund,
        paymentId: order.razorpay_payment_id,
        studentId: order.student_id,
        orderStatus: order.status,
        orderAmountPaise: order.amount_paise,
        previousRefundedPaise: prevRefunded,
      };
    }

    const completed = await completeGatewayRefund(supabase, {
      refundId: reservation.refundId,
      orderId: params.orderId,
      shopId: params.shopId,
      paymentId: reservation.paymentId,
      amountPaise: reservation.amountToRefund,
      reason: params.reason,
    });

    const newRefundedTotal = reservation.previousRefundedPaise + reservation.amountToRefund;
    const isFullRefund = newRefundedTotal >= reservation.orderAmountPaise;

    const orderUpdate: Record<string, unknown> = {
      refunded_amount_paise: newRefundedTotal,
      refund_status: isFullRefund ? "full" : "partial",
    };
    if (params.cancelOrderIfNotCompleted && reservation.orderStatus !== "completed") {
      orderUpdate.status = "cancelled";
      orderUpdate.cancelled_at = new Date().toISOString();
    }

    const { data: updatedOrderRow, error: orderUpdateError } = await supabase
      .from("orders")
      .update(orderUpdate)
      .eq("id", params.orderId)
      .eq("refunded_amount_paise", reservation.previousRefundedPaise)
      .select("id")
      .maybeSingle();

    if (orderUpdateError || !updatedOrderRow) {
      throw new Error(
        orderUpdateError?.message || "Order refund total could not be updated due to concurrent state change."
      );
    }

    let updatedDispute: Record<string, unknown> | null = null;
    if (params.disputeId) {
      const { data: disputeRow, error: disputeUpdateError } = await supabase
        .from("disputes")
        .update({
          status: "resolved_refunded",
          resolution_note: params.resolutionNote,
          refund_id: completed.refundId,
          resolved_by: params.initiatedBy,
          resolved_at: new Date().toISOString(),
        })
        .eq("id", params.disputeId)
        .eq("status", "open")
        .select()
        .maybeSingle();

      if (disputeUpdateError || !disputeRow) {
        throw new Error(
          disputeUpdateError?.message || "Failed to update dispute status after refund."
        );
      }
      updatedDispute = disputeRow as Record<string, unknown>;
    }

    return {
      refundId: completed.refundId,
      razorpayRefundId: completed.razorpayRefundId,
      amountRefundedPaise: reservation.amountToRefund,
      totalRefundedPaise: newRefundedTotal,
      refundStatus: isFullRefund ? "full" : "partial",
      studentId: reservation.studentId,
      orderStatus: reservation.orderStatus,
      updatedDispute,
    };
  });
}
