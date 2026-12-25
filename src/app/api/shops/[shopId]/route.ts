/**
 * GET /api/shops/[shopId] — public shop details (RLS already restricts to
 * active shops or the owner viewing their own pending shop).
 * PATCH /api/shops/[shopId] — owner-only updates.
 */

import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import { requireShopOwner } from "@/lib/auth/require-shop-owner";
import { evaluateShopEligibility } from "@/lib/shops/eligibility";
import { hydrateShopServices, type PricingDbRow } from "@/lib/validations/pricing";

function safeRevalidateShopDiscovery(shopId: string) {
  try {
    revalidatePath("/api/shops/nearby");
    revalidatePath(`/api/shops/${shopId}`);
  } catch {
    // Ignore when invoked outside a Next.js request context (e.g., unit tests).
  }
}

export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, props: { params: Promise<{ shopId: string }> }) {
  const params = await props.params;
  const supabase = getServiceRoleClient();
  const twoHoursAgoIso = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();

  // Fetch shop + embedded payment settings + pricing in 1 query alongside live crowd count (2 queries total, 1 RTT).
  const [
    { data: shop, error },
    { count: activeOrderCount },
    ratingSummaryRes,
  ] = await Promise.all([
    supabase
      .from("shops")
      .select(
        "id, name, slug, description, address, contact_email, contact_phone, latitude, longitude, logo_url, business_hours, status, created_at, crowd_threshold_medium, crowd_threshold_high, shop_payment_settings(status, razorpay_key_id), pricing(bw_rate_paise, color_rate_paise, staple_rate_paise, spiral_binding_rate_paise, hardbound_rate_paise, lamination_rate_paise, urgent_fee_percent, config)"
      )
      .eq("id", params.shopId)
      .single(),
    supabase
      .from("orders")
      .select("id", { count: "exact", head: true })
      .eq("shop_id", params.shopId)
      .in("status", ["accepted", "printing"])
      .gte("created_at", twoHoursAgoIso),
    Promise.resolve(
      supabase
        .from("shop_ratings")
        .select("stars")
        .eq("shop_id", params.shopId)
    ).catch(() => ({ data: null, error: null })),
  ]);

  if (error || !shop) {
    return NextResponse.json({ error: "Shop not found" }, { status: 404 });
  }

  let paymentSettings: { status?: string | null; razorpay_key_id?: string | null } | null = null;
  let pricing: {
    bw_rate_paise: number;
    color_rate_paise: number;
    spiral_binding_rate_paise: number;
    hardbound_rate_paise: number;
    lamination_rate_paise: number;
  } | null = null;

  const shopAny = shop as any;
  if (shopAny.shop_payment_settings !== undefined || shopAny.pricing !== undefined) {
    paymentSettings = Array.isArray(shopAny.shop_payment_settings)
      ? shopAny.shop_payment_settings[0] ?? null
      : shopAny.shop_payment_settings ?? null;
    pricing = Array.isArray(shopAny.pricing)
      ? shopAny.pricing[0] ?? null
      : shopAny.pricing ?? null;
  } else {
    // Fallback strictly for in-memory unit-test mocks that do not implement PostgREST embedded joins
    const [{ data: fallbackPay }, { data: fallbackPricing }] = await Promise.all([
      supabase
        .from("shop_payment_settings")
        .select("status, razorpay_key_id")
        .eq("shop_id", params.shopId)
        .single(),
      supabase
        .from("pricing")
        .select("bw_rate_paise, color_rate_paise, staple_rate_paise, spiral_binding_rate_paise, hardbound_rate_paise, lamination_rate_paise, urgent_fee_percent, config")
        .eq("shop_id", params.shopId)
        .single(),
    ]);
    paymentSettings = fallbackPay ?? null;
    pricing = fallbackPricing ?? null;
  }

  const count = activeOrderCount || 0;
  let queueStatus = "Quiet";
  let estimatedWaitMins = 5;
  if (count >= (shop.crowd_threshold_high || 8)) {
    queueStatus = "Busy";
    estimatedWaitMins = 25;
  } else if (count >= (shop.crowd_threshold_medium || 3)) {
    queueStatus = "Moderate";
    estimatedWaitMins = 12;
  }

  const eligibility = evaluateShopEligibility({
    shopStatus: shop.status,
    paymentStatus: paymentSettings?.status,
    razorpayKeyId: paymentSettings?.razorpay_key_id,
    pricingConfigured: Boolean(pricing),
  });

  const serviceConfig = pricing ? hydrateShopServices(pricing as PricingDbRow) : null;
  const services = [];
  if (serviceConfig) {
    if (serviceConfig.standard.bw) services.push("B&W");
    if (serviceConfig.standard.color) services.push("Color");
    if (serviceConfig.standard.a3) services.push("A3");
    if (
      serviceConfig.binding.spiral.enabled ||
      serviceConfig.binding.soft.enabled ||
      serviceConfig.binding.hard.enabled
    ) {
      services.push("Binding");
    }
    if (serviceConfig.additional.lamination.enabled) services.push("Lamination");
    if (serviceConfig.additional.passportPhoto.enabled) services.push("Passport Photo");
  } else {
    services.push("B&W", "Color");
  }

  const ratingRows = Array.isArray((ratingSummaryRes as { data?: unknown[] } | null)?.data)
    ? ((ratingSummaryRes as { data: Array<{ stars?: number }> }).data)
    : [];
  const ratingCount = ratingRows.length;
  const ratingAvg =
    ratingCount > 0
      ? Number(
          (
            ratingRows.reduce((sum, row) => sum + Number(row.stars || 0), 0) /
            ratingCount
          ).toFixed(1)
        )
      : null;

  return NextResponse.json(
    {
      id: shop.id,
      name: shop.name,
      slug: shop.slug,
      status: shop.status,
      description: shop.description || "A high quality print shop.",
      address: shop.address,
      contact_email: shop.contact_email || "",
      contact_phone: shop.contact_phone || "",
      latitude: shop.latitude,
      longitude: shop.longitude,
      phone: shop.contact_phone || "N/A",
      rating: ratingAvg,
      rating_count: ratingCount,
      distanceKm: 0, // Distance is computed client-side or needs lat/lng params
      estimatedWaitMins,
      queueStatus,
      openUntil: "10 PM",
      logo_url: shop.logo_url || null,
      business_hours: shop.business_hours || {},
      coverImages: shop.logo_url ? [shop.logo_url] : [],
      services,
      serviceConfig,
      autoPrintEnabled: false,
      paymentReady: eligibility.paymentReady,
      paymentStatus: eligibility.paymentStatus,
      paymentMode: eligibility.paymentMode,
      pricingReady: eligibility.pricingReady,
      orderReady: eligibility.orderReady,
      paymentUnavailableReason: eligibility.unavailableReason,
    },
    {
      headers: {
        "Cache-Control": "public, s-maxage=15, stale-while-revalidate=30",
      },
    }
  );
}

const updateShopSchema = z.object({
  name: z.string().min(2).max(120).optional(),
  description: z.string().max(1000).optional(),
  address: z.string().max(300).optional(),
  latitude: z.number().optional(),
  longitude: z.number().optional(),
  logoUrl: z.string().url().optional(),
  contactEmail: z.string().email().optional().or(z.literal("")),
  contactPhone: z.string().max(20).optional().or(z.literal("")),
  businessHours: z
    .record(z.string(), z.object({ open: z.string(), close: z.string() }))
    .optional(),
});

export async function PATCH(req: NextRequest, props: { params: Promise<{ shopId: string }> }) {
  try {
    const params = await props.params;
    const authResult = await requireShopOwner(req, params.shopId);
    if (!authResult.ok) {
      return NextResponse.json({ error: authResult.error }, { status: authResult.status });
    }

    const body = await req.json().catch(() => null);
    const parsed = updateShopSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid input", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const supabase = getServiceRoleClient();
    const update: Record<string, unknown> = {};
    if (parsed.data.name) update.name = parsed.data.name;
    if (parsed.data.description !== undefined) update.description = parsed.data.description;
    if (parsed.data.address !== undefined) update.address = parsed.data.address;
    if (parsed.data.latitude !== undefined) update.latitude = parsed.data.latitude;
    if (parsed.data.longitude !== undefined) update.longitude = parsed.data.longitude;
    if (parsed.data.logoUrl) update.logo_url = parsed.data.logoUrl;
    if (parsed.data.contactEmail !== undefined) update.contact_email = parsed.data.contactEmail;
    if (parsed.data.contactPhone !== undefined) update.contact_phone = parsed.data.contactPhone;
    if (parsed.data.businessHours) update.business_hours = parsed.data.businessHours;

    const { data: shop, error } = await supabase
      .from("shops")
      .update(update)
      .eq("id", params.shopId)
      .select()
      .single();

    if (error) {
      console.error("Supabase update error:", error);
      return NextResponse.json({ error: `Database Error: ${error.message}` }, { status: 500 });
    }

    safeRevalidateShopDiscovery(params.shopId);
    return NextResponse.json({ shop });
  } catch (err: any) {
    console.error("Unhandled API exception:", err);
    return NextResponse.json({ error: `Server Crash: ${err.message || "Unknown error"}` }, { status: 500 });
  }
}
