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
  readFileBuffer,
  deleteFile as b2DeleteFile,
} from "@/lib/storage/b2";
import { matchesMagicBytes } from "@/features/documents/pdf-utils";
import {
  extractPageCount,
  MAX_FILE_SIZE_BYTES,
  SUPPORTED_MIME_TYPES,
} from "@/lib/documents/pageCount";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function POST(
  req: NextRequest,
  props: { params: Promise<{ documentId: string }> }
) {
  const params = await props.params;
  if (!UUID_REGEX.test(params.documentId || "")) {
    return NextResponse.json({ error: "Invalid document identifier" }, { status: 400 });
  }

  // ── 1. Authentication ──────────────────────────────────────────────────────
  const user = await getAuthenticatedUser(req);
  if (!user) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const supabase = getServiceRoleClient();

  // ── 2. Fetch document ──────────────────────────────────────────────────────
  const { data: document, error: fetchError } = await supabase
    .from("documents")
    .select("id, uploaded_by, storage_path, storage_provider, mime_type, size_bytes, page_count, status")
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
    return NextResponse.json({
      document: readyDoc,
      pageCountIsEstimate:
        document.mime_type ===
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      message: "Already processed",
    });
  }

  if (!document.mime_type || !SUPPORTED_MIME_TYPES.includes(document.mime_type)) {
    await supabase
      .from("documents")
      .update({ status: "failed", processing_error: "Unsupported document format" })
      .eq("id", document.id);
    return NextResponse.json({ error: "Unsupported document format." }, { status: 415 });
  }

  // ── 5. Verify B2 file existence, size, magic bytes, and extract page count ──
  let verifiedSizeBytes = document.size_bytes;
  let verifiedPageCount = 1;
  let pageCountIsEstimate = false;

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
    if (typeof meta.ContentLength === "number" && meta.ContentLength > 0) {
      verifiedSizeBytes = meta.ContentLength;
    }

    // Fail CLOSED on magic-byte verification: null means B2 read failed, empty means invalid file
    let headerBytes: Uint8Array | null = null;
    try {
      headerBytes = await readFileHeaderBytes(document.storage_path, 16);
    } catch {
      headerBytes = null;
    }

    if (!headerBytes) {
      return NextResponse.json(
        { error: "Unable to verify uploaded document header in storage. Please retry verification." },
        { status: 503 }
      );
    }
    if (headerBytes.length === 0 || !matchesMagicBytes(document.mime_type, headerBytes)) {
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

    let fileBuffer: Buffer;
    try {
      fileBuffer = await readFileBuffer(document.storage_path, MAX_FILE_SIZE_BYTES);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to read document";
      if (msg.includes("exceeds maximum allowed size")) {
        await b2DeleteFile(document.storage_path).catch(() => {});
        await supabase
          .from("documents")
          .update({ status: "failed", processing_error: "Uploaded file exceeded size policy" })
          .eq("id", document.id);
        return NextResponse.json(
          { error: "Uploaded file exceeds the 50 MB limit." },
          { status: 413 }
        );
      }
      return NextResponse.json(
        { error: "Unable to retrieve uploaded document for verification. Please retry." },
        { status: 503 }
      );
    }

    try {
      const pageResult = await extractPageCount(fileBuffer, document.mime_type);
      verifiedPageCount = pageResult.pageCount;
      pageCountIsEstimate = pageResult.isEstimate;
    } catch (err) {
      console.warn(
        "[process] Server page extraction failed:",
        err instanceof Error ? err.message : "corrupt"
      );
      await b2DeleteFile(document.storage_path).catch(() => {});
      await supabase
        .from("documents")
        .update({
          status: "failed",
          processing_error: "Document could not be parsed or is corrupted.",
        })
        .eq("id", document.id);
      return NextResponse.json(
        {
          error:
            "Uploaded document appears corrupted or unsupported and could not be verified. Please upload a valid file.",
        },
        { status: 422 }
      );
    }
  } else {
    verifiedPageCount = document.mime_type.startsWith("image/") ? 1 : Math.max(1, Number(document.page_count || 1));
  }

  // ── 6. Save authoritative server-verified metadata & mark document ready ───
  try {
    const { data: updatedDoc, error: updateError } = await supabase
      .from("documents")
      .update({
        status: "ready",
        page_count: verifiedPageCount,
        size_bytes: verifiedSizeBytes,
        processing_error: null,
      })
      .eq("id", document.id)
      .in("status", ["uploading", "processing"])
      .select()
      .maybeSingle();

    if (updateError) throw updateError;
    if (!updatedDoc) {
      return NextResponse.json(
        { error: "Document verification state changed. Please upload the file again." },
        { status: 409 }
      );
    }

    return NextResponse.json({
      document: updatedDoc,
      pageCountIsEstimate,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unknown error";
    await supabase
      .from("documents")
      .update({ status: "failed", processing_error: message })
      .eq("id", document.id);

    return NextResponse.json(
      { error: "Failed to finalize document processing" },
      { status: 500 }
    );
  }
}
