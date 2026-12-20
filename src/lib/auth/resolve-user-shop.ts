import { cache } from "react";
import { cookies } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import { STAFF_SESSION_COOKIE, verifyStaffToken } from "@/lib/auth/staff-jwt";
import { redirect } from "next/navigation";

export interface ResolvedUserShop {
  userId: string;
  shopId: string;
  isOwner: boolean;
  staffRole: string | null;
}

/**
 * Resolves the authenticated user's shop context for /shop/* Server Components.
 * Wrapped in React cache() so BusinessLayout and child pages share one lookup per request.
 * Supports shop owners (shops.owner_id), Supabase-session active staff, and
 * PIN-authenticated staff (httpOnly staff_session cookie verified against shop_staff).
 */
export const resolveUserShop = cache(async (): Promise<ResolvedUserShop> => {
  const supabaseAuth = await createClient();
  const {
    data: { user },
  } = await supabaseAuth.auth.getUser();

  if (user) {
    const [{ data: ownedShop }, { data: staffMembership }] = await Promise.all([
      supabaseAuth
        .from("shops")
        .select("id")
        .eq("owner_id", user.id)
        .limit(1)
        .maybeSingle(),
      supabaseAuth
        .from("shop_staff")
        .select("shop_id, role")
        .eq("user_id", user.id)
        .eq("active", true)
        .limit(1)
        .maybeSingle(),
    ]);

    if (ownedShop) {
      return {
        userId: user.id,
        shopId: ownedShop.id,
        isOwner: true,
        staffRole: null,
      };
    }

    if (staffMembership) {
      return {
        userId: user.id,
        shopId: staffMembership.shop_id,
        isOwner: false,
        staffRole: staffMembership.role,
      };
    }

    redirect("/auth/register-shop");
  }

  // Fallback for PIN-authenticated staff using httpOnly staff_session cookie
  const cookieStore = await cookies();
  const staffToken = cookieStore.get(STAFF_SESSION_COOKIE)?.value;
  const staffPayload = staffToken ? verifyStaffToken(staffToken) : null;

  if (staffPayload) {
    const admin = getServiceRoleClient();
    const { data: staffRow } = await admin
      .from("shop_staff")
      .select("id, shop_id, user_id, role, active")
      .eq("id", staffPayload.staffId)
      .eq("shop_id", staffPayload.shopId)
      .eq("active", true)
      .maybeSingle();

    if (staffRow) {
      return {
        userId: staffRow.user_id,
        shopId: staffRow.shop_id,
        isOwner: false,
        staffRole: staffRow.role,
      };
    }
  }

  redirect("/auth/login");
});
