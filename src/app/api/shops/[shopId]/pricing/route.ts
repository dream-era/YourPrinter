import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import { requireShopAccess } from "@/lib/auth/require-shop-access";
import { requireShopOwner } from "@/lib/auth/require-shop-owner";
import {
  hydrateShopServices,
  mapConfigToScalarColumns,
  pricingConfigSchema,
  sanitizePublicPricingRow,
  type PricingDbRow,
} from "@/lib/validations/pricing";

const ShopIdSchema = z.string().uuid("Invalid shop ID");

const PUBLIC_PRICING_TTL_MS = 30_000;
const publicPricingCache = new Map<
  string,
  { pricing: ReturnType<typeof sanitizePublicPricingRow>; expiresAt: number }
>();

export async function GET(req: NextRequest, props: { params: Promise<{ shopId: string }> }) {
  const params = await props.params;
  const parsedShopId = ShopIdSchema.safeParse(params.shopId);
  if (!parsedShopId.success) {
    return NextResponse.json({ error: "Invalid shop ID" }, { status: 400 });
  }

  const shopId = parsedShopId.data;
  const hasAuthHeader = Boolean(req.headers.get("authorization"));
  const cookieHeader = req.headers.get("cookie") || "";
  const hasSessionCookie =
    cookieHeader.includes("sb-") || cookieHeader.includes("staff_session");

  // Serve cached public pricing only to completely unauthenticated callers;
  // authenticated callers may be owners/staff needing full internal config (e.g. urgent.note).
  if (!hasAuthHeader && !hasSessionCookie) {
    const cached = publicPricingCache.get(shopId);
    if (cached && cached.expiresAt > Date.now()) {
      return NextResponse.json(
        { pricing: cached.pricing },
        {
          headers: {
            "Cache-Control": "public, s-maxage=30, stale-while-revalidate=60",
          },
        }
      );
    }
  }

  const supabase = getServiceRoleClient();
  const [{ data, error }, access] = await Promise.all([
    supabase
      .from("pricing")
      .select(
        "color_rate_paise, bw_rate_paise, staple_rate_paise, spiral_binding_rate_paise, hardbound_rate_paise, lamination_rate_paise, urgent_fee_percent, config"
      )
      .eq("shop_id", shopId)
      .maybeSingle(),
    requireShopAccess(req, shopId),
  ]);

  if (error) {
    return NextResponse.json({ error: "Failed to load pricing" }, { status: 500 });
  }
  if (!data) {
    return NextResponse.json({ error: "Pricing not configured for this shop" }, { status: 404 });
  }

  // Only authorized shop owners or active shop staff receive internal notes (e.g. urgent.note).
  if (access.ok) {
    return NextResponse.json(
      { pricing: { ...data, services: hydrateShopServices(data as PricingDbRow) } },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  }

  const sanitized = sanitizePublicPricingRow(data as PricingDbRow);
  publicPricingCache.set(shopId, {
    pricing: sanitized,
    expiresAt: Date.now() + PUBLIC_PRICING_TTL_MS,
  });

  return NextResponse.json(
    { pricing: sanitized },
    {
      headers: {
        "Cache-Control": "public, s-maxage=30, stale-while-revalidate=60",
      },
    }
  );
}

const updatePricingSchema = z
  .object({
    colorRatePaise: z.number().int().min(0).max(10_000_000).optional(),
    bwRatePaise: z.number().int().min(0).max(10_000_000).optional(),
    stapleRatePaise: z.number().int().min(0).max(10_000_000).optional(),
    spiralBindingRatePaise: z.number().int().min(0).max(10_000_000).optional(),
    hardboundRatePaise: z.number().int().min(0).max(10_000_000).optional(),
    laminationRatePaise: z.number().int().min(0).max(10_000_000).optional(),
    urgentFeePercent: z.number().int().min(0).max(200).optional(),
    config: pricingConfigSchema.optional(),
  })
  .strict();

export async function PUT(req: NextRequest, props: { params: Promise<{ shopId: string }> }) {
  const params = await props.params;
  const parsedShopId = ShopIdSchema.safeParse(params.shopId);
  if (!parsedShopId.success) {
    return NextResponse.json({ error: "Invalid shop ID" }, { status: 400 });
  }

  const authResult = await requireShopOwner(req, parsedShopId.data);
  if (!authResult.ok) {
    return NextResponse.json({ error: authResult.error }, { status: authResult.status });
  }

  const body = await req.json().catch(() => null);
  const parsed = updatePricingSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid input", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const derivedScalars = parsed.data.config
    ? mapConfigToScalarColumns(parsed.data.config)
    : undefined;

  const update: Record<string, unknown> = {};
  const map: Record<string, string> = {
    colorRatePaise: "color_rate_paise",
    bwRatePaise: "bw_rate_paise",
    stapleRatePaise: "staple_rate_paise",
    spiralBindingRatePaise: "spiral_binding_rate_paise",
    hardboundRatePaise: "hardbound_rate_paise",
    laminationRatePaise: "lamination_rate_paise",
    urgentFeePercent: "urgent_fee_percent",
  };

  for (const [key, column] of Object.entries(map)) {
    const explicit = (parsed.data as Record<string, unknown>)[key];
    const derived = derivedScalars
      ? (derivedScalars as Record<string, unknown>)[key]
      : undefined;
    const value = explicit !== undefined ? explicit : derived;
    if (value !== undefined) update[column] = value;
  }

  if (parsed.data.config !== undefined) {
    update.config = parsed.data.config;
    const urgentEnabled = parsed.data.config.services
      ? parsed.data.config.services.extras.urgent.enabled
      : parsed.data.config.urgent.enabled;
    // If urgent printing is explicitly disabled in config, ensure urgent_fee_percent is 0.
    if (!urgentEnabled) {
      update.urgent_fee_percent = 0;
    }
  }

  if (Object.keys(update).length === 0) {
    return NextResponse.json({ error: "At least one pricing field is required" }, { status: 400 });
  }

  const supabase = getServiceRoleClient();
  const { data, error } = await supabase
    .from("pricing")
    .upsert({ shop_id: parsedShopId.data, ...update }, { onConflict: "shop_id" })
    .select(
      "color_rate_paise, bw_rate_paise, staple_rate_paise, spiral_binding_rate_paise, hardbound_rate_paise, lamination_rate_paise, urgent_fee_percent, config"
    )
    .single();

  if (error) {
    return NextResponse.json({ error: "Failed to update pricing" }, { status: 500 });
  }

  publicPricingCache.delete(parsedShopId.data);

  return NextResponse.json({
    pricing: {
      ...data,
      services: hydrateShopServices(data as PricingDbRow),
    },
  });
}
