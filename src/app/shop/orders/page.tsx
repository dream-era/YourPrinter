import React from "react";
import BusinessDashboardClient from "@/components/business/BusinessDashboardClient";
import { createClient } from "@/lib/supabase/server";
import { resolveUserShop } from "@/lib/auth/resolve-user-shop";
import { PaymentStatusWidget } from "@/components/shop/PaymentStatusWidget";

export const metadata = {
  title: "Orders | YourPrinter Shop",
  description: "Manage print shop orders",
};

export default async function BusinessOrdersPage() {
  const { shopId, isOwner, staffRole } = await resolveUserShop();
  const supabaseAuth = await createClient();

  let status: "pending" | "active" | "failed" | "not_configured" = "not_configured";
  let lastError: string | null = null;
  let webhookConfigured = false;

  if (isOwner) {
    const { data: settings } = await supabaseAuth
      .from('shop_payment_settings')
      .select('status, last_verification_error, razorpay_webhook_secret_enc')
      .eq('shop_id', shopId)
      .maybeSingle();

    status = (settings?.status as typeof status) || "not_configured";
    lastError = settings?.last_verification_error || null;
    webhookConfigured = !!settings?.razorpay_webhook_secret_enc;
  }

  return (
    <div className="flex flex-col flex-1 min-h-0">
      {isOwner && (
        <div className="px-4 sm:px-6 pt-4 sm:pt-6 shrink-0">
          <PaymentStatusWidget status={status} lastError={lastError} webhookConfigured={webhookConfigured} />
        </div>
      )}
      <div className="flex-1 min-h-0">
        <BusinessDashboardClient shopId={shopId} isOwner={isOwner} staffRole={staffRole} />
      </div>
    </div>
  );
}
