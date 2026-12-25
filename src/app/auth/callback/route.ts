import { createClient } from "@/lib/supabase/server";
import { getAppBaseUrl } from "@/lib/config/app-url";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { sanitizeOAuthNextParam } from "@/lib/security/origin";

async function withCallbackTimeout<T>(promise: Promise<T>, label: string, timeoutMs = 10000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type");
  const next = searchParams.get("next");
  const oauthError = searchParams.get("error");
  const oauthErrorDesc = searchParams.get("error_description");

  const forwardedHost = request.headers.get("x-forwarded-host");
  const requestOrigin =
    process.env.NODE_ENV === "development"
      ? origin
      : forwardedHost
        ? `https://${forwardedHost}`
        : origin;
  const safeBaseUrl = getAppBaseUrl(requestOrigin);

  const safeNext = sanitizeOAuthNextParam(next);
  const isRecoveryFlow =
    type === "recovery" ||
    Boolean(safeNext && (safeNext === "/auth/reset-password" || safeNext.startsWith("/auth/reset-password?")));

  if (oauthError) {
    const dest = isRecoveryFlow ? "/auth/reset-password" : "/auth/login";
    const params = new URLSearchParams({ error: oauthError });
    if (oauthErrorDesc) params.set("error_description", oauthErrorDesc);
    return NextResponse.redirect(`${safeBaseUrl}${dest}?${params.toString()}`);
  }

  if (!code && !tokenHash) {
    const dest = isRecoveryFlow ? "/auth/reset-password?error=missing_recovery_code" : "/auth/login?error=auth_callback_failed";
    return NextResponse.redirect(`${safeBaseUrl}${dest}`);
  }

  try {
    const supabase = await createClient();
    const cookieStore = await cookies();
    const roleParam = cookieStore.get("auth_role")?.value;

    let sessionUser = null;
    let exchangeError: { message?: string } | null = null;

    if (code) {
      const res = await withCallbackTimeout(supabase.auth.exchangeCodeForSession(code), "exchangeCodeForSession");
      sessionUser = res.data?.user ?? null;
      exchangeError = res.error;
    } else if (tokenHash && type === "recovery") {
      const res = await withCallbackTimeout(
        supabase.auth.verifyOtp({
          token_hash: tokenHash,
          type: "recovery",
        }),
        "verifyOtp"
      );
      sessionUser = res.data?.user ?? null;
      exchangeError = res.error;
    }

    if (exchangeError) {
      if (isRecoveryFlow) {
        const params = new URLSearchParams({
          error: "recovery_link_expired",
          error_description: exchangeError.message || "Reset link is invalid or expired.",
        });
        return NextResponse.redirect(`${safeBaseUrl}/auth/reset-password?${params.toString()}`);
      }
      return NextResponse.redirect(
        `${safeBaseUrl}/auth/login?error=session_exchange_failed&msg=${encodeURIComponent(
          exchangeError.message || "Session exchange failed"
        )}`
      );
    }

    // Recovery callback: preserve the reset session cleanly and land directly on /auth/reset-password
    if (isRecoveryFlow && sessionUser) {
      return NextResponse.redirect(`${safeBaseUrl}/auth/reset-password`);
    }

    if (sessionUser) {
      const { data: existingProfile, error: profileCheckError } = await supabase
        .from("profiles")
        .select("id, role")
        .eq("id", sessionUser.id)
        .single();

      if (profileCheckError && profileCheckError.code !== "PGRST116") {
        console.error("[AUTH CALLBACK] Profile check error:", profileCheckError.message);
      }

      // Never trust client-editable user_metadata.role for privilege decisions.
      // Cookies may only carry student|owner login intent for brand-new users.
      const safeCookieRole =
        roleParam === "student" || roleParam === "owner" ? roleParam : undefined;

      const existingRole =
        existingProfile?.role ||
        (sessionUser.app_metadata?.role as string | undefined);

      if (existingRole && safeCookieRole && existingRole !== safeCookieRole) {
        await supabase.auth.signOut();
        return NextResponse.redirect(`${safeBaseUrl}/auth/login?error=role_mismatch&type=${existingRole}`);
      }

      if (!existingRole && !safeCookieRole) {
        await supabase.auth.signOut();
        return NextResponse.redirect(`${safeBaseUrl}/auth/login?error=missing_login_role`);
      }

      const userRole = (existingRole || safeCookieRole) as "student" | "owner" | "staff" | "admin";

      if (!existingProfile) {
        try {
          const { getServiceRoleClient } = await import("@/lib/supabase/admin");
          const adminSupabase = getServiceRoleClient();
          const insertRole =
            userRole === "owner" || userRole === "student" ? userRole : "student";
          const { error: insertError } = await adminSupabase.from("profiles").insert({
            id: sessionUser.id,
            role: insertRole,
            full_name:
              sessionUser.user_metadata?.full_name || sessionUser.email?.split("@")[0] || "User",
            avatar_url: sessionUser.user_metadata?.avatar_url || null,
          });

          if (insertError) {
            return NextResponse.redirect(`${safeBaseUrl}/auth/login?error=profile_creation_failed`);
          }
        } catch {
          return NextResponse.redirect(`${safeBaseUrl}/auth/login?error=profile_creation_failed`);
        }
      }

      let redirectPath: string;
      if (safeNext) {
        redirectPath = safeNext;
      } else {
        redirectPath = userRole === "owner" || userRole === "staff" ? "/shop/orders" : "/customer/shops";
      }

      const response = NextResponse.redirect(`${safeBaseUrl}${redirectPath}`);
      response.cookies.delete("auth_role");
      return response;
    }

    return NextResponse.redirect(`${safeBaseUrl}/auth/login?error=session_exchange_failed`);
  } catch (err) {
    console.error("[AUTH CALLBACK] Unhandled server error:", err instanceof Error ? err.message : String(err));
    if (isRecoveryFlow) {
      const timedOut = err instanceof Error && err.message.toLowerCase().includes("timed out");
      const errCode = timedOut ? "recovery_verification_timeout" : "recovery_link_expired";
      return NextResponse.redirect(`${safeBaseUrl}/auth/reset-password?error=${errCode}`);
    }
    return NextResponse.redirect(`${safeBaseUrl}/auth/login?error=internal_server_error`);
  }
}
