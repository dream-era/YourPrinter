/**
 * GET /api/shops/nearby?lat=..&lng=..&radius=10000&q=..&filter=..&page=1&limit=20
 * Also supports browse-all mode when lat & lng are omitted (returns all active
 * eligible print shops with pricing, services, and real business hours).
 */

import { NextRequest, NextResponse } from "next/server";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import { evaluateShopEligibility } from "@/lib/shops/eligibility";
import { evaluateBusinessHours } from "@/lib/shops/hours";
import { summarizeShopPricingAndServices } from "@/lib/shops/services-summary";

export const dynamic = "force-dynamic";

function computeHaversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

function editDistanceWithinOne(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else {
      edits++;
      if (edits > 1) return false;
      if (a.length > b.length) i++;
      else if (b.length > a.length) j++;
      else {
        i++;
        j++;
      }
    }
  }
  if (i < a.length || j < b.length) edits++;
  return edits <= 1;
}

function matchesShopSearchQuery(shop: any, q: string): boolean {
  const qLower = q.toLowerCase();
  const fields = [shop.name, shop.address, shop.slug]
    .filter((v): v is string => typeof v === "string" && v.length > 0)
    .map((v) => v.toLowerCase());

  if (fields.some((f) => f.includes(qLower))) {
    return true;
  }

  const tokens = qLower.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;

  const words = fields.flatMap((f) => f.split(/[^a-z0-9]+/).filter(Boolean));
  return tokens.every((token) => {
    if (fields.some((f) => f.includes(token))) return true;
    if (token.length >= 5) {
      return words.some((w) => w.length >= 4 && editDistanceWithinOne(token, w));
    }
    return false;
  });
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const latRaw = searchParams.get("lat");
  const lngRaw = searchParams.get("lng");
  const hasCoords = latRaw !== null && lngRaw !== null && latRaw !== "" && lngRaw !== "";

  const lat = hasCoords ? Number(latRaw) : NaN;
  const lng = hasCoords ? Number(lngRaw) : NaN;
  const radius = Number(searchParams.get("radius") ?? 10000);

  const q = (searchParams.get("q") || "").trim();
  const filter = (searchParams.get("filter") || "").trim();
  const includeUnavailable = searchParams.get("includeUnavailable") === "true";
  const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(searchParams.get("limit") || "50", 10) || 50));

  if ((latRaw !== null && lngRaw === null) || (latRaw === null && lngRaw !== null)) {
    return NextResponse.json(
      { error: "lat and lng query params must be provided together" },
      { status: 400 }
    );
  }

  if (hasCoords) {
    if (Number.isNaN(lat) || Number.isNaN(lng)) {
      return NextResponse.json(
        { error: "lat and lng query params are required and must be numbers" },
        { status: 400 }
      );
    }
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return NextResponse.json({ error: "lat/lng out of range" }, { status: 400 });
    }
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

  const pricingQuery = supabase
    .from("pricing")
    .select(
      "shop_id, bw_rate_paise, color_rate_paise, staple_rate_paise, spiral_binding_rate_paise, hardbound_rate_paise, lamination_rate_paise, config"
    )
    .limit(500);

  const shopsMetaQuery = supabase
    .from("shops")
    .select(
      "id, name, slug, address, logo_url, latitude, longitude, business_hours, status, crowd_threshold_medium, crowd_threshold_high"
    )
    .eq("status", "active")
    .limit(500);

  const ratingsQuery = Promise.resolve(
    supabase.from("shop_ratings").select("shop_id, stars").limit(2000)
  ).catch(() => ({ data: null, error: null }));

  const useRpc = hasCoords && !q;

  const [
    primaryRes,
    { data: paymentRows },
    { data: pricingRows },
    { data: shopMetaRows },
    ratingsRes,
  ] = await Promise.all([
    useRpc
      ? supabase.rpc("shops_nearby", {
          lat,
          lng,
          radius_meters: Math.min(Math.max(radius, 500), 25000),
        })
      : Promise.resolve({ data: null, error: null }),
    paymentQuery,
    pricingQuery,
    shopsMetaQuery,
    ratingsQuery,
  ]);

  if (useRpc && primaryRes.error) {
    return NextResponse.json(
      { error: "Search failed", details: primaryRes.error.message },
      { status: 500 }
    );
  }

  const rawRows: any[] = useRpc ? primaryRes.data || [] : shopMetaRows || [];
  const shopMetaById = new Map<string, any>(
    (shopMetaRows || []).map((row: any) => [row.id, row])
  );
  const pricingByShop = new Map<string, any>(
    (pricingRows || []).map((row: any) => [row.shop_id, row])
  );

  let resolvedPayRows = paymentRows || [];
  let resolvedPricingRows = pricingRows || [];

  const needsFallbackLookup =
    rawRows.length > 0 &&
    typeof rawRows[0]?.accepting_orders !== "boolean" &&
    (resolvedPayRows.length >= 500 || resolvedPricingRows.length >= 500);

  if (needsFallbackLookup) {
    const shopIds = rawRows.map((shop: any) => shop.id).filter(Boolean);
    const [{ data: scopedPay }, { data: scopedPricing }] = await Promise.all([
      supabase
        .from("shop_payment_settings")
        .select("shop_id, status, razorpay_key_id")
        .in("shop_id", shopIds),
      supabase
        .from("pricing")
        .select(
          "shop_id, bw_rate_paise, color_rate_paise, staple_rate_paise, spiral_binding_rate_paise, hardbound_rate_paise, lamination_rate_paise, config"
        )
        .in("shop_id", shopIds),
    ]);
    resolvedPayRows = scopedPay || resolvedPayRows;
    resolvedPricingRows = scopedPricing || resolvedPricingRows;
    for (const pr of resolvedPricingRows) {
      pricingByShop.set(pr.shop_id, pr);
    }
  }

  const paymentByShop = new Map(resolvedPayRows.map((row: any) => [row.shop_id, row]));
  const pricingShopIds = new Set(resolvedPricingRows.map((row: any) => row.shop_id));

  const ratingAggByShop = new Map<string, { sum: number; count: number }>();
  const rawRatings = Array.isArray((ratingsRes as { data?: unknown[] } | null)?.data)
    ? ((ratingsRes as { data: Array<{ shop_id?: string; stars?: number }> }).data)
    : [];
  for (const r of rawRatings) {
    if (!r.shop_id || typeof r.stars !== "number") continue;
    const prev = ratingAggByShop.get(r.shop_id) || { sum: 0, count: 0 };
    prev.sum += r.stars;
    prev.count += 1;
    ratingAggByShop.set(r.shop_id, prev);
  }

  let enriched = rawRows.map((shop: any) => {
    const meta = shopMetaById.get(shop.id);
    const pricingRow = pricingByShop.get(shop.id);
    const hoursStatus = evaluateBusinessHours(shop.business_hours ?? meta?.business_hours);
    const { startingPricePaise, services } = summarizeShopPricingAndServices(pricingRow);
    const agg = ratingAggByShop.get(shop.id);
    const ratingAvg = agg && agg.count > 0 ? Number((agg.sum / agg.count).toFixed(1)) : null;
    const ratingCount = agg?.count ?? 0;

    if (typeof shop.accepting_orders === "boolean") {
      return {
        ...shop,
        address: shop.address ?? meta?.address ?? "",
        rating: ratingAvg,
        rating_count: ratingCount,
        is_open_now: hoursStatus.isOpenNow,
        is_24_7: hoursStatus.is247,
        hours_label: hoursStatus.hoursLabel,
        starting_price_paise: startingPricePaise,
        services,
      };
    }

    const paymentRow = paymentByShop.get(shop.id);
    const eligibility = evaluateShopEligibility({
      shopStatus: meta?.status || shop.status || "active",
      paymentStatus: paymentRow?.status ?? "not_configured",
      razorpayKeyId: paymentRow ? (paymentRow.razorpay_key_id ?? null) : undefined,
      pricingConfigured: pricingShopIds.has(shop.id),
    });

    const computedDistance =
      typeof shop.distance_meters === "number"
        ? shop.distance_meters
        : hasCoords &&
            typeof shop.latitude === "number" &&
            typeof shop.longitude === "number" &&
            !(shop.latitude === 0 && shop.longitude === 0)
          ? computeHaversineMeters(lat, lng, shop.latitude, shop.longitude)
          : null;

    return {
      ...shop,
      distance_meters: computedDistance,
      crowd_level: shop.crowd_level || "low",
      rating: ratingAvg,
      rating_count: ratingCount,
      payment_ready: eligibility.paymentReady,
      payment_status: eligibility.paymentStatus,
      payment_mode: eligibility.paymentMode,
      pricing_ready: eligibility.pricingReady,
      accepting_orders: eligibility.orderReady,
      unavailable_reason: eligibility.unavailableReason,
      is_open_now: hoursStatus.isOpenNow,
      is_24_7: hoursStatus.is247,
      hours_label: hoursStatus.hoursLabel,
      starting_price_paise: startingPricePaise,
      services,
    };
  });

  enriched = enriched.filter((shop: any) => includeUnavailable || shop.accepting_orders);

  if (q) {
    enriched = enriched.filter((shop: any) => matchesShopSearchQuery(shop, q));
  }

  if (filter) {
    if (filter === "Quiet") {
      enriched = enriched.filter((shop: any) => shop.crowd_level === "low");
    } else if (filter === "Open Now") {
      enriched = enriched.filter((shop: any) => shop.is_open_now === true);
    } else if (filter === "24/7") {
      enriched = enriched.filter((shop: any) => shop.is_24_7 === true);
    } else if (filter === "Nearest") {
      enriched.sort((a: any, b: any) => {
        const da = typeof a.distance_meters === "number" ? a.distance_meters : Number.MAX_SAFE_INTEGER;
        const db = typeof b.distance_meters === "number" ? b.distance_meters : Number.MAX_SAFE_INTEGER;
        return da - db;
      });
    }
  }

  const total = enriched.length;
  const start = (page - 1) * limit;
  const paged = enriched.slice(start, start + limit);

  return NextResponse.json(
    { shops: paged, total, page, limit },
    {
      headers: {
        "Cache-Control": "public, s-maxage=15, stale-while-revalidate=30",
      },
    }
  );
}
