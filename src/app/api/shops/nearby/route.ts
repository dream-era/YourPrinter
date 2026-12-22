/**
 * GET /api/shops/nearby?lat=..&lng=..&radius=3000
 * Calls the shops_nearby() Postgres function (defined in
 * 0009_core_schema.sql) which does the PostGIS distance filter AND the
 * live crowd-level calculation in one query — this is the endpoint that
 * powers the "Find YourPrinter" map screen.
 */

import { NextRequest, NextResponse } from "next/server";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import { evaluateShopEligibility } from "@/lib/shops/eligibility";

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const lat = Number(searchParams.get("lat"));
  const lng = Number(searchParams.get("lng"));
  const radius = Number(searchParams.get("radius") ?? 3000);

  const q = searchParams.get("q") || "";
  const filter = searchParams.get("filter") || "";
  const includeUnavailable = searchParams.get("includeUnavailable") === "true";

  if (Number.isNaN(lat) || Number.isNaN(lng)) {
    return NextResponse.json(
      { error: "lat and lng query params are required and must be numbers" },
      { status: 400 }
    );
  }
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return NextResponse.json({ error: "lat/lng out of range" }, { status: 400 });
  }

  const supabase = getServiceRoleClient();
  const paymentQuery = includeUnavailable
    ? supabase
        .from("shop_payment_settings")
        .select("shop_id, status, razorpay_key_id")
        .limit(500)
    : supabase
        .from("shop_payment_settings")
        .select("shop_id, status, razorpay_key_id")
        .eq("status", "active")
        .limit(500);

  // Execute nearby RPC and eligibility metadata reads concurrently (1 parallel RTT instead of 2 serial RTTs)
  const [{ data, error }, { data: paymentRows }, { data: pricingRows }] = await Promise.all([
    supabase.rpc("shops_nearby", {
      lat,
      lng,
      radius_meters: Math.min(radius, 20000), // hard cap so nobody queries the whole state
    }),
    paymentQuery,
    supabase.from("pricing").select("shop_id").limit(500),
  ]);

  if (error) {
    return NextResponse.json({ error: "Search failed", details: error.message }, { status: 500 });
  }

  // Fallback to in-memory filtering since the remote Supabase function hasn't been migrated
  // to support search_query and filter_val arguments yet.
  let filteredData = data || [];

  if (q) {
    const qLower = q.toLowerCase();
    filteredData = filteredData.filter((shop: any) =>
      shop.name?.toLowerCase().includes(qLower) ||
      shop.address?.toLowerCase().includes(qLower)
    );
  }

  if (filter) {
    filteredData = filteredData.filter((shop: any) => {
      if (filter === "Quiet") return shop.crowd_level === "low";
      if (filter === "24/7") return true;
      if (filter === "Open Now") return true;
      return true;
    });
  }

  if (filteredData.length > 0) {
    // Forward-compatible: if SQL RPC already computed eligibility flags natively, skip extra mapping
    const rpcHasEligibility = typeof filteredData[0]?.accepting_orders === "boolean";
    if (rpcHasEligibility) {
      filteredData = filteredData.filter(
        (shop: any) => includeUnavailable || shop.accepting_orders
      );
    } else {
      let resolvedPayRows = paymentRows || [];
      let resolvedPricingRows = pricingRows || [];

      // Safety fallback if table size ever exceeds initial concurrent batch cap
      if (resolvedPayRows.length >= 500 || resolvedPricingRows.length >= 500) {
        const shopIds = filteredData.map((shop: any) => shop.id).filter(Boolean);
        const [{ data: scopedPay }, { data: scopedPricing }] = await Promise.all([
          supabase
            .from("shop_payment_settings")
            .select("shop_id, status, razorpay_key_id")
            .in("shop_id", shopIds),
          supabase.from("pricing").select("shop_id").in("shop_id", shopIds),
        ]);
        resolvedPayRows = scopedPay || resolvedPayRows;
        resolvedPricingRows = scopedPricing || resolvedPricingRows;
      }

      const paymentByShop = new Map(
        resolvedPayRows.map((row: any) => [row.shop_id, row])
      );
      const pricingShopIds = new Set(
        resolvedPricingRows.map((row: any) => row.shop_id)
      );

      filteredData = filteredData
        .map((shop: any) => {
          const paymentRow = paymentByShop.get(shop.id);
          const eligibility = evaluateShopEligibility({
            shopStatus: "active", // shops_nearby RPC only returns s.status = 'active'
            paymentStatus: paymentRow?.status ?? "not_configured",
            razorpayKeyId: paymentRow ? (paymentRow.razorpay_key_id ?? null) : undefined,
            pricingConfigured: pricingShopIds.has(shop.id),
          });
          return {
            ...shop,
            payment_ready: eligibility.paymentReady,
            payment_status: eligibility.paymentStatus,
            payment_mode: eligibility.paymentMode,
            pricing_ready: eligibility.pricingReady,
            accepting_orders: eligibility.orderReady,
            unavailable_reason: eligibility.unavailableReason,
          };
        })
        .filter((shop: any) => includeUnavailable || shop.accepting_orders);
    }
  }

  return NextResponse.json(
    { shops: filteredData },
    {
      headers: {
        "Cache-Control": "public, s-maxage=20, stale-while-revalidate=60",
      },
    }
  );
}
