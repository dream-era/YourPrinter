/**
 * GET /api/documents/[documentId]/download-url
 *
 * Returns a short-lived signed URL from the appropriate storage provider:
 * - Backblaze B2 (new documents — storage_provider = 'backblaze')
 * - Supabase Storage (legacy documents — storage_provider = 'supabase')
 *
 * The dual-provider fallback ensures that existing orders created before the
 * B2 migration continue to work without any data migration required.
 *
 * Security:
 * - User must be authenticated.
 * - Only the uploader, the shop owner, or active shop staff may request a URL.
 * - shop_id and document ownership are verified server-side — never trust the client.
 * - The document must be in 'ready' status.
 * - URLs expire in 5 minutes. No permanent public URLs are ever generated.
 * - B2 credentials are never sent to the browser.
 */

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import { getAuthenticatedUser } from "@/lib/auth/get-authenticated-user";
import { requireShopPermission } from "@/lib/auth/require-shop-access";
import { getSignedDownloadUrl as b2GetSignedDownloadUrl, DOWNLOAD_URL_EXPIRY_SECONDS } from "@/lib/storage/b2";

const LEGACY_SUPABASE_BUCKET = "documents";
const DocumentIdSchema = z.string().uuid("Invalid document ID");

export async function GET(
  req: NextRequest,
  props: { params: Promise<{ documentId: string }> }
) {
  const params = await props.params;
  const parsedDocId = DocumentIdSchema.safeParse(params.documentId);
  if (!parsedDocId.success) {
    return NextResponse.json({ error: "Invalid document ID" }, { status: 400 });
  }

  // ── 1. Fetch document metadata (authorization enforced before returning any URL) ─
  const supabase = getServiceRoleClient();
  const { data: document, error } = await supabase
    .from("documents")
    .select("id, original_filename, storage_path, storage_provider, uploaded_by, shop_id, status, deleted_at")
    .eq("id", parsedDocId.data)
    .maybeSingle();

  // ── 2. Authenticate caller (Supabase user OR PIN staff JWT / httpOnly cookie) ──
  const user = await getAuthenticatedUser(req);

  if (error || !document) {
    if (!user) {
      const hasStaffCred =
        req.headers.get("authorization")?.startsWith("Bearer ") ||
        Boolean(req.cookies?.get?.("staff_session")?.value);
      if (!hasStaffCred) {
        return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
      }
    }
    return NextResponse.json({ error: "Document not found" }, { status: 404 });
  }

  // ── 3. Authorization — uploader OR authorized owner/active staff of document.shop_id ─
  const isUploader = !!user && document.uploaded_by === user.id;

  if (!isUploader) {
    const access = await requireShopPermission(req, document.shop_id, "orders:view");
    if (!access.ok) {
      if (access.status === 401) {
        return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
      }
      // Return 404 rather than 403 to avoid confirming that a document ID exists
      return NextResponse.json({ error: "Document not found" }, { status: 404 });
    }

    // Shops must never access documents belonging only to unpaid/expired orders.
    const PAID_ORDER_STATUSES = ["accepted", "printing", "ready", "completed"];
    const directOrderBase = supabase
      .from("orders")
      .select("id, shop_id, status")
      .eq("document_id", document.id);

    let hasPaidOrder = false;
    if (typeof (directOrderBase as { limit?: unknown }).limit === "function") {
      const { data: paidDirectRows } = await (
        directOrderBase as unknown as {
          limit: (n: number) => Promise<{ data: Array<{ id?: string; shop_id?: string; status?: string }> | null }>;
        }
      ).limit(20);
      hasPaidOrder = (paidDirectRows ?? []).some(
        (row) => row.shop_id === document.shop_id && PAID_ORDER_STATUSES.includes(row.status || "")
      );
    } else {
      const { data: paidDirectRows } = await (
        directOrderBase as unknown as Promise<{ data: Array<{ id?: string; shop_id?: string; status?: string }> | { id?: string; shop_id?: string; status?: string } | null }>
      );
      const list = Array.isArray(paidDirectRows)
        ? paidDirectRows
        : paidDirectRows
        ? [paidDirectRows]
        : [];
      hasPaidOrder = list.some(
        (row) => row.shop_id === document.shop_id && PAID_ORDER_STATUSES.includes(row.status || "")
      );
    }

    if (!hasPaidOrder) {
      try {
        const linkedBase = supabase
          .from("order_documents")
          .select("order_id, order:orders!inner(shop_id, status)")
          .eq("document_id", document.id);
        const { data: linkedRows } =
          typeof (linkedBase as { limit?: unknown }).limit === "function"
            ? await (linkedBase as unknown as { limit: (n: number) => Promise<{ data: any[] | null }> }).limit(5)
            : await (linkedBase as unknown as Promise<{ data: any[] | null }>);
        hasPaidOrder = (linkedRows ?? []).some((row: any) => {
          const ord = Array.isArray(row.order) ? row.order[0] : row.order;
          return ord?.shop_id === document.shop_id && PAID_ORDER_STATUSES.includes(ord?.status);
        });
      } catch {
        // Fallback when order_documents is not yet migrated: check print_options->documents
      }
    }

    if (!hasPaidOrder) {
      const recentBase = supabase
        .from("orders")
        .select("id, status, print_options")
        .eq("shop_id", document.shop_id);
      const { data: recentPaidOrders } =
        typeof (recentBase as { order?: unknown }).order === "function"
          ? await (
              recentBase as unknown as {
                order: (col: string, opts: { ascending: boolean }) => {
                  limit: (n: number) => Promise<{ data: any[] | null }>;
                };
              }
            )
              .order("created_at", { ascending: false })
              .limit(50)
          : await (recentBase as unknown as Promise<{ data: any[] | null }>);
      hasPaidOrder = (recentPaidOrders ?? []).some((ord: any) => {
        if (!PAID_ORDER_STATUSES.includes(ord?.status)) return false;
        const docs = ord?.print_options?.documents;
        return Array.isArray(docs) && docs.some((d: any) => d?.documentId === document.id);
      });
    }

    if (!hasPaidOrder) {
      return NextResponse.json({ error: "Document not found" }, { status: 404 });
    }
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
  const provider = document.storage_provider ?? "supabase"; // default for legacy rows without the column

  if (provider === "backblaze") {
    // ── B2 signed download URL (new documents) ──────────────────────────────
    try {
      const url = await b2GetSignedDownloadUrl(document.storage_path, DOWNLOAD_URL_EXPIRY_SECONDS, {
        disposition: isUploader ? "inline" : "attachment",
        filename: document.original_filename || undefined,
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
      console.error("[download-url] B2 signed URL generation failed:", err);
      return NextResponse.json(
        { error: "Failed to generate download URL. Please try again." },
        { status: 500 }
      );
    }
  } else {
    // ── Supabase Storage signed URL (legacy documents) ──────────────────────
    const { data: signed, error: signError } = await supabase.storage
      .from(LEGACY_SUPABASE_BUCKET)
      .createSignedUrl(document.storage_path, DOWNLOAD_URL_EXPIRY_SECONDS);

    if (signError || !signed) {
      console.error("[download-url] Supabase Storage signed URL failed:", signError);
      return NextResponse.json(
        { error: "Failed to generate download URL. Please try again." },
        { status: 500 }
      );
    }

    return NextResponse.json({ url: signed.signedUrl, expiresInSeconds: DOWNLOAD_URL_EXPIRY_SECONDS });
  }
}
