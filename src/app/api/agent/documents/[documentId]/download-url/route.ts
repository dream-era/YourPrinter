/**
 * GET /api/agent/documents/[documentId]/download-url
 *
 * Agent-authenticated version of the download URL endpoint.
 * Returns a short-lived signed URL from the appropriate storage provider:
 * - Backblaze B2 (storage_provider = 'backblaze') for new documents
 * - Supabase Storage (storage_provider = 'supabase') for legacy documents
 *
 * Security:
 * - Only an authenticated agent for the document's shop may request the URL.
 * - Agent for Shop A cannot access documents belonging to Shop B.
 * - The document must be in 'ready' status.
 * - URLs expire in 5 minutes.
 * - B2 credentials are never sent to the agent/browser.
 */

import { NextRequest, NextResponse } from "next/server";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import { requireAgent } from "@/lib/auth/require-agent";
import { getSignedDownloadUrl as b2GetSignedDownloadUrl, DOWNLOAD_URL_EXPIRY_SECONDS } from "@/lib/storage/b2";

const LEGACY_SUPABASE_BUCKET = "documents";

export async function GET(
  req: NextRequest,
  props: { params: Promise<{ documentId: string }> }
) {
  const params = await props.params;

  // ── 1. Agent authentication ────────────────────────────────────────────────
  const authResult = await requireAgent(req);
  if (!authResult.ok) {
    return NextResponse.json({ error: authResult.error }, { status: authResult.status });
  }

  const supabase = getServiceRoleClient();

  // ── 2. Fetch document ──────────────────────────────────────────────────────
  const { data: document, error } = await supabase
    .from("documents")
    .select("id, storage_path, storage_provider, shop_id, status, deleted_at")
    .eq("id", params.documentId)
    .single();

  if (error || !document) {
    return NextResponse.json({ error: "Document not found" }, { status: 404 });
  }

  // ── 3. Authorization — agent can only access paid orders belonging to its shop ─
  if (document.shop_id !== authResult.shopId) {
    return NextResponse.json({ error: "Document not found" }, { status: 404 });
  }

  const PAID_ORDER_STATUSES = ["accepted", "printing", "ready", "completed"];
  const { data: paidDirectRows } = await supabase
    .from("orders")
    .select("id, shop_id, status")
    .eq("document_id", document.id)
    .limit(20);

  let hasPaidOrder = (paidDirectRows ?? []).some(
    (row: { shop_id?: string; status?: string }) =>
      row.shop_id === authResult.shopId && PAID_ORDER_STATUSES.includes(row.status || "")
  );

  if (!hasPaidOrder) {
    try {
      const { data: linkedRows } = await supabase
        .from("order_documents")
        .select("order_id, order:orders!inner(shop_id, status)")
        .eq("document_id", document.id)
        .limit(5);
      hasPaidOrder = (linkedRows ?? []).some((row: any) => {
        const ord = Array.isArray(row.order) ? row.order[0] : row.order;
        return ord?.shop_id === authResult.shopId && PAID_ORDER_STATUSES.includes(ord?.status);
      });
    } catch {
      // Fallback when order_documents is not yet migrated
    }
  }

  if (!hasPaidOrder) {
    const { data: recentPaidOrders } = await supabase
      .from("orders")
      .select("id, status, print_options")
      .eq("shop_id", authResult.shopId)
      .order("created_at", { ascending: false })
      .limit(50);
    hasPaidOrder = (recentPaidOrders ?? []).some((ord: any) => {
      if (!PAID_ORDER_STATUSES.includes(ord?.status)) return false;
      const docs = ord?.print_options?.documents;
      return Array.isArray(docs) && docs.some((d: any) => d?.documentId === document.id);
    });
  }

  if (!hasPaidOrder) {
    return NextResponse.json({ error: "Document not found" }, { status: 404 });
  }

  // ── 4. Retention / status check ────────────────────────────────────────────
  if (document.deleted_at || !document.storage_path) {
    return NextResponse.json(
      { error: "Document has expired and been removed under retention policy" },
      { status: 410 }
    );
  }
  if (document.status !== "ready") {
    return NextResponse.json(
      { error: `Document is not ready (status: ${document.status})` },
      { status: 409 }
    );
  }

  // ── 5. Generate signed URL — provider-specific ────────────────────────────
  const provider = document.storage_provider ?? "supabase";

  if (provider === "backblaze") {
    // ── B2 signed download URL ──────────────────────────────────────────────
    try {
      const url = await b2GetSignedDownloadUrl(document.storage_path, DOWNLOAD_URL_EXPIRY_SECONDS, {
        disposition: "attachment",
      });
      return NextResponse.json(
        { url, expiresInSeconds: DOWNLOAD_URL_EXPIRY_SECONDS },
        {
          headers: {
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store, max-age=0",
          },
        }
      );
    } catch (err) {
      console.error("[agent/download-url] B2 signed URL generation failed:", err);
      return NextResponse.json(
        { error: "Failed to generate download URL. Please try again." },
        { status: 500 }
      );
    }
  } else {
    // ── Legacy Supabase Storage signed URL ──────────────────────────────────
    const { data: signed, error: signError } = await supabase.storage
      .from(LEGACY_SUPABASE_BUCKET)
      .createSignedUrl(document.storage_path, DOWNLOAD_URL_EXPIRY_SECONDS);

    if (signError || !signed) {
      console.error("[agent/download-url] Supabase Storage signed URL failed:", signError);
      return NextResponse.json(
        { error: "Failed to generate download URL. Please try again." },
        { status: 500 }
      );
    }

    return NextResponse.json({ url: signed.signedUrl, expiresInSeconds: DOWNLOAD_URL_EXPIRY_SECONDS });
  }
}
