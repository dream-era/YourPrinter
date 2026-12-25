import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import { extractStaffTokenFromRequest, verifyStaffToken } from "@/lib/auth/staff-jwt";
import { resolveVerifiedRole } from "@/lib/auth/route-guard";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const supabaseServer = await createClient();
    const {
      data: { user },
      error: authError,
    } = await supabaseServer.auth.getUser();

    if (authError && authError.status && authError.status >= 500) {
      return NextResponse.json(
        { error: "Unable to verify session right now. Please retry." },
        { status: 503, headers: { "Cache-Control": "no-store, max-age=0" } }
      );
    }

    const admin = getServiceRoleClient();

    if (user) {
      const [profileRes, ownedShopRes, staffRes] = await Promise.all([
        admin.from("profiles").select("role").eq("id", user.id).maybeSingle(),
        admin.from("shops").select("id").eq("owner_id", user.id).limit(1).maybeSingle(),
        admin
          .from("shop_staff")
          .select("id, role")
          .eq("user_id", user.id)
          .eq("active", true)
          .limit(1)
          .maybeSingle(),
      ]);

      const hasRealProfileErr = Boolean(
        profileRes?.error && profileRes.error.code !== "PGRST116"
      );
      if (hasRealProfileErr || ownedShopRes?.error || staffRes?.error) {
        return NextResponse.json(
          { error: "Unable to verify account role right now. Please retry." },
          { status: 503, headers: { "Cache-Control": "no-store, max-age=0" } }
        );
      }

      const role = resolveVerifiedRole({
        profileRole: profileRes?.data?.role,
        ownsShop: !!ownedShopRes?.data,
        isActiveStaff: !!staffRes?.data,
        appMetadataRole: (user.app_metadata?.role as string | undefined) ?? null,
      });

      const targetPath =
        role === "admin"
          ? "/admin"
          : role === "owner"
            ? "/shop"
            : role === "staff"
              ? staffRes?.data?.role === "manager"
                ? "/shop"
                : "/shop/orders"
              : "/customer/shops";

      return NextResponse.json(
        { authenticated: true, role, targetPath },
        { headers: { "Cache-Control": "no-store, max-age=0" } }
      );
    }

    // Check PIN-authenticated staff session cookie
    const staffToken = extractStaffTokenFromRequest(req);
    const staffPayload = staffToken ? verifyStaffToken(staffToken) : null;
    if (staffPayload) {
      const { data: staffRow, error: staffErr } = await admin
        .from("shop_staff")
        .select("active, role")
        .eq("id", staffPayload.staffId)
        .eq("shop_id", staffPayload.shopId)
        .maybeSingle();

      if (staffErr) {
        return NextResponse.json(
          { error: "Unable to verify staff session right now. Please retry." },
          { status: 503, headers: { "Cache-Control": "no-store, max-age=0" } }
        );
      }

      if (staffRow?.active) {
        const targetPath = staffRow.role === "manager" ? "/shop" : "/shop/orders";
        return NextResponse.json(
          { authenticated: true, role: "staff", targetPath },
          { headers: { "Cache-Control": "no-store, max-age=0" } }
        );
      }
    }

    return NextResponse.json(
      { authenticated: false, role: null, targetPath: "/auth/login" },
      { headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  } catch {
    return NextResponse.json(
      { error: "Launch initialization failed. Please retry." },
      { status: 503, headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  }
}
