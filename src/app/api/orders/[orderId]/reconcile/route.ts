/**
 * POST /api/orders/[orderId]/reconcile
 * Re-checks payment with Razorpay and confirms the order if it was really paid.
 * Callable by the student who owns the order, or the shop's owner/staff.
 * Cheap when there's nothing to do: anything not in pending_payment returns
 * immediately without calling Razorpay.
 */

export const runtime = "nodejs";

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getServiceRoleClient } from "@/lib/supabase/server";
import { getAuthenticatedUser } from "@/lib/auth/get-authenticated-user";
import { extractStaffTokenFromRequest, verifyStaffToken } from "@/lib/auth/staff-jwt";
import { requireShopAccess } from "@/lib/auth/require-shop-access";
import { reconcileOrderPayment } from "@/lib/orders/reconcile";

export async function POST(
  req: NextRequest,
  props: { params: Promise<{ orderId: string }> }
) {
  const params = await props.params;
  if (!z.string().uuid().safeParse(params.orderId).success) {
    return NextResponse.json({ error: "Invalid order ID" }, { status: 400 });
  }

  // Authenticate caller (student/owner Supabase session or staff PIN JWT) before DB lookup.
  const user = await getAuthenticatedUser(req);
  const staffToken = !user ? extractStaffTokenFromRequest(req) : null;
  const staffPayload = staffToken ? verifyStaffToken(staffToken) : null;
  if (!user && !staffPayload) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const supabase = getServiceRoleClient();
  const { data: order, error: fetchError } = await supabase
    .from("orders")
    .select("id, shop_id, student_id")
    .eq("id", params.orderId)
    .maybeSingle();

  if (fetchError) {
    console.error("[POST /api/orders/[orderId]/reconcile] Order lookup failed:", {
      orderId: params.orderId,
      code: fetchError.code,
      message: fetchError.message,
    });
    return NextResponse.json({ error: "Unable to load order right now." }, { status: 500 });
  }

  if (!order) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 });
  }

  const isStudentOwner = !!user && user.id === order.student_id;
  if (!isStudentOwner) {
    const access = await requireShopAccess(req, order.shop_id);
    if (!access.ok) {
      return NextResponse.json(
        { error: access.status === 401 ? access.error : "You do not have access to this order" },
        { status: access.status }
      );
    }
  }

  const result = await reconcileOrderPayment(order.id);
  if (result.outcome === "error") {
    const status =
      result.errorKind === "timeout"
        ? 504
        : result.errorKind === "gateway"
          ? 502
          : result.errorKind === "not_found"
            ? 404
            : 500;
    return NextResponse.json({ ...result, error: result.detail }, { status });
  }
  return NextResponse.json(result);
}
