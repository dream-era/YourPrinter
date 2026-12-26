/**
 * GET /api/orders/[orderId]
 * Returns full order detail. Accessible by the student who placed it, or
 * the shop's owner/staff. This is what both the customer tracking screen
 * and the staff order-detail view read from.
 */

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import { getAuthenticatedUser } from "@/lib/auth/get-authenticated-user";
import { requireShopPermission } from "@/lib/auth/require-shop-access";
import { extractStaffTokenFromRequest, verifyStaffToken } from "@/lib/auth/staff-jwt";
import {
  getCachedShopMembership,
  getCachedStaffActive,
  setCachedShopMembership,
  setCachedStaffActive,
} from "@/lib/auth/membership-cache";
import { isOrderVisibleToShop } from "@/lib/orders/visibility";

const ORDER_SELECT_FULL =
  "id, shop_id, student_id, document_id, print_options, amount_paise, status, razorpay_order_id, razorpay_payment_id, paid_at, accepted_at, printing_started_at, ready_at, completed_at, cancelled_at, expired_at, payment_expires_at, created_at, updated_at, daily_order_date, daily_order_number, refund_status, refunded_amount_paise, shop_notes, customer_notes, assigned_staff_id";

const ORDER_SELECT_CORE =
  "id, shop_id, student_id, document_id, print_options, amount_paise, status, razorpay_order_id, razorpay_payment_id, paid_at, accepted_at, printing_started_at, ready_at, completed_at, cancelled_at, created_at, updated_at";

function pickDefined<T extends Record<string, unknown>>(
  source: Record<string, unknown>,
  keys: readonly string[]
): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    if (source[key] !== undefined) {
      out[key] = source[key];
    }
  }
  return out as Partial<T>;
}

const STUDENT_ORDER_FIELDS = [
  "id",
  "shop_id",
  "document_id",
  "print_options",
  "amount_paise",
  "status",
  "razorpay_order_id",
  "razorpay_payment_id",
  "paid_at",
  "accepted_at",
  "printing_started_at",
  "ready_at",
  "completed_at",
  "cancelled_at",
  "expired_at",
  "payment_expires_at",
  "created_at",
  "updated_at",
  "daily_order_date",
  "daily_order_number",
  "order_number",
  "refund_status",
  "refunded_amount_paise",
  "customer_notes",
] as const;

const SHOP_ORDER_FIELDS = [
  ...STUDENT_ORDER_FIELDS,
  "student_id",
  "shop_notes",
  "assigned_staff_id",
] as const;

export async function GET(req: NextRequest, props: { params: Promise<{ orderId: string }> }) {
  const params = await props.params;
  if (!z.string().uuid().safeParse(params.orderId).success) {
    return NextResponse.json({ error: "Invalid order ID" }, { status: 400 });
  }

  const user = await getAuthenticatedUser(req);
  const staffToken = !user ? extractStaffTokenFromRequest(req) : null;
  const staffPayload = staffToken ? verifyStaffToken(staffToken) : null;

  if (!user && !staffPayload) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const supabase = getServiceRoleClient();
  let { data: order, error } = await supabase
    .from("orders")
    .select(ORDER_SELECT_FULL)
    .eq("id", params.orderId)
    .maybeSingle();

  if (error?.code === "42703") {
    const fallback = await supabase
      .from("orders")
      .select(ORDER_SELECT_CORE)
      .eq("id", params.orderId)
      .maybeSingle();
    order = fallback.data as typeof order;
    error = fallback.error;
  }

  if (error) {
    console.error("[GET /api/orders/[orderId]] Order lookup failed:", {
      orderId: params.orderId,
      code: error.code,
      message: error.message,
    });
    return NextResponse.json({ error: "Unable to load order right now." }, { status: 500 });
  }

  if (!order) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 });
  }

  const isStudent = !!user && order.student_id === user.id;
  let hasShopAccess = false;
  if (!isStudent) {
    if (staffPayload) {
      if (staffPayload.shopId === order.shop_id) {
        const cachedStaff = await getCachedStaffActive(order.shop_id, staffPayload.staffId);
        if (cachedStaff) {
          hasShopAccess = cachedStaff.active;
        } else {
          const { data: staffRow } = await supabase
            .from("shop_staff")
            .select("active, role")
            .eq("id", staffPayload.staffId)
            .eq("shop_id", order.shop_id)
            .single();
          hasShopAccess = !!staffRow?.active;
          await setCachedStaffActive(order.shop_id, staffPayload.staffId, {
            active: hasShopAccess,
            role: staffRow?.role,
          });
        }
      }
    } else if (user) {
      const cachedMembership = await getCachedShopMembership(order.shop_id, user.id);
      if (cachedMembership) {
        hasShopAccess = cachedMembership.allowed;
      } else {
        const [{ data: shop }, { data: staffRow }] = await Promise.all([
          supabase
            .from("shops")
            .select("owner_id")
            .eq("id", order.shop_id)
            .single(),
          supabase
            .from("shop_staff")
            .select("id, role")
            .eq("shop_id", order.shop_id)
            .eq("user_id", user.id)
            .eq("active", true)
            .single(),
        ]);
        hasShopAccess = shop?.owner_id === user.id || !!staffRow;
        if (shop?.owner_id === user.id) {
          await setCachedShopMembership(order.shop_id, user.id, { allowed: true, role: "owner" });
        } else if (staffRow) {
          await setCachedShopMembership(order.shop_id, user.id, {
            allowed: true,
            role: staffRow.role as "manager" | "printer_operator" | "cashier",
          });
        } else {
          await setCachedShopMembership(order.shop_id, user.id, { allowed: false });
        }
      }
    }
  }

  if (!isStudent && !hasShopAccess) {
    return NextResponse.json({ error: "You do not have access to this order" }, { status: 403 });
  }

  // Shop owners and staff must never see unpaid, failed, expired, or uncertain-payment orders.
  if (!isStudent && hasShopAccess && !isOrderVisibleToShop(order)) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 });
  }

  // Load relations safely without relying on brittle PostgREST join hints or missing profile rows.
  const [shopRes, docRes, studentRes, studentAuthRes] = await Promise.all([
    order.shop_id
      ? supabase
          .from("shops")
          .select("id, name, address, contact_phone, latitude, longitude, logo_url")
          .eq("id", order.shop_id)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    order.document_id
      ? supabase
          .from("documents")
          .select("id, original_filename, page_count, mime_type, size_bytes")
          .eq("id", order.document_id)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    !isStudent && order.student_id
      ? supabase
          .from("profiles")
          .select("id, full_name, phone, avatar_url, role")
          .eq("id", order.student_id)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    !isStudent && order.student_id && supabase.auth?.admin?.getUserById
      ? supabase.auth.admin.getUserById(order.student_id)
      : Promise.resolve({ data: null }),
  ]);

  const rawOrder = order as unknown as Record<string, unknown>;
  const shopData = (shopRes as { data?: Record<string, unknown> | null })?.data ?? null;
  const documentData = (docRes as { data?: Record<string, unknown> | null })?.data ?? null;

  if (isStudent) {
    const studentOrder = {
      ...pickDefined(rawOrder, STUDENT_ORDER_FIELDS),
      shop: shopData,
      document: documentData,
    };
    return NextResponse.json({ order: studentOrder });
  }

  const studentEmail =
    (studentAuthRes as { data?: { user?: { email?: string | null } | null } | null })?.data?.user
      ?.email ?? null;
  const studentProfile = (studentRes as { data?: Record<string, unknown> | null })?.data ?? null;

  const shopOrder = {
    ...pickDefined(rawOrder, SHOP_ORDER_FIELDS),
    shop: shopData,
    document: documentData,
    student: studentProfile
      ? {
          ...studentProfile,
          email: studentEmail ?? (studentProfile as { email?: string | null }).email ?? null,
        }
      : null,
  };

  return NextResponse.json({ order: shopOrder });
}

const patchOrderNotesSchema = z.object({
  shopNotes: z.string().max(2000),
});

export async function PATCH(req: NextRequest, props: { params: Promise<{ orderId: string }> }) {
  const params = await props.params;
  if (!z.string().uuid().safeParse(params.orderId).success) {
    return NextResponse.json({ error: "Invalid order ID" }, { status: 400 });
  }

  // Authenticate caller before any service-role lookup to prevent unauthenticated order probing.
  const user = await getAuthenticatedUser(req);
  const staffToken = !user ? extractStaffTokenFromRequest(req) : null;
  const staffPayload = staffToken ? verifyStaffToken(staffToken) : null;
  if (!user && !staffPayload) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const parsed = patchOrderNotesSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid input", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const supabase = getServiceRoleClient();
  const { data: order, error: fetchError } = await supabase
    .from("orders")
    .select("id, shop_id")
    .eq("id", params.orderId)
    .maybeSingle();

  if (fetchError) {
    console.error("[PATCH /api/orders/[orderId]] Order lookup failed:", {
      orderId: params.orderId,
      code: fetchError.code,
      message: fetchError.message,
    });
    return NextResponse.json({ error: "Unable to load order right now." }, { status: 500 });
  }

  if (!order) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 });
  }

  const authResult = await requireShopPermission(req, order.shop_id, "orders:notes");
  if (!authResult.ok) {
    return NextResponse.json({ error: authResult.error }, { status: authResult.status });
  }

  const { data: updated, error: updateError } = await supabase
    .from("orders")
    .update({ shop_notes: parsed.data.shopNotes })
    .eq("id", params.orderId)
    .eq("shop_id", order.shop_id)
    .select("id, shop_notes")
    .single();

  if (updateError) {
    return NextResponse.json({ error: "Failed to save shop notes" }, { status: 500 });
  }

  return NextResponse.json({ order: updated });
}
