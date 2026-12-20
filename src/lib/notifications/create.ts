/**
 * lib/notifications/create.ts
 * Inserts a persistent notification row (triggering Supabase Realtime for
 * active sessions), dispatches optional Email/SMS, and sends encrypted
 * Web Push alerts to registered user devices.
 */

import { getServiceRoleClient } from "@/lib/supabase/admin";
import { sendEmail, isSyntheticEmail } from "@/lib/notifications/email";
import { sendSms, toE164India } from "@/lib/notifications/sms";
import {
  isWebPushConfigured,
  sendWebPushNotification,
} from "@/lib/notifications/web-push";
import {
  hasShopPermission,
  type ShopPermission,
  type ShopRole,
} from "@/lib/auth/require-shop-access";

export type NotificationType =
  | "new_order"
  | "order_accepted"
  | "order_printing"
  | "order_ready"
  | "order_completed"
  | "order_cancelled";

const EMAIL_NOTIFICATION_TYPES: NotificationType[] = [
  "new_order",
  "order_ready",
  "order_completed",
  "order_cancelled",
];

const SMS_NOTIFICATION_TYPES: NotificationType[] = ["order_ready"];

export interface NotificationPreferenceFlags {
  browser_enabled: boolean;
  push_enabled: boolean;
  notify_new_order: boolean;
  notify_order_status: boolean;
  sound_enabled: boolean;
}

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferenceFlags = {
  browser_enabled: true,
  push_enabled: true,
  notify_new_order: true,
  notify_order_status: true,
  sound_enabled: true,
};

async function getUserNotificationPreferences(
  userId: string
): Promise<NotificationPreferenceFlags> {
  try {
    const supabase = getServiceRoleClient();
    const { data, error } = await supabase
      .from("notification_preferences")
      .select(
        "browser_enabled, push_enabled, notify_new_order, notify_order_status, sound_enabled"
      )
      .eq("user_id", userId)
      .maybeSingle();

    if (error || !data) return DEFAULT_NOTIFICATION_PREFERENCES;
    return {
      browser_enabled: data.browser_enabled ?? true,
      push_enabled: data.push_enabled ?? true,
      notify_new_order: data.notify_new_order ?? true,
      notify_order_status: data.notify_order_status ?? true,
      sound_enabled: data.sound_enabled ?? true,
    };
  } catch {
    return DEFAULT_NOTIFICATION_PREFERENCES;
  }
}

export async function dispatchWebPushForUser(params: {
  userId: string;
  orderId?: string;
  type: NotificationType;
  title: string;
  body?: string;
  data?: Record<string, unknown>;
}): Promise<void> {
  if (!isWebPushConfigured()) return;

  try {
    const supabase = getServiceRoleClient();
    const { data: subscriptions, error } = await supabase
      .from("push_subscriptions")
      .select("id, endpoint, p256dh, auth")
      .eq("user_id", params.userId);

    if (error || !subscriptions || subscriptions.length === 0) return;

    const targetUrl =
      typeof params.data?.url === "string"
        ? params.data.url
        : params.orderId
        ? `/shop/orders?orderId=${params.orderId}`
        : "/shop/orders";

    const results = await Promise.all(
      subscriptions.map(async (sub) => {
        const res = await sendWebPushNotification(sub, {
          title: params.title,
          body: params.body || params.title,
          url: targetUrl,
          orderId: params.orderId,
          tag: params.orderId ? `${params.type}_${params.orderId}` : undefined,
          type: params.type,
        });
        return { id: sub.id, ...res };
      })
    );

    const expiredIds = results
      .filter((r) => r.expired && r.id)
      .map((r) => r.id as string);

    if (expiredIds.length > 0) {
      await supabase.from("push_subscriptions").delete().in("id", expiredIds);
    }
  } catch {
    // Web push delivery is best-effort and must never fail parent operations
  }
}

export async function createNotification(params: {
  userId: string;
  orderId?: string;
  type: NotificationType;
  title: string;
  body?: string;
  data?: Record<string, unknown>;
}) {
  const supabase = getServiceRoleClient();
  const prefs = await getUserNotificationPreferences(params.userId);

  if (params.type === "new_order" && !prefs.notify_new_order) {
    return;
  }
  if (
    params.type !== "new_order" &&
    params.data?.shopNotification === true &&
    !prefs.notify_order_status
  ) {
    return;
  }

  // Application-level idempotency check for new_order notifications (paired with DB unique index)
  if (params.type === "new_order" && params.orderId) {
    const { data: existing } = await supabase
      .from("notifications")
      .select("id")
      .eq("user_id", params.userId)
      .eq("order_id", params.orderId)
      .eq("type", "new_order")
      .maybeSingle();

    if (existing) {
      return;
    }
  }

  const { error } = await supabase.from("notifications").insert({
    user_id: params.userId,
    order_id: params.orderId ?? null,
    type: params.type,
    title: params.title,
    body: params.body ?? null,
    data: params.data ?? null,
  });

  if (error) {
    // Ignore DB unique constraint duplicate on new_order races
    if (error.code === "23505") {
      return;
    }
    console.error("Failed to create notification:", error.message);
    return;
  }

  if (prefs.push_enabled) {
    dispatchWebPushForUser(params).catch(() => {});
  }

  if (EMAIL_NOTIFICATION_TYPES.includes(params.type)) {
    sendNotificationEmail(params.userId, params.title, params.body).catch((err: Error) =>
      console.error("Failed to send notification email:", err.message)
    );
  }

  if (SMS_NOTIFICATION_TYPES.includes(params.type)) {
    sendNotificationSms(params.userId, params.title, params.body).catch((err: Error) =>
      console.error("Failed to send notification SMS:", err.message)
    );
  }
}

async function sendNotificationSms(userId: string, title: string, body?: string) {
  const supabase = getServiceRoleClient();
  const { data: profile } = await supabase
    .from("profiles")
    .select("phone")
    .eq("id", userId)
    .single();

  if (!profile?.phone) return;

  await sendSms({
    to: toE164India(profile.phone),
    body: body ? `${title} — ${body}` : title,
  });
}

async function sendNotificationEmail(userId: string, title: string, body?: string) {
  const supabase = getServiceRoleClient();
  const { data: userData } = await supabase.auth.admin.getUserById(userId);
  const email = userData?.user?.email;

  if (!email || isSyntheticEmail(email)) return;

  await sendEmail({
    to: email,
    subject: title,
    html: `<p>${title}</p>${body ? `<p>${body}</p>` : ""}`,
  });
}

/** Notify the shop owner + active staff permitted for the target capability. */
export async function notifyShopTeam(params: {
  shopId: string;
  orderId: string;
  type: NotificationType;
  title: string;
  body?: string;
  data?: Record<string, unknown>;
  requiredPermission?: ShopPermission;
  excludeUserId?: string;
}) {
  const supabase = getServiceRoleClient();
  const requiredPerm: ShopPermission = params.requiredPermission ?? "orders:view";

  const { data: shop } = await supabase
    .from("shops")
    .select("owner_id")
    .eq("id", params.shopId)
    .single();

  const { data: staff } = await supabase
    .from("shop_staff")
    .select("user_id, role")
    .eq("shop_id", params.shopId)
    .eq("active", true);

  const recipientIds = new Set<string>();
  if (shop?.owner_id && shop.owner_id !== params.excludeUserId) {
    recipientIds.add(shop.owner_id);
  }
  for (const s of staff ?? []) {
    if (!s.user_id || s.user_id === params.excludeUserId) continue;
    const role = (s.role || "printer_operator") as ShopRole;
    if (!s.role || hasShopPermission(role, requiredPerm)) {
      recipientIds.add(s.user_id);
    }
  }

  await Promise.all(
    Array.from(recipientIds).map((userId) =>
      createNotification({
        userId,
        orderId: params.orderId,
        type: params.type,
        title: params.title,
        body: params.body,
        data: params.data,
      })
    )
  );
}
