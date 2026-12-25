import { NextRequest, NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth/get-authenticated-user";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import { deleteFile, getSignedDownloadUrl } from "@/lib/storage/b2";
import { buildAvatarObjectKey, normalizeAvatarMimeType } from "@/lib/storage/avatar";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(req: NextRequest) {
  const user = await getAuthenticatedUser(req);
  if (!user) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const requestedUid = searchParams.get("uid")?.trim() || "";
  const targetUserId = requestedUid || user.id;

  if (!UUID_REGEX.test(targetUserId)) {
    return NextResponse.json({ error: "Invalid profile identifier" }, { status: 400 });
  }

  if (targetUserId !== user.id) {
    // Allow shop owners/active staff to view avatars only for customers with an order at their shop
    const admin = getServiceRoleClient();
    const [{ data: ownedShops }, { data: staffRows }] = await Promise.all([
      admin.from("shops").select("id").eq("owner_id", user.id),
      admin.from("shop_staff").select("shop_id").eq("user_id", user.id).eq("active", true),
    ]);
    const shopIds = Array.from(
      new Set([
        ...(ownedShops || []).map((s: { id: string }) => s.id),
        ...(staffRows || []).map((s: { shop_id: string }) => s.shop_id),
      ])
    );
    if (shopIds.length === 0) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    const { data: sharedOrder } = await admin
      .from("orders")
      .select("id")
      .in("shop_id", shopIds)
      .eq("student_id", targetUserId)
      .limit(1)
      .maybeSingle();
    if (!sharedOrder) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
  }

  try {
    const objectKey = buildAvatarObjectKey(targetUserId);
    const signedUrl = await getSignedDownloadUrl(objectKey, 120);
    const storageRes = await fetch(signedUrl);

    if (!storageRes.ok || !storageRes.body) {
      return NextResponse.json({ error: "Avatar not found" }, { status: 404 });
    }

    const mime =
      normalizeAvatarMimeType(storageRes.headers.get("content-type")) || "image/jpeg";

    return new NextResponse(storageRes.body, {
      status: 200,
      headers: {
        "Content-Type": mime,
        "Cache-Control": "private, max-age=300",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return NextResponse.json({ error: "Avatar unavailable" }, { status: 404 });
  }
}

export async function DELETE(req: NextRequest) {
  const user = await getAuthenticatedUser(req);
  if (!user) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  try {
    const objectKey = buildAvatarObjectKey(user.id);
    await deleteFile(objectKey);

    const supabase = getServiceRoleClient();
    const { data: profile, error } = await supabase
      .from("profiles")
      .update({ avatar_url: null })
      .eq("id", user.id)
      .select("id, role, full_name, phone, avatar_url, created_at, updated_at")
      .single();

    if (error || !profile) {
      return NextResponse.json({ error: "Failed to remove profile photo" }, { status: 500 });
    }

    return NextResponse.json({ profile });
  } catch {
    return NextResponse.json({ error: "Failed to remove profile photo" }, { status: 500 });
  }
}
