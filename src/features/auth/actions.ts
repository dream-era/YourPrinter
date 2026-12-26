"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { getAuthCallbackUrl, getPasswordResetRedirectUrl } from "@/lib/config/app-url";
import { PRIVACY_VERSION, TERMS_VERSION } from "@/lib/policies/constants";
import {
  loginSchema,
  registerSchema,
  businessRegisterSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  otpSchema,
  verifyOtpSchema,
  type LoginInput,
  type RegisterInput,
  type BusinessRegisterInput,
  type ForgotPasswordInput,
  type ResetPasswordInput,
  type OtpInput,
  type VerifyOtpInput,
} from "./types";

export async function loginAction(data: LoginInput) {
  const validation = loginSchema.safeParse(data);
  if (!validation.success) {
    return { error: validation.error.errors[0].message };
  }


  const supabase = await createClient();
  let signInError;

  if (data.email) {
    const { error } = await supabase.auth.signInWithPassword({
      email: data.email,
      password: data.password,
    });
    signInError = error;
  } else if (data.phone) {
    // Note: Supabase sign in with phone requires OTP generally, but if configured with password:
    const { error } = await supabase.auth.signInWithPassword({
      phone: data.phone,
      password: data.password,
    });
    signInError = error;
  }

  if (signInError) {
    return { error: signInError.message };
  }

  return { success: true };
}

export async function registerAction(data: RegisterInput) {
  const validation = registerSchema.safeParse(data);
  if (!validation.success) {
    return { error: validation.error.errors[0].message };
  }


  const reqHeaders = await headers();
  const host = reqHeaders.get("x-forwarded-host") || reqHeaders.get("host");
  const proto = reqHeaders.get("x-forwarded-proto") || "https";
  const requestOrigin = host ? `${proto}://${host}` : null;

  const supabase = await createClient();
  const { data: authData, error } = await supabase.auth.signUp({
    email: data.email,
    password: data.password,
    options: {
      data: {
        full_name: data.fullName,
        phone: data.phone || "",
        role: data.role,
      },
      emailRedirectTo: getAuthCallbackUrl(requestOrigin),
    },
  });

  if (error) {
    return { error: error.message };
  }

  if (authData.user) {
    try {
      const { getServiceRoleClient } = await import("@/lib/supabase/admin");
      const serviceRole = getServiceRoleClient();
      const nowIso = new Date().toISOString();
      const { error: profileErr } = await serviceRole.from("profiles").insert({
        id: authData.user.id,
        role: data.role,
        full_name: data.fullName,
        phone: data.phone || "",
        terms_accepted_version: TERMS_VERSION,
        terms_accepted_at: nowIso,
        privacy_accepted_version: PRIVACY_VERSION,
        privacy_accepted_at: nowIso,
      });
      if (profileErr?.code === "42703") {
        await serviceRole.from("profiles").insert({
          id: authData.user.id,
          role: data.role,
          full_name: data.fullName,
          phone: data.phone || "",
        });
      }
    } catch (err: any) {
      console.error("Profile creation error:", err);
      return { error: `Profile setup failed: ${err.message || 'Unknown error'}. (If SUPABASE_SERVICE_ROLE_KEY is set, make sure you redeployed on Vercel)` };
    }
  }

  return { success: true, requireEmailVerification: !authData.session };
}

export async function registerBusinessAction(data: BusinessRegisterInput) {
  const validation = businessRegisterSchema.safeParse(data);
  if (!validation.success) {
    return { error: validation.error.errors[0].message };
  }


  const reqHeaders = await headers();
  const host = reqHeaders.get("x-forwarded-host") || reqHeaders.get("host");
  const proto = reqHeaders.get("x-forwarded-proto") || "https";
  const requestOrigin = host ? `${proto}://${host}` : null;

  const supabase = await createClient();
  const { data: authData, error } = await supabase.auth.signUp({
    email: data.email,
    password: data.password,
    options: {
      data: {
        business_name: data.businessName,
        full_name: data.ownerName,
        phone: data.phone || "",
        city: data.city,
        role: data.role,
      },
      emailRedirectTo: getAuthCallbackUrl(requestOrigin),
    },
  });

  if (error) {
    return { error: error.message };
  }

  if (authData.user) {
    try {
      const { getServiceRoleClient } = await import("@/lib/supabase/admin");
      const serviceRole = getServiceRoleClient();
      const nowIso = new Date().toISOString();
      const { error: bizProfileErr } = await serviceRole.from("profiles").insert({
        id: authData.user.id,
        role: data.role,
        full_name: data.ownerName,
        phone: data.phone || "",
        terms_accepted_version: TERMS_VERSION,
        terms_accepted_at: nowIso,
        privacy_accepted_version: PRIVACY_VERSION,
        privacy_accepted_at: nowIso,
      });
      if (bizProfileErr?.code === "42703") {
        await serviceRole.from("profiles").insert({
          id: authData.user.id,
          role: data.role,
          full_name: data.ownerName,
          phone: data.phone || "",
        });
      }

      const baseSlug = data.businessName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/(^-|-$)+/g, "") || "shop";
      const uniqueSuffix = Math.random().toString(36).slice(2, 6);

      const { data: createdShop, error: shopInsertError } = await serviceRole
        .from("shops")
        .insert({
          owner_id: authData.user.id,
          name: data.businessName,
          slug: `${baseSlug}-${uniqueSuffix}`,
          address: data.city,
          latitude: 0,
          longitude: 0,
        })
        .select("id")
        .single();

      if (shopInsertError) {
        return { error: `Shop creation failed: ${shopInsertError.message}` };
      }

      if (createdShop?.id) {
        await serviceRole.from("pricing").insert({ shop_id: createdShop.id });
      }
    } catch (err: any) {
      console.error("Profile/Shop creation error:", err);
      return { error: `Profile setup failed: ${err.message || 'Unknown error'}. (If SUPABASE_SERVICE_ROLE_KEY is set, make sure you redeployed on Vercel)` };
    }
  }

  return { success: true, requireEmailVerification: !authData.session };
}

export async function sendOtpAction(data: OtpInput) {
  const validation = otpSchema.safeParse(data);
  if (!validation.success) {
    return { error: validation.error.errors[0].message };
  }


  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithOtp({
    phone: data.phone,
  });

  if (error) {
    return { error: error.message };
  }

  return { success: true };
}

export async function verifyOtpAction(data: VerifyOtpInput) {
  const validation = verifyOtpSchema.safeParse(data);
  if (!validation.success) {
    return { error: validation.error.errors[0].message };
  }


  const supabase = await createClient();
  const { error } = await supabase.auth.verifyOtp({
    phone: data.phone,
    token: data.token,
    type: "sms",
  });

  if (error) {
    return { error: error.message };
  }

  return { success: true };
}

export async function logoutAction() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  revalidatePath("/", "layout");
  redirect("/auth/login");
}

export async function forgotPasswordAction(data: ForgotPasswordInput) {
  const validation = forgotPasswordSchema.safeParse(data);
  if (!validation.success) {
    return { error: validation.error.errors[0].message };
  }

  const reqHeaders = await headers();
  const host = reqHeaders.get("x-forwarded-host") || reqHeaders.get("host");
  const proto = reqHeaders.get("x-forwarded-proto") || "https";
  const requestOrigin = host ? `${proto}://${host}` : null;

  const supabase = await createClient();
  const { error } = await supabase.auth.resetPasswordForEmail(data.email, {
    redirectTo: getPasswordResetRedirectUrl(requestOrigin),
  });

  if (error) {
    return { error: error.message };
  }

  return { success: true };
}

export async function resetPasswordAction(data: ResetPasswordInput) {
  const validation = resetPasswordSchema.safeParse(data);
  if (!validation.success) {
    return { error: validation.error.errors[0].message };
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.updateUser({
    password: data.password,
  });

  if (error) {
    return { error: error.message };
  }

  return { success: true };
}
