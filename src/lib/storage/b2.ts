/**
 * lib/storage/b2.ts
 *
 * Server-side Backblaze B2 storage abstraction using the S3-compatible API.
 *
 * SECURITY RULES — enforced here:
 * - This module is NEVER imported by client components.
 * - B2_KEY_ID and B2_APPLICATION_KEY are read exclusively from process.env;
 *   they are never passed to the browser.
 * - The B2 bucket is PRIVATE. All access is through short-lived signed URLs.
 * - Upload URLs expire in 15 minutes; download URLs expire in 5 minutes.
 *
 * Usage:
 *   import { buildObjectKey, getSignedUploadUrl, getSignedDownloadUrl, exists } from "@/lib/storage/b2";
 */

import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
  ListObjectVersionsCommand,
  type HeadObjectCommandOutput,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

// ---------------------------------------------------------------------------
// Configuration — validated at first use, not at module load, so that Next.js
// can tree-shake this module out of client bundles (it never runs on the client).
// ---------------------------------------------------------------------------

function cleanEnvValue(raw: string | undefined): string {
  if (!raw) return "";
  return raw.trim().replace(/^["']|["']$/g, "").trim();
}

export function getB2ConfigStatus() {
  const endpoint = cleanEnvValue(process.env.B2_ENDPOINT).replace(/\/+$/, "");
  const region = cleanEnvValue(process.env.B2_REGION) || "us-east-005";
  const bucket = cleanEnvValue(process.env.B2_BUCKET_NAME);
  const keyId = cleanEnvValue(process.env.B2_KEY_ID);
  const appKey = cleanEnvValue(process.env.B2_APPLICATION_KEY);

  return {
    hasEndpoint: Boolean(endpoint),
    hasRegion: Boolean(region),
    hasBucket: Boolean(bucket),
    hasKeyId: Boolean(keyId),
    keyIdLength: keyId.length,
    hasAppKey: Boolean(appKey),
    endpointHost: (() => {
      try {
        return endpoint ? new URL(endpoint).hostname : null;
      } catch {
        return null;
      }
    })(),
    region,
  };
}

function getB2Config() {
  const endpoint = cleanEnvValue(process.env.B2_ENDPOINT).replace(/\/+$/, "");
  const region = cleanEnvValue(process.env.B2_REGION) || "us-east-005";
  const bucket = cleanEnvValue(process.env.B2_BUCKET_NAME);
  const keyId = cleanEnvValue(process.env.B2_KEY_ID);
  const appKey = cleanEnvValue(process.env.B2_APPLICATION_KEY);

  if (!endpoint || !bucket || !keyId || !appKey) {
    throw new Error(
      "Backblaze B2 is not configured. " +
        "Ensure B2_ENDPOINT, B2_BUCKET_NAME, B2_KEY_ID, and B2_APPLICATION_KEY " +
        "are set as server-side environment variables (never NEXT_PUBLIC_*)."
    );
  }

  let parsedEndpoint: URL;
  try {
    parsedEndpoint = new URL(endpoint);
  } catch {
    throw new Error("Backblaze B2 configuration error: B2_ENDPOINT must be a valid https:// URL.");
  }
  if (parsedEndpoint.protocol !== "https:" && parsedEndpoint.protocol !== "http:") {
    throw new Error("Backblaze B2 configuration error: B2_ENDPOINT must use https://.");
  }

  // Backblaze Bucket IDs are 24-character lowercase hex strings; B2 Application Key IDs are typically 25 chars (e.g. 005...) or 12-char master key IDs.
  if (/^[0-9a-f]{24}$/i.test(keyId)) {
    throw new Error(
      "Backblaze B2 configuration error: B2_KEY_ID is a 24-character hex ID (likely the Bucket ID). Set B2_KEY_ID to your Backblaze Application Key ID (e.g. 25 characters starting with 005...)."
    );
  }

  return { endpoint, region, bucket, keyId, appKey };
}

// Singleton S3Client — keyed on cleaned config fingerprint so env updates invalidate cleanly.
let _s3Client: S3Client | null = null;
let _bucket: string | null = null;
let _configFingerprint: string | null = null;
let _verifiedUntil = 0;

function buildConfigFingerprint(cfg: { endpoint: string; region: string; bucket: string; keyId: string; appKey: string }): string {
  return `${cfg.endpoint}|${cfg.region}|${cfg.bucket}|${cfg.keyId}|${cfg.appKey.length}`;
}

function getS3Client(): { client: S3Client; bucket: string } {
  const cfg = getB2Config();
  const fp = buildConfigFingerprint(cfg);
  if (_s3Client && _bucket && _configFingerprint === fp) {
    return { client: _s3Client, bucket: _bucket };
  }

  _s3Client = new S3Client({
    endpoint: cfg.endpoint,
    region: cfg.region,
    credentials: {
      accessKeyId: cfg.keyId,
      secretAccessKey: cfg.appKey,
    },
    // B2 requires path-style addressing (not virtual-hosted-style)
    forcePathStyle: true,
    // @aws-sdk/client-s3 >=3.729 injects empty-body CRC32 checksum query params
    // into presigned PutObject URLs unless restricted to WHEN_REQUIRED, which
    // causes direct browser binary PUT uploads to fail against Backblaze B2.
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });

  _bucket = cfg.bucket;
  _configFingerprint = fp;
  _verifiedUntil = 0;
  return { client: _s3Client, bucket: cfg.bucket };
}

/**
 * Verifies B2 S3 authentication and bucket accessibility with a non-mutating HeadObject probe.
 * A 404 NotFound response confirms valid credentials and bucket access; 403/401/network errors throw cleanly.
 * Successful verification is cached for 5 minutes per config fingerprint.
 */
export async function verifyB2BucketAccess(): Promise<void> {
  const { client, bucket } = getS3Client();
  if (Date.now() < _verifiedUntil) {
    return;
  }

  try {
    await client.send(
      new HeadObjectCommand({
        Bucket: bucket,
        Key: ".b2-auth-check",
      })
    );
    _verifiedUntil = Date.now() + 5 * 60 * 1000;
  } catch (err: unknown) {
    const sdkErr = err as { name?: string; Code?: string; message?: string; $metadata?: { httpStatusCode?: number } };
    const status = sdkErr?.$metadata?.httpStatusCode;
    const code = sdkErr?.Code || sdkErr?.name || "UnknownError";

    if (status === 404 || code === "NotFound" || code === "NoSuchKey") {
      _verifiedUntil = Date.now() + 5 * 60 * 1000;
      return;
    }

    throw new Error(
      `B2 authentication probe failed (code=${code}, httpStatus=${status ?? "none"}): ${sdkErr?.message || "Check B2_KEY_ID, B2_APPLICATION_KEY, B2_BUCKET_NAME, and B2_ENDPOINT"}`
    );
  }
}

// ---------------------------------------------------------------------------
// Object key helpers
// ---------------------------------------------------------------------------

/**
 * Sanitize a filename so it is safe to use as part of a storage key.
 * Strips path traversal characters, collapses spaces, limits length.
 */
function sanitizeFilename(raw: string): string {
  const safe = raw
    .replace(/[/\\:*?"<>|]/g, "_") // strip path-unsafe chars
    .replace(/\s+/g, "_")           // spaces → underscores
    .replace(/\.{2,}/g, ".")        // collapse double-dots (path traversal)
    .replace(/^\.+/, "")            // strip leading dots
    .slice(0, 200);                 // cap at 200 chars
  return safe || "document";
}

/**
 * Build a collision-resistant, path-traversal-safe object key.
 *
 * Layout: shops/{shopId}/docs/{documentId}/{safeFilename}
 *
 * shopId and documentId are UUID v4 — they are verified by the API routes
 * before calling this function. The filename is sanitized here as a second
 * layer of defence.
 */
export function buildObjectKey(
  shopId: string,
  documentId: string,
  originalFilename: string
): string {
  const safe = sanitizeFilename(originalFilename);
  return `shops/${shopId}/docs/${documentId}/${safe}`;
}

// ---------------------------------------------------------------------------
// Core storage operations
// ---------------------------------------------------------------------------

export const UPLOAD_URL_EXPIRY_SECONDS = 900;   // 15 minutes
export const DOWNLOAD_URL_EXPIRY_SECONDS = 300; // 5 minutes

/**
 * Generate a short-lived pre-signed URL that the client can use to PUT a file
 * directly into B2, without the file touching Next.js server memory.
 *
 * The returned URL is a PUT URL. The client must set:
 *   Content-Type: <mimeType>
 * in the request.
 *
 * @param key          B2 object key (from buildObjectKey)
 * @param contentType  MIME type of the file
 * @param expiresIn    Seconds until the URL expires (default: 15 min)
 */
export async function getSignedUploadUrl(
  key: string,
  contentType: string,
  expiresIn = UPLOAD_URL_EXPIRY_SECONDS
): Promise<string> {
  const { client, bucket } = getS3Client();
  const command = new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    ContentType: contentType,
  });
  return getSignedUrl(client, command, { expiresIn });
}

/**
 * Generate a short-lived pre-signed GET URL for an authorized download.
 *
 * Call this only after verifying that the requesting user is the document
 * uploader, the shop owner, or shop staff. Never expose this URL publicly.
 *
 * @param key       B2 object key
 * @param expiresIn Seconds until the URL expires (default: 5 min)
 */
export async function getSignedDownloadUrl(
  key: string,
  expiresIn = DOWNLOAD_URL_EXPIRY_SECONDS,
  options?: { disposition?: "attachment" | "inline"; filename?: string }
): Promise<string> {
  const { client, bucket } = getS3Client();
  const safeExpiresIn = Math.min(Math.max(1, expiresIn), DOWNLOAD_URL_EXPIRY_SECONDS);
  const safeFilename = options?.filename ? sanitizeFilename(options.filename) : undefined;
  const responseContentDisposition =
    options?.disposition === "attachment"
      ? safeFilename
        ? `attachment; filename="${safeFilename}"`
        : "attachment"
      : undefined;

  const command = new GetObjectCommand({
    Bucket: bucket,
    Key: key,
    ...(responseContentDisposition ? { ResponseContentDisposition: responseContentDisposition } : {}),
  });
  return getSignedUrl(client, command, { expiresIn: safeExpiresIn });
}

/**
 * Deletes every object version and delete marker for a versioned B2 key.
 */
export async function deleteAllObjectVersions(key: string): Promise<number> {
  const { client, bucket } = getS3Client();
  let deletedCount = 0;
  let keyMarker: string | undefined;
  let versionIdMarker: string | undefined;

  do {
    const listed = await client.send(
      new ListObjectVersionsCommand({
        Bucket: bucket,
        Prefix: key,
        KeyMarker: keyMarker,
        VersionIdMarker: versionIdMarker,
      })
    );

    const targets = [
      ...(listed.Versions || []).filter((v) => v.Key === key && v.VersionId),
      ...(listed.DeleteMarkers || []).filter((m) => m.Key === key && m.VersionId),
    ];

    for (const target of targets) {
      await client.send(
        new DeleteObjectCommand({
          Bucket: bucket,
          Key: key,
          VersionId: target.VersionId,
        })
      );
      deletedCount += 1;
    }

    if (listed.IsTruncated) {
      keyMarker = listed.NextKeyMarker;
      versionIdMarker = listed.NextVersionIdMarker;
    } else {
      keyMarker = undefined;
      versionIdMarker = undefined;
    }
  } while (keyMarker);

  return deletedCount;
}

/**
 * Upload a file buffer/stream directly from the server.
 * Prefer pre-signed upload URLs (getSignedUploadUrl) for large files to avoid
 * loading the entire file into Next.js server memory.
 * This method is available for server-internal operations (e.g. thumbnails).
 *
 * @param key         B2 object key
 * @param body        File content (Buffer, Uint8Array, or ReadableStream)
 * @param contentType MIME type
 * @param contentLength Optional byte length (improves reliability for streams)
 */
export async function uploadFile(
  key: string,
  body: Buffer | Uint8Array | ReadableStream,
  contentType: string,
  contentLength?: number
): Promise<void> {
  const { client, bucket } = getS3Client();
  const command = new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    Body: body as any,
    ContentType: contentType,
    ...(contentLength !== undefined && { ContentLength: contentLength }),
  });
  await client.send(command);
}

/**
 * Check whether an object exists in B2.
 * Returns true if the object exists and is accessible; false otherwise.
 * Does NOT throw — safe to use in "verify after upload" patterns.
 */
export async function exists(key: string): Promise<boolean> {
  const { client, bucket } = getS3Client();
  try {
    const command = new HeadObjectCommand({ Bucket: bucket, Key: key });
    await client.send(command);
    return true;
  } catch {
    return false;
  }
}

/**
 * Retrieve metadata about an object without downloading it.
 * Returns null if the object does not exist.
 */
export async function headFile(
  key: string
): Promise<HeadObjectCommandOutput | null> {
  const { client, bucket } = getS3Client();
  try {
    const command = new HeadObjectCommand({ Bucket: bucket, Key: key });
    return await client.send(command);
  } catch {
    return null;
  }
}

/**
 * Read the leading bytes of an object from B2 for magic-byte verification.
 * Returns null if the object cannot be read.
 */
export async function readFileHeaderBytes(
  key: string,
  byteCount = 16
): Promise<Uint8Array | null> {
  const { client, bucket } = getS3Client();
  try {
    const command = new GetObjectCommand({
      Bucket: bucket,
      Key: key,
      Range: `bytes=0-${Math.max(1, byteCount - 1)}`,
    });
    const res = await client.send(command);
    if (!res.Body) return null;
    if (typeof (res.Body as any).transformToByteArray === "function") {
      return await (res.Body as any).transformToByteArray();
    }
    const chunks: Buffer[] = [];
    for await (const chunk of res.Body as AsyncIterable<Uint8Array>) {
      chunks.push(Buffer.from(chunk));
    }
    return new Uint8Array(Buffer.concat(chunks));
  } catch {
    return null;
  }
}

/**
 * Download an object into a bounded Buffer, aborting before exceeding maxBytes
 * so oversized objects cannot exhaust serverless memory.
 */
export async function readFileBuffer(
  key: string,
  maxBytes = 50 * 1024 * 1024
): Promise<Buffer> {
  const { client, bucket } = getS3Client();
  const controller = new AbortController();
  const command = new GetObjectCommand({ Bucket: bucket, Key: key });
  const res = await client.send(command, { abortSignal: controller.signal });

  if (typeof res.ContentLength === "number" && res.ContentLength > maxBytes) {
    controller.abort();
    throw new Error(`Object exceeds maximum allowed size (${maxBytes} bytes).`);
  }
  if (!res.Body) {
    throw new Error("Storage returned an empty response body.");
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;

  try {
    for await (const chunk of res.Body as AsyncIterable<Uint8Array>) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.byteLength;
      if (totalBytes > maxBytes) {
        controller.abort();
        throw new Error(`Object exceeds maximum allowed size (${maxBytes} bytes).`);
      }
      chunks.push(buf);
    }
  } catch (err) {
    controller.abort();
    throw err;
  }

  return Buffer.concat(chunks, totalBytes);
}

/**
 * Delete an object from B2.
 * Safe to call even if the object does not exist — no-ops in that case.
 */
export async function deleteFile(key: string): Promise<void> {
  const { client, bucket } = getS3Client();
  try {
    const command = new DeleteObjectCommand({ Bucket: bucket, Key: key });
    await client.send(command);
  } catch {
    // Treat "not found" as a successful delete
  }
}
