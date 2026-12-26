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
import {
  getShopRazorpayClient,
  isRazorpayTimeoutError,
  ShopPaymentNotActiveError,
  withRazorpayTimeout,
} from "@/lib/razorpay/client";
import { markOrderPaid } from "@/lib/orders/mark-paid";
import {
  EncryptionConfigurationError,
  SecretDecryptionError,
} from "@/lib/security/encryption";
import {
  calculateMultiDocumentOrderPrice,
  calculateOrderPrice,
  type MultiDocumentPriceBreakdown,
  type PriceBreakdown,
} from "@/lib/pricing/calculate";
import { createOrderSchema } from "@/lib/validations/payment";
import { getAuthenticatedUser } from "@/lib/auth/get-authenticated-user"; // see companion file

import { checkRateLimit, getStandardLimiter } from "@/lib/security/rate-limit";
import { PAYMENT_EXPIRATION_MS } from "@/lib/policies/constants";
import { verifySameOrigin } from "@/lib/security/origin";

export async function POST(req: NextRequest) {
  if (!verifySameOrigin(req)) {
    return NextResponse.json({ error: "Invalid request origin" }, { status: 403 });
  }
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
  const { shopId, documentId, printOptions, clientRequestId, documents: requestedDocuments } = parsed.data;
  const orderItems =
    requestedDocuments && requestedDocuments.length > 0
      ? requestedDocuments.map((d) => ({
          documentId: d.documentId,
          printOptions: d.printOptions ?? printOptions,
        }))
      : null;
  const uniqueDocIds = orderItems
    ? Array.from(new Set(orderItems.map((i) => i.documentId)))
    : [documentId];

  const supabase = getServiceRoleClient();

  type ExistingOrderSnapshot = {
    id: string;
    razorpay_order_id: string | null;
    amount_paise: number;
    status: string;
    daily_order_number?: string | null;
    daily_order_date?: string | null;
    created_at?: string | null;
  };

  const PAID_STATUSES = new Set(["accepted", "printing", "ready", "completed"]);

  const findExistingByRequestId = async (): Promise<ExistingOrderSnapshot | null> => {
    const res = await supabase
      .from("orders")
      .select("id, razorpay_order_id, amount_paise, status, daily_order_number, daily_order_date, created_at")
      .eq("student_id", user.id)
      .eq("client_request_id", clientRequestId!)
      .maybeSingle();

    if (res.error?.code === "42703") {
      const fallback = await supabase
        .from("orders")
        .select("id, razorpay_order_id, amount_paise, status")
        .eq("student_id", user.id)
        .eq("client_request_id", clientRequestId!)
        .maybeSingle();
      return (fallback.data as ExistingOrderSnapshot | null) ?? null;
    }

    return (res.data as ExistingOrderSnapshot | null) ?? null;
  };

  // Run independent pre-flight reads concurrently instead of 4 serial DB round trips.
  const [shopResult, docResult, multiDocsResult, photoDocResult, priceResult, razorpayResult, existingResult] = await Promise.all([
    supabase.from("shops").select("id, status").eq("id", shopId).single(),
    supabase.from("documents").select("id, uploaded_by, shop_id, status").eq("id", documentId).single(),
    uniqueDocIds.length > 1
      ? supabase.from("documents").select("id, uploaded_by, shop_id, status").in("id", uniqueDocIds)
      : Promise.resolve({ data: null, error: null }),
    printOptions.passportPhoto && printOptions.passportPhotoDocumentId
      ? supabase
          .from("documents")
          .select("id, uploaded_by, shop_id, status, mime_type")
          .eq("id", printOptions.passportPhotoDocumentId)
          .single()
      : Promise.resolve({ data: null, error: null }),
    (orderItems
      ? calculateMultiDocumentOrderPrice(shopId, orderItems)
      : calculateOrderPrice(shopId, documentId, printOptions)
    ).then(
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

  if (uniqueDocIds.length > 1) {
    const docsList = (multiDocsResult as { data: Array<{ id: string; uploaded_by: string; shop_id: string; status: string }> | null }).data ?? [];
    if (docsList.length !== uniqueDocIds.length) {
      return NextResponse.json({ error: "One or more documents were not found" }, { status: 404 });
    }
    for (const d of docsList) {
      if (d.uploaded_by !== user.id) {
        return NextResponse.json({ error: "This document does not belong to you" }, { status: 403 });
      }
      if (d.shop_id !== shopId) {
        return NextResponse.json({ error: "Document was not uploaded for this shop" }, { status: 400 });
      }
      if (d.status !== "ready") {
        return NextResponse.json(
          { error: "All documents must finish uploading before creating an order." },
          { status: 422 }
        );
      }
    }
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
  const price = priceResult.value as PriceBreakdown & Partial<MultiDocumentPriceBreakdown>;
  const isMulti = Array.isArray(price.items) && price.items.length > 0;
  const serializedItems = isMulti
    ? price.items!.map((item, idx) => ({
        position: idx,
        documentId: item.documentId,
        originalFilename: item.originalFilename || `Document ${idx + 1}`,
        pageCount: item.pageCount,
        copies: item.copies,
        color: item.color,
        sides: item.sides,
        paperSize: item.paperSize,
        subtotalPaise: item.subtotalPaise,
      }))
    : undefined;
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

  const paymentExpiresAtIso = new Date(Date.now() + PAYMENT_EXPIRATION_MS).toISOString();

  const createRazorpayOrderWithRecovery = async (targetOrderId: string) => {
    try {
      const created = await withRazorpayTimeout(
        razorpay.orders.create({
          amount: price.totalAmountPaise,
          currency: "INR",
          receipt: targetOrderId,
          notes: { printq_order_id: targetOrderId, shop_id: shopId },
        }),
        "orders.create",
        8000
      );

      const { error: razorpayUpdateError } = await supabase
        .from("orders")
        .update({ razorpay_order_id: created.id })
        .eq("id", targetOrderId)
        .eq("status", "pending_payment");

      if (razorpayUpdateError) {
        await supabase
          .from("orders")
          .update({ status: "failed" })
          .eq("id", targetOrderId)
          .eq("status", "pending_payment");
        return NextResponse.json({ error: "Failed to persist payment order reference" }, { status: 500 });
      }

      return NextResponse.json({
        orderId: targetOrderId,
        razorpayOrderId: created.id,
        razorpayKeyId: credentials.keyId, // safe to expose — needed by client-side Razorpay checkout widget
        amountPaise: price.totalAmountPaise,
        paymentExpiresAt: paymentExpiresAtIso,
        priceBreakdown: price,
      });
    } catch (err: any) {
      if (isRazorpayTimeoutError(err)) {
        // A timeout is uncertain: Razorpay may still have created the order for this receipt.
        try {
          const ordersApi = razorpay.orders as unknown as {
            all?: (params: { count: number }) => Promise<{ items?: Array<{ id?: string; receipt?: string }> }>;
            fetchPayments?: (rzpOrderId: string) => Promise<{
              items?: Array<{ id?: string; status?: string; currency?: string; amount?: number }>;
            }>;
          };
          if (typeof ordersApi?.all === "function") {
            const recent = await withRazorpayTimeout(ordersApi.all({ count: 10 }), "orders.all", 3000);
            const recovered = recent?.items?.find((item) => item?.receipt === targetOrderId && item?.id);
            if (recovered?.id) {
              await supabase
                .from("orders")
                .update({ razorpay_order_id: recovered.id })
                .eq("id", targetOrderId)
                .eq("status", "pending_payment");

              if (typeof ordersApi.fetchPayments === "function") {
                try {
                  const paymentsRes = await withRazorpayTimeout(
                    ordersApi.fetchPayments(recovered.id),
                    "orders.fetchPayments",
                    3000
                  );
                  const captured = paymentsRes?.items?.find(
                    (p) =>
                      p?.status === "captured" &&
                      p?.id &&
                      (!p.currency || p.currency === "INR") &&
                      p.amount === price.totalAmountPaise
                  );
                  if (captured?.id) {
                    const paid = await markOrderPaid({
                      orderId: targetOrderId,
                      razorpayPaymentId: captured.id,
                      commissionBps: credentials.commissionBps,
                    });
                    return NextResponse.json(
                      {
                        error: "This order has already been paid.",
                        alreadyPaid: true,
                        orderId: targetOrderId,
                        status: paid.status,
                        dailyOrderNumber: paid.dailyOrderNumber ?? null,
                        dailyOrderDate: paid.dailyOrderDate ?? null,
                      },
                      { status: 409 }
                    );
                  }
                } catch {
                  // Non-fatal: still return recovered razorpayOrderId below.
                }
              }

              return NextResponse.json({
                orderId: targetOrderId,
                razorpayOrderId: recovered.id,
                razorpayKeyId: credentials.keyId,
                amountPaise: price.totalAmountPaise,
                priceBreakdown: price,
              });
            }
          }
        } catch {
          // Recovery lookup also timed out/failed; keep order pending_payment so we never lose it.
        }

        return NextResponse.json(
          {
            error: "Payment initialization timed out. Please retry safely without creating a new order.",
            orderId: targetOrderId,
            uncertain: true,
            retryable: true,
          },
          { status: 504 }
        );
      }

      // Definitive gateway failure (non-timeout): mark only while still pending_payment.
      await supabase
        .from("orders")
        .update({ status: "failed" })
        .eq("id", targetOrderId)
        .eq("status", "pending_payment");
      return NextResponse.json(
        { error: "Failed to create payment order", details: err?.error?.description },
        { status: 502 }
      );
    }
  };

  const resolveExistingOrderSnapshot = async (existing: ExistingOrderSnapshot) => {
    if (PAID_STATUSES.has(existing.status)) {
      return NextResponse.json(
        {
          error: "This order has already been paid.",
          alreadyPaid: true,
          orderId: existing.id,
          status: existing.status,
          dailyOrderNumber: existing.daily_order_number ?? null,
          dailyOrderDate: existing.daily_order_date ?? null,
        },
        { status: 409 }
      );
    }

    if (existing.status === "cancelled") {
      return NextResponse.json(
        {
          error: "This order was cancelled and cannot be paid.",
          orderId: existing.id,
          status: existing.status,
        },
        { status: 409 }
      );
    }

    if (existing.status === "failed") {
      if (existing.razorpay_order_id) {
        try {
          const ordersApi = razorpay.orders as unknown as {
            fetchPayments?: (rzpOrderId: string) => Promise<{
              items?: Array<{ id?: string; status?: string; currency?: string; amount?: number }>;
            }>;
          };
          if (typeof ordersApi?.fetchPayments === "function") {
            const paymentsRes = await withRazorpayTimeout(
              ordersApi.fetchPayments(existing.razorpay_order_id),
              "orders.fetchPayments",
              4000
            );
            const captured = paymentsRes?.items?.find(
              (p) =>
                p?.status === "captured" &&
                p?.id &&
                (!p.currency || p.currency === "INR") &&
                p.amount === existing.amount_paise
            );
            if (captured?.id) {
              return NextResponse.json(
                {
                  error:
                    "Payment for this order was already captured at Razorpay. Please check order tracking instead of paying again.",
                  paymentAlreadyCaptured: true,
                  orderId: existing.id,
                  status: existing.status,
                },
                { status: 409 }
              );
            }
          }
        } catch {
          // If Razorpay check fails, still do not issue a new checkout session for the failed request ID.
        }
      }
      return NextResponse.json(
        { error: "Previous order attempt failed. Please retry checkout.", orderId: existing.id },
        { status: 502 }
      );
    }

    if (existing.razorpay_order_id) {
      return NextResponse.json({
        orderId: existing.id,
        razorpayOrderId: existing.razorpay_order_id,
        razorpayKeyId: credentials.keyId,
        amountPaise: existing.amount_paise,
        priceBreakdown: price,
      });
    }

    return null;
  };

  if (clientRequestId) {
    const existing = existingResult;
    if (existing) {
      const immediate = await resolveExistingOrderSnapshot(existing);
      if (immediate) return immediate;

      // Sibling request is creating the Razorpay order — wait briefly before returning 409
      // (or resuming after an earlier >8s timeout left the pending row without a Razorpay order).
      let latestPending: ExistingOrderSnapshot | null = existing;
      for (let attempt = 0; attempt < 6; attempt++) {
        await new Promise((r) => setTimeout(r, 150));
        const polled = await findExistingByRequestId();
        if (polled) {
          latestPending = polled;
          const resolved = await resolveExistingOrderSnapshot(polled);
          if (resolved) return resolved;
        }
      }

      if (latestPending?.status === "pending_payment" && !latestPending.razorpay_order_id && latestPending.created_at) {
        const ageMs = Date.now() - Date.parse(latestPending.created_at);
        if (Number.isFinite(ageMs) && ageMs >= 8000) {
          return createRazorpayOrderWithRecovery(latestPending.id);
        }
      }

      return NextResponse.json(
        {
          error: "Order creation is already in progress. Please wait a moment and retry.",
          orderId: latestPending?.id ?? existing.id,
          retryable: true,
        },
        { status: 409 }
      );
    }
  }

  // Create our internal order row first (status: pending_payment) so we
  // have a stable internal order id to reconcile against, regardless of
  // what happens with Razorpay next.
  const baseOrderInsert = {
    shop_id: shopId,
    student_id: user.id,
    document_id: documentId,
    print_options: {
      ...printOptions,
      ...(serializedItems ? { documents: serializedItems } : {}),
      priceSnapshot: {
        baseAmountPaise: isMulti ? price.subtotalPaise : price.baseAmountPaise,
        paperThicknessAmountPaise: isMulti ? 0 : price.paperThicknessAmountPaise,
        bindingAmountPaise: isMulti ? 0 : price.bindingAmountPaise,
        laminationAmountPaise: isMulti ? 0 : price.laminationAmountPaise,
        passportPhotoAmountPaise: isMulti ? 0 : price.passportPhotoAmountPaise,
        transparentCoverAmountPaise: isMulti ? 0 : price.transparentCoverAmountPaise,
        pageNumberingAmountPaise: isMulti ? 0 : price.pageNumberingAmountPaise,
        highQualityAmountPaise: isMulti ? 0 : price.highQualityAmountPaise,
        urgentFeeAmountPaise: 0,
        subtotalPaise: price.subtotalPaise,
        platformFeePercentage: price.platformFeePercentage,
        platformFeePaise: price.platformFeePaise,
        totalAmountPaise: price.totalAmountPaise,
        pageCount: price.pageCount,
        effectivePages: price.effectivePages,
        lineItems: price.lineItems,
        ...(serializedItems ? { documents: serializedItems } : {}),
      },
    },
    amount_paise: price.totalAmountPaise,
    status: "pending_payment" as const,
    client_request_id: clientRequestId ?? null,
  };

  const expirationFields = { payment_expires_at: paymentExpiresAtIso };
  const billingFields = {
    subtotal_paise: price.subtotalPaise,
    platform_fee_percentage: price.platformFeePercentage,
    platform_fee_paise: price.platformFeePaise,
  };

  let { data: order, error: orderInsertError } = await supabase
    .from("orders")
    .insert({
      ...baseOrderInsert,
      ...expirationFields,
      ...billingFields,
    })
    .select("id")
    .single();

  if (orderInsertError?.code === "42703") {
    // Try preserving 0040 expiration column if 0041 billing columns are not migrated yet
    const try0040Only = await supabase
      .from("orders")
      .insert({ ...baseOrderInsert, ...expirationFields })
      .select("id")
      .single();
    order = try0040Only.data;
    orderInsertError = try0040Only.error;

    if (orderInsertError?.code === "42703") {
      // Try preserving 0041 billing columns if 0040 expiration column is not migrated yet
      const try0041Only = await supabase
        .from("orders")
        .insert({ ...baseOrderInsert, ...billingFields })
        .select("id")
        .single();
      order = try0041Only.data;
      orderInsertError = try0041Only.error;

      if (orderInsertError?.code === "42703") {
        // Pre-0040 & pre-0041 fallback (amount_paise & print_options.priceSnapshot remain intact)
        const fallbackInsert = await supabase
          .from("orders")
          .insert(baseOrderInsert)
          .select("id")
          .single();
        order = fallbackInsert.data;
        orderInsertError = fallbackInsert.error;
      }
    }
  }

  if (orderInsertError || !order) {
    if (orderInsertError?.code === "23505" && clientRequestId) {
      // Concurrent duplicate submission raced into INSERT; poll briefly for winning request's Razorpay order ID.
      let latest: ExistingOrderSnapshot | null = null;
      for (let attempt = 0; attempt < 8; attempt++) {
        const existing = await findExistingByRequestId();
        if (existing) {
          latest = existing;
          const resolved = await resolveExistingOrderSnapshot(existing);
          if (resolved) return resolved;
        }
        await new Promise((r) => setTimeout(r, 150));
      }

      latest = (await findExistingByRequestId()) ?? latest;
      if (latest) {
        const resolved = await resolveExistingOrderSnapshot(latest);
        if (resolved) return resolved;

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

  // Persist multi-document join rows when migration 0041 is present (ignore 42P01 pre-migration).
  if (serializedItems && serializedItems.length > 0) {
    try {
      await supabase.from("order_documents").insert(
        serializedItems.map((item) => ({
          order_id: order.id,
          document_id: item.documentId,
          position: item.position,
          page_count: item.pageCount,
          copies: item.copies,
          print_options: {
            color: item.color,
            sides: item.sides,
            paperSize: item.paperSize,
          },
          subtotal_paise: item.subtotalPaise,
        }))
      );
    } catch {
      // Ignore pre-0041 when order_documents table does not exist yet
    }
  }

  // Create the Razorpay order on the SHOP'S OWN account (and recover on timeout if created upstream).
  // Commission ledger rows are created in markOrderPaid() only after payment is confirmed,
  // so abandoned or failed pending_payment orders are never invoiced.
  return createRazorpayOrderWithRecovery(order.id);
}
