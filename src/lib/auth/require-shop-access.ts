/**
 * lib/auth/require-shop-access.ts
 * Like require-shop-owner, but also allows shop_staff members (any active
 * role: manager, printer_operator, cashier). Use this for order-queue /
 * order-status routes that staff (not just the owner) need to operate.
 *
 * Accepts TWO kinds of bearer token:
 *  1. A normal Supabase Auth session (the shop owner, or a staff member who
 *     also happens to have a full account).
 *  2. A staff PIN-session JWT (see lib/auth/staff-jwt.ts) issued by
 *     /api/auth/staff-login. This is tried second since it's a fallback for
 *     the common case of counter staff who log in via PIN, not email.
 */

import { NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import {
  extractStaffTokenFromRequest,
  STAFF_SESSION_COOKIE,
  verifyStaffToken,
} from "@/lib/auth/staff-jwt";

export type ShopRole = "owner" | "manager" | "printer_operator" | "cashier";

export type ShopPermission =
  | "orders:view"
  | "orders:print"
  | "orders:cancel"
  | "orders:pickup_verify"
  | "orders:notes"
  | "orders:refund"
  | "disputes:view"
  | "disputes:resolve"
  | "analytics:view";

export const SHOP_PERMISSION_MATRIX: Record<ShopRole, readonly ShopPermission[]> = {
  owner: [
    "orders:view",
    "orders:print",
    "orders:cancel",
    "orders:pickup_verify",
    "orders:notes",
    "orders:refund",
    "disputes:view",
    "disputes:resolve",
    "analytics:view",
  ],
  manager: [
    "orders:view",
    "orders:print",
    "orders:cancel",
    "orders:pickup_verify",
    "orders:notes",
    "orders:refund",
    "disputes:view",
    "disputes:resolve",
    "analytics:view",
  ],
  printer_operator: [
    "orders:view",
    "orders:print",
    "orders:pickup_verify",
    "orders:notes",
  ],
  cashier: [
    "orders:view",
    "orders:pickup_verify",
    "disputes:view",
  ],
};

export function hasShopPermission(role: ShopRole, permission: ShopPermission): boolean {
  return SHOP_PERMISSION_MATRIX[role]?.includes(permission) ?? false;
}

export type RequireShopAccessResult =
  | { ok: true; userId: string; role: ShopRole; authType: "supabase" | "staff_pin" }
  | { ok: false; status: number; error: string };

export async function requireShopAccess(
  req: NextRequest,
  shopId: string
): Promise<RequireShopAccessResult> {
  const authHeader = req.headers.get("authorization");
  const bearerToken = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : undefined;

  const supabase = getServiceRoleClient();
  let userId: string | undefined;

  // Attempt 1: Supabase Auth session (Bearer token or cookie session).
  if (bearerToken) {
    const { data: userData } = await supabase.auth.getUser(bearerToken);
    if (userData?.user) {
      userId = userData.user.id;
    }
  } else {
    const supabaseServer = await createClient();
    const { data: userData } = await supabaseServer.auth.getUser();
    if (userData?.user) {
      userId = userData.user.id;
    }
  }

  if (userId) {
    const [{ data: shop }, { data: staffRow }] = await Promise.all([
      supabase
        .from("shops")
        .select("owner_id")
        .eq("id", shopId)
        .maybeSingle(),
      supabase
        .from("shop_staff")
        .select("role, active")
        .eq("shop_id", shopId)
        .eq("user_id", userId)
        .eq("active", true)
        .maybeSingle(),
    ]);

    if (shop?.owner_id === userId) {
      return { ok: true, userId, role: "owner", authType: "supabase" };
    }

    if (staffRow) {
      return { ok: true, userId, role: staffRow.role as ShopRole, authType: "supabase" };
    }

    return { ok: false, status: 403, error: "You do not have access to this shop" };
  }

  // Attempt 2: staff PIN-session JWT (Bearer header or httpOnly staff_session cookie).
  const staffToken = bearerToken || req.cookies?.get?.(STAFF_SESSION_COOKIE)?.value || extractStaffTokenFromRequest(req);
  if (staffToken) {
    const staffPayload = verifyStaffToken(staffToken);
    if (staffPayload) {
      if (staffPayload.shopId !== shopId) {
        return { ok: false, status: 403, error: "This session is for a different shop" };
      }

      // Re-check the staff row is still active and belongs to this shop.
      const { data: staffRow } = await supabase
        .from("shop_staff")
        .select("active, role")
        .eq("id", staffPayload.staffId)
        .eq("shop_id", shopId)
        .maybeSingle();

      if (!staffRow?.active) {
        return { ok: false, status: 401, error: "Staff session no longer valid" };
      }

      return {
        ok: true,
        userId: staffPayload.userId,
        role: staffRow.role as ShopRole,
        authType: "staff_pin",
      };
    }
  }

  return { ok: false, status: 401, error: "Invalid or expired session" };
}

export async function requireShopPermission(
  req: NextRequest,
  shopId: string,
  permission: ShopPermission
): Promise<RequireShopAccessResult> {
  const access = await requireShopAccess(req, shopId);
  if (!access.ok) return access;

  if (!hasShopPermission(access.role, permission)) {
    return {
      ok: false,
      status: 403,
      error: `Role '${access.role}' is not permitted to perform '${permission}'`,
    };
  }

  return access;
}
