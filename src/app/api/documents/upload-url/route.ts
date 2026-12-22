/**
 * POST /api/documents/upload-url
 *
 * Returns a short-lived pre-signed B2 PUT URL so the client can upload a file
 * directly to Backblaze B2 without routing file bytes through the Next.js server.
 *
 * Security:
 * - User must be authenticated (Bearer token verified server-side).
 * - File type, extension, and size are validated server-side; never trust the client.
 * - shop_id is verified to exist and be active.
 * - The B2 object key is generated server-side — the client never controls the key.
 * - The upload URL expires in 15 minutes.
 * - B2 credentials are never sent to the browser.
 *
 * Flow:
 * 1. Validate auth + rate limit + input
 * 2. Verify shop exists and is active
 * 3. Generate document UUID + B2 object key
 * 4. Insert documents row (status = 'uploading', storage_provider = 'backblaze')
 * 5. Generate B2 pre-signed PUT URL
 * 6. Return { documentId, signedUrl, path } — same shape as the old Supabase route
 *    so UploadClient.tsx needs no structural changes.
 */

import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import { getAuthenticatedUser } from "@/lib/auth/get-authenticated-user";
import { SUPPORTED_MIME_TYPES, MAX_FILE_SIZE_BYTES } from "@/lib/documents/pageCount";
import * as b2Storage from "@/lib/storage/b2";
import { checkRateLimit, getStandardLimiter } from "@/lib/security/rate-limit";

// Allowed file extensions — must match the MIME type (defence-in-depth).
const ALLOWED_EXTENSIONS: Record<string, string[]> = {
  "application/pdf": [".pdf"],
  "image/png": [".png"],
  "image/jpeg": [".jpg", ".jpeg"],
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": [".pptx"],
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [".docx"],
};

export async function POST(req: NextRequest) {
  try {
    // ── 1. Authentication ──────────────────────────────────────────────────────
    const user = await getAuthenticatedUser(req);
    if (!user) {
      return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
    }

    // ── 2. Rate limiting ───────────────────────────────────────────────────────
    const { allowed } = await checkRateLimit(getStandardLimiter(), `upload:${user.id}`);
    if (!allowed) {
      return NextResponse.json(
        { error: "Too many upload requests. Please try again later." },
        { status: 429 }
      );
    }

    // ── 3. Input validation (never accept/trust client pageCount) ─────────────
    const body = await req.json().catch(() => null);
    if (!body || typeof body.fileName !== "string" || !body.fileName.trim() || typeof body.fileType !== "string" || body.fileSize === undefined || typeof body.shopId !== "string") {
      return NextResponse.json({ error: "Missing required upload fields" }, { status: 400 });
    }

    const cleanFileName = body.fileName.trim();
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(body.shopId)) {
      return NextResponse.json({ error: "Invalid print shop identifier" }, { status: 400 });
    }
    if (body.existingDocumentId !== undefined && (typeof body.existingDocumentId !== "string" || !uuidRegex.test(body.existingDocumentId))) {
      return NextResponse.json({ error: "Invalid document retry identifier" }, { status: 400 });
    }

    // Validate MIME type
    if (!SUPPORTED_MIME_TYPES.includes(body.fileType)) {
      return NextResponse.json({ error: `Unsupported file type: ${body.fileType}` }, { status: 415 });
    }

    // Validate file extension matches declared MIME type (prevents MIME spoofing)
    const allowedExts = ALLOWED_EXTENSIONS[body.fileType] ?? [];
    const nameLower: string = cleanFileName.toLowerCase();
    const extensionOk = allowedExts.some((ext: string) => nameLower.endsWith(ext));
    if (!extensionOk) {
      return NextResponse.json(
        { error: `File extension does not match declared type (${body.fileType})` },
        { status: 415 }
      );
    }

    // Validate file size (positive integer <= 50MB)
    if (
      typeof body.fileSize !== "number" ||
      !Number.isInteger(body.fileSize) ||
      body.fileSize <= 0
    ) {
      return NextResponse.json({ error: "Invalid file size" }, { status: 400 });
    }
    if (body.fileSize > MAX_FILE_SIZE_BYTES) {
      return NextResponse.json(
        { error: `File too large. Maximum size is ${MAX_FILE_SIZE_BYTES / 1024 / 1024} MB.` },
        { status: 413 }
      );
    }

    // ── 4. Verify shop ─────────────────────────────────────────────────────────
    const supabase = getServiceRoleClient();
    const { data: shop } = await supabase
      .from("shops")
      .select("id, status")
      .eq("id", body.shopId)
      .single();

    if (!shop || shop.status !== "active") {
      return NextResponse.json(
        { error: "Shop not found or not accepting orders" },
        { status: 404 }
      );
    }

    // ── 5. Reuse incomplete document on retry, or create a new one ───────────
    const supabaseAdmin = supabase;
    let documentId = randomUUID();
    let storageKey = b2Storage.buildObjectKey(body.shopId, documentId, cleanFileName);
    let reusedExisting = false;

    if (body.existingDocumentId) {
      const { data: existingDoc } = await supabaseAdmin
        .from("documents")
        .select("id, uploaded_by, shop_id, storage_path, status")
        .eq("id", body.existingDocumentId)
        .maybeSingle();

      if (existingDoc) {
        if (existingDoc.uploaded_by !== user.id || existingDoc.shop_id !== body.shopId) {
          return NextResponse.json({ error: "Unauthorized document retry" }, { status: 403 });
        }
        if (existingDoc.status === "ready") {
          return NextResponse.json(
            { error: "This document has already been uploaded and verified." },
            { status: 409 }
          );
        }
        documentId = existingDoc.id;
        storageKey = existingDoc.storage_path || b2Storage.buildObjectKey(body.shopId, documentId, cleanFileName);
        reusedExisting = true;
      }
    }

    if (reusedExisting) {
      const { error: updateErr } = await supabase
        .from("documents")
        .update({
          storage_path: storageKey,
          storage_provider: "backblaze",
          original_filename: cleanFileName,
          mime_type: body.fileType,
          size_bytes: body.fileSize,
          page_count: null,
          processing_error: null,
          status: "processing",
        })
        .eq("id", documentId)
        .eq("uploaded_by", user.id);

      if (updateErr) {
        console.error("[upload-url] Failed to update document retry:", updateErr.message);
        return NextResponse.json({ error: "Failed to initialize document retry" }, { status: 500 });
      }
    } else {
      const { data: document, error: insertError } = await supabase
        .from("documents")
        .insert({
          id: documentId,
          uploaded_by: user.id,
          shop_id: body.shopId,
          storage_path: storageKey,
          storage_provider: "backblaze",
          original_filename: cleanFileName,
          mime_type: body.fileType,
          size_bytes: body.fileSize,
          page_count: null,
          processing_error: null,
          status: "processing",
        })
        .select()
        .single();

      if (insertError || !document) {
        console.error("[upload-url] Failed to insert document:", insertError?.message);
        return NextResponse.json({ error: "Failed to save document metadata" }, { status: 500 });
      }
    }

    // ── 6. Verify B2 configuration & generate pre-signed PUT URL ──────────────
    let signedUrl: string;
    const cfgStatus =
      typeof b2Storage.getB2ConfigStatus === "function"
        ? b2Storage.getB2ConfigStatus()
        : null;
    try {
      if (typeof b2Storage.verifyB2BucketAccess === "function") {
        await b2Storage.verifyB2BucketAccess();
      }
      signedUrl = await b2Storage.getSignedUploadUrl(storageKey, body.fileType);

      const parsedUrl = new URL(signedUrl);
      console.info("[upload-url] Signed B2 PUT URL ready", {
        documentId,
        hasEndpoint: cfgStatus?.hasEndpoint ?? true,
        hasBucket: cfgStatus?.hasBucket ?? true,
        hasKeyId: cfgStatus?.hasKeyId ?? true,
        keyIdLength: cfgStatus?.keyIdLength ?? null,
        hasAppKey: cfgStatus?.hasAppKey ?? true,
        urlHostname: parsedUrl.hostname,
        signedContentType: body.fileType,
        signedHeaders: parsedUrl.searchParams.get("X-Amz-SignedHeaders") || "host",
      });
    } catch (err: unknown) {
      if (!reusedExisting) {
        await supabase.from("documents").delete().eq("id", documentId);
      }
      const sdkErr = err as { name?: string; Code?: string; message?: string };
      console.error("[upload-url] B2 URL generation failed", {
        code: sdkErr?.Code || sdkErr?.name || "B2Error",
        message: sdkErr?.message || "unknown",
        configStatus: cfgStatus,
      });
      return NextResponse.json(
        { error: "Unable to initialize cloud storage upload. Please verify B2 storage credentials and try again." },
        { status: 503 }
      );
    }

    // ── 8. Return — same shape as the old Supabase response ───────────────────
    // signedUrl: the B2 pre-signed PUT URL (expires in 15 min)
    // path:      the B2 object key (stored in documents.storage_path)
    return NextResponse.json({
      documentId,
      signedUrl,
      path: storageKey,
    });
  } catch (globalError: unknown) {
    console.error("Global crash in upload-url:", globalError instanceof Error ? globalError.message : "unknown");
    return NextResponse.json(
      { error: "Unable to prepare document upload. Please try again." },
      { status: 500 }
    );
  }
}
