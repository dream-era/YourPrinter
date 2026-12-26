/**
 * GET /api/cron/cleanup-documents
 * Deletes uploaded documents from Backblaze B2 (all object versions) and
 * Supabase `documents` table N days (default 7, via DOCUMENT_RETENTION_DAYS)
 * after their associated order is completed or cancelled.
 * Skips any order with an open dispute or active/processed refund.
 */

import { NextRequest, NextResponse } from "next/server";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import { deleteAllObjectVersions } from "@/lib/storage/b2";
import { EXPIRED_DOC_GRACE_HOURS } from "@/lib/policies/constants";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const cronSecret = process.env.CRON_SECRET?.trim();
  const authHeader = req.headers.get("authorization");
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const retentionDaysRaw = Number(process.env.DOCUMENT_RETENTION_DAYS || 7);
  const retentionDays =
    Number.isFinite(retentionDaysRaw) && retentionDaysRaw >= 1
      ? Math.trunc(retentionDaysRaw)
      : 7;
  const cutoffIso = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();

  const supabase = getServiceRoleClient();
  const { data: orders, error } = await supabase
    .from("orders")
    .select("id, document_id, status, refund_status, completed_at, cancelled_at")
    .in("status", ["completed", "cancelled"])
    .not("document_id", "is", null)
    .or(`completed_at.lte.${cutoffIso},cancelled_at.lte.${cutoffIso}`)
    .limit(100);

  if (error) {
    return NextResponse.json({ error: "Failed to query expired orders" }, { status: 500 });
  }

  const candidates = orders || [];
  let deleted = 0;
  let skipped = 0;
  let failed = 0;

  if (candidates.length > 0) {
    const orderIds = candidates.map((o) => o.id);
    const { data: openDisputes } = await supabase
      .from("disputes")
      .select("order_id")
      .in("order_id", orderIds)
      .eq("status", "open");

    const openDisputeOrderIds = new Set((openDisputes || []).map((d) => d.order_id));

    for (const order of candidates) {
      if (
        !order.document_id ||
        openDisputeOrderIds.has(order.id) ||
        order.refund_status === "processing" ||
        order.refund_status === "processed"
      ) {
        skipped += 1;
        continue;
      }

      const { data: doc } = await supabase
        .from("documents")
        .select("id, storage_path, storage_provider, deleted_at")
        .eq("id", order.document_id)
        .maybeSingle();

      if (!doc || doc.deleted_at || !doc.storage_path) {
        skipped += 1;
        continue;
      }

      try {
        if ((doc.storage_provider ?? "supabase") === "backblaze" && doc.storage_path) {
          await deleteAllObjectVersions(doc.storage_path);
        }

        // Soft-delete document ONLY after B2 versioned deletion succeeded (preserves orders.document_id FK)
        const { error: delErr } = await supabase
          .from("documents")
          .update({ deleted_at: new Date().toISOString(), storage_path: null })
          .eq("id", doc.id);
        if (delErr) {
          failed += 1;
        } else {
          deleted += 1;
        }
      } catch {
        failed += 1;
      }
    }
  }

  console.info("[cron/cleanup-documents] Retention pass complete", {
    retentionDays,
    scanned: candidates.length,
    deleted,
    skipped,
    failed,
  });

  // Pass 2: Clean up abandoned unpaid (expired) orders after 24-hour grace period.
  const expiredGraceCutoffIso = new Date(
    Date.now() - EXPIRED_DOC_GRACE_HOURS * 60 * 60 * 1000
  ).toISOString();
  let expiredScanned = 0;
  let expiredDeleted = 0;
  let expiredSkipped = 0;
  let expiredFailed = 0;

  const { data: expiredOrders } = await supabase
    .from("orders")
    .select("id, document_id, status, paid_at, razorpay_payment_id, expired_at, created_at")
    .in("status", ["expired"])
    .not("document_id", "is", null)
    .or(`expired_at.lte.${expiredGraceCutoffIso},created_at.lte.${expiredGraceCutoffIso}`)
    .limit(100);

  for (const expOrder of expiredOrders ?? []) {
    expiredScanned += 1;
    const effectiveExpiredAt = expOrder.expired_at || expOrder.created_at;
    if (
      expOrder.status !== "expired" ||
      !expOrder.document_id ||
      expOrder.paid_at ||
      expOrder.razorpay_payment_id ||
      (effectiveExpiredAt && Date.parse(effectiveExpiredAt) > Date.parse(expiredGraceCutoffIso))
    ) {
      expiredSkipped += 1;
      continue;
    }

    // Never delete if another non-expired/non-failed order references the same document.
    const { data: siblingOrders } = await supabase
      .from("orders")
      .select("id, status, paid_at")
      .eq("document_id", expOrder.document_id)
      .neq("id", expOrder.id);

    const hasProtectedSibling = (siblingOrders ?? []).some(
      (s) => s.paid_at || !["expired", "failed"].includes(s.status)
    );
    if (hasProtectedSibling) {
      expiredSkipped += 1;
      continue;
    }

    const { data: doc } = await supabase
      .from("documents")
      .select("id, storage_path, storage_provider, deleted_at")
      .eq("id", expOrder.document_id)
      .maybeSingle();

    if (!doc || doc.deleted_at || !doc.storage_path) {
      expiredSkipped += 1;
      continue;
    }

    try {
      if ((doc.storage_provider ?? "supabase") === "backblaze" && doc.storage_path) {
        await deleteAllObjectVersions(doc.storage_path);
      }
      const { error: delErr } = await supabase
        .from("documents")
        .update({ deleted_at: new Date().toISOString(), storage_path: null })
        .eq("id", doc.id);
      if (delErr) expiredFailed += 1;
      else expiredDeleted += 1;
    } catch {
      expiredFailed += 1;
    }
  }

  return NextResponse.json({
    retentionDays,
    scanned: candidates.length,
    deleted,
    skipped,
    failed,
    expiredCleanup: {
      graceHours: EXPIRED_DOC_GRACE_HOURS,
      scanned: expiredScanned,
      deleted: expiredDeleted,
      skipped: expiredSkipped,
      failed: expiredFailed,
    },
  });
}
