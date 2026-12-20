import { NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import {
  extractStaffTokenFromRequest,
  STAFF_SESSION_COOKIE,
  verifyStaffToken,
} from "@/lib/auth/staff-jwt";

export interface NotificationActor {
  userId: string;
  role: "student" | "owner" | "manager" | "printer_operator" | "cashier";
  shopId: string | null;
  authType: "supabase" | "staff_pin";
}

/**
 * Resolves the authenticated caller for notification, preference, and push
 * subscription routes.
 * Supports:
 *  1. Supabase Auth session (owner, student, or Supabase-backed staff)
 *  2. Verified PIN-staff JWT cookie/Bearer token (checked live against shop_staff.active)
 */
export async function resolveNotificationActor(
  req: NextRequest
): Promise<NotificationActor | null> {
  const authHeader = req.headers.get("authorization");
  const bearerToken = authHeader?.startsWith("Bearer ")
    ? authHeader.slice(7).trim()
    : undefined;

  const supabase = getServiceRoleClient();
  let userId: string | undefined;

  if (bearerToken) {
    const { data } = await supabase.auth.getUser(bearerToken);
    if (data?.user) {
      userId = data.user.id;
    }
  } else {
    const supabaseServer = await createClient();
    const { data } = await supabaseServer.auth.getUser();
    if (data?.user) {
      userId = data.user.id;
    }
  }

  if (userId) {
    const { data: ownedShop } = await supabase
      .from("shops")
      .select("id")
      .eq("owner_id", userId)
      .limit(1)
      .maybeSingle();

    if (ownedShop?.id) {
      return {
        userId,
        role: "owner",
        shopId: ownedShop.id,
        authType: "supabase",
      };
    }

    const { data: staffRow } = await supabase
      .from("shop_staff")
      .select("shop_id, role, active")
      .eq("user_id", userId)
      .eq("active", true)
      .limit(1)
      .maybeSingle();

    if (staffRow) {
      return {
        userId,
        role: staffRow.role as NotificationActor["role"],
        shopId: staffRow.shop_id,
        authType: "supabase",
      };
    }

    return {
      userId,
      role: "student",
      shopId: null,
      authType: "supabase",
    };
  }

  const staffToken =
    bearerToken ||
    req.cookies?.get?.(STAFF_SESSION_COOKIE)?.value ||
    extractStaffTokenFromRequest(req);

  if (!staffToken) {
    return null;
  }

  const staffPayload = verifyStaffToken(staffToken);
  if (!staffPayload) {
    return null;
  }

  const { data: staffRow } = await supabase
    .from("shop_staff")
    .select("shop_id, user_id, role, active")
    .eq("id", staffPayload.staffId)
    .eq("shop_id", staffPayload.shopId)
    .eq("active", true)
    .maybeSingle();

  if (!staffRow) {
    return null;
  }

  return {
    userId: staffRow.user_id,
    role: staffRow.role as NotificationActor["role"],
    shopId: staffRow.shop_id,
    authType: "staff_pin",
  };
}
