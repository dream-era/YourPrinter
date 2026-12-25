/**
 * GET /api/notifications/preferences — fetch caller's notification preferences
 * PUT /api/notifications/preferences — update caller's notification preferences
 */

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import { resolveNotificationActor } from "@/lib/auth/resolve-notification-actor";

const DEFAULT_PREFERENCES = {
  browserEnabled: true,
  pushEnabled: true,
  notifyNewOrder: true,
  notifyOrderStatus: true,
  soundEnabled: true,
};

interface PreferenceDbRow {
  browser_enabled?: boolean | null;
  push_enabled?: boolean | null;
  notify_new_order?: boolean | null;
  notify_order_status?: boolean | null;
  sound_enabled?: boolean | null;
  updated_at?: string | null;
}

function formatPreferences(row: PreferenceDbRow) {
  return {
    browserEnabled: row.browser_enabled ?? true,
    pushEnabled: row.push_enabled ?? true,
    notifyNewOrder: row.notify_new_order ?? true,
    notifyOrderStatus: row.notify_order_status ?? true,
    soundEnabled: row.sound_enabled ?? true,
    ...(row.updated_at ? { updatedAt: row.updated_at } : {}),
  };
}

const updateSchema = z
  .object({
    browserEnabled: z.boolean().optional(),
    pushEnabled: z.boolean().optional(),
    notifyNewOrder: z.boolean().optional(),
    notifyOrderStatus: z.boolean().optional(),
    soundEnabled: z.boolean().optional(),
  })
  .refine((data) => Object.values(data).some((v) => v !== undefined), {
    message: "At least one preference field must be provided",
  });

export async function GET(req: NextRequest) {
  const actor = await resolveNotificationActor(req);
  if (!actor) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const supabase = getServiceRoleClient();
  const { data, error } = await supabase
    .from("notification_preferences")
    .select(
      "browser_enabled, push_enabled, notify_new_order, notify_order_status, sound_enabled, updated_at"
    )
    .eq("user_id", actor.userId)
    .maybeSingle();

  if (error) {
    console.error("[GET /api/notifications/preferences] DB read failed:", {
      code: error.code,
      message: error.message,
    });
    return NextResponse.json(
      { error: "Failed to load notification preferences" },
      { status: 500 }
    );
  }

  if (!data) {
    return NextResponse.json({ preferences: DEFAULT_PREFERENCES });
  }

  return NextResponse.json({
    preferences: formatPreferences(data),
  });
}

export async function PUT(req: NextRequest) {
  const actor = await resolveNotificationActor(req);
  if (!actor) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const parsed = updateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid preferences", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const supabase = getServiceRoleClient();
  const { data: existing, error: readError } = await supabase
    .from("notification_preferences")
    .select(
      "browser_enabled, push_enabled, notify_new_order, notify_order_status, sound_enabled"
    )
    .eq("user_id", actor.userId)
    .maybeSingle();

  if (readError) {
    console.error("[PUT /api/notifications/preferences] DB lookup failed:", {
      code: readError.code,
      message: readError.message,
    });
    return NextResponse.json(
      { error: "Failed to save notification preferences" },
      { status: 500 }
    );
  }

  const nextRow = {
    user_id: actor.userId,
    browser_enabled: parsed.data.browserEnabled ?? existing?.browser_enabled ?? true,
    push_enabled: parsed.data.pushEnabled ?? existing?.push_enabled ?? true,
    notify_new_order: parsed.data.notifyNewOrder ?? existing?.notify_new_order ?? true,
    notify_order_status:
      parsed.data.notifyOrderStatus ?? existing?.notify_order_status ?? true,
    sound_enabled: parsed.data.soundEnabled ?? existing?.sound_enabled ?? true,
    updated_at: new Date().toISOString(),
  };

  const { data: saved, error } = await supabase
    .from("notification_preferences")
    .upsert(nextRow, { onConflict: "user_id" })
    .select(
      "browser_enabled, push_enabled, notify_new_order, notify_order_status, sound_enabled, updated_at"
    )
    .single();

  if (error || !saved) {
    console.error("[PUT /api/notifications/preferences] DB upsert failed:", {
      code: error?.code,
      message: error?.message,
    });
    return NextResponse.json(
      { error: "Failed to save notification preferences" },
      { status: 500 }
    );
  }

  return NextResponse.json({
    preferences: formatPreferences(saved),
  });
}
