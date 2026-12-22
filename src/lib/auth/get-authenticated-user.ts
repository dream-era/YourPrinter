/**
 * lib/auth/get-authenticated-user.ts
 * Returns the authenticated user (any role) from the request's bearer token,
 * or null. Use this for student-facing routes; use requireShopOwner for
 * shop-owner-only routes.
 */

import { NextRequest } from "next/server";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import {
  extractSupabaseAccessTokenFromCookies,
  verifySupabaseJwtLocal,
} from "@/lib/auth/verify-supabase-jwt";

export async function getAuthenticatedUser(req: NextRequest) {
  const authHeader = req.headers.get("authorization");
  const token = authHeader?.replace("Bearer ", "").trim();

  if (token) {
    const localUser = await verifySupabaseJwtLocal(token);
    if (localUser) return localUser;

    const supabase = getServiceRoleClient();
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data?.user) return null;
    return data.user;
  }

  const cookieList = typeof req.cookies?.getAll === "function" ? req.cookies.getAll() : [];
  const cookieToken = extractSupabaseAccessTokenFromCookies(cookieList);
  if (cookieToken) {
    const localUser = await verifySupabaseJwtLocal(cookieToken);
    if (localUser) return localUser;
  }

  // Fallback to cookie-based session for client components / expired JWT refresh
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data?.user) return null;

  return data.user;
}
