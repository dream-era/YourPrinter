"use client";

import React, { useState, useEffect, useMemo } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import { ArrowLeft, Loader2, X, Check, CreditCard, Building, AlertCircle } from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { formatBindingLabel } from "@/lib/validations/payment";
import {
  buildPrintOptionsPayload,
  parsePrintFlowParams,
  serializePrintFlowParams,
} from "@/lib/orders/print-options-params";
import PaymentReceiptCard from "@/components/customer/PaymentReceiptCard";
import {
  buildReceiptDataFromOrder,
  type ReceiptData,
} from "@/lib/receipt/generate-receipt-pdf";

declare global {
  interface Window {
    Razorpay: any;
  }
}

export default function PaymentClient() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const flow = useMemo(
    () => parsePrintFlowParams(new URLSearchParams(searchParams.toString())),
    [searchParams]
  );

  const shopId = flow.shopId;
  const documentId = flow.documentId;
  const fileName = flow.fileName;
  const pages = flow.pages;
  const copies = flow.copies;
  const colorMode = flow.colorMode;
  const duplex = flow.duplex;
  const binding = flow.binding;
  const paperSize = flow.paperSize;
  const lamination = flow.lamination;
  
  const [selectedMethod, setSelectedMethod] = useState<string>("gpay");
  const [isProcessing, setIsProcessing] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [scriptLoaded, setScriptLoaded] = useState(false);
  const [scriptError, setScriptError] = useState(false);
  const [confirmStatus, setConfirmStatus] = useState<string | null>(null);
  const [confirmError, setConfirmError] = useState<{ orderId: string; message: string } | null>(null);
  const [paymentNotice, setPaymentNotice] = useState<{
    type: "cancelled" | "failed";
    title: string;
    message: string;
  } | null>(null);
  const [clientRequestId, setClientRequestId] = useState<string>("");
  const [serverAmountPaise, setServerAmountPaise] = useState<number | null>(null);
  const [serverPages, setServerPages] = useState<number>(pages);
  const [isLoadingPrice, setIsLoadingPrice] = useState(true);
  const [priceError, setPriceError] = useState<string | null>(null);
  const [userPrefill, setUserPrefill] = useState<{ name?: string; email?: string; contact?: string }>({});
  const [confirmedReceipt, setConfirmedReceipt] = useState<ReceiptData | null>(null);

  const ACCEPTED_OR_LATER = ["accepted", "printing", "ready", "completed"];

  useEffect(() => {
    if (!shopId || !documentId) {
      toast.error("Missing shop or document. Please start from shop selection.");
      router.replace(shopId ? `/customer/upload?shopId=${shopId}` : "/customer/shops");
      return;
    }

    if (typeof window !== "undefined" && window.crypto?.randomUUID) {
      setClientRequestId(window.crypto.randomUUID());
    } else {
      setClientRequestId(Math.random().toString(36).substring(2) + Date.now().toString(36));
    }

    let active = true;
    const loadServerPriceAndProfile = async () => {
      setIsLoadingPrice(true);
      setPriceError(null);
      try {
        const supabase = createClient();
        const [priceRes, authRes, profileRes] = await Promise.all([
          fetch("/api/pricing/calculate", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              shopId,
              documentId,
              printOptions: buildPrintOptionsPayload(flow),
            }),
          }),
          supabase.auth.getUser(),
          fetch("/api/profile"),
        ]);

        const priceData = await priceRes.json().catch(() => ({}));
        if (!priceRes.ok) {
          if (active) setPriceError(priceData.error || "Unable to verify order total");
        } else if (active) {
          setServerAmountPaise(priceData.totalAmountPaise);
          if (priceData.pageCount) setServerPages(priceData.pageCount);
        }

        const profileData = profileRes.ok ? await profileRes.json().catch(() => ({})) : {};
        const authUser = authRes?.data?.user;
        if (active) {
          setUserPrefill({
            name: profileData?.profile?.full_name || authUser?.user_metadata?.full_name || undefined,
            email: authUser?.email || undefined,
            contact: profileData?.profile?.phone || authUser?.phone || undefined,
          });
        }
      } catch {
        if (active) setPriceError("Failed to verify order price from server.");
      } finally {
        if (active) setIsLoadingPrice(false);
      }
    };

    loadServerPriceAndProfile();
    return () => {
      active = false;
    };
  }, [shopId, documentId, flow, router]);

  const pollForConfirmation = async (orderId: string): Promise<boolean> => {
    const maxDurationMs = 30000;
    const intervalMs = 2500;
    const start = Date.now();

    while (Date.now() - start < maxDurationMs) {
      await new Promise((res) => setTimeout(res, intervalMs));
      try {
        const res = await fetch(`/api/orders/${orderId}`);
        if (res.ok) {
          const json = await res.json();
          if (json.order && ACCEPTED_OR_LATER.includes(json.order.status)) {
            return true;
          }
        }
      } catch {
        // Continue polling
      }
    }
    return false;
  };

  const methodLabels: Record<string, string> = {
    gpay: "UPI (Google Pay)",
    phonepe: "UPI (PhonePe)",
    paytm: "UPI (Paytm)",
    upi_qr: "UPI ID / QR",
    card: "Card (Razorpay)",
    netbanking: "Net Banking (Razorpay)",
  };

  const loadAndShowReceipt = async (
    orderId: string,
    fallbackDailyOrderNumber?: string | null,
    fallbackPaymentId?: string | null,
    fallbackRazorpayOrderId?: string | null
  ) => {
    const label = methodLabels[selectedMethod] || "Razorpay (Online)";
    try {
      const res = await fetch(`/api/orders/${orderId}`);
      if (res.ok) {
        const json = await res.json();
        if (json.order) {
          const patched = {
            ...json.order,
            daily_order_number:
              json.order.daily_order_number || fallbackDailyOrderNumber || undefined,
          };
          setConfirmedReceipt(buildReceiptDataFromOrder(patched, label));
          setConfirmStatus(null);
          return;
        }
      }
    } catch {
      // Fallback receipt construction if fetch fails after verified confirmation
    }

    setConfirmedReceipt(
      buildReceiptDataFromOrder(
        {
          id: orderId,
          daily_order_number: fallbackDailyOrderNumber || undefined,
          status: "accepted",
          amount_paise: serverAmountPaise ?? 0,
          paid_at: new Date().toISOString(),
          razorpay_payment_id: fallbackPaymentId || null,
          razorpay_order_id: fallbackRazorpayOrderId || null,
          print_options: {
            color: colorMode,
            sides: duplex ? "double" : "single",
            paper_size: paperSize,
            ...(flow.paperThickness ? { paperThickness: flow.paperThickness } : {}),
            binding,
            ...(binding === "spiral" ? { spiralColor: flow.spiralColor } : {}),
            lamination,
            copies,
            pages: serverPages,
          },
          document: {
            original_filename: fileName,
            page_count: serverPages,
          },
          shop: {
            name: "Print Shop",
          },
        },
        label
      )
    );
    setConfirmStatus(null);
  };

  const handleRetryConfirmation = async (orderId: string) => {
    setConfirmStatus("Re-checking payment confirmation...");
    try {
      const recRes = await fetch(`/api/orders/${orderId}/reconcile`, { method: "POST" });
      if (recRes.ok) {
        const recData = await recRes.json();
        if (ACCEPTED_OR_LATER.includes(recData.status)) {
          toast.success("Payment confirmed!");
          await loadAndShowReceipt(orderId, recData.dailyOrderNumber);
          return;
        }
      }
    } catch {
      // fallback to poll
    }

    const confirmed = await pollForConfirmation(orderId);
    if (confirmed) {
      toast.success("Payment confirmed!");
      await loadAndShowReceipt(orderId);
    } else {
      setConfirmStatus(null);
      toast.error("Order not yet confirmed. Please check order tracking or visit the counter.");
    }
  };

  useEffect(() => {
    if (!paymentNotice) return;
    const timer = setTimeout(() => {
      setPaymentNotice(null);
    }, 4500);
    return () => clearTimeout(timer);
  }, [paymentNotice]);

  useEffect(() => {
    if (typeof window !== "undefined" && window.Razorpay) {
      setScriptLoaded(true);
      return;
    }
    const existing = document.querySelector('script[src="https://checkout.razorpay.com/v1/checkout.js"]');
    if (existing) {
      existing.addEventListener("load", () => setScriptLoaded(true));
      existing.addEventListener("error", () => setScriptError(true));
      return;
    }
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.async = true;
    script.onload = () => setScriptLoaded(true);
    script.onerror = () => setScriptError(true);
    document.body.appendChild(script);
  }, []);

  const totalAmount = serverAmountPaise !== null ? serverAmountPaise / 100 : 0;

  const handlePayment = async () => {
    if (isProcessing || confirmStatus || isLoadingPrice || serverAmountPaise === null) {
      return;
    }

    if (!shopId || !documentId) {
      toast.error("Missing shop or document details.");
      return;
    }

    if (!selectedMethod) {
      toast.error("Please select a payment method");
      return;
    }

    if (scriptError || (!scriptLoaded && !window.Razorpay)) {
      toast.error("Razorpay payment SDK is still loading or blocked. Please check your connection and try again.");
      return;
    }

    setIsProcessing(true);
    setConfirmError(null);
    setPaymentNotice(null);

    const makeUuid = () =>
      typeof window !== "undefined" && window.crypto?.randomUUID
        ? window.crypto.randomUUID()
        : `${Math.random().toString(36).substring(2)}-${Date.now().toString(36)}`;

    let activeRequestId = clientRequestId || makeUuid();
    if (!clientRequestId) setClientRequestId(activeRequestId);

    try {
      // 1. Create (or reuse existing eligible) Order on Backend with Idempotency Key
      let res = await fetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shopId,
          documentId,
          clientRequestId: activeRequestId,
          printOptions: buildPrintOptionsPayload(flow),
        }),
      });

      // If previous attempt reached terminal 'failed', allocate one fresh request ID and retry cleanly;
      // otherwise pending_payment orders reuse the exact same order without duplicate creation.
      if (res.status === 502) {
        activeRequestId = makeUuid();
        setClientRequestId(activeRequestId);
        res = await fetch("/api/orders", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            shopId,
            documentId,
            clientRequestId: activeRequestId,
            printOptions: buildPrintOptionsPayload(flow),
          }),
        });
      }

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to create order");
      }

      if (typeof data.amountPaise === "number") {
        setServerAmountPaise(data.amountPaise);
      }

      // 2. Open Razorpay Checkout
      const options = {
        key: data.razorpayKeyId || "",
        amount: data.amountPaise,
        currency: "INR",
        name: "YourPrinter",
        description: `Printing ${fileName}`,
        order_id: data.razorpayOrderId,
        theme: { color: "#2563EB" },
        handler: async function (response: any) {
          setIsProcessing(false);
          setConfirmStatus("Payment received, confirming...");
          setConfirmError(null);

          // 3a. Verify Payment
          let isAccepted = false;
          let verifiedDailyNumber: string | null = null;
          try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 10000);

            const verifyRes = await fetch("/api/payments/verify", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              signal: controller.signal,
              body: JSON.stringify({
                orderId: data.orderId,
                razorpayOrderId: response.razorpay_order_id,
                razorpayPaymentId: response.razorpay_payment_id,
                razorpaySignature: response.razorpay_signature,
              }),
            });
            clearTimeout(timeoutId);

            if (verifyRes.ok) {
              const verifyData = await verifyRes.json();
              if (ACCEPTED_OR_LATER.includes(verifyData.status)) {
                isAccepted = true;
                verifiedDailyNumber = verifyData.dailyOrderNumber || null;
              }
            }
          } catch {
            // verify failed or timed out, proceed to reconcile
          }

          if (isAccepted) {
            toast.success("Payment Successful!");
            await loadAndShowReceipt(
              data.orderId,
              verifiedDailyNumber,
              response.razorpay_payment_id,
              response.razorpay_order_id
            );
            return;
          }

          // 3b. If verify failed or timed out, call reconcile
          try {
            const recRes = await fetch(`/api/orders/${data.orderId}/reconcile`, {
              method: "POST",
            });
            if (recRes.ok) {
              const recData = await recRes.json();
              if (ACCEPTED_OR_LATER.includes(recData.status)) {
                toast.success("Payment Successful!");
                await loadAndShowReceipt(
                  data.orderId,
                  recData.dailyOrderNumber,
                  response.razorpay_payment_id,
                  response.razorpay_order_id
                );
                return;
              }
            }
          } catch {
            // reconcile failed, proceed to poll
          }

          // 3c. Poll GET /api/orders/[id] for up to ~30s
          const confirmed = await pollForConfirmation(data.orderId);
          if (confirmed) {
            toast.success("Payment Successful!");
            await loadAndShowReceipt(
              data.orderId,
              null,
              response.razorpay_payment_id,
              response.razorpay_order_id
            );
          } else {
            setConfirmStatus(null);
            setConfirmError({
              orderId: data.orderId,
              message: "Payment was processed, but order confirmation timed out. You can check order tracking or retry confirmation below.",
            });
          }
        },
        ...(Object.values(userPrefill).some(Boolean) ? { prefill: userPrefill } : {}),
        modal: {
          ondismiss: function () {
            setIsProcessing(false);
            setPaymentNotice({
              type: "cancelled",
              title: "Payment Cancelled",
              message: "Your document and print options are still saved. You can retry payment or go back.",
            });
          },
        },
      };

      const paymentObject = new window.Razorpay(options);
      paymentObject.on("payment.failed", function (resp: any) {
        setIsProcessing(false);
        setPaymentNotice({
          type: "failed",
          title: "Payment Failed",
          message: resp?.error?.description || "Payment was not completed. Please try again.",
        });
      });
      paymentObject.open();
    } catch (error: any) {
      toast.error(error.message || "Something went wrong.");
      setIsProcessing(false);
    }
  };

  const paymentMethods = [
    { id: "gpay", label: "GPay", type: "upi" },
    { id: "phonepe", label: "PhonePe", type: "upi" },
    { id: "paytm", label: "Paytm", type: "upi" },
    { id: "upi_qr", label: "UPI ID / QR", type: "upi" },
  ] as const;

  const renderPaymentMethodIcon = (id: (typeof paymentMethods)[number]["id"]) => {
    switch (id) {
      case "gpay":
        return (
          <div className="w-9 h-9 rounded-xl bg-white border border-slate-200 flex items-center justify-center shrink-0 shadow-2xs">
            <svg className="w-5 h-5" viewBox="0 0 24 24" aria-hidden="true">
              <path fill="#4285F4" d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z" />
              <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z" />
              <path fill="#FBBC05" d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z" />
              <path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z" />
            </svg>
          </div>
        );
      case "phonepe":
        return (
          <div className="w-9 h-9 rounded-xl bg-[#5F259F] flex items-center justify-center shrink-0">
            <span className="text-white font-extrabold text-sm tracking-tight">Pe</span>
          </div>
        );
      case "paytm":
        return (
          <div className="w-9 h-9 rounded-xl bg-[#00BAF2]/12 border border-[#002970]/15 flex items-center justify-center shrink-0">
            <span className="font-extrabold text-[10px] tracking-tight">
              <span className="text-[#002970]">Pay</span>
              <span className="text-[#00BAF2]">tm</span>
            </span>
          </div>
        );
      case "upi_qr":
        return (
          <div className="w-9 h-9 bg-slate-100 rounded-xl flex items-center justify-center shrink-0">
            <svg className="w-5 h-5 text-slate-600" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="3" y="3" width="7" height="7" rx="1" />
              <rect x="14" y="3" width="7" height="7" rx="1" />
              <rect x="3" y="14" width="7" height="7" rx="1" />
              <path d="M14 14h3v3h-3zM19 14h2v2h-2zM14 19h2v2h-2zM18 18h3v3h-3z" />
            </svg>
          </div>
        );
    }
  };

  if (confirmedReceipt) {
    return (
      <PaymentReceiptCard
        receipt={confirmedReceipt}
        onViewOrder={() => router.push(`/customer/order/${confirmedReceipt.orderId}`)}
      />
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 pb-[120px] font-sans relative">
      {/* Header */}
      <header className="bg-slate-50 px-4 pt-6 pb-4 flex items-center sticky top-0 z-40 max-w-3xl mx-auto w-full">
        <button 
          type="button"
          aria-label="Back to review"
          onClick={() => {
            const params = serializePrintFlowParams({
              ...flow,
              pages: serverPages,
            });
            router.replace(`/customer/review?${params.toString()}`);
          }}
          className="w-10 h-10 flex items-center justify-center rounded-full hover:bg-slate-200 transition -ml-2"
        >
          <ArrowLeft className="w-6 h-6 text-slate-900" />
        </button>
        <h1 className="text-xl font-bold text-slate-900 ml-2">Payment</h1>
      </header>

      <div className="px-5 space-y-6 max-w-3xl mx-auto w-full">
        {/* Compact, non-blocking transient notice for cancelled/failed Razorpay checkout */}
        <AnimatePresence>
          {paymentNotice && (
            <motion.div
              role="status"
              aria-live="polite"
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              className={`rounded-2xl border px-4 py-3 flex items-start justify-between gap-3 shadow-xs ${
                paymentNotice.type === "failed"
                  ? "bg-red-50 border-red-200 text-red-900"
                  : "bg-amber-50 border-amber-200 text-amber-950"
              }`}
            >
              <div className="flex items-start gap-2.5 min-w-0">
                <AlertCircle
                  className={`w-4 h-4 shrink-0 mt-0.5 ${
                    paymentNotice.type === "failed" ? "text-red-600" : "text-amber-600"
                  }`}
                />
                <div className="min-w-0">
                  <p className="text-xs sm:text-sm font-bold leading-snug">{paymentNotice.title}</p>
                  <p className="text-xs opacity-90 mt-0.5 leading-snug">{paymentNotice.message}</p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Dismiss payment notification"
                onClick={() => setPaymentNotice(null)}
                className="min-w-[36px] min-h-[36px] -mr-1 -mt-1 rounded-full hover:bg-black/5 flex items-center justify-center shrink-0 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Total Amount Card */}
        <div className="bg-[#F8FAFC] border border-slate-200 rounded-3xl p-6 flex flex-col justify-between shadow-sm">
          <p className="text-slate-500 text-sm font-medium mb-1">Total Amount</p>
          {isLoadingPrice ? (
            <div className="flex items-center gap-2 text-slate-500 py-2">
              <Loader2 className="w-5 h-5 animate-spin text-blue-600" />
              <span className="text-sm font-medium">Loading verified total...</span>
            </div>
          ) : priceError ? (
            <div className="flex items-center gap-2 text-red-600 text-sm font-semibold py-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{priceError}</span>
            </div>
          ) : (
            <div className="flex items-end justify-between">
              <h2 className="text-4xl font-extrabold text-slate-900">₹{totalAmount.toFixed(2)}</h2>
              <button 
                onClick={() => setShowDetails(true)}
                className="text-blue-600 text-sm font-bold hover:underline mb-1"
              >
                View Details
              </button>
            </div>
          )}
        </div>

        {/* UPI Payment Methods */}
        <div className="bg-white rounded-3xl shadow-sm border border-slate-100 overflow-hidden">
          {paymentMethods.map((method, index) => {
            const isSelected = selectedMethod === method.id;
            return (
              <div 
                key={method.id}
                onClick={() => setSelectedMethod(method.id)}
                className={`flex items-center justify-between p-5 cursor-pointer transition-colors ${
                  index !== paymentMethods.length - 1 ? "border-b border-slate-100" : ""
                } ${isSelected ? "bg-blue-50/50" : "hover:bg-slate-50"}`}
              >
                <div className="flex items-center gap-4">
                  {renderPaymentMethodIcon(method.id)}
                  <span className="font-semibold text-slate-800">{method.label}</span>
                </div>
                <div className={`w-6 h-6 rounded-full border-2 flex items-center justify-center transition-colors ${
                  isSelected ? "border-blue-600 bg-blue-600" : "border-slate-300"
                }`}>
                  {isSelected && <Check className="w-4 h-4 text-white" strokeWidth={3} />}
                </div>
              </div>
            );
          })}
        </div>

        {/* Other Methods */}
        <div>
          <h3 className="text-[15px] font-bold text-slate-900 mb-3 ml-1">Other Methods</h3>
          <div className="bg-white rounded-3xl shadow-sm border border-slate-100 overflow-hidden">
            
            <div 
              onClick={() => setSelectedMethod("card")}
              className={`flex items-center justify-between p-5 cursor-pointer border-b border-slate-100 transition-colors ${selectedMethod === 'card' ? 'bg-blue-50/50' : 'hover:bg-slate-50'}`}
            >
              <div className="flex items-center gap-4">
                <CreditCard className="w-6 h-6 text-slate-500" />
                <span className="font-semibold text-slate-800">Card</span>
              </div>
              <svg className="w-5 h-5 text-slate-400" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 5l7 7-7 7"></path></svg>
            </div>

            <div 
              onClick={() => setSelectedMethod("netbanking")}
              className={`flex items-center justify-between p-5 cursor-pointer transition-colors ${selectedMethod === 'netbanking' ? 'bg-blue-50/50' : 'hover:bg-slate-50'}`}
            >
              <div className="flex items-center gap-4">
                <Building className="w-6 h-6 text-slate-500" />
                <span className="font-semibold text-slate-800">Net Banking</span>
              </div>
              <svg className="w-5 h-5 text-slate-400" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 5l7 7-7 7"></path></svg>
            </div>

          </div>
        </div>

        {/* Secured By */}
        <div className="flex items-center justify-center gap-2 mt-8 pb-4 opacity-70">
          <span className="text-sm font-medium text-slate-500">Secured by</span>
          <div className="flex items-center gap-1 font-bold text-[#0A2540] text-lg tracking-tighter">
            <span className="w-0.5 h-4 bg-blue-600 rotate-12 -mr-0.5"></span>
            Razorpay
          </div>
        </div>
      </div>

      {/* Confirmation Progress Overlay */}
      <AnimatePresence>
        {confirmStatus && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4"
          >
            <div className="bg-white rounded-3xl p-8 max-w-sm w-full text-center shadow-2xl flex flex-col items-center">
              <Loader2 className="w-12 h-12 text-blue-600 animate-spin mb-4" />
              <h3 className="text-lg font-bold text-slate-900 mb-2">Processing Order</h3>
              <p className="text-sm text-slate-600">{confirmStatus}</p>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Confirmation Timeout / Error Card */}
      <AnimatePresence>
        {confirmError && (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 20 }}
            className="fixed inset-x-4 lg:left-[272px] bottom-24 max-w-md mx-auto bg-amber-50 border border-amber-200 rounded-3xl p-5 shadow-2xl z-40"
          >
            <div className="flex items-start gap-3">
              <div className="w-8 h-8 rounded-full bg-amber-100 flex items-center justify-center shrink-0 text-amber-600 font-bold">
                !
              </div>
              <div className="flex-1">
                <h4 className="font-bold text-amber-900 text-sm">Payment Confirmation Delayed</h4>
                <p className="text-xs text-amber-800 mt-1">{confirmError.message}</p>
                <div className="flex gap-2 mt-3">
                  <button
                    onClick={() => handleRetryConfirmation(confirmError.orderId)}
                    className="px-4 py-2 bg-amber-600 text-white rounded-xl text-xs font-bold hover:bg-amber-700 transition"
                  >
                    Retry Confirmation
                  </button>
                  <button
                    onClick={() => router.push(`/customer/order/${confirmError.orderId}`)}
                    className="px-4 py-2 bg-white border border-amber-300 text-amber-900 rounded-xl text-xs font-bold hover:bg-amber-100 transition"
                  >
                    Go to Tracking
                  </button>
                </div>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Floating Pay Button */}
      <div className="fixed bottom-0 left-0 lg:left-[256px] right-0 bg-white/95 backdrop-blur-md border-t border-slate-100 pb-[max(1rem,env(safe-area-inset-bottom))] z-40 p-4 shadow-[0_-10px_40px_rgba(0,0,0,0.05)]">
        <div className="max-w-3xl mx-auto">
          <motion.button 
            whileTap={{ scale: 0.98 }}
            onClick={handlePayment}
            disabled={isProcessing || !!confirmStatus || isLoadingPrice || serverAmountPaise === null || !!priceError}
            className="w-full bg-blue-600 text-white font-bold text-lg py-4 rounded-[20px] shadow-xl hover:bg-blue-700 transition-colors flex items-center justify-center gap-2 disabled:opacity-70 disabled:cursor-not-allowed"
          >
            {isProcessing || confirmStatus ? (
              <>
                <Loader2 className="w-5 h-5 animate-spin" />
                <span>{confirmStatus || "Processing..."}</span>
              </>
            ) : isLoadingPrice ? (
              <>
                <Loader2 className="w-5 h-5 animate-spin" />
                <span>Verifying price...</span>
              </>
            ) : (
              `Pay ₹${totalAmount.toFixed(2)}`
            )}
          </motion.button>
        </div>
      </div>

      {/* Bottom Sheet for Details */}
      <AnimatePresence>
        {showDetails && (
          <>
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowDetails(false)}
              className="fixed inset-0 bg-black/40 z-50 backdrop-blur-sm"
            />
            <motion.div 
              initial={{ y: "100%" }}
              animate={{ y: 0 }}
              exit={{ y: "100%" }}
              transition={{ type: "spring", damping: 25, stiffness: 200 }}
              className="fixed bottom-0 left-0 right-0 md:left-1/2 md:-translate-x-1/2 md:max-w-2xl bg-white rounded-t-3xl z-50 p-6 pb-safe shadow-2xl"
            >
              <div className="flex items-center justify-between mb-6">
                <h3 className="text-xl font-bold text-slate-900">Order Details</h3>
                <button 
                  onClick={() => setShowDetails(false)}
                  className="w-8 h-8 bg-slate-100 rounded-full flex items-center justify-center text-slate-500"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="space-y-4 mb-8">
                <div className="flex justify-between border-b border-slate-100 pb-3">
                  <span className="text-slate-500">File Name</span>
                  <span className="font-semibold text-slate-900 truncate max-w-[200px]">{fileName}</span>
                </div>
                <div className="flex justify-between border-b border-slate-100 pb-3">
                  <span className="text-slate-500">Total Pages</span>
                  <span className="font-semibold text-slate-900">{serverPages}</span>
                </div>
                <div className="flex justify-between border-b border-slate-100 pb-3">
                  <span className="text-slate-500">Copies</span>
                  <span className="font-semibold text-slate-900">{copies}</span>
                </div>
                <div className="flex justify-between border-b border-slate-100 pb-3">
                  <span className="text-slate-500">Color Mode</span>
                  <span className="font-semibold text-slate-900 uppercase">{colorMode}</span>
                </div>
                <div className="flex justify-between border-b border-slate-100 pb-3">
                  <span className="text-slate-500">Print Sides</span>
                  <span className="font-semibold text-slate-900">{duplex ? "Double Sided" : "Single Sided"}</span>
                </div>
                <div className="flex justify-between border-b border-slate-100 pb-3">
                  <span className="text-slate-500">Paper Size</span>
                  <span className="font-semibold text-slate-900 uppercase">{paperSize}</span>
                </div>
                <div className="flex justify-between border-b border-slate-100 pb-3">
                  <span className="text-slate-500">Spiral Binding</span>
                  <span className="font-semibold text-slate-900">
                    {binding === "spiral"
                      ? `Yes (${flow.spiralColor || "Black"})`
                      : binding !== "none"
                      ? formatBindingLabel(binding)
                      : "No"}
                  </span>
                </div>
                {lamination && (
                  <div className="flex justify-between border-b border-slate-100 pb-3">
                    <span className="text-slate-500">Lamination</span>
                    <span className="font-semibold text-slate-900">
                      {flow.laminationSize} &times; {flow.laminationQuantity}
                    </span>
                  </div>
                )}
                {flow.passportPhoto && (
                  <div className="flex justify-between border-b border-slate-100 pb-3">
                    <span className="text-slate-500">Passport Photo</span>
                    <span className="font-semibold text-slate-900">
                      {flow.passportPhotoPackageLabel || "Pack"} &times; {flow.passportPhotoQuantity}
                    </span>
                  </div>
                )}
                {flow.transparentCover && (
                  <div className="flex justify-between border-b border-slate-100 pb-3">
                    <span className="text-slate-500">Transparent Cover</span>
                    <span className="font-semibold text-slate-900">
                      &times; {flow.transparentCoverQuantity}
                    </span>
                  </div>
                )}
                {flow.pageNumbering && (
                  <div className="flex justify-between border-b border-slate-100 pb-3">
                    <span className="text-slate-500">Page Numbering</span>
                    <span className="font-semibold text-slate-900">Enabled</span>
                  </div>
                )}
                <div className="flex justify-between pt-2">
                  <span className="font-bold text-slate-900 text-lg">Total</span>
                  <span className="font-bold text-blue-600 text-lg">₹{totalAmount.toFixed(2)}</span>
                </div>
              </div>

              <button 
                onClick={() => setShowDetails(false)}
                className="w-full bg-slate-900 text-white font-bold py-4 rounded-[20px]"
              >
                Close
              </button>
            </motion.div>
          </>
        )}
      </AnimatePresence>

    </div>
  );
}
