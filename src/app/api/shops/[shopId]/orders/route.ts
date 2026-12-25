import { NextRequest, NextResponse } from "next/server";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import { requireShopPermission } from "@/lib/auth/require-shop-access";
import { formatDailyOrderNumber, normalizeOrderSearchQuery } from "@/lib/orders/order-number";

export async function GET(req: NextRequest, props: { params: Promise<{ shopId: string }> }) {
  const params = await props.params;
  const authResult = await requireShopPermission(req, params.shopId, "orders:view");
  if (!authResult.ok) {
    return NextResponse.json({ error: authResult.error }, { status: authResult.status });
  }

  const { searchParams } = new URL(req.url);
  const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(searchParams.get("limit") || "20", 10) || 20));
  const search = searchParams.get("search") || "";
  const filter = searchParams.get("filter") || "all";

  const supabase = getServiceRoleClient();

  const buildQuery = (enableDailySearch: boolean) => {
    let query = supabase
      .from("orders")
      .select(
        `id, shop_id, student_id, document_id, status, created_at, paid_at, accepted_at,
         printing_started_at, ready_at, completed_at, cancelled_at, print_options,
         amount_paise, refunded_amount_paise, razorpay_payment_id, daily_order_number,
         daily_order_date,
         student:profiles!orders_student_id_fkey (full_name, phone),
         document:documents (id, original_filename, page_count, mime_type, size_bytes)`,
        { count: "exact" }
      )
      .eq("shop_id", params.shopId);

    if (filter !== "all") {
      if (filter === "today") {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        query = query
          .gte("created_at", today.toISOString())
          .not("status", "eq", "pending_payment")
          .not("status", "eq", "failed");
      } else if (filter === "this_week") {
        const thisWeek = new Date();
        thisWeek.setDate(thisWeek.getDate() - 7);
        query = query
          .gte("created_at", thisWeek.toISOString())
          .not("status", "eq", "pending_payment")
          .not("status", "eq", "failed");
      } else if (filter === "urgent") {
        query = query.eq("print_options->>urgent", "true");
      } else if (filter === "paid") {
        query = query.not("status", "eq", "pending_payment").not("status", "eq", "failed");
      } else if (filter === "pending_payment" || filter === "unpaid") {
        query = query.in("status", ["pending_payment", "failed"]);
      } else {
        query = query.eq("status", filter);
      }
    }

    const cleanedSearch = normalizeOrderSearchQuery(search);
    if (cleanedSearch) {
      if (/^\d{1,5}$/.test(cleanedSearch)) {
        if (enableDailySearch) {
          const padded = formatDailyOrderNumber(Number(cleanedSearch));
          query = query.or(
            `daily_order_number.eq.${padded},daily_order_number.eq.${cleanedSearch}`
          );
        } else {
          // Pre-0031 fallback when daily_order_number is not yet present:
          // do not run ILIKE on UUID column (raises Postgres operator error).
          query = query.eq("id", "00000000-0000-0000-0000-000000000000");
        }
      } else if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleanedSearch)) {
        query = query.eq("id", cleanedSearch);
      } else {
        query = query.ilike("id", `%${cleanedSearch}%`);
      }
    }

    const from = (page - 1) * limit;
    const to = from + limit - 1;
    return query.order("created_at", { ascending: false }).range(from, to);
  };

  let { data: orders, count, error } = await buildQuery(true);
  if (
    error &&
    error.code === "42703" &&
    error.message?.includes("daily_order_number")
  ) {
    console.warn(
      "[GET /api/shops/[shopId]/orders] orders.daily_order_number missing (42703); retrying without daily_order_number filter."
    );
    ({ data: orders, count, error } = await buildQuery(false));
  }

  if (error) {
    return NextResponse.json({ error: "Failed to load orders", details: error.message }, { status: 500 });
  }

  return NextResponse.json({ orders, total: count, page, limit });
}
