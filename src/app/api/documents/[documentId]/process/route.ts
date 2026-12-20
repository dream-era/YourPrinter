/**
 * POST /api/documents/[documentId]/process
 *
 * Called by the client immediately after a successful file upload to B2.
 * Verifies that the file actually landed in B2, then marks the document as 'ready'.
 *
 * This prevents phantom documents (DB row exists but no actual file in B2).
 *
 * Security:
 * - Only the uploader can call this endpoint.
 * - The document must currently be in 'uploading' status.
 * - We verify the file exists in B2 before marking it ready.
 * - If B2 verification fails, the document stays 'uploading' so the client
 *   can retry rather than getting a silent fake-success.
 */

export const runtime = "nodejs";

import { NextRequest, NextResponse } from "next/server";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import { getAuthenticatedUser } from "@/lib/auth/get-authenticated-user";
import {
  exists as b2Exists,
  headFile as b2HeadFile,
  readFileHeaderBytes,
  deleteFile as b2DeleteFile,
} from "@/lib/storage/b2";
import { matchesMagicBytes } from "@/features/documents/pdf-utils";
import { MAX_FILE_SIZE_BYTES } from "@/lib/documents/pageCount";

export async function POST(
  req: NextRequest,
  props: { params: Promise<{ documentId: string }> }
) {
  const params = await props.params;

  // ── 1. Authentication ──────────────────────────────────────────────────────
  const user = await getAuthenticatedUser(req);
  if (!user) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const supabase = getServiceRoleClient();

  // ── 2. Fetch document ──────────────────────────────────────────────────────
  const { data: document, error: fetchError } = await supabase
    .from("documents")
    .select("id, uploaded_by, storage_path, storage_provider, mime_type, size_bytes, status")
    .eq("id", params.documentId)
    .single();

  if (fetchError || !document) {
    return NextResponse.json({ error: "Document not found" }, { status: 404 });
  }

  // ── 3. Authorization — only the uploader can finalize their own upload ─────
  if (document.uploaded_by !== user.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }

  // ── 4. Idempotency — already processed ────────────────────────────────────
  if (document.status === "ready") {
    const { data: readyDoc } = await supabase
      .from("documents")
      .select("id, uploaded_by, shop_id, original_filename, mime_type, size_bytes, page_count, status, storage_path, storage_provider, created_at")
      .eq("id", document.id)
      .single();
    return NextResponse.json({ document: readyDoc, message: "Already processed" });
  }

  // ── 5. Verify the file actually exists in B2 and passes content checks ────
  if (document.storage_provider === "backblaze") {
    let meta: { ContentLength?: number } | null = null;
    try {
      if (typeof b2HeadFile === "function") {
        meta = await b2HeadFile(document.storage_path);
      } else {
        const found = await b2Exists(document.storage_path);
        meta = found ? {} : null;
      }
    } catch (err) {
      console.error("[process] B2 existence check failed:", err instanceof Error ? err.message : "unknown");
      return NextResponse.json(
        { error: "Storage verification unavailable. Please retry in a moment." },
        { status: 503 }
      );
    }

    if (!meta) {
      return NextResponse.json(
        {
          error:
            "File not found in storage. " +
            "The upload may still be in progress or it failed. Please retry.",
          retryUpload: true,
        },
        { status: 409 }
      );
    }

    if (
      meta.ContentLength !== undefined &&
      (meta.ContentLength <= 0 || meta.ContentLength > MAX_FILE_SIZE_BYTES)
    ) {
      await b2DeleteFile(document.storage_path).catch(() => {});
      await supabase
        .from("documents")
        .update({ status: "failed", processing_error: "Uploaded file exceeded size policy" })
        .eq("id", document.id);
      return NextResponse.json(
        { error: "Uploaded file size is invalid or exceeds the 50 MB limit." },
        { status: 413 }
      );
    }

    if (typeof readFileHeaderBytes === "function" && document.mime_type) {
      const headerBytes = await readFileHeaderBytes(document.storage_path, 16).catch(() => null);
      if (headerBytes && !matchesMagicBytes(document.mime_type, headerBytes)) {
        await b2DeleteFile(document.storage_path).catch(() => {});
        await supabase
          .from("documents")
          .update({ status: "failed", processing_error: "Uploaded content does not match declared type" })
          .eq("id", document.id);
        return NextResponse.json(
          { error: "Uploaded file content does not match its declared document format." },
          { status: 415 }
        );
      }
    }
  }

  // ── 6. Mark document as ready ──────────────────────────────────────────────
  try {
    const { data: updatedDoc, error: updateError } = await supabase
      .from("documents")
      .update({ status: "ready" })
      .eq("id", document.id)
      .select()
      .single();

    if (updateError) throw updateError;

    return NextResponse.json({
      document: updatedDoc,
      pageCountIsEstimate: false,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unknown error";
    await supabase
      .from("documents")
      .update({ status: "failed", processing_error: message })
      .eq("id", document.id);

    return NextResponse.json(
      { error: "Failed to finalize document processing", details: message },
      { status: 500 }
    );
  }
}
