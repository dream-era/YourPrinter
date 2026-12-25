/**
 * src/app/api/shops/[shopId]/payment-settings/route.ts
 *
 * POST — shop owner connects/verifies Razorpay API credentials (Key ID,
 * Key Secret) and optionally configures a Webhook Secret.
 *
 * PATCH — shop owner sets, rotates, or clears the optional Webhook Secret
 * independently without re-entering Key Secret.
 *
 * GET — returns connection status only (never secrets, not even encrypted).
 */

import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import Razorpay from "razorpay";
import { z } from "zod";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import {
  decryptSecret,
  encryptSecret,
  maskKeyId,
} from "@/lib/security/encryption";
import { requireShopOwner } from "@/lib/auth/require-shop-owner";
import {
  connectRazorpaySchema,
  updateWebhookSecretSchema,
} from "@/lib/validations/payment";

const shopIdSchema = z.string().uuid();

async function verifyRazorpayCredentials(params: {
  keyId: string;
  keySecret: string;
  shopId: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const testClient = new Razorpay({
      key_id: params.keyId,
      key_secret: params.keySecret,
    });

    if (typeof testClient.orders?.all === "function") {
      await testClient.orders.all({ count: 1 });
    } else {
      const shortShopId = params.shopId.substring(0, 8);
      await testClient.orders.create({
        amount: 100,
        currency: "INR",
        receipt: `vrfy_${shortShopId}_${Date.now()}`,
        notes: { purpose: "printq_credential_verification" },
      });
    }
    return { ok: true };
  } catch (err: any) {
    const description =
      err?.error?.description ||
      err?.message ||
      "Razorpay rejected these API credentials. Check Key ID, Key Secret, and mode.";
    return { ok: false, error: description };
  }
}

export async function POST(
  req: NextRequest,
  props: { params: Promise<{ shopId: string }> }
) {
  const params = await props.params;
  const { shopId } = params;
  if (!shopIdSchema.safeParse(shopId).success) {
    return NextResponse.json({ error: "Invalid shop identifier" }, { status: 400 });
  }

  const authResult = await requireShopOwner(req, shopId);
  if (!authResult.ok) {
    return NextResponse.json({ error: authResult.error }, { status: authResult.status });
  }

  const body = await req.json().catch(() => null);
  const parsed = connectRazorpaySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid payment settings input", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const { merchantName, keyId, keySecret, webhookSecret, clearWebhookSecret } = parsed.data;
  const detectedMode = keyId.startsWith("rzp_test_") ? "test" : "live";

  const supabase = getServiceRoleClient();
  const { data: existingRow } = await supabase
    .from("shop_payment_settings")
    .select(
      "id, status, razorpay_webhook_secret_enc, razorpay_webhook_secret_iv, razorpay_webhook_secret_tag"
    )
    .eq("shop_id", shopId)
    .maybeSingle();

  // Verify Key ID + Key Secret with Razorpay before saving credentials.
  const verifyResult = await verifyRazorpayCredentials({ keyId, keySecret, shopId });
  if (!verifyResult.ok) {
    if (existingRow && existingRow.status !== "active") {
      await supabase
        .from("shop_payment_settings")
        .update({
          status: "failed",
          last_verification_error: verifyResult.error,
        })
        .eq("shop_id", shopId);
    }

    return NextResponse.json(
      {
        error: "Razorpay credential verification failed",
        details: verifyResult.error,
      },
      { status: 422 }
    );
  }

  let updatePayload: Record<string, unknown>;
  try {
    const keySecretEnc = encryptSecret(keySecret);
    updatePayload = {
      shop_id: shopId,
      razorpay_merchant_name: merchantName,
      razorpay_key_id: keyId,
      razorpay_key_secret_enc: keySecretEnc.ciphertext,
      razorpay_key_secret_iv: keySecretEnc.iv,
      razorpay_key_secret_tag: keySecretEnc.authTag,
      status: "active",
      verified_at: new Date().toISOString(),
      last_verification_error: null,
    };

    if (webhookSecret) {
      const webhookSecretEnc = encryptSecret(webhookSecret);
      updatePayload.razorpay_webhook_secret_enc = webhookSecretEnc.ciphertext;
      updatePayload.razorpay_webhook_secret_iv = webhookSecretEnc.iv;
      updatePayload.razorpay_webhook_secret_tag = webhookSecretEnc.authTag;
    } else if (clearWebhookSecret) {
      updatePayload.razorpay_webhook_secret_enc = null;
      updatePayload.razorpay_webhook_secret_iv = null;
      updatePayload.razorpay_webhook_secret_tag = null;
    } else if (existingRow?.razorpay_webhook_secret_enc) {
      // Preserve existing webhook secret when owner updates Key ID/Secret without re-entering it
      updatePayload.razorpay_webhook_secret_enc = existingRow.razorpay_webhook_secret_enc;
      updatePayload.razorpay_webhook_secret_iv = existingRow.razorpay_webhook_secret_iv;
      updatePayload.razorpay_webhook_secret_tag = existingRow.razorpay_webhook_secret_tag;
    } else {
      updatePayload.razorpay_webhook_secret_enc = null;
      updatePayload.razorpay_webhook_secret_iv = null;
      updatePayload.razorpay_webhook_secret_tag = null;
    }
  } catch (err: any) {
    return NextResponse.json(
      { error: "Server configuration error", details: err?.message || "Encryption failed" },
      { status: 500 }
    );
  }

  const { error: upsertError } = await supabase
    .from("shop_payment_settings")
    .upsert(updatePayload, { onConflict: "shop_id" });

  if (upsertError) {
    return NextResponse.json(
      { error: "Failed to save payment settings", details: upsertError.message },
      { status: 500 }
    );
  }

  // Promote a pending shop to active once its Razorpay credentials verify cleanly,
  // so the shop becomes visible in student discovery (shops_nearby filters status='active').
  // Never override explicitly disabled shops.
  let shopStatus = "active";
  const { data: shopRow } = await supabase
    .from("shops")
    .select("id, status")
    .eq("id", shopId)
    .maybeSingle();

  if (shopRow) {
    if (shopRow.status === "pending") {
      const { error: activateError } = await supabase
        .from("shops")
        .update({ status: "active" })
        .eq("id", shopId)
        .eq("status", "pending");
      shopStatus = activateError ? shopRow.status : "active";
    } else {
      shopStatus = shopRow.status;
    }
  }

  const finalWebhookConfigured = Boolean(updatePayload.razorpay_webhook_secret_enc);

  try {
    revalidatePath("/api/shops/nearby");
    revalidatePath(`/api/shops/${shopId}`);
  } catch {
    // Ignore outside Next.js request context.
  }

  return NextResponse.json({
    status: "active",
    shopStatus,
    mode: detectedMode,
    verifiedAt: updatePayload.verified_at,
    webhookConfigured: finalWebhookConfigured,
    note: !finalWebhookConfigured
      ? "Webhook secret is missing. You can configure it later in your Razorpay webhook settings. Orders will still confirm through checkout verification and payment reconciliation."
      : undefined,
  });
}

export async function PATCH(
  req: NextRequest,
  props: { params: Promise<{ shopId: string }> }
) {
  const params = await props.params;
  const { shopId } = params;
  if (!shopIdSchema.safeParse(shopId).success) {
    return NextResponse.json({ error: "Invalid shop identifier" }, { status: 400 });
  }

  const authResult = await requireShopOwner(req, shopId);
  if (!authResult.ok) {
    return NextResponse.json({ error: authResult.error }, { status: authResult.status });
  }

  const body = await req.json().catch(() => null);
  const parsed = updateWebhookSecretSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid payment settings update", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const supabase = getServiceRoleClient();
  const { data: existing } = await supabase
    .from("shop_payment_settings")
    .select(
      "id, status, razorpay_key_id, razorpay_key_secret_enc, razorpay_key_secret_iv, razorpay_key_secret_tag, razorpay_webhook_secret_enc"
    )
    .eq("shop_id", shopId)
    .maybeSingle();

  const { action, webhookSecret, clearWebhookSecret } = parsed.data;

  if (action === "disconnect") {
    if (existing) {
      const { error: deleteError } = await supabase
        .from("shop_payment_settings")
        .delete()
        .eq("shop_id", shopId);
      if (deleteError) {
        return NextResponse.json(
          { error: "Failed to disconnect payment settings", details: deleteError.message },
          { status: 500 }
        );
      }
    }
    try {
      revalidatePath("/api/shops/nearby");
      revalidatePath(`/api/shops/${shopId}`);
    } catch {
      // Ignore outside Next.js request context.
    }
    return NextResponse.json({
      status: "not_configured",
      webhookConfigured: false,
      note: "Razorpay credentials have been removed. Connect a Razorpay account to accept online payments again.",
    });
  }

  if (!existing) {
    return NextResponse.json(
      { error: "Save and verify your Razorpay Key ID and Key Secret first." },
      { status: 400 }
    );
  }

  if (action === "disable") {
    const { error: disableError } = await supabase
      .from("shop_payment_settings")
      .update({ status: "disabled" })
      .eq("shop_id", shopId);
    if (disableError) {
      return NextResponse.json(
        { error: "Failed to pause online payments", details: disableError.message },
        { status: 500 }
      );
    }
    try {
      revalidatePath("/api/shops/nearby");
      revalidatePath(`/api/shops/${shopId}`);
    } catch {
      // Ignore outside Next.js request context.
    }
    return NextResponse.json({
      status: "disabled",
      webhookConfigured: Boolean(existing.razorpay_webhook_secret_enc),
      note: "Online payments are paused. Students cannot check out at this shop until you re-enable them.",
    });
  }

  if (action === "enable") {
    let keySecret: string;
    try {
      keySecret = decryptSecret({
        ciphertext: existing.razorpay_key_secret_enc,
        iv: existing.razorpay_key_secret_iv,
        authTag: existing.razorpay_key_secret_tag,
      });
    } catch (err: unknown) {
      return NextResponse.json(
        {
          error: "Saved credentials could not be decrypted. Please re-enter your Razorpay Key ID and Key Secret.",
          details: err instanceof Error ? err.message : undefined,
        },
        { status: 422 }
      );
    }

    const verifyResult = await verifyRazorpayCredentials({
      keyId: existing.razorpay_key_id,
      keySecret,
      shopId,
    });
    if (!verifyResult.ok) {
      await supabase
        .from("shop_payment_settings")
        .update({
          status: "failed",
          last_verification_error: verifyResult.error,
        })
        .eq("shop_id", shopId);
      return NextResponse.json(
        {
          error: "Razorpay credential verification failed",
          details: verifyResult.error,
        },
        { status: 422 }
      );
    }

    const verifiedAt = new Date().toISOString();
    const { error: enableError } = await supabase
      .from("shop_payment_settings")
      .update({
        status: "active",
        verified_at: verifiedAt,
        last_verification_error: null,
      })
      .eq("shop_id", shopId);
    if (enableError) {
      return NextResponse.json(
        { error: "Failed to re-enable online payments", details: enableError.message },
        { status: 500 }
      );
    }
    try {
      revalidatePath("/api/shops/nearby");
      revalidatePath(`/api/shops/${shopId}`);
    } catch {
      // Ignore outside Next.js request context.
    }
    return NextResponse.json({
      status: "active",
      verifiedAt,
      webhookConfigured: Boolean(existing.razorpay_webhook_secret_enc),
      note: "Online payments are now active for your shop.",
    });
  }

  if (!webhookSecret && !clearWebhookSecret) {
    return NextResponse.json(
      { error: "Enter a webhook secret to save, or choose remove to clear it." },
      { status: 400 }
    );
  }

  const patchData: Record<string, unknown> = {};
  try {
    if (webhookSecret && !clearWebhookSecret) {
      const enc = encryptSecret(webhookSecret);
      patchData.razorpay_webhook_secret_enc = enc.ciphertext;
      patchData.razorpay_webhook_secret_iv = enc.iv;
      patchData.razorpay_webhook_secret_tag = enc.authTag;
    } else {
      patchData.razorpay_webhook_secret_enc = null;
      patchData.razorpay_webhook_secret_iv = null;
      patchData.razorpay_webhook_secret_tag = null;
    }
  } catch (err: any) {
    return NextResponse.json(
      { error: "Server configuration error", details: err?.message || "Encryption failed" },
      { status: 500 }
    );
  }

  const { error: updateError } = await supabase
    .from("shop_payment_settings")
    .update(patchData)
    .eq("shop_id", shopId);

  if (updateError) {
    return NextResponse.json(
      { error: "Failed to update webhook secret", details: updateError.message },
      { status: 500 }
    );
  }

  const webhookConfigured = Boolean(patchData.razorpay_webhook_secret_enc);
  return NextResponse.json({
    status: existing.status,
    webhookConfigured,
    note: !webhookConfigured
      ? "Webhook secret removed. You can configure it later in your Razorpay webhook settings."
      : undefined,
  });
}

export async function GET(
  req: NextRequest,
  props: { params: Promise<{ shopId: string }> }
) {
  const params = await props.params;
  const { shopId } = params;
  if (!shopIdSchema.safeParse(shopId).success) {
    return NextResponse.json({ error: "Invalid shop identifier" }, { status: 400 });
  }
  const authResult = await requireShopOwner(req, shopId);
  if (!authResult.ok) {
    return NextResponse.json({ error: authResult.error }, { status: authResult.status });
  }

  const supabase = getServiceRoleClient();
  const [{ data, error }, { data: shopRow }] = await Promise.all([
    supabase
      .from("shop_payment_settings")
      .select(
        "status, razorpay_merchant_name, razorpay_key_id, verified_at, last_verification_error, razorpay_webhook_secret_enc"
      )
      .eq("shop_id", shopId)
      .maybeSingle(),
    supabase.from("shops").select("status").eq("id", shopId).maybeSingle(),
  ]);

  const shopStatus = shopRow?.status ?? "pending";

  if (error || !data) {
    try {
      revalidatePath("/api/shops/nearby");
      revalidatePath(`/api/shops/${shopId}`);
    } catch {
      // Ignore outside Next.js request context.
    }
    return NextResponse.json({
      status: "not_configured",
      shopStatus,
      webhookConfigured: false,
      webhookPath: `/api/webhooks/razorpay/${shopId}`,
    });
  }

  const mode = data.razorpay_key_id?.startsWith("rzp_test_") ? "test" : "live";

  // Never return *_enc / *_iv / *_tag or any raw secret — only safe metadata + boolean.
  return NextResponse.json({
    status: data.status,
    shopStatus,
    mode,
    merchantName: data.razorpay_merchant_name,
    keyId: data.razorpay_key_id,
    maskedKeyId: maskKeyId(data.razorpay_key_id),
    verifiedAt: data.verified_at,
    lastVerificationError: data.last_verification_error,
    webhookConfigured: !!data.razorpay_webhook_secret_enc,
    webhookPath: `/api/webhooks/razorpay/${shopId}`,
  });
}
