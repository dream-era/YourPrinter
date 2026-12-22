import { NextRequest, NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth/get-authenticated-user";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import { deleteFile, headFile, readFileHeaderBytes } from "@/lib/storage/b2";
import {
  buildAvatarObjectKey,
  buildAvatarRouteUrl,
  detectImageMimeFromMagicBytes,
  MAX_AVATAR_SIZE_BYTES,
} from "@/lib/storage/avatar";

export async function POST(req: NextRequest) {
  const user = await getAuthenticatedUser(req);
  if (!user) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  let objectKey: string;
  try {
    objectKey = buildAvatarObjectKey(user.id);
  } catch {
    return NextResponse.json({ error: "Invalid account identifier" }, { status: 400 });
  }

  const head = await headFile(objectKey);
  if (!head) {
    return NextResponse.json(
      { error: "Uploaded photo was not found in storage. Please try uploading again." },
      { status: 400 }
    );
  }

  const contentLength = Number(head.ContentLength ?? 0);
  if (!Number.isFinite(contentLength) || contentLength <= 0 || contentLength > MAX_AVATAR_SIZE_BYTES) {
    await deleteFile(objectKey);
    return NextResponse.json(
      { error: "Profile photo exceeds the 5 MB limit." },
      { status: 400 }
    );
  }

  const headerBytes = await readFileHeaderBytes(objectKey, 16);
  const detectedMime = headerBytes ? detectImageMimeFromMagicBytes(headerBytes) : null;
  if (!detectedMime) {
    await deleteFile(objectKey);
    return NextResponse.json(
      { error: "Uploaded file is not a valid JPG, PNG, or WEBP image." },
      { status: 400 }
    );
  }

  const avatarUrl = buildAvatarRouteUrl(user.id, Date.now());
  const supabase = getServiceRoleClient();
  const { data: profile, error } = await supabase
    .from("profiles")
    .update({ avatar_url: avatarUrl })
    .eq("id", user.id)
    .select("id, role, full_name, phone, avatar_url, created_at, updated_at")
    .single();

  if (error || !profile) {
    return NextResponse.json({ error: "Failed to save profile photo" }, { status: 500 });
  }

  return NextResponse.json({ profile, avatarUrl });
}
