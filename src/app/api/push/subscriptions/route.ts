/**
 * GET    /api/push/subscriptions — returns VAPID public key + device subscription count
 * POST   /api/push/subscriptions — registers/refreshes a browser PushSubscription for the caller
 * DELETE /api/push/subscriptions — removes an endpoint (or all caller subscriptions)
 *
 * Security:
 * - Never exposes VAPID private key or p256dh/auth secrets in GET responses.
 * - Scopes all subscriptions strictly to resolveNotificationActor(req).userId.
 */

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import { resolveNotificationActor } from "@/lib/auth/resolve-notification-actor";
import {
  getVapidPublicKey,
  isWebPushConfigured,
  validateVapidConfiguration,
} from "@/lib/notifications/web-push";

const subscribeSchema = z.object({
  endpoint: z
    .string()
    .url()
    .refine(
      (val) => val.startsWith("https://") || val.startsWith("http://localhost"),
      "Push endpoint must use HTTPS"
    ),
  keys: z.object({
    p256dh: z.string().min(20).max(200),
    auth: z.string().min(10).max(100),
  }),
  deviceLabel: z.string().max(120).optional(),
});

const deleteSchema = z.object({
  endpoint: z.string().url().optional(),
});

export async function GET(req: NextRequest) {
  const actor = await resolveNotificationActor(req);
  if (!actor) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const endpointParam = new URL(req.url).searchParams.get("endpoint");
  const supabase = getServiceRoleClient();

  const { data: subs, error } = await supabase
    .from("push_subscriptions")
    .select("id, endpoint, device_label, last_seen_at")
    .eq("user_id", actor.userId);

  const vapidCheck = validateVapidConfiguration();
  const safePublicKey = vapidCheck.valid ? getVapidPublicKey() : null;

  if (error) {
    return NextResponse.json(
      {
        configured: vapidCheck.valid,
        configurationReason: vapidCheck.reason || null,
        publicKey: safePublicKey,
        count: 0,
        subscribed: false,
        devices: [],
      },
      { headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  }

  const list = subs || [];
  const subscribed = endpointParam
    ? list.some((s) => s.endpoint === endpointParam)
    : list.length > 0;

  return NextResponse.json(
    {
      configured: vapidCheck.valid,
      configurationReason: vapidCheck.reason || null,
      publicKey: safePublicKey,
      count: list.length,
      subscribed,
      devices: list.map((s) => ({
        id: s.id,
        deviceLabel: s.device_label || "Browser device",
        lastSeenAt: s.last_seen_at,
      })),
    },
    { headers: { "Cache-Control": "no-store, max-age=0" } }
  );
}

export async function POST(req: NextRequest) {
  const actor = await resolveNotificationActor(req);
  if (!actor) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const vapidCheck = validateVapidConfiguration();
  if (!vapidCheck.valid || !isWebPushConfigured()) {
    return NextResponse.json(
      { error: vapidCheck.reason || "Web Push VAPID keys are not configured on the server" },
      { status: 503 }
    );
  }

  const body = await req.json().catch(() => null);
  const parsed = subscribeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid push subscription", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const supabase = getServiceRoleClient();
  const userAgent = req.headers.get("user-agent")?.slice(0, 300) || null;
  const now = new Date().toISOString();

  const { data, error } = await supabase
    .from("push_subscriptions")
    .upsert(
      {
        user_id: actor.userId,
        shop_id: actor.shopId,
        endpoint: parsed.data.endpoint,
        p256dh: parsed.data.keys.p256dh,
        auth: parsed.data.keys.auth,
        user_agent: userAgent,
        device_label: parsed.data.deviceLabel || null,
        last_seen_at: now,
      },
      { onConflict: "user_id,endpoint" }
    )
    .select("id, device_label, last_seen_at")
    .single();

  if (error) {
    return NextResponse.json({ error: "Failed to save push subscription" }, { status: 500 });
  }

  return NextResponse.json({ subscription: data }, { status: 201 });
}

export async function DELETE(req: NextRequest) {
  const actor = await resolveNotificationActor(req);
  if (!actor) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const body = await req.json().catch(() => ({}));
  const parsed = deleteSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  const supabase = getServiceRoleClient();
  let query = supabase.from("push_subscriptions").delete().eq("user_id", actor.userId);
  if (parsed.data.endpoint) {
    query = query.eq("endpoint", parsed.data.endpoint);
  }

  const { error } = await query;
  if (error) {
    return NextResponse.json({ error: "Failed to remove push subscription" }, { status: 500 });
  }

  return NextResponse.json({ success: true });
}
