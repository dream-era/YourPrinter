import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/lib/env";
import {
  getRouteRedirectPath,
  resolveVerifiedRole,
  type VerifiedAppRole,
} from "@/lib/auth/route-guard";
import { verifyStaffTokenEdge } from "@/lib/auth/staff-cookie-edge";
import {
  extractSupabaseAccessTokenFromCookies,
  verifySupabaseJwtLocal,
} from "@/lib/auth/verify-supabase-jwt";

export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({
    request,
  });

  const supabase = createServerClient(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet: Array<{ name: string; value: string; options?: Record<string, any> }>) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          supabaseResponse = NextResponse.next({
            request,
          });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  const pathname = request.nextUrl.pathname;
  const isShopRoute = pathname.startsWith("/shop") || pathname.startsWith("/dashboard");
  const isCustomerRoute = pathname.startsWith("/customer");
  const isAdminRoute = pathname.startsWith("/admin");
  const isAuthEntry = pathname.startsWith("/auth/login") || pathname.startsWith("/auth/signup");
  const needsRoleCheck = isShopRoute || isCustomerRoute || isAdminRoute || isAuthEntry;

  const hasSupabaseSessionCookie = request.cookies
    .getAll()
    .some((c) => c.name.startsWith("sb-") && c.name.includes("auth-token"));

  // Skip remote auth round-trip completely on unauthenticated public requests.
  if (!hasSupabaseSessionCookie && !needsRoleCheck) {
    return supabaseResponse;
  }

  let user: {
    id: string;
    app_metadata?: Record<string, unknown>;
  } | null = null;
  let role: VerifiedAppRole | null = null;
  try {
    if (hasSupabaseSessionCookie) {
      const accessToken = extractSupabaseAccessTokenFromCookies(request.cookies.getAll());
      const localUser = accessToken ? await verifySupabaseJwtLocal(accessToken) : null;
      if (localUser) {
        user = localUser;
      } else {
        const response = await supabase.auth.getUser();
        user = response.data.user;
      }
    }

    if (user && needsRoleCheck) {
      // Authoritative role lookup via RLS-protected database tables (never trust user_metadata).
      const [{ data: profile }, { data: ownedShop }, { data: staffMembership }] =
        await Promise.all([
          supabase.from("profiles").select("role").eq("id", user.id).maybeSingle(),
          supabase.from("shops").select("id").eq("owner_id", user.id).limit(1).maybeSingle(),
          supabase
            .from("shop_staff")
            .select("id")
            .eq("user_id", user.id)
            .eq("active", true)
            .limit(1)
            .maybeSingle(),
        ]);

      role = resolveVerifiedRole({
        profileRole: profile?.role,
        ownsShop: !!ownedShop,
        isActiveStaff: !!staffMembership,
        appMetadataRole: (user.app_metadata?.role as string | undefined) ?? null,
      });
    } else if (!user && needsRoleCheck) {
      const staffCookie = request.cookies.get("staff_session")?.value;
      const staffPayload = await verifyStaffTokenEdge(staffCookie);
      if (staffPayload) {
        role = "staff";
      }
    }
  } catch {
    // Ignore transient network errors in middleware
  }

  const createRedirect = (url: URL) => {
    const response = NextResponse.redirect(url);
    supabaseResponse.cookies.getAll().forEach((cookie) => {
      response.cookies.set(cookie.name, cookie.value);
    });
    return response;
  };

  const redirectTarget = getRouteRedirectPath(pathname, role);
  if (redirectTarget) {
    const url = request.nextUrl.clone();
    url.pathname = redirectTarget;
    if (redirectTarget === "/auth/login") {
      url.searchParams.set("redirectTo", pathname);
    }
    return createRedirect(url);
  }

  return supabaseResponse;
}
