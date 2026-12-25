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
  if (candidates.length === 0) {
    return NextResponse.json({
      retentionDays,
      scanned: 0,
      deleted: 0,
      skipped: 0,
      failed: 0,
    });
  }

  const orderIds = candidates.map((o) => o.id);
  const { data: openDisputes } = await supabase
    .from("disputes")
    .select("order_id")
    .in("order_id", orderIds)
    .eq("status", "open");

  const openDisputeOrderIds = new Set((openDisputes || []).map((d) => d.order_id));

  let deleted = 0;
  let skipped = 0;
  let failed = 0;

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

  console.info("[cron/cleanup-documents] Retention pass complete", {
    retentionDays,
    scanned: candidates.length,
    deleted,
    skipped,
    failed,
  });

  return NextResponse.json({
    retentionDays,
    scanned: candidates.length,
    deleted,
    skipped,
    failed,
  });
}
