import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getAuthenticatedUser } from "@/lib/auth/get-authenticated-user";
import { getServiceRoleClient } from "@/lib/supabase/admin";

const phoneProfileSchema = z.object({
  fullName: z.string().trim().min(1).max(120).optional(),
  phone: z.string().trim().regex(/^\+[1-9]\d{7,14}$/, "Valid E.164 phone required").optional(),
  role: z.enum(["student", "owner"]).default("student"),
});

/**
 * POST /api/auth/phone-profile
 * Idempotently ensures an authenticated OTP user has a `profiles` row with a
 * valid student or owner role and saved display name / phone without creating
 * duplicate profile records or downgrading existing elevated roles.
 */
export async function POST(req: NextRequest) {
  const user = await getAuthenticatedUser(req);
  if (!user) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const parsed = phoneProfileSchema.safeParse(body ?? {});
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid profile payload", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const supabase = getServiceRoleClient();
  const { data: existing, error: fetchError } = await supabase
    .from("profiles")
    .select("id, role, full_name, phone, avatar_url")
    .eq("id", user.id)
    .maybeSingle();

  if (fetchError) {
    return NextResponse.json({ error: "Failed to verify profile" }, { status: 500 });
  }

  const resolvedPhone =
    parsed.data.phone ||
    (user.user_metadata?.phone as string | undefined) ||
    null;

  if (existing) {
    const updatePayload: Record<string, string> = {};
    if (parsed.data.fullName && (!existing.full_name || existing.full_name === "User")) {
      updatePayload.full_name = parsed.data.fullName;
    }
    if (resolvedPhone && !existing.phone) {
      updatePayload.phone = resolvedPhone;
    }

    if (Object.keys(updatePayload).length > 0) {
      const { data: updated, error: updateError } = await supabase
        .from("profiles")
        .update(updatePayload)
        .eq("id", user.id)
        .select("id, role, full_name, phone, avatar_url")
        .single();

      if (!updateError && updated) {
        return NextResponse.json({ profile: updated, created: false });
      }
    }

    return NextResponse.json({ profile: existing, created: false });
  }

  const resolvedName =
    parsed.data.fullName ||
    (user.user_metadata?.full_name as string | undefined) ||
    "Student";

  const { data: created, error: insertError } = await supabase
    .from("profiles")
    .insert({
      id: user.id,
      role: parsed.data.role,
      full_name: resolvedName,
      phone: resolvedPhone,
    })
    .select("id, role, full_name, phone, avatar_url")
    .single();

  if (insertError) {
    // Handle possible concurrent request duplicate cleanly
    if (insertError.code === "23505") {
      const { data: retryRow } = await supabase
        .from("profiles")
        .select("id, role, full_name, phone, avatar_url")
        .eq("id", user.id)
        .maybeSingle();
      if (retryRow) {
        return NextResponse.json({ profile: retryRow, created: false });
      }
    }
    return NextResponse.json({ error: "Failed to create profile" }, { status: 500 });
  }

  return NextResponse.json({ profile: created, created: true }, { status: 201 });
}
