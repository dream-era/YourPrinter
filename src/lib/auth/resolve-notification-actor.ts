import { NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import {
  extractStaffTokenFromRequest,
  STAFF_SESSION_COOKIE,
  verifyStaffToken,
} from "@/lib/auth/staff-jwt";
import {
  extractSupabaseAccessTokenFromCookies,
  verifySupabaseJwtLocal,
} from "@/lib/auth/verify-supabase-jwt";
import {
  getCachedStaffActive,
  setCachedStaffActive,
} from "@/lib/auth/membership-cache";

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
    const localUser = await verifySupabaseJwtLocal(bearerToken);
    if (localUser) {
      userId = localUser.id;
    } else {
      const { data } = await supabase.auth.getUser(bearerToken);
      if (data?.user) {
        userId = data.user.id;
      }
    }
  } else {
    const cookieList = typeof req.cookies?.getAll === "function" ? req.cookies.getAll() : [];
    const cookieToken = extractSupabaseAccessTokenFromCookies(cookieList);
    const localUser = cookieToken ? await verifySupabaseJwtLocal(cookieToken) : null;
    if (localUser) {
      userId = localUser.id;
    } else {
      const supabaseServer = await createClient();
      const { data } = await supabaseServer.auth.getUser();
      if (data?.user) {
        userId = data.user.id;
      }
    }
  }

  if (userId) {
    const [{ data: ownedShop }, { data: staffRow }] = await Promise.all([
      supabase
        .from("shops")
        .select("id")
        .eq("owner_id", userId)
        .limit(1)
        .maybeSingle(),
      supabase
        .from("shop_staff")
        .select("shop_id, role, active")
        .eq("user_id", userId)
        .eq("active", true)
        .limit(1)
        .maybeSingle(),
    ]);

    if (ownedShop?.id) {
      return {
        userId,
        role: "owner",
        shopId: ownedShop.id,
        authType: "supabase",
      };
    }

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

  const cachedStaff = await getCachedStaffActive(staffPayload.shopId, staffPayload.staffId);
  if (cachedStaff) {
    if (!cachedStaff.active) {
      return null;
    }
    return {
      userId: staffPayload.userId,
      role: (cachedStaff.role ?? staffPayload.role) as NotificationActor["role"],
      shopId: staffPayload.shopId,
      authType: "staff_pin",
    };
  }

  const { data: staffRow } = await supabase
    .from("shop_staff")
    .select("shop_id, user_id, role, active")
    .eq("id", staffPayload.staffId)
    .eq("shop_id", staffPayload.shopId)
    .eq("active", true)
    .maybeSingle();

  if (!staffRow) {
    await setCachedStaffActive(staffPayload.shopId, staffPayload.staffId, { active: false });
    return null;
  }

  await setCachedStaffActive(staffPayload.shopId, staffPayload.staffId, {
    active: true,
    role: staffRow.role,
  });

  return {
    userId: staffRow.user_id,
    role: staffRow.role as NotificationActor["role"],
    shopId: staffRow.shop_id,
    authType: "staff_pin",
  };
}
