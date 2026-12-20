/**
 * POST /api/orders/[orderId]/reconcile
 * Re-checks payment with Razorpay and confirms the order if it was really paid.
 * Callable by the student who owns the order, or the shop's owner/staff.
 * Cheap when there's nothing to do: anything not in pending_payment returns
 * immediately without calling Razorpay.
 */

export const runtime = "nodejs";

import { NextRequest, NextResponse } from "next/server";
import { getServiceRoleClient } from "@/lib/supabase/server";
import { getAuthenticatedUser } from "@/lib/auth/get-authenticated-user";
import { requireShopAccess } from "@/lib/auth/require-shop-access";
import { reconcileOrderPayment } from "@/lib/orders/reconcile";

export async function POST(
  req: NextRequest,
  props: { params: Promise<{ orderId: string }> }
) {
  const params = await props.params;
  const user = await getAuthenticatedUser(req);

  const supabase = getServiceRoleClient();
  const { data: order } = await supabase
    .from("orders")
    .select("id, shop_id, student_id")
    .eq("id", params.orderId)
    .single();

  if (!order) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 });
  }

  let allowed = !!user && user.id === order.student_id;
  if (!allowed) {
    const access = await requireShopAccess(req, order.shop_id);
    allowed = access.ok;
  }
  if (!allowed) {
    return NextResponse.json(
      { error: "You do not have access to this order" },
      { status: user ? 403 : 401 }
    );
  }

  const result = await reconcileOrderPayment(order.id);
  return NextResponse.json(result);
}
