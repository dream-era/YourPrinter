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
  const hasAuthErrorParam =
    request.nextUrl.searchParams.has("error") ||
    request.nextUrl.searchParams.has("reset");

  const hasSupabaseSessionCookie = request.cookies
    .getAll()
    .some((c) => c.name.startsWith("sb-") && c.name.includes("auth-token"));

  // Skip remote auth round-trip completely on unauthenticated public requests.
  if (!hasSupabaseSessionCookie && !needsRoleCheck) {
    return supabaseResponse;
  }

  const withBoundedTimeout = async <T,>(
    promise: Promise<T>,
    timeoutMs: number
  ): Promise<{ ok: true; value: T } | { ok: false; timedOut: boolean }> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const value = await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("MIDDLEWARE_TIMEOUT")), timeoutMs);
        }),
      ]);
      return { ok: true, value };
    } catch (err) {
      return {
        ok: false,
        timedOut: err instanceof Error && err.message === "MIDDLEWARE_TIMEOUT",
      };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };

  let user: {
    id: string;
    app_metadata?: Record<string, unknown>;
  } | null = null;
  let role: VerifiedAppRole | null = null;
  let sessionCheckFailed = false;

  try {
    if (hasSupabaseSessionCookie) {
      const accessToken = extractSupabaseAccessTokenFromCookies(request.cookies.getAll());
      const localUser = accessToken ? await verifySupabaseJwtLocal(accessToken) : null;
      if (localUser) {
        user = localUser;
      } else {
        const authTimeoutMs = needsRoleCheck ? 4000 : 2000;
        const authResult = await withBoundedTimeout(supabase.auth.getUser(), authTimeoutMs);
        if (!authResult.ok) {
          if (needsRoleCheck) {
            sessionCheckFailed = true;
          }
        } else {
          user = authResult.value.data?.user ?? null;
        }
      }
    }

    if (user && needsRoleCheck) {
      // Authoritative role lookup via RLS-protected database tables (never trust user_metadata).
      const roleQueries = withBoundedTimeout(
        Promise.all([
          supabase.from("profiles").select("role").eq("id", user.id).maybeSingle(),
          supabase.from("shops").select("id").eq("owner_id", user.id).limit(1).maybeSingle(),
          supabase
            .from("shop_staff")
            .select("id")
            .eq("user_id", user.id)
            .eq("active", true)
            .limit(1)
            .maybeSingle(),
        ]),
        3500
      );

      const roleResult = await roleQueries;
      if (!roleResult.ok) {
        sessionCheckFailed = true;
      } else {
        const [profileRes, ownedShopRes, staffRes] = roleResult.value;
        const hasRealProfileErr = Boolean(
          profileRes?.error && profileRes.error.code !== "PGRST116"
        );
        if (hasRealProfileErr || ownedShopRes?.error || staffRes?.error) {
          // Fail closed on protected routes if any role verification query errored.
          sessionCheckFailed = true;
        } else {
          role = resolveVerifiedRole({
            profileRole: profileRes?.data?.role,
            ownsShop: !!ownedShopRes?.data,
            isActiveStaff: !!staffRes?.data,
            appMetadataRole: (user.app_metadata?.role as string | undefined) ?? null,
          });
        }
      }
    } else if (!user && needsRoleCheck) {
      const staffCookie = request.cookies.get("staff_session")?.value;
      const staffPayload = await verifyStaffTokenEdge(staffCookie);
      if (staffPayload) {
        role = "staff";
      }
    }
  } catch {
    if (needsRoleCheck) {
      sessionCheckFailed = true;
    }
  }

  const createRedirect = (url: URL) => {
    const response = NextResponse.redirect(url);
    supabaseResponse.cookies.getAll().forEach((cookie) => {
      response.cookies.set(cookie.name, cookie.value);
    });
    return response;
  };

  const redirectTarget = getRouteRedirectPath(pathname, role, {
    hasAuthErrorParam,
    sessionCheckFailed,
  });
  if (redirectTarget && redirectTarget !== pathname) {
    const url = request.nextUrl.clone();
    url.pathname = redirectTarget;
    url.search = "";
    if (redirectTarget === "/auth/login") {
      url.searchParams.set("redirectTo", pathname);
      if (sessionCheckFailed) {
        url.searchParams.set("error", "session_check_timeout");
      }
    }
    return createRedirect(url);
  }

  return supabaseResponse;
}
