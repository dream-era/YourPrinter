/**
 * POST /api/auth/staff-login
 * Body: { shopId, phone, pin }
 *
 * Returns a staff session JWT (see lib/auth/staff-jwt.ts) — pass it as the
 * Bearer token to every shop-scoped route the same way a Supabase Auth
 * token would be used. Session lasts 12h (one shift).
 *
 * Rate limiting: Upstash Redis (lib/security/rate-limit.ts), 5 attempts /
 * 15 min per shop+phone — shared and persistent across serverless
 * instances, unlike an in-memory map.
 */

export const runtime = "nodejs";

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import { verifyPin } from "@/lib/security/pin";
import { signStaffToken, STAFF_SESSION_COOKIE } from "@/lib/auth/staff-jwt";
import { getStaffLoginLimiter, checkRateLimit } from "@/lib/security/rate-limit";
import { recordAuditLog } from "@/lib/security/audit-log";

const MAX_PIN_FAILURES = 5;
const PIN_LOCKOUT_MINUTES = 15;

const bodySchema = z
  .object({
    shopId: z.string().uuid().optional(),
    shopSlug: z.string().min(2).max(60).optional(),
    phone: z.string().min(6).max(20),
    pin: z.string().regex(/^\d{4,6}$/),
  })
  .refine((d) => Boolean(d.shopId || d.shopSlug), {
    message: "Either shopId or shopSlug is required",
  });

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid input", details: parsed.error.flatten() },
      { status: 400 }
    );
  }
  const { phone, pin } = parsed.data;
  const supabase = getServiceRoleClient();

  let resolvedShopId = parsed.data.shopId;
  if (!resolvedShopId && parsed.data.shopSlug) {
    const { data: shopRow } = await supabase
      .from("shops")
      .select("id")
      .eq("slug", parsed.data.shopSlug.trim().toLowerCase())
      .maybeSingle();
    resolvedShopId = shopRow?.id;
  }

  if (!resolvedShopId) {
    return NextResponse.json({ error: "Invalid shop or credentials" }, { status: 401 });
  }
  const shopId = resolvedShopId;

  const ipAddress = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
  const rateLimitKey = `${shopId}:${phone}`;
  const { allowed, resetAt, unavailable } = await checkRateLimit(
    getStaffLoginLimiter(),
    rateLimitKey,
    { failClosed: true }
  );
  if (unavailable) {
    return NextResponse.json(
      { error: "Authentication rate limiter unavailable. Please try again shortly." },
      { status: 503 }
    );
  }
  if (!allowed) {
    const retryAfterSeconds = Math.ceil((resetAt - Date.now()) / 1000);
    return NextResponse.json(
      { error: "Too many attempts. Try again later.", retryAfterSeconds },
      { status: 429 }
    );
  }

  let { data: staffRow, error } = await supabase
    .from("shop_staff")
    .select("id, user_id, role, active, pin_hash, failed_pin_attempts, locked_until")
    .eq("shop_id", shopId)
    .eq("phone", phone)
    .single();

  if (error?.code === "42703") {
    const fallback = await supabase
      .from("shop_staff")
      .select("id, user_id, role, active, pin_hash")
      .eq("shop_id", shopId)
      .eq("phone", phone)
      .single();
    staffRow = fallback.data
      ? { ...fallback.data, failed_pin_attempts: 0, locked_until: null }
      : null;
    error = fallback.error;
  }

  if (error || !staffRow || !staffRow.active || !staffRow.pin_hash) {
    await recordAuditLog({
      eventType: "auth.staff_login_failed",
      shopId,
      ipAddress,
      metadata: { reason: "invalid_staff_or_inactive" },
    });
    // Same error for "not found", "locked", and "wrong PIN" — don't leak phone existence.
    return NextResponse.json({ error: "Invalid phone or PIN" }, { status: 401 });
  }

  const lockedUntilMs = staffRow.locked_until ? Date.parse(staffRow.locked_until) : NaN;
  if (Number.isFinite(lockedUntilMs) && lockedUntilMs > Date.now()) {
    await recordAuditLog({
      eventType: "auth.staff_login_failed",
      shopId,
      targetId: staffRow.id,
      ipAddress,
      metadata: { reason: "account_locked" },
    });
    return NextResponse.json({ error: "Invalid phone or PIN" }, { status: 401 });
  }

  const pinValid = await verifyPin(pin, staffRow.pin_hash);
  if (!pinValid) {
    const { data: rpcRows } = await supabase.rpc("record_staff_pin_failure", {
      p_staff_id: staffRow.id,
      p_max_attempts: MAX_PIN_FAILURES,
      p_lock_minutes: PIN_LOCKOUT_MINUTES,
    });
    const lockRow = Array.isArray(rpcRows) ? rpcRows[0] : rpcRows;
    await recordAuditLog({
      eventType: lockRow?.newly_locked ? "staff.pin_locked" : "auth.staff_login_failed",
      shopId,
      targetId: staffRow.id,
      ipAddress,
      metadata: {
        failedAttempts: lockRow?.failed_attempts ?? null,
        lockedUntil: lockRow?.locked_until ?? null,
      },
    });
    return NextResponse.json({ error: "Invalid phone or PIN" }, { status: 401 });
  }

  const token = signStaffToken({
    staffId: staffRow.id,
    userId: staffRow.user_id,
    shopId,
    role: staffRow.role,
  });

  await supabase
    .from("shop_staff")
    .update({
      last_login_at: new Date().toISOString(),
      failed_pin_attempts: 0,
      locked_until: null,
    })
    .eq("id", staffRow.id)
    .then(async (res) => {
      if (res.error?.code === "42703") {
        await supabase
          .from("shop_staff")
          .update({ last_login_at: new Date().toISOString() })
          .eq("id", staffRow.id);
      }
    });

  const response = NextResponse.json({
    token,
    role: staffRow.role,
    shopId,
    staffId: staffRow.id,
    expiresIn: "12h",
  });

  response.cookies.set(STAFF_SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 12,
  });

  return response;
}
