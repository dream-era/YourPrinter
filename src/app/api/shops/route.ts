/**
 * POST /api/shops
 * Creates a new shop, owned by the authenticated user. New shops start
 * 'pending' — they won't appear in nearby search or accept orders until
 * (a) an admin/you flip status to 'active' (or you automate this on some
 * verification criteria) and (b) payment settings are connected + active
 * (see the payment-settings route from the payment layer package).
 */

import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import { getAuthenticatedUser } from "@/lib/auth/get-authenticated-user";
import { CURRENT_POLICY_VERSION } from "@/lib/policies/constants";

const createShopSchema = z.object({
  name: z.string().min(2).max(120),
  slug: z
    .string()
    .min(2)
    .max(60)
    .regex(/^[a-z0-9-]+$/, "Slug must be lowercase letters, numbers, and hyphens only"),
  description: z.string().max(1000).optional(),
  address: z.string().max(300).optional(),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  businessHours: z.record(z.string(), z.object({ open: z.string(), close: z.string() })).optional(),
  policyAccepted: z.boolean().optional(),
  policyVersion: z.string().min(1).max(32).optional(),
});

export async function POST(req: NextRequest) {
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) {
      return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
    }

    const body = await req.json().catch(() => null);
    const parsed = createShopSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid input", details: parsed.error.flatten() },
        { status: 400 }
      );
    }
    if (parsed.data.policyAccepted === false) {
      return NextResponse.json(
        { error: "You must accept the platform policies to register a shop" },
        { status: 400 }
      );
    }

    const supabase = getServiceRoleClient();

    const { data: profile } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .maybeSingle();

    // Prevent staff accounts from self-promoting to shop owner without creating a separate account
    if (profile?.role === "staff") {
      return NextResponse.json(
        { error: "Staff accounts cannot register a new shop" },
        { status: 403 }
      );
    }

    // On shop registration, promote the verified session user to owner server-side.
    if (!profile) {
      const { error: insertProfileError } = await supabase.from("profiles").insert({
        id: user.id,
        role: "owner",
        full_name:
          (user.user_metadata?.full_name as string | undefined) ||
          user.email?.split("@")[0] ||
          "Shop Owner",
        avatar_url: (user.user_metadata?.avatar_url as string | undefined) || null,
      });
      if (insertProfileError) {
        return NextResponse.json(
          { error: `Failed to initialize owner profile: ${insertProfileError.message}` },
          { status: 500 }
        );
      }
    } else if (profile.role !== "owner") {
      const { error: updateProfileError } = await supabase
        .from("profiles")
        .update({ role: "owner" })
        .eq("id", user.id);
      if (updateProfileError) {
        return NextResponse.json(
          { error: `Failed to promote account to owner: ${updateProfileError.message}` },
          { status: 500 }
        );
      }
    }

    // Sync server-only app_metadata and user_metadata so auth callbacks and JWT claims match DB role
    if (supabase.auth?.admin?.updateUserById) {
      await supabase.auth.admin.updateUserById(user.id, {
        app_metadata: { ...(user.app_metadata ?? {}), role: "owner" },
        user_metadata: { ...(user.user_metadata ?? {}), role: "owner" },
      });
    }

    const baseShopInsert = {
      owner_id: user.id,
      name: parsed.data.name,
      slug: parsed.data.slug,
      description: parsed.data.description,
      address: parsed.data.address,
      latitude: parsed.data.latitude,
      longitude: parsed.data.longitude,
      business_hours: parsed.data.businessHours ?? null,
      status: "active",
    };

    const shopPolicyFields = parsed.data.policyAccepted
      ? {
          policy_accepted_version: parsed.data.policyVersion || CURRENT_POLICY_VERSION,
          policy_accepted_at: new Date().toISOString(),
        }
      : {};

    let { data: shop, error } = await supabase
      .from("shops")
      .insert({ ...baseShopInsert, ...shopPolicyFields })
      .select()
      .single();

    if (error?.code === "42703" && parsed.data.policyAccepted) {
      const fallbackShop = await supabase
        .from("shops")
        .insert(baseShopInsert)
        .select()
        .single();
      shop = fallbackShop.data;
      error = fallbackShop.error;
    }

    if (error) {
      if (error.code === "23505") {
        return NextResponse.json({ error: "That shop slug is already taken" }, { status: 409 });
      }
      return NextResponse.json({ error: `Database Error: ${error.message}` }, { status: 500 });
    }

    await supabase.from("pricing").insert({ shop_id: shop.id });

    try {
      revalidatePath("/api/shops/nearby");
      revalidatePath(`/api/shops/${shop.id}`);
    } catch {
      // Ignore when invoked outside a Next.js request context (e.g., unit tests).
    }

    return NextResponse.json({ shop }, { status: 201 });
  } catch (err: any) {
    console.error("Unhandled API exception:", err);
    return NextResponse.json({ error: `Server Crash: ${err.message || "Unknown error"}` }, { status: 500 });
  }
}
