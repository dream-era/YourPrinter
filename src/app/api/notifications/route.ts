/**
 * GET /api/notifications — the caller's own notifications, most recent first.
 * PATCH /api/notifications — body: { notificationIds: string[] } OR { markAll: true } marks read.
 *
 * Supports both Supabase Auth sessions (owners, students, Supabase staff)
 * and verified PIN-authenticated staff sessions (`staff_session` cookie / JWT).
 */

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import { resolveNotificationActor } from "@/lib/auth/resolve-notification-actor";

export async function GET(req: NextRequest) {
  const actor = await resolveNotificationActor(req);
  if (!actor) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const parsedLimit = Number(searchParams.get("limit") ?? 30);
  const limit = Number.isFinite(parsedLimit)
    ? Math.max(1, Math.min(Math.floor(parsedLimit), 100))
    : 30;
  const unreadOnly = searchParams.get("unreadOnly") === "true";

  const supabase = getServiceRoleClient();
  let query = supabase
    .from("notifications")
    .select("id, user_id, order_id, type, title, body, data, read_at, created_at")
    .eq("user_id", actor.userId)
    .order("created_at", { ascending: false })
    .limit(limit);

  if (unreadOnly) {
    query = query.is("read_at", null);
  }

  const [{ data, error }, { count: unreadCount }] = await Promise.all([
    query,
    supabase
      .from("notifications")
      .select("id", { count: "exact", head: true })
      .eq("user_id", actor.userId)
      .is("read_at", null),
  ]);

  if (error) {
    return NextResponse.json({ error: "Failed to load notifications" }, { status: 500 });
  }

  return NextResponse.json({
    notifications: data || [],
    unreadCount: unreadCount ?? (data || []).filter((n) => !n.read_at).length,
    actorUserId: actor.userId,
    role: actor.role,
    shopId: actor.shopId,
    authType: actor.authType,
  });
}

const markReadSchema = z.union([
  z.object({
    notificationIds: z.array(z.string().uuid()).min(1).max(100),
  }),
  z.object({
    markAll: z.literal(true),
  }),
]);

export async function PATCH(req: NextRequest) {
  const actor = await resolveNotificationActor(req);
  if (!actor) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const parsed = markReadSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid input", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const supabase = getServiceRoleClient();
  const now = new Date().toISOString();

  let updateQuery = supabase
    .from("notifications")
    .update({ read_at: now })
    .eq("user_id", actor.userId);

  if ("markAll" in parsed.data) {
    updateQuery = updateQuery.is("read_at", null);
  } else {
    updateQuery = updateQuery.in("id", parsed.data.notificationIds);
  }

  const { error } = await updateQuery;
  if (error) {
    return NextResponse.json({ error: "Failed to update notifications" }, { status: 500 });
  }

  return NextResponse.json({ success: true });
}
