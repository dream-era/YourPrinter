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

export async function GET(req: NextRequest, props: { params: Promise<{ orderId: string }> }) {
  const params = await props.params;
  const user = await getAuthenticatedUser(req);
  const staffToken = !user ? extractStaffTokenFromRequest(req) : null;
  const staffPayload = staffToken ? verifyStaffToken(staffToken) : null;

  if (!user && !staffPayload) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const supabase = getServiceRoleClient();
  const { data: order, error } = await supabase
    .from("orders")
    .select(
      `id, shop_id, student_id, document_id, status, created_at, updated_at, paid_at,
       accepted_at, printing_started_at, ready_at, completed_at, cancelled_at,
       print_options, amount_paise, refunded_amount_paise, razorpay_order_id,
       razorpay_payment_id, daily_order_number, daily_order_date, shop_notes, customer_notes,
       shop:shops (id, name, address, contact_phone, latitude, longitude, logo_url),
       document:documents (id, original_filename, page_count, mime_type, size_bytes),
       student:profiles!orders_student_id_fkey (id, full_name, phone, avatar_url, role)`
    )
    .eq("id", params.orderId)
    .single();

  if (error || !order) {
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

  // Enrich customer email only for shop owner/staff views (students already know their own email)
  let studentEmail: string | null = null;
  if (!isStudent && order.student_id && supabase.auth?.admin?.getUserById) {
    const { data: studentAuth } = await supabase.auth.admin.getUserById(order.student_id);
    studentEmail = studentAuth?.user?.email ?? null;
  }

  const enrichedOrder = {
    ...order,
    student: order.student
      ? {
          ...order.student,
          email: studentEmail ?? (order.student as { email?: string | null }).email ?? null,
        }
      : null,
  };

  return NextResponse.json({ order: enrichedOrder });
}

const patchOrderNotesSchema = z.object({
  shopNotes: z.string().max(2000),
});

export async function PATCH(req: NextRequest, props: { params: Promise<{ orderId: string }> }) {
  const params = await props.params;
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
    .single();

  if (fetchError || !order) {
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
    .select("id, shop_notes")
    .single();

  if (updateError) {
    return NextResponse.json({ error: "Failed to save shop notes" }, { status: 500 });
  }

  return NextResponse.json({ order: updated });
}
