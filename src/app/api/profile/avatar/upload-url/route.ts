import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getAuthenticatedUser } from "@/lib/auth/get-authenticated-user";
import { getSignedUploadUrl } from "@/lib/storage/b2";
import {
  buildAvatarObjectKey,
  MAX_AVATAR_SIZE_BYTES,
  normalizeAvatarMimeType,
} from "@/lib/storage/avatar";

const uploadUrlRequestSchema = z.object({
  mimeType: z.string().min(1),
  sizeBytes: z.number().int().positive().max(MAX_AVATAR_SIZE_BYTES, "Profile photo must be 5 MB or less"),
});

export async function POST(req: NextRequest) {
  const user = await getAuthenticatedUser(req);
  if (!user) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const parsed = uploadUrlRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid photo metadata" },
      { status: 400 }
    );
  }

  const normalizedMime = normalizeAvatarMimeType(parsed.data.mimeType);
  if (!normalizedMime) {
    return NextResponse.json(
      { error: "Only JPG, JPEG, PNG, or WEBP profile images are allowed" },
      { status: 400 }
    );
  }

  try {
    const objectKey = buildAvatarObjectKey(user.id);
    const uploadUrl = await getSignedUploadUrl(objectKey, normalizedMime, 300);

    return NextResponse.json({
      uploadUrl,
      objectKey,
      requiredHeaders: {
        "Content-Type": normalizedMime,
      },
    });
  } catch (err) {
    console.error(
      "[avatar/upload-url] Failed to sign B2 upload URL:",
      err instanceof Error ? err.message : String(err)
    );
    return NextResponse.json(
      { error: "Cloud storage is temporarily unavailable. Please try again." },
      { status: 500 }
    );
  }
}
