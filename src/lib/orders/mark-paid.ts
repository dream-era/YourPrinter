/**
 * src/lib/orders/mark-paid.ts
 * The single place an order moves pending_payment -> accepted after payment
 * is CONFIRMED. Used by: payments/verify, the Razorpay webhook, and the
 * reconcile routes. The update is atomic (guarded on status = pending_payment),
 * so verify + webhook racing each other can only win once - no duplicate
 * notifications, no double auto-print.
 */

import { getServiceRoleClient } from "@/lib/supabase/server";
import { createNotification, notifyShopTeam } from "@/lib/notifications/create";
import { maybeAutoAdvanceToPrinting } from "@/lib/orders/auto-advance";
import { formatSimpleOrderLabel, getDisplayOrderNumber } from "@/lib/orders/order-number";
import { runAfter } from "@/lib/async/after";

export interface MarkPaidResult {
  changed: boolean;
  status: string;
  dailyOrderNumber?: string | null;
  dailyOrderDate?: string | null;
}

interface UpdatedOrderRow {
  id: string;
  shop_id: string;
  student_id: string;
  document_id: string;
  amount_paise: number;
  print_options: Record<string, unknown> | null;
  daily_order_number?: string | null;
  daily_order_date?: string | null;
}

function isMissingDailyRpcError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  if (error.code === "PGRST202" || error.code === "42883") {
    return true;
  }
  return (
    !error.code &&
    (error.message?.includes("Could not find the function public.confirm_paid_order_with_daily_number") === true ||
      (error.message?.includes("confirm_paid_order_with_daily_number") === true &&
        error.message?.includes("does not exist") === true))
  );
}

const inFlightMarkPaidLocks = new Map<string, Promise<unknown>>();

async function withMarkPaidLock<T>(orderId: string, fn: () => Promise<T>): Promise<T> {
  const prev = inFlightMarkPaidLocks.get(orderId) ?? Promise.resolve();
  const run = prev.catch(() => undefined).then(fn);
  const tail = run.then(
    () => undefined,
    () => undefined
  );
  inFlightMarkPaidLocks.set(orderId, tail);
  try {
    return await run;
  } finally {
    if (inFlightMarkPaidLocks.get(orderId) === tail) {
      inFlightMarkPaidLocks.delete(orderId);
    }
  }
}

export async function markOrderPaid(params: {
  orderId: string;
  razorpayPaymentId: string;
  commissionBps?: number;
}): Promise<MarkPaidResult> {
  return withMarkPaidLock(params.orderId, () => markOrderPaidLocked(params));
}

async function markOrderPaidLocked(params: {
  orderId: string;
  razorpayPaymentId: string;
  commissionBps?: number;
}): Promise<MarkPaidResult> {
  const supabase = getServiceRoleClient();
  const now = new Date().toISOString();

  let updated: UpdatedOrderRow | null = null;
  let usedRpc = false;

  if (typeof (supabase as { rpc?: unknown }).rpc === "function") {
    const { data: rpcData, error: rpcError } = await supabase.rpc(
      "confirm_paid_order_with_daily_number",
      {
        p_order_id: params.orderId,
        p_razorpay_payment_id: params.razorpayPaymentId,
        p_paid_at: now,
      }
    );

    if (!rpcError && rpcData) {
      usedRpc = true;
      const row = (Array.isArray(rpcData) ? rpcData[0] : rpcData) as
        | {
            changed: boolean;
            status: string;
            daily_order_date?: string | null;
            daily_order_number?: string | null;
            shop_id: string;
            student_id: string;
            document_id: string;
            amount_paise: number;
            print_options: Record<string, unknown> | null;
          }
        | undefined;

      if (!row) {
        return { changed: false, status: "unknown" };
      }
      if (!row.changed) {
        return {
          changed: false,
          status: row.status ?? "unknown",
          dailyOrderNumber: row.daily_order_number ?? null,
          dailyOrderDate: row.daily_order_date ?? null,
        };
      }

      updated = {
        id: params.orderId,
        shop_id: row.shop_id,
        student_id: row.student_id,
        document_id: row.document_id,
        amount_paise: row.amount_paise,
        print_options: row.print_options,
        daily_order_number: row.daily_order_number ?? null,
        daily_order_date: row.daily_order_date ?? null,
      };
    } else if (rpcError) {
      if (!isMissingDailyRpcError(rpcError)) {
        throw new Error(
          `markOrderPaid failed for order ${params.orderId} (${rpcError.code ?? "RPC_ERROR"}): ${rpcError.message}`
        );
      }
      console.warn(
        `[markOrderPaid] confirm_paid_order_with_daily_number unavailable (${rpcError.code ?? "missing_rpc"}); applying pre-0031 fallback for orderId=${params.orderId}`
      );
    }
  }

  if (!usedRpc) {
    const { data: fallbackUpdated, error } = await supabase
      .from("orders")
      .update({
        status: "accepted",
        razorpay_payment_id: params.razorpayPaymentId,
        paid_at: now,
        accepted_at: now,
      })
      .eq("id", params.orderId)
      .eq("status", "pending_payment")
      .select("id, shop_id, student_id, document_id, amount_paise, print_options")
      .maybeSingle();

    if (error) {
      throw new Error(`markOrderPaid failed for order ${params.orderId}: ${error.message}`);
    }

    if (!fallbackUpdated) {
      // Already processed (or not in a payable state) - report, don't re-run side effects.
      let { data: current, error: currentErr } = await supabase
        .from("orders")
        .select("status, daily_order_number, daily_order_date")
        .eq("id", params.orderId)
        .maybeSingle();

      if (currentErr?.code === "42703") {
        const retry = await supabase
          .from("orders")
          .select("status")
          .eq("id", params.orderId)
          .maybeSingle();
        current = retry.data
          ? { status: retry.data.status, daily_order_number: null, daily_order_date: null }
          : null;
      }

      return {
        changed: false,
        status: current?.status ?? "unknown",
        dailyOrderNumber: current?.daily_order_number ?? null,
        dailyOrderDate: current?.daily_order_date ?? null,
      };
    }

    updated = fallbackUpdated as UpdatedOrderRow;
  }

  if (!updated) {
    return { changed: false, status: "unknown" };
  }

  // Record order history & commission ledger synchronously so critical audit/accounting rows
  // are never dropped if background tasks time out.
  try {
    const { error: historyErr } = await supabase.from("order_status_history").insert({
      order_id: updated.id,
      from_status: "pending_payment",
      to_status: "accepted",
      changed_by: null,
      note: "Payment confirmed",
    });
    if (historyErr && historyErr.code !== "23505") {
      console.error("[markOrderPaid] order_status_history insert failed:", historyErr.message);
    }
  } catch (err) {
    console.error("[markOrderPaid] order_status_history insert failed:", err instanceof Error ? err.message : "unknown");
  }

  try {
    const { data: existingLedger } = await supabase
      .from("platform_commission_ledger")
      .select("id")
      .eq("order_id", updated.id)
      .maybeSingle();

    if (!existingLedger && typeof updated.amount_paise === "number") {
      let commissionBps: number;
      if (typeof params.commissionBps === "number" && Number.isFinite(params.commissionBps)) {
        commissionBps = params.commissionBps;
      } else {
        const { data: paymentSettings } = await supabase
          .from("shop_payment_settings")
          .select("commission_bps")
          .eq("shop_id", updated.shop_id)
          .maybeSingle();
        commissionBps = paymentSettings?.commission_bps ?? 1000;
      }
      const commissionPaise = Math.round((updated.amount_paise * commissionBps) / 10000);
      const { error: ledgerErr } = await supabase.from("platform_commission_ledger").insert({
        shop_id: updated.shop_id,
        order_id: updated.id,
        order_amount_paise: updated.amount_paise,
        commission_bps: commissionBps,
        commission_paise: commissionPaise,
      });
      if (ledgerErr && ledgerErr.code !== "23505") {
        console.error("[markOrderPaid] platform_commission_ledger insert failed:", ledgerErr.message);
      }
    }
  } catch (err) {
    console.error("[markOrderPaid] commission ledger write failed:", err instanceof Error ? err.message : "unknown");
  }

  // Run notifications and agent auto-advance inside Next.js `after()`.
  await runAfter(async () => {
    // Enrich notification metadata safely without exposing document contents or payment secrets
    const [{ data: studentProfile }, { data: docRow }] = await Promise.all([
      supabase
        .from("profiles")
        .select("full_name")
        .eq("id", updated.student_id)
        .maybeSingle(),
      supabase
        .from("documents")
        .select("original_filename, page_count")
        .eq("id", updated.document_id)
        .maybeSingle(),
    ]);

    const customerName = studentProfile?.full_name?.trim() || "Customer";
    const orderLabel = formatSimpleOrderLabel({
      id: updated.id,
      daily_order_number: updated.daily_order_number,
      order_number: (updated as { order_number?: string | null }).order_number,
      status: "accepted",
    });
    const orderNumber = getDisplayOrderNumber({
      id: updated.id,
      daily_order_number: updated.daily_order_number,
      order_number: (updated as { order_number?: string | null }).order_number,
    });
    const documentName = docRow?.original_filename || "Print Document";
    const pageCount = Number(docRow?.page_count || 1);
    const copies = Number((updated.print_options as any)?.copies || 1);
    const amountPaise = Number(updated.amount_paise || 0);

    const studentOrderSummary = orderLabel.isSequential ? `Order ${orderLabel.label}` : "Your order";

    await Promise.allSettled([
      notifyShopTeam({
        shopId: updated.shop_id,
        orderId: updated.id,
        type: "new_order",
        title: "New Print Order Received!",
        body: `You received a new print order from ${customerName} (${orderLabel.isSequential ? `${orderLabel.label} · ` : ""}₹${(amountPaise / 100).toFixed(2)}).`,
        requiredPermission: "orders:view",
        data: {
          orderId: updated.id,
          orderNumber,
          dailyOrderNumber: updated.daily_order_number ?? null,
          dailyOrderDate: updated.daily_order_date ?? null,
          shopId: updated.shop_id,
          customerName,
          documentName,
          pageCount,
          copies,
          amountPaise,
          paymentStatus: "paid",
          createdAt: now,
          url: `/shop/orders?orderId=${updated.id}`,
        },
      }),
      createNotification({
        userId: updated.student_id,
        orderId: updated.id,
        type: "order_accepted",
        title: "Payment Confirmed & Order Accepted!",
        body: `Your payment of ₹${(amountPaise / 100).toFixed(2)} is confirmed and ${studentOrderSummary} is queued at the shop.`,
        data: {
          orderId: updated.id,
          orderNumber,
          dailyOrderNumber: updated.daily_order_number ?? null,
          dailyOrderDate: updated.daily_order_date ?? null,
          status: "accepted",
          url: `/customer/order/${updated.id}`,
        },
      }),
    ]);

    await maybeAutoAdvanceToPrinting({
      orderId: updated.id,
      shopId: updated.shop_id,
      documentId: updated.document_id,
      studentId: updated.student_id,
    });
  });

  return {
    changed: true,
    status: "accepted",
    dailyOrderNumber: updated.daily_order_number ?? null,
    dailyOrderDate: updated.daily_order_date ?? null,
  };
}
