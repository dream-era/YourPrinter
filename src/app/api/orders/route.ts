/**
 * POST /api/orders
 *
 * Creates a YourPrinter order + a corresponding Razorpay order, using the
 * TARGET SHOP'S OWN Razorpay credentials (per shop_payment_settings).
 * Price is always computed server-side from pricing config + verified
 * document page count — the client only sends print options, never a price.
 */

import { NextRequest, NextResponse } from "next/server";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import { getShopRazorpayClient, ShopPaymentNotActiveError } from "@/lib/razorpay/client";
import {
  EncryptionConfigurationError,
  SecretDecryptionError,
} from "@/lib/security/encryption";
import { calculateOrderPrice } from "@/lib/pricing/calculate";
import { createOrderSchema } from "@/lib/validations/payment";
import { getAuthenticatedUser } from "@/lib/auth/get-authenticated-user"; // see companion file

import { checkRateLimit, getStandardLimiter } from "@/lib/security/rate-limit";

export async function POST(req: NextRequest) {
  const user = await getAuthenticatedUser(req);
  if (!user) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const { allowed } = await checkRateLimit(getStandardLimiter(), `order:${user.id}`);
  if (!allowed) {
    return NextResponse.json({ error: "Too many order requests. Please try again later." }, { status: 429 });
  }

  const body = await req.json().catch(() => null);
  if (body && typeof body === "object" && !Array.isArray(body)) {
    const forbiddenCredentialKeys = [
      "keyId",
      "keySecret",
      "razorpayKeyId",
      "razorpayKeySecret",
      "webhookSecret",
    ];
    if (forbiddenCredentialKeys.some((k) => k in body)) {
      return NextResponse.json(
        { error: "Merchant payment credentials cannot be supplied by client requests." },
        { status: 400 }
      );
    }
  }
  const parsed = createOrderSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid input", details: parsed.error.flatten() },
      { status: 400 }
    );
  }
  const { shopId, documentId, printOptions, clientRequestId } = parsed.data;

  const supabase = getServiceRoleClient();

  const findExistingByRequestId = async () => {
    const { data } = await supabase
      .from("orders")
      .select("id, razorpay_order_id, amount_paise, status")
      .eq("student_id", user.id)
      .eq("client_request_id", clientRequestId!)
      .maybeSingle();
    return data;
  };

  // Run independent pre-flight reads concurrently instead of 4 serial DB round trips.
  const [shopResult, docResult, photoDocResult, priceResult, razorpayResult, existingResult] = await Promise.all([
    supabase.from("shops").select("id, status").eq("id", shopId).single(),
    supabase.from("documents").select("id, uploaded_by, shop_id, status").eq("id", documentId).single(),
    printOptions.passportPhoto && printOptions.passportPhotoDocumentId
      ? supabase
          .from("documents")
          .select("id, uploaded_by, shop_id, status, mime_type")
          .eq("id", printOptions.passportPhotoDocumentId)
          .single()
      : Promise.resolve({ data: null, error: null }),
    calculateOrderPrice(shopId, documentId, printOptions).then(
      (value) => ({ ok: true as const, value }),
      (error: any) => ({ ok: false as const, error })
    ),
    getShopRazorpayClient(shopId).then(
      (value) => ({ ok: true as const, value }),
      (error: any) => ({ ok: false as const, error })
    ),
    clientRequestId ? findExistingByRequestId() : Promise.resolve(null),
  ]);

  const { data: shop, error: shopError } = shopResult;
  if (shopError || !shop) {
    return NextResponse.json({ error: "Shop not found" }, { status: 404 });
  }
  if (shop.status !== "active") {
    return NextResponse.json(
      { error: "This shop is not currently accepting orders." },
      { status: 422 }
    );
  }

  const { data: doc, error: docError } = docResult;
  if (docError || !doc) {
    return NextResponse.json({ error: "Document not found" }, { status: 404 });
  }
  if (doc.uploaded_by !== user.id) {
    return NextResponse.json({ error: "This document does not belong to you" }, { status: 403 });
  }
  if (doc.shop_id !== shopId) {
    return NextResponse.json({ error: "Document was not uploaded for this shop" }, { status: 400 });
  }
  if (doc.status !== "ready") {
    return NextResponse.json(
      { error: "Document upload is not complete yet. Please re-upload or wait." },
      { status: 422 }
    );
  }

  if (printOptions.passportPhoto) {
    if (!printOptions.passportPhotoDocumentId) {
      return NextResponse.json(
        { error: "Please upload a photo for the passport-size photo service." },
        { status: 400 }
      );
    }
    const { data: photoDoc, error: photoDocError } = photoDocResult;
    if (photoDocError || !photoDoc) {
      return NextResponse.json({ error: "Uploaded passport photo not found" }, { status: 404 });
    }
    if (photoDoc.uploaded_by !== user.id || photoDoc.shop_id !== shopId) {
      return NextResponse.json({ error: "Passport photo does not belong to this order" }, { status: 403 });
    }
    if (
      photoDoc.mime_type &&
      !["image/jpeg", "image/jpg", "image/png"].includes(photoDoc.mime_type.toLowerCase())
    ) {
      return NextResponse.json(
        { error: "Passport photo must be a JPG or PNG image." },
        { status: 400 }
      );
    }
    if (photoDoc.status !== "ready") {
      return NextResponse.json({ error: "Passport photo upload is not complete yet." }, { status: 422 });
    }
  }

  if (!priceResult.ok) {
    return NextResponse.json({ error: priceResult.error?.message || "Pricing failed" }, { status: 400 });
  }
  const price = priceResult.value;
  if (!Number.isInteger(price.totalAmountPaise) || price.totalAmountPaise < 100) {
    return NextResponse.json(
      { error: "Order total must be at least ₹1.00 for online payment." },
      { status: 400 }
    );
  }

  if (!razorpayResult.ok) {
    const err = razorpayResult.error;
    if (err instanceof ShopPaymentNotActiveError) {
      return NextResponse.json(
        { error: "This shop cannot accept payments yet. Please try another shop." },
        { status: 422 }
      );
    }
    console.error("[POST /api/orders] Payment setup failed:", {
      shopId,
      errorName: err instanceof Error ? err.name : typeof err,
      message: err instanceof Error ? err.message : String(err),
    });
    if (err instanceof SecretDecryptionError) {
      return NextResponse.json(
        { error: "This shop's saved Razorpay credentials need to be re-connected in Payment Settings." },
        { status: 422 }
      );
    }
    if (err instanceof EncryptionConfigurationError) {
      return NextResponse.json(
        { error: "Server payment encryption is not configured (ENCRYPTION_KEY missing or invalid)." },
        { status: 500 }
      );
    }
    return NextResponse.json(
      { error: "Unable to initialize Razorpay payment for this shop." },
      { status: 500 }
    );
  }
  const { client: razorpay, credentials } = razorpayResult.value;

  if (clientRequestId) {
    const existing = existingResult;
    if (existing) {
      if (existing.razorpay_order_id) {
        return NextResponse.json({
          orderId: existing.id,
          razorpayOrderId: existing.razorpay_order_id,
          razorpayKeyId: credentials.keyId,
          amountPaise: existing.amount_paise,
          priceBreakdown: price,
        });
      }
      if (existing.status === "failed") {
        return NextResponse.json(
          { error: "Previous order attempt failed. Please retry checkout.", orderId: existing.id },
          { status: 502 }
        );
      }
      // Sibling request is currently creating the Razorpay order — wait briefly before returning 409.
      for (let attempt = 0; attempt < 6; attempt++) {
        await new Promise((r) => setTimeout(r, 150));
        const polled = await findExistingByRequestId();
        if (polled?.razorpay_order_id) {
          return NextResponse.json({
            orderId: polled.id,
            razorpayOrderId: polled.razorpay_order_id,
            razorpayKeyId: credentials.keyId,
            amountPaise: polled.amount_paise,
            priceBreakdown: price,
          });
        }
        if (polled?.status === "failed") {
          return NextResponse.json(
            { error: "Payment order creation failed. Please retry.", orderId: polled.id },
            { status: 502 }
          );
        }
      }
      return NextResponse.json(
        {
          error: "Order creation is already in progress. Please wait a moment and retry.",
          orderId: existing.id,
          retryable: true,
        },
        { status: 409 }
      );
    }
  }

  // Create our internal order row first (status: pending_payment) so we
  // have a stable internal order id to reconcile against, regardless of
  // what happens with Razorpay next.
  const { data: order, error: orderInsertError } = await supabase
    .from("orders")
    .insert({
      shop_id: shopId,
      student_id: user.id,
      document_id: documentId,
      print_options: {
        ...printOptions,
        priceSnapshot: {
          baseAmountPaise: price.baseAmountPaise,
          paperThicknessAmountPaise: price.paperThicknessAmountPaise,
          bindingAmountPaise: price.bindingAmountPaise,
          laminationAmountPaise: price.laminationAmountPaise,
          passportPhotoAmountPaise: price.passportPhotoAmountPaise,
          transparentCoverAmountPaise: price.transparentCoverAmountPaise,
          pageNumberingAmountPaise: price.pageNumberingAmountPaise,
          highQualityAmountPaise: price.highQualityAmountPaise,
          urgentFeeAmountPaise: price.urgentFeeAmountPaise,
          totalAmountPaise: price.totalAmountPaise,
          pageCount: price.pageCount,
          effectivePages: price.effectivePages,
          lineItems: price.lineItems,
        },
      },
      amount_paise: price.totalAmountPaise,
      status: "pending_payment",
      client_request_id: clientRequestId ?? null,
    })
    .select("id")
    .single();

  if (orderInsertError || !order) {
    if (orderInsertError?.code === "23505" && clientRequestId) {
      // Concurrent duplicate submission raced into INSERT; poll briefly for winning request's Razorpay order ID.
      for (let attempt = 0; attempt < 8; attempt++) {
        const existing = await findExistingByRequestId();
        if (existing?.razorpay_order_id) {
          return NextResponse.json({
            orderId: existing.id,
            razorpayOrderId: existing.razorpay_order_id,
            razorpayKeyId: credentials.keyId,
            amountPaise: existing.amount_paise,
            priceBreakdown: price,
          });
        }
        if (existing?.status === "failed") {
          return NextResponse.json(
            { error: "Payment order creation failed. Please retry.", orderId: existing.id },
            { status: 502 }
          );
        }
        await new Promise((r) => setTimeout(r, 150));
      }

      const latest = await findExistingByRequestId();
      if (latest) {
        return NextResponse.json(
          {
            error: "Order creation is already in progress. Please wait a moment and retry.",
            orderId: latest.id,
            retryable: true,
          },
          { status: 409 }
        );
      }
    }
    return NextResponse.json({ error: "Failed to create order" }, { status: 500 });
  }

  // Create the Razorpay order on the SHOP'S OWN account.
  let razorpayOrder;
  try {
    razorpayOrder = await razorpay.orders.create({
      amount: price.totalAmountPaise,
      currency: "INR",
      receipt: order.id,
      notes: { printq_order_id: order.id, shop_id: shopId },
    });
  } catch (err: any) {
    // Roll back to a failed state rather than leaving a dangling pending order.
    await supabase.from("orders").update({ status: "failed" }).eq("id", order.id);
    return NextResponse.json(
      { error: "Failed to create payment order", details: err?.error?.description },
      { status: 502 }
    );
  }

  const { error: razorpayUpdateError } = await supabase
    .from("orders")
    .update({ razorpay_order_id: razorpayOrder.id })
    .eq("id", order.id);

  if (razorpayUpdateError) {
    await supabase.from("orders").update({ status: "failed" }).eq("id", order.id);
    return NextResponse.json({ error: "Failed to persist payment order reference" }, { status: 500 });
  }

  // Commission ledger rows are created in markOrderPaid() only after payment
  // is confirmed, so abandoned or failed pending_payment orders are never invoiced.

  return NextResponse.json({
    orderId: order.id,
    razorpayOrderId: razorpayOrder.id,
    razorpayKeyId: credentials.keyId, // safe to expose — needed by client-side Razorpay checkout widget
    amountPaise: price.totalAmountPaise,
    priceBreakdown: price,
  });
}
