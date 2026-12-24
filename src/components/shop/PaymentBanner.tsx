"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { AlertCircle, ArrowRight } from "lucide-react";
import { createClient } from "@/lib/supabase/client";

export const PAYMENT_STATUS_CHANGED_EVENT = "yourprinter:payment-status-changed";

export function dispatchPaymentStatusChanged(shopId: string, status: string) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent(PAYMENT_STATUS_CHANGED_EVENT, { detail: { shopId, status } })
  );
}

export function PaymentBanner({ shopId: initialShopId }: { shopId?: string } = {}) {
  const pathname = usePathname();
  const [paymentStatus, setPaymentStatus] = useState<string>("active");
  const [resolvedId, setResolvedId] = useState<string | undefined>(initialShopId);

  const checkStatus = useCallback(async () => {
    try {
      let targetShopId = initialShopId;
      if (!targetShopId) {
        const supabase = createClient();
        const {
          data: { user },
        } = await supabase.auth.getUser();
        if (!user) return;

        const { data: shop } = await supabase
          .from("shops")
          .select("id")
          .eq("owner_id", user.id)
          .limit(1)
          .maybeSingle();
        if (!shop) return;
        targetShopId = shop.id;
      }

      setResolvedId(targetShopId);

      const res = await fetch(`/api/shops/${targetShopId}/payment-settings`, {
        cache: "no-store",
      });
      if (res.ok) {
        const data = await res.json();
        setPaymentStatus(typeof data.status === "string" ? data.status : "not_configured");
      }
    } catch (err) {
      console.error(err);
    }
  }, [initialShopId]);

  useEffect(() => {
    checkStatus();
  }, [checkStatus, pathname]);

  useEffect(() => {
    const handleStatusChange = (ev: Event) => {
      const detail = (ev as CustomEvent<{ shopId?: string; status?: string }>).detail;
      if (!detail?.status) {
        checkStatus();
        return;
      }
      if (!resolvedId || !detail.shopId || detail.shopId === resolvedId) {
        setPaymentStatus(detail.status);
      }
    };

    window.addEventListener(PAYMENT_STATUS_CHANGED_EVENT, handleStatusChange);
    return () => {
      window.removeEventListener(PAYMENT_STATUS_CHANGED_EVENT, handleStatusChange);
    };
  }, [checkStatus, resolvedId]);

  if (paymentStatus === "active") return null;

  const isDisabled = paymentStatus === "disabled";

  return (
    <div className="bg-rose-500 text-white px-4 py-3 flex flex-col md:flex-row items-center justify-center gap-3 w-full shadow-sm z-50 shrink-0">
      <div className="flex items-center gap-2">
        <AlertCircle className="w-5 h-5 shrink-0" />
        <span className="font-semibold text-sm md:text-base">
          {isDisabled ? "Online Payments Paused" : "Payment Setup Required"}
        </span>
      </div>
      <p className="text-rose-100 text-sm hidden md:block">
        {isDisabled
          ? "Students cannot place new orders until you re-enable online payments."
          : "Your shop cannot accept orders until you connect your Razorpay account."}
      </p>
      <Link
        href="/shop/settings/payment"
        className="flex items-center gap-1 bg-white text-rose-600 px-4 py-1.5 rounded-full text-xs font-bold hover:bg-rose-50 transition shadow-sm"
      >
        {isDisabled ? "Manage Payments" : "Connect Now"} <ArrowRight className="w-3 h-3" />
      </Link>
    </div>
  );
}
