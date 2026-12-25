import { getServiceRoleClient } from "@/lib/supabase/admin";

export type SecurityAuditEventType =
  | "payment.refund"
  | "payment.auto_refund"
  | "payment.settings_updated"
  | "payment.settings_lifecycle"
  | "staff.created"
  | "staff.updated"
  | "staff.pin_locked"
  | "staff.pin_unlocked"
  | "auth.staff_login_failed"
  | "auth.role_changed";

export async function recordAuditLog(params: {
  eventType: SecurityAuditEventType;
  actorId?: string | null;
  shopId?: string | null;
  targetId?: string | null;
  ipAddress?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  try {
    const supabase = getServiceRoleClient();
    await supabase.from("security_audit_logs").insert({
      event_type: params.eventType,
      actor_id: params.actorId ?? null,
      shop_id: params.shopId ?? null,
      target_id: params.targetId ?? null,
      ip_address: params.ipAddress ?? null,
      metadata: params.metadata ?? {},
    });
  } catch (err) {
    console.warn(
      "[audit-log] Failed to persist security audit event:",
      params.eventType,
      err instanceof Error ? err.message : "unknown"
    );
  }
}
