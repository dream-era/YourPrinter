import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getAuthenticatedUser } from "@/lib/auth/get-authenticated-user";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import {
  CURRENT_POLICY_VERSION,
  PRIVACY_VERSION,
  TERMS_VERSION,
} from "@/lib/policies/constants";

const acceptSchema = z.object({
  accepted: z.literal(true),
  termsVersion: z.string().min(1).max(32).optional(),
  privacyVersion: z.string().min(1).max(32).optional(),
  shopId: z.string().uuid().optional(),
});

export async function POST(req: NextRequest) {
  const user = await getAuthenticatedUser(req);
  if (!user) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const parsed = acceptSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Explicit policy acceptance is required" },
      { status: 400 }
    );
  }

  const nowIso = new Date().toISOString();
  const termsVersion = parsed.data.termsVersion || TERMS_VERSION;
  const privacyVersion = parsed.data.privacyVersion || PRIVACY_VERSION;
  const supabase = getServiceRoleClient();

  if (parsed.data.shopId) {
    const { data: shop } = await supabase
      .from("shops")
      .select("id, owner_id")
      .eq("id", parsed.data.shopId)
      .maybeSingle();

    if (!shop || shop.owner_id !== user.id) {
      return NextResponse.json(
        { error: "Only the shop owner can record shop policy acceptance" },
        { status: 403 }
      );
    }

    const { error: shopErr } = await supabase
      .from("shops")
      .update({
        policy_accepted_version: CURRENT_POLICY_VERSION,
        policy_accepted_at: nowIso,
      })
      .eq("id", shop.id)
      .eq("owner_id", user.id);

    if (shopErr && shopErr.code !== "42703") {
      return NextResponse.json(
        { error: "Failed to record shop policy acceptance" },
        { status: 500 }
      );
    }
  }

  const { error: profileErr } = await supabase
    .from("profiles")
    .update({
      terms_accepted_version: termsVersion,
      terms_accepted_at: nowIso,
      privacy_accepted_version: privacyVersion,
      privacy_accepted_at: nowIso,
    })
    .eq("id", user.id);

  if (profileErr && profileErr.code !== "42703") {
    return NextResponse.json(
      { error: "Failed to record policy acceptance" },
      { status: 500 }
    );
  }

  return NextResponse.json({
    accepted: true,
    termsVersion,
    privacyVersion,
    acceptedAt: nowIso,
  });
}
