import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getAuthenticatedUser } from "@/lib/auth/get-authenticated-user";
import { getServiceRoleClient } from "@/lib/supabase/admin";

const shopIdSchema = z.string().uuid("Invalid shop ID");

const rateShopSchema = z.object({
  stars: z.number().int().min(1).max(5),
});

function isMissingRatingsTableError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return (
    error.code === "42P01" ||
    error.code === "PGRST205" ||
    Boolean(error.message?.includes("shop_ratings"))
  );
}

async function computeShopRatingSummary(
  supabase: ReturnType<typeof getServiceRoleClient>,
  shopId: string,
  userId?: string | null
): Promise<{
  ratingAvg: number | null;
  ratingCount: number;
  userStars: number | null;
  missingTable: boolean;
}> {
  const { data: rows, error } = await supabase
    .from("shop_ratings")
    .select("user_id, stars")
    .eq("shop_id", shopId);

  if (error) {
    if (isMissingRatingsTableError(error)) {
      return { ratingAvg: null, ratingCount: 0, userStars: null, missingTable: true };
    }
    throw error;
  }

  const list = Array.isArray(rows) ? rows : [];
  if (list.length === 0) {
    return { ratingAvg: null, ratingCount: 0, userStars: null, missingTable: false };
  }

  let sum = 0;
  let userStars: number | null = null;
  for (const row of list) {
    const val = Number((row as { stars?: number }).stars || 0);
    sum += val;
    if (userId && (row as { user_id?: string }).user_id === userId) {
      userStars = val;
    }
  }

  return {
    ratingAvg: Number((sum / list.length).toFixed(1)),
    ratingCount: list.length,
    userStars,
    missingTable: false,
  };
}

export async function GET(req: NextRequest, props: { params: Promise<{ shopId: string }> }) {
  const params = await props.params;
  const parsedShop = shopIdSchema.safeParse(params.shopId);
  if (!parsedShop.success) {
    return NextResponse.json({ error: "Invalid shop ID" }, { status: 400 });
  }

  const [user, supabase] = [await getAuthenticatedUser(req), getServiceRoleClient()];

  try {
    const summary = await computeShopRatingSummary(supabase, parsedShop.data, user?.id);
    return NextResponse.json(
      {
        ratingAvg: summary.ratingAvg,
        ratingCount: summary.ratingCount,
        userStars: summary.userStars,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch {
    return NextResponse.json({ error: "Failed to load ratings" }, { status: 500 });
  }
}

export async function POST(req: NextRequest, props: { params: Promise<{ shopId: string }> }) {
  const params = await props.params;
  const parsedShop = shopIdSchema.safeParse(params.shopId);
  if (!parsedShop.success) {
    return NextResponse.json({ error: "Invalid shop ID" }, { status: 400 });
  }

  const user = await getAuthenticatedUser(req);
  if (!user) {
    return NextResponse.json({ error: "Please sign in to give stars to a shop" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const parsed = rateShopSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Please choose between 1 and 5 stars" }, { status: 400 });
  }

  const supabase = getServiceRoleClient();
  const { data: shop, error: shopError } = await supabase
    .from("shops")
    .select("id, owner_id, status")
    .eq("id", parsedShop.data)
    .maybeSingle();

  if (shopError || !shop) {
    return NextResponse.json({ error: "Shop not found" }, { status: 404 });
  }

  if (shop.owner_id === user.id) {
    return NextResponse.json({ error: "Shop owners cannot rate their own shop" }, { status: 403 });
  }

  const { error: upsertError } = await supabase.from("shop_ratings").upsert(
    {
      shop_id: parsedShop.data,
      user_id: user.id,
      stars: parsed.data.stars,
    },
    { onConflict: "shop_id,user_id" }
  );

  if (upsertError) {
    if (isMissingRatingsTableError(upsertError)) {
      return NextResponse.json(
        {
          error:
            "Ratings table is not initialized yet. Please apply migration 0034_shop_ratings.sql.",
        },
        { status: 503 }
      );
    }
    return NextResponse.json({ error: "Failed to save rating" }, { status: 500 });
  }

  const summary = await computeShopRatingSummary(supabase, parsedShop.data, user.id);
  return NextResponse.json({
    ratingAvg: summary.ratingAvg,
    ratingCount: summary.ratingCount,
    userStars: parsed.data.stars,
  });
}

export async function DELETE(req: NextRequest, props: { params: Promise<{ shopId: string }> }) {
  const params = await props.params;
  const parsedShop = shopIdSchema.safeParse(params.shopId);
  if (!parsedShop.success) {
    return NextResponse.json({ error: "Invalid shop ID" }, { status: 400 });
  }

  const user = await getAuthenticatedUser(req);
  if (!user) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const supabase = getServiceRoleClient();
  const { error: deleteError } = await supabase
    .from("shop_ratings")
    .delete()
    .eq("shop_id", parsedShop.data)
    .eq("user_id", user.id);

  if (deleteError) {
    if (isMissingRatingsTableError(deleteError)) {
      return NextResponse.json(
        {
          error:
            "Ratings table is not initialized yet. Please apply migration 0034_shop_ratings.sql.",
        },
        { status: 503 }
      );
    }
    return NextResponse.json({ error: "Failed to remove rating" }, { status: 500 });
  }

  const summary = await computeShopRatingSummary(supabase, parsedShop.data, user.id);
  return NextResponse.json({
    ratingAvg: summary.ratingAvg,
    ratingCount: summary.ratingCount,
    userStars: null,
  });
}
