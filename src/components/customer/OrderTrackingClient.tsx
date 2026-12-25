"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { createClient } from "@/lib/supabase/client";
import {
  fetchWithTimeout,
  getNetworkErrorMessage,
  isAbortError,
} from "@/lib/net/fetch-with-timeout";
import {
  ArrowLeft, Share, Users, CheckCircle2,
  Map, Phone, MessageCircle, AlertTriangle,
  FileText, ChevronDown, ChevronUp, RefreshCw, Heart, Download, Check, Loader2
} from "lucide-react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import OrderChat from "@/components/chat/OrderChat";
import { formatSimpleOrderLabel } from "@/lib/orders/order-number";
import {
  buildReceiptDataFromOrder,
  downloadReceiptPdf,
} from "@/lib/receipt/generate-receipt-pdf";

type OrderTrackingClientProps = {
  orderId: string;
};

export default function OrderTrackingClient({ orderId }: OrderTrackingClientProps) {
  const router = useRouter();
  const [order, setOrder] = useState<any>(null);
  const [queuePos, setQueuePos] = useState(1);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showSummary, setShowSummary] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showDisputeModal, setShowDisputeModal] = useState(false);
  const [disputeReason, setDisputeReason] = useState("");
  const [submittingDispute, setSubmittingDispute] = useState(false);
  const [downloadingReceipt, setDownloadingReceipt] = useState(false);
  const supabase = createClient();
  const confettiFired = useRef(false);
  const chatSectionRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(true);
  const inFlightFetchRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const lastFetchAtRef = useRef(0);
  const orderRef = useRef<any>(null);

  useEffect(() => {
    orderRef.current = order;
  }, [order]);

  const fetchOrder = useCallback(
    async ({
      isManualRefresh = false,
      showInitialLoader = false,
    }: {
      isManualRefresh?: boolean;
      showInitialLoader?: boolean;
    } = {}) => {
      if (inFlightFetchRef.current && !isManualRefresh) {
        return;
      }

      if (isManualRefresh && abortControllerRef.current) {
        abortControllerRef.current.abort();
      }

      const controller = new AbortController();
      abortControllerRef.current = controller;
      inFlightFetchRef.current = true;

      if (showInitialLoader && mountedRef.current) {
        setIsLoading(true);
        setError(null);
      }
      if (isManualRefresh && mountedRef.current) {
        setIsRefreshing(true);
      }

      try {
        const res = await fetchWithTimeout(`/api/orders/${orderId}`, {
          cache: "no-store",
          signal: controller.signal,
          timeoutMs: 10_000,
          timeoutMessage: "Order details took too long to load. Please retry.",
        });
        const data = await res.json().catch(() => ({}));
        if (!mountedRef.current || controller.signal.aborted) return;

        if (res.ok && data.order) {
          orderRef.current = data.order;
          lastFetchAtRef.current = Date.now();
          setOrder(data.order);
          setError(null);
        } else {
          const message =
            typeof data?.error === "string" && data.error.trim().length > 0
              ? data.error
              : "Failed to load order";
          if (!orderRef.current || showInitialLoader) {
            setError(message);
          } else if (isManualRefresh) {
            toast.error(message);
          }
        }
      } catch (err) {
        if (isAbortError(err) || !mountedRef.current) return;
        const message = getNetworkErrorMessage(
          err,
          "Unable to load order details right now."
        );
        if (!orderRef.current || showInitialLoader) {
          setError(message);
        } else if (isManualRefresh) {
          toast.error(message);
        }
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
        inFlightFetchRef.current = false;
        if (mountedRef.current) {
          setIsLoading(false);
          setIsRefreshing(false);
        }
      }
    },
    [orderId]
  );

  useEffect(() => {
    mountedRef.current = true;
    fetchOrder({ showInitialLoader: true });

    // Subscribe to realtime order updates
    const channel = supabase
      .channel(`order-tracking-${orderId}`)
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "orders",
          filter: `id=eq.${orderId}`,
        },
        (payload) => {
          if (!mountedRef.current) return;
          setOrder((prev: any) => (prev ? { ...prev, ...payload.new } : prev));
          fetchOrder();
        }
      )
      .subscribe((status) => {
        if (
          status === "SUBSCRIBED" &&
          mountedRef.current &&
          Date.now() - lastFetchAtRef.current > 2_000
        ) {
          fetchOrder();
        }
      });

    const handleResumeRecovery = () => {
      if (!mountedRef.current) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }
      if (Date.now() - lastFetchAtRef.current < 4_000) {
        return;
      }
      fetchOrder();
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleResumeRecovery);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("pageshow", handleResumeRecovery);
    }

    return () => {
      mountedRef.current = false;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      inFlightFetchRef.current = false;
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleResumeRecovery);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("pageshow", handleResumeRecovery);
      }
      supabase.removeChannel(channel);
    };
  }, [orderId, supabase, fetchOrder]);

  // Fire confetti when order becomes ready (dynamically loaded to slim initial bundle)
  const orderStatus = order?.status;
  useEffect(() => {
    if ((orderStatus === "ready" || orderStatus === "ready_for_pickup") && !confettiFired.current) {
      confettiFired.current = true;
      import("canvas-confetti")
        .then((mod) => {
          mod.default({
            particleCount: 100,
            spread: 70,
            origin: { y: 0.3 },
            colors: ["#22C55E", "#16A34A", "#4ADE80", "#DFFF3E"],
          });
        })
        .catch(() => {});
    }
  }, [orderStatus]);

  const stepReady = order && ["ready", "completed"].includes(order.status);

  if (isLoading) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] p-5 font-sans">
        <div className="max-w-lg mx-auto space-y-4 pt-3 animate-pulse">
          <div className="flex items-center justify-between">
            <div className="w-10 h-10 rounded-full bg-slate-200" />
            <div className="w-36 h-6 rounded-lg bg-slate-200" />
            <div className="w-10 h-10 rounded-full bg-slate-200" />
          </div>
          <div className="bg-white rounded-3xl border border-slate-100 p-6 space-y-4 shadow-sm">
            <div className="w-24 h-24 rounded-full bg-slate-100 mx-auto" />
            <div className="h-6 w-48 bg-slate-200 rounded-lg mx-auto" />
            <div className="h-4 w-64 bg-slate-100 rounded-lg mx-auto" />
          </div>
          <div className="bg-white rounded-3xl border border-slate-100 p-5 space-y-3 shadow-sm">
            <div className="h-4 w-32 bg-slate-200 rounded" />
            <div className="h-12 w-full bg-slate-100 rounded-xl" />
            <div className="h-12 w-full bg-slate-100 rounded-xl" />
          </div>
        </div>
      </div>
    );
  }

  if (error || !order) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-5 font-sans">
        <div className="w-full max-w-md bg-white rounded-3xl border border-slate-200 p-6 text-center shadow-sm space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-red-50 text-red-600 flex items-center justify-center mx-auto">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-lg font-extrabold text-slate-900">
              {error || "Order not found"}
            </h1>
            <p className="text-sm text-slate-500 mt-1">
              We could not load this order right now. Please check your orders list or retry.
            </p>
          </div>
          <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => fetchOrder({ showInitialLoader: true })}
              className="flex-1 min-h-[44px] rounded-2xl bg-[#2A5BE9] hover:bg-blue-700 text-white font-bold text-sm flex items-center justify-center gap-1.5"
            >
              <RefreshCw className="w-4 h-4" />
              Retry
            </button>
            <button
              type="button"
              onClick={() => router.replace("/customer/orders")}
              className="flex-1 min-h-[44px] rounded-2xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-bold text-sm"
            >
              My Orders
            </button>
            <button
              type="button"
              onClick={() => router.replace("/customer/shops")}
              className="flex-1 min-h-[44px] rounded-2xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-sm"
            >
              Dashboard
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Derived state
  const isCancelled = order.status === "cancelled";
  const isFailed = order.status === "failed";
  const isPendingPayment = order.status === "pending_payment";
  
  const stepReceived = ["accepted", "printing", "ready", "completed"].includes(order.status);
  const stepPrinting = ["printing", "ready", "completed"].includes(order.status);
  const stepCompleted = order.status === "completed";

  const formattedTime = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(order.created_at || order.createdAt));
  
  const handleShare = () => {
    if (navigator.share) {
      navigator.share({
        title: 'Track My Print Order',
        url: window.location.href,
      }).catch(console.error);
    } else {
      navigator.clipboard.writeText(window.location.href);
      alert("Link copied to clipboard!");
    }
  };

  const handleRefresh = async () => {
    await fetchOrder({ isManualRefresh: true });
  };

  const simpleLabel = formatSimpleOrderLabel({
    id: String(order.id || orderId),
    daily_order_number: order.daily_order_number,
    order_number: order.order_number || order.orderNumber,
    status: order.status,
  });
  const displayOrderTag = simpleLabel.isSequential
    ? `Order ${simpleLabel.label}`
    : `${simpleLabel.label} Order`;
  const isPaidOrder =
    Boolean(order.paid_at || order.razorpay_payment_id) ||
    ["accepted", "printing", "ready", "completed"].includes(order.status);

  const handleDownloadReceipt = async () => {
    setDownloadingReceipt(true);
    try {
      await downloadReceiptPdf(buildReceiptDataFromOrder(order));
    } catch {
      toast.error("Unable to generate receipt PDF");
    } finally {
      setDownloadingReceipt(false);
    }
  };

  const handleDirections = () => {
    const lat = order.shop?.latitude;
    const lng = order.shop?.longitude;
    const addr = order.shop?.address;
    if (typeof lat === "number" && typeof lng === "number" && (lat !== 0 || lng !== 0)) {
      window.open(`https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`, "_blank", "noopener,noreferrer");
    } else if (addr) {
      window.open(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(addr)}`, "_blank", "noopener,noreferrer");
    } else {
      toast.info("Shop location details are unavailable.");
    }
  };

  const handleCallShop = () => {
    const phone = order.shop?.contact_phone || order.shop?.phone;
    if (phone && phone !== "N/A") {
      window.location.href = `tel:${phone}`;
    } else {
      toast.info("Shop phone number is not available.");
    }
  };

  const handleChatSupport = () => {
    chatSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const handleOpenDispute = () => {
    if (!["ready", "completed"].includes(order.status)) {
      toast.info("Issues can be reported once the order is ready or completed. Contact the shop via chat below for active jobs.");
      return;
    }
    setShowDisputeModal(true);
  };

  const handleSubmitDispute = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = disputeReason.trim();
    if (trimmed.length < 10) {
      toast.error("Please describe the issue in at least 10 characters.");
      return;
    }
    setSubmittingDispute(true);
    try {
      const res = await fetch(`/api/orders/${orderId}/dispute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: trimmed }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json.error || "Failed to submit issue report");
      }
      toast.success("Issue reported! The shop has been notified.");
      setShowDisputeModal(false);
      setDisputeReason("");
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to submit issue report";
      toast.error(message);
    } finally {
      setSubmittingDispute(false);
    }
  };

  const getStatusBadge = () => {
    switch (order.status) {
      case "pending_payment":
      case "pending": return { text: "Pending Payment", color: "bg-yellow-100 text-yellow-800" };
      case "accepted": return { text: "Accepted", color: "bg-blue-100 text-[#2563EB]" };
      case "printing": return { text: "Printing", color: "bg-orange-100 text-orange-800" };
      case "ready": return { text: "Ready", color: "bg-green-100 text-green-700" };
      case "completed": return { text: "Completed", color: "bg-green-100 text-green-700" };
      case "cancelled": return { text: "Cancelled", color: "bg-red-100 text-red-700" };
      case "failed": return { text: "Payment Failed", color: "bg-red-100 text-red-700" };
      default: return { text: "Unknown", color: "bg-gray-100 text-gray-700" };
    }
  };
  
  const badge = getStatusBadge();

  // ----- RENDER READY FOR PICKUP STATE -----
  if (order.status === "ready") {
    return (
      <div className="min-h-screen bg-[#F8FAFC] text-slate-900 pb-20 font-sans">
        {/* Top App Bar */}
        <header className="sticky top-0 z-50 bg-[#F8FAFC]/90 backdrop-blur-xl border-b border-transparent shadow-sm">
          <div className="max-w-[650px] mx-auto px-4 h-16 flex items-center justify-between">
            <button onClick={() => router.replace("/customer/orders")} aria-label="Back to orders" className="p-2 -ml-2 rounded-full hover:bg-gray-100 transition-colors text-slate-800">
              <ArrowLeft className="w-6 h-6" />
            </button>
            <h1 className="text-lg font-bold text-slate-900">Order Status</h1>
            <div className="flex items-center gap-1 -mr-2">
              <button onClick={handleShare} className="p-2 rounded-full hover:bg-gray-100 transition-colors text-slate-700">
                <Share className="w-5 h-5" />
              </button>
              <button onClick={handleRefresh} className="p-2 rounded-full hover:bg-gray-100 transition-colors text-slate-700">
                <RefreshCw className={`w-5 h-5 ${isRefreshing ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>
        </header>

        <main className="max-w-[650px] mx-auto p-4 flex flex-col gap-5 pt-2">
          
          {/* Success Banner */}
          <motion.div 
            initial={{ opacity: 0, y: -40 }}
            animate={{ opacity: 1, y: 0 }}
            className="bg-[#16A34A] rounded-[24px] p-6 text-white shadow-[0_8px_30px_rgba(34,197,94,0.3)] relative overflow-hidden"
          >
            {/* Background elements to match the image */}
            <div className="absolute top-2 right-4 w-4 h-1 bg-[#DFFF3E] rotate-45 rounded-full opacity-80"></div>
            <div className="absolute bottom-4 right-8 w-3 h-1 bg-[#DFFF3E] -rotate-45 rounded-full opacity-80"></div>
            <div className="absolute top-6 right-20 w-3 h-3 bg-white/20 rotate-12 rounded-sm"></div>
            <div className="absolute bottom-6 left-2 w-3 h-3 bg-white/20 -rotate-12 rounded-sm"></div>

            <div className="flex items-center gap-4 relative z-10">
              <div className="w-14 h-14 bg-white/20 rounded-full flex items-center justify-center backdrop-blur-sm">
                <Check className="w-8 h-8 text-white" strokeWidth={3} />
              </div>
              <div>
                <h2 className="text-[22px] font-bold leading-tight">Your order is ready!</h2>
                <p className="text-white/90 text-[15px] font-medium mt-0.5">{displayOrderTag}</p>
              </div>
            </div>
          </motion.div>

          {/* Order Number & Counter Collection Card */}
          <motion.div
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ delay: 0.1 }}
            className="bg-white rounded-[24px] p-6 shadow-[0_4px_24px_rgb(0,0,0,0.04)] border border-gray-100/50 flex flex-col items-center text-center"
          >
            <div className="w-full flex items-center justify-between gap-3 mb-5 text-left">
              <div>
                <h2 className="text-2xl font-black text-slate-900 tracking-tight">Ready at Counter</h2>
                <p className="text-slate-500 text-sm font-medium mt-0.5">Today at {formattedTime}</p>
              </div>
              <span className="px-3 py-1 rounded-full bg-emerald-100 text-emerald-800 text-xs font-black uppercase tracking-wider shrink-0">
                {isPaidOrder ? "PAID" : order.status}
              </span>
            </div>

            <div className="w-full rounded-3xl bg-[#E9F0FF]/70 border-2 border-[#2A5BE9]/25 py-6 px-4 mb-5">
              <span className="block text-xs font-extrabold uppercase tracking-[0.2em] text-[#2A5BE9]">
                {simpleLabel.isSequential ? "ORDER NUMBER" : "ORDER STATUS"}
              </span>
              <span className="block text-6xl font-black text-slate-900 tracking-tight mt-1 leading-none">
                {simpleLabel.label}
              </span>
              <p className="text-xs text-slate-600 font-medium mt-3">
                Show this order number or your receipt at the {order.shop?.name || "shop"} counter to collect your printout.
              </p>
            </div>

            <div className="w-full rounded-2xl bg-slate-50 border border-slate-100 p-4 text-left space-y-2 text-sm mb-5">
              <div className="flex justify-between gap-3">
                <span className="text-slate-500">Printing Status</span>
                <span className="font-bold text-emerald-700">Ready for Collection</span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-slate-500">Document</span>
                <span className="font-bold text-slate-900 truncate max-w-[200px]">
                  {order.document?.original_filename || order.document?.fileName || "Document"}
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-slate-500">Pages &amp; Copies</span>
                <span className="font-semibold text-slate-900">
                  {order.document?.page_count || order.totalPages || 1} pages &middot; {order.print_options?.copies || order.copies || 1} copy
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-slate-500">Amount Paid</span>
                <span className="font-bold text-[#2A5BE9]">
                  ₹{order.amount_paise ? (order.amount_paise / 100).toFixed(2) : order.totalAmount}
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={handleDownloadReceipt}
              disabled={downloadingReceipt}
              className="w-full max-w-[300px] bg-[#2A5BE9] hover:bg-[#1f4cd9] text-white font-bold text-sm py-3.5 rounded-[16px] shadow-md shadow-[#2A5BE9]/20 transition-colors flex items-center justify-center gap-2 disabled:opacity-60"
            >
              {downloadingReceipt ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Download className="w-4 h-4" />
              )}
              Download Receipt (PDF)
            </button>
          </motion.div>

          {/* Thank You Card */}
          <motion.div 
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.2 }}
            className="bg-[#F0FDF4] rounded-[24px] p-5 shadow-sm border border-green-100/50 flex items-center gap-4"
          >
            <div className="w-12 h-12 bg-white rounded-full flex items-center justify-center border-2 border-green-200 shrink-0">
              <Heart className="w-6 h-6 text-[#16A34A]" fill="currentColor" />
            </div>
            <div>
              <h3 className="text-slate-900 font-bold text-lg leading-tight mb-0.5">Thank you!</h3>
              <p className="text-slate-600 text-[14px]">We hope you had a great experience.</p>
            </div>
          </motion.div>

          {/* Shop Details */}
          <div className="mt-2">
            <h3 className="font-bold text-[19px] text-slate-900 mb-4 ml-1">Shop Details</h3>
            <div className="bg-white rounded-[24px] p-5 shadow-[0_4px_24px_rgb(0,0,0,0.04)] border border-gray-100/50">
              <div className="flex gap-4 items-center mb-5">
                <div className="w-20 h-20 bg-gray-100 rounded-[18px] overflow-hidden shrink-0 border border-gray-200 relative">
                  {order.shop?.logo_url ? (
                    <img src={order.shop.logo_url} alt="Shop" className="w-full h-full object-cover" />
                  ) : (
                    <div className="w-full h-full bg-slate-200 flex items-center justify-center text-slate-400 font-bold text-xs">Shop</div>
                  )}
                  <div className="absolute inset-0 bg-black/10"></div>
                </div>
                <div>
                  <h4 className="font-bold text-slate-900 text-lg leading-tight">{order.shop?.name || "Print Shop"}</h4>
                  <p className="text-slate-500 text-[14px] mt-1 leading-snug pr-2">{order.shop?.address || "Print shop"}</p>
                </div>
              </div>
              
              <div className="flex gap-3 mt-2">
                <button onClick={handleDirections} className="flex-1 bg-white border-2 border-blue-100 text-[#2563EB] font-bold py-3 rounded-[16px] flex items-center justify-center gap-2 hover:bg-blue-50 transition-colors">
                  <Map className="w-4 h-4" /> Directions
                </button>
                <button onClick={handleCallShop} className="flex-1 bg-white border-2 border-gray-100 text-slate-700 font-bold py-3 rounded-[16px] flex items-center justify-center gap-2 hover:bg-gray-50 transition-colors">
                  <Phone className="w-4 h-4" /> Call Shop
                </button>
              </div>
            </div>
          </div>

          <div className="pb-10"></div>
        </main>
      </div>
    );
  }

  // ----- RENDER STANDARD TRACKING STATE (Pending, Processing, Completed, Cancelled) -----
  return (
    <div className="min-h-screen bg-[#F8FAFC] text-slate-900 pb-20 font-sans">
      
      {/* Top App Bar */}
      <header className="sticky top-0 z-50 bg-[#F8FAFC]/90 backdrop-blur-xl border-b border-transparent shadow-sm">
        <div className="max-w-[700px] mx-auto px-4 h-16 flex items-center justify-between">
          <button onClick={() => router.replace("/customer/orders")} aria-label="Back to orders" className="p-2 -ml-2 rounded-full hover:bg-gray-100 transition-colors text-slate-800">
            <ArrowLeft className="w-6 h-6" />
          </button>
          <h1 className="text-lg font-bold">Order Status</h1>
          <button onClick={handleShare} className="p-2 -mr-2 rounded-full hover:bg-gray-100 transition-colors text-slate-800">
            <Share className="w-6 h-6" />
          </button>
        </div>
      </header>

      <main className="max-w-3xl mx-auto p-4 flex flex-col gap-5">
        
        {/* Live Queue Banner */}
        <AnimatePresence mode="popLayout">
          {!isCancelled && !isFailed && !isPendingPayment && !stepCompleted && (
            <motion.div 
              initial={{ opacity: 0, y: -20, height: 0 }}
              animate={{ opacity: 1, y: 0, height: "auto" }}
              exit={{ opacity: 0, y: -20, height: 0 }}
              className="bg-gradient-to-r from-[#2563EB] to-blue-500 rounded-[24px] p-5 text-white shadow-md shadow-blue-500/20 flex items-center gap-4"
            >
              <div className="bg-white/20 p-3 rounded-2xl backdrop-blur-sm">
                <Users className="w-6 h-6 text-white" />
              </div>
              <div>
                <h2 className="text-lg font-bold">
                  {`Your order is ${queuePos}${queuePos === 1 ? 'st' : queuePos === 2 ? 'nd' : queuePos === 3 ? 'rd' : 'th'} in queue`}
                </h2>
                <p className="text-white/80 text-sm font-medium">
                  Updating in real-time
                </p>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Order Card */}
        <div className="bg-white rounded-[24px] p-6 shadow-[0_8px_30px_rgb(0,0,0,0.04)] border border-gray-100/50">
          <div className="flex items-start justify-between gap-3 mb-6">
            <div>
              <span className="block text-[11px] font-extrabold uppercase tracking-wider text-[#2A5BE9]">
                {simpleLabel.isSequential ? "Order Number" : "Order Status"}
              </span>
              <h2 className="text-3xl font-black text-slate-900 tracking-tight">
                {simpleLabel.isSequential ? simpleLabel.label : `${simpleLabel.label} Order`}
              </h2>
              <p className="text-slate-500 text-sm font-medium mt-1">
                {simpleLabel.isUnpaid
                  ? "Your #01, #02... counter number is assigned right after payment confirms."
                  : `Placed today at ${formattedTime}`}
              </p>
            </div>
            <div className="flex flex-col items-end gap-1.5">
              <motion.div
                key={badge.text}
                initial={{ scale: 0.8, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                className={`px-4 py-1.5 rounded-full text-sm font-bold ${badge.color}`}
              >
                {badge.text}
              </motion.div>
              {isPaidOrder && (
                <span className="px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-black uppercase tracking-wider">
                  PAID
                </span>
              )}
            </div>
          </div>

          {isPaidOrder && (
            <div className="mb-6">
              <button
                type="button"
                onClick={handleDownloadReceipt}
                disabled={downloadingReceipt}
                className="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-[#E9F0FF] text-[#2A5BE9] hover:bg-blue-100 font-bold text-xs inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-60"
              >
                {downloadingReceipt ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                Download Payment Receipt (PDF)
              </button>
            </div>
          )}

          {/* Timeline or Payment/Cancelled Status Card */}
          {isFailed ? (
            <div className="p-4 bg-red-50 text-red-700 rounded-2xl font-bold flex items-center gap-3">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              Payment failed or expired before completion. Place a new order from the shop page to retry.
            </div>
          ) : isPendingPayment ? (
            <div className="p-4 bg-amber-50 text-amber-800 rounded-2xl font-semibold text-sm flex items-center gap-3">
              <AlertTriangle className="w-5 h-5 shrink-0 text-amber-600" />
              Payment is still pending confirmation. If amount was debited, tap Refresh above in a few seconds.
            </div>
          ) : !isCancelled ? (
            <>
              {/* Desktop & Tablet Horizontal Progress Tracker */}
              <div className="hidden md:block mb-6">
                <div className="grid grid-cols-4 gap-3 relative">
                  {[
                    { key: "accepted", title: "Order Received", desc: "Confirmed by shop", done: stepReceived, active: order.status === "accepted" || order.status === "pending_payment" },
                    { key: "printing", title: "Printing", desc: order.status === "printing" ? "Currently printing" : stepReady ? "Print done" : "In queue", done: stepPrinting, active: order.status === "printing" },
                    { key: "ready", title: "Ready for Counter", desc: stepReady ? (simpleLabel.isSequential ? `Show Order ${simpleLabel.label}` : "Show Receipt at Counter") : "Pending finish", done: stepReady, active: order.status === "ready" },
                    { key: "completed", title: "Collected", desc: stepCompleted ? "Delivered" : "At counter", done: stepCompleted, active: order.status === "completed" },
                  ].map((stage, idx) => (
                    <div key={stage.key} className="relative flex flex-col items-center text-center">
                      {idx < 3 && (
                        <div
                          className={`absolute top-4 left-[calc(50%+16px)] right-[calc(-50%+16px)] h-0.5 ${
                            stage.done ? "bg-[#2A5BE9]" : "bg-slate-200"
                          }`}
                        />
                      )}
                      <div
                        className={`relative z-10 w-8 h-8 rounded-full border-2 flex items-center justify-center transition-colors ${
                          stage.done
                            ? "bg-[#2A5BE9] border-[#2A5BE9] text-white"
                            : "bg-white border-slate-200 text-slate-400"
                        } ${stage.active ? "ring-4 ring-[#E9F0FF]" : ""}`}
                      >
                        {stage.done ? <CheckCircle2 className="w-4 h-4" /> : <span className="text-xs font-bold">{idx + 1}</span>}
                      </div>
                      <h3 className={`mt-3 text-sm font-bold ${stage.done ? "text-slate-900" : "text-slate-400"}`}>
                        {stage.title}
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5">{stage.desc}</p>
                    </div>
                  ))}
                </div>
                {order.status === "printing" && (
                  <div className="mt-5 bg-[#E9F0FF]/50 border border-[#A5B4DE]/40 rounded-2xl p-4">
                    <div className="flex justify-between text-xs font-bold text-[#2A5BE9] mb-2">
                      <span>Printing in progress...</span>
                      <span>Live status</span>
                    </div>
                    <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden relative">
                      <motion.div
                        className="absolute top-0 bottom-0 left-0 bg-[#2A5BE9]"
                        initial={{ left: "-100%", width: "100%" }}
                        animate={{ left: "100%" }}
                        transition={{ ease: "linear", duration: 1.5, repeat: Infinity }}
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Mobile Vertical Timeline */}
              <div className="md:hidden relative pl-4 space-y-8 before:absolute before:inset-0 before:ml-[23px] before:w-[2px] before:-translate-x-px before:bg-gray-200">
              
              {/* Order Received */}
              <div className="relative z-10 flex gap-5 group">
                <motion.div 
                  initial={false}
                  animate={{ backgroundColor: stepReceived ? "#2563EB" : "#fff", borderColor: stepReceived ? "#2563EB" : "#e5e7eb" }}
                  className={`w-[22px] h-[22px] mt-1 shrink-0 rounded-full border-2 flex items-center justify-center transition-colors duration-500 ${stepReceived ? 'shadow-[0_0_15px_rgba(37,99,235,0.4)]' : ''}`}
                >
                  {stepReceived && <CheckCircle2 className="w-4 h-4 text-white" />}
                </motion.div>
                <div>
                  <h3 className={`font-bold text-[17px] ${stepReceived ? 'text-slate-900' : 'text-slate-400'}`}>Order Received</h3>
                  <p className="text-slate-500 text-[14px] mt-0.5 font-medium">Confirmed and assigned to shop</p>
                </div>
              </div>

              {/* Printing */}
              <div className="relative z-10 flex gap-5 group">
                <motion.div 
                  initial={false}
                  animate={{ backgroundColor: stepPrinting ? "#2563EB" : "#fff", borderColor: stepPrinting ? "#2563EB" : "#e5e7eb" }}
                  className={`w-[22px] h-[22px] mt-1 shrink-0 rounded-full border-2 flex items-center justify-center transition-colors duration-500 ${order.status === 'printing' ? 'shadow-[0_0_15px_rgba(37,99,235,0.4)] ring-4 ring-blue-50' : ''}`}
                >
                  {stepPrinting && <CheckCircle2 className="w-4 h-4 text-white" />}
                </motion.div>
                <div className="w-full">
                  <h3 className={`font-bold text-[17px] ${stepPrinting ? 'text-slate-900' : 'text-slate-400'}`}>Printing</h3>
                  <p className="text-slate-500 text-[14px] mt-0.5 font-medium">
                    {order.status === 'printing' ? 'Currently printing' : stepReady ? 'Printing completed' : 'Waiting for printer'}
                  </p>
                  
                  <AnimatePresence>
                    {order.status === 'printing' && (
                      <motion.div 
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: "auto" }}
                        exit={{ opacity: 0, height: 0 }}
                        className="mt-4 bg-gray-50 rounded-2xl p-4 overflow-hidden"
                      >
                        <div className="flex justify-between text-sm font-bold text-slate-700 mb-2">
                          <span>Printing in progress...</span>
                        </div>
                        <div className="w-full h-2 bg-gray-200 rounded-full overflow-hidden relative">
                          <motion.div 
                            className="absolute top-0 bottom-0 left-0 bg-[#2563EB]"
                            initial={{ left: "-100%", width: "100%" }}
                            animate={{ left: "100%" }}
                            transition={{ ease: "linear", duration: 1.5, repeat: Infinity }}
                          />
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              </div>
              
              {/* Collected / Final State */}
              <div className="relative z-10 flex gap-5 group">
                <motion.div 
                  initial={false}
                  animate={{ backgroundColor: stepCompleted ? "#2563EB" : "#fff", borderColor: stepCompleted ? "#2563EB" : "#e5e7eb" }}
                  className={`w-[22px] h-[22px] mt-1 shrink-0 rounded-full border-2 flex items-center justify-center transition-colors duration-500 ${order.status === 'completed' ? 'shadow-[0_0_15px_rgba(37,99,235,0.4)]' : ''}`}
                >
                  {stepCompleted && <CheckCircle2 className="w-4 h-4 text-white" />}
                </motion.div>
                <div>
                  <h3 className={`font-bold text-[17px] ${stepCompleted ? 'text-slate-900' : 'text-slate-400'}`}>Collected</h3>
                  <p className="text-slate-500 text-[14px] mt-0.5 font-medium">
                    {stepCompleted ? 'Order successfully delivered' : 'Awaiting your arrival'}
                  </p>
                </div>
              </div>

            </div>
            </>
          ) : (
            <div className="p-4 bg-red-50 text-red-700 rounded-2xl font-bold flex items-center gap-3">
              <AlertTriangle className="w-5 h-5" />
              This order was cancelled.
            </div>
          )}
        </div>

        {/* Shop Info Card */}
        <div className="bg-white rounded-[24px] p-5 shadow-[0_8px_30px_rgb(0,0,0,0.04)] border border-gray-100/50">
          <h3 className="font-bold text-lg mb-4">Shop Details</h3>
          <div className="flex gap-4 items-center mb-5">
            <div className="w-16 h-16 bg-gray-100 rounded-2xl overflow-hidden shrink-0 border border-gray-200">
              {order.shop?.logo_url ? (
                <img src={order.shop.logo_url} alt="Shop" className="w-full h-full object-cover" />
              ) : (
                <div className="w-full h-full bg-slate-200 flex items-center justify-center text-slate-400 font-bold text-xs">Shop</div>
              )}
            </div>
            <div>
              <h4 className="font-bold text-slate-900">{order.shop?.name || "Print Shop"}</h4>
              <p className="text-slate-500 text-sm mt-0.5 leading-snug">{order.shop?.address || "Print shop"}</p>
            </div>
          </div>
          
          <div className="flex gap-3">
            <button onClick={handleDirections} className="flex-1 bg-blue-50 text-[#2563EB] font-bold py-3.5 rounded-[16px] flex items-center justify-center gap-2 hover:bg-blue-100 transition-colors">
              <Map className="w-4 h-4" /> Directions
            </button>
            <button onClick={handleCallShop} className="flex-1 bg-gray-50 text-slate-700 font-bold py-3.5 rounded-[16px] flex items-center justify-center gap-2 hover:bg-gray-100 transition-colors border border-gray-100">
              <Phone className="w-4 h-4" /> Call Shop
            </button>
          </div>
        </div>

        {/* Order Summary */}
        <div className="bg-white rounded-[24px] overflow-hidden shadow-[0_8px_30px_rgb(0,0,0,0.04)] border border-gray-100/50">
          <button 
            onClick={() => setShowSummary(!showSummary)}
            className="w-full p-5 flex items-center justify-between font-bold text-lg bg-transparent"
          >
            Order Summary
            {showSummary ? <ChevronUp className="w-5 h-5 text-slate-400" /> : <ChevronDown className="w-5 h-5 text-slate-400" />}
          </button>
          
          <AnimatePresence>
            {showSummary && (
              <motion.div 
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                className="px-5 pb-5 space-y-3"
              >
                <div className="flex justify-between text-sm py-2 border-t border-gray-100 pt-4">
                  <span className="text-slate-500 font-medium flex items-center gap-2"><FileText className="w-4 h-4" /> File</span>
                  <span className="font-bold text-right truncate max-w-[180px]">{order.document?.original_filename || order.document?.fileName || "Document"}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-slate-500 font-medium">Pages</span>
                  <span className="font-bold">
                    {order.print_options?.priceSnapshot?.effectivePages ||
                      order.document?.page_count ||
                      order.totalPages ||
                      1}
                    {order.print_options?.pageRangeText
                      ? ` (${order.print_options.pageRangeText})`
                      : ""}
                  </span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-slate-500 font-medium">Copies</span>
                  <span className="font-bold">{order.copies || order.print_options?.copies || 1}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-slate-500 font-medium">Color Mode</span>
                  <span className="font-bold">{(order.print_options?.color || order.colorMode) === 'bw' ? 'Black & White' : 'Color'}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-slate-500 font-medium">Sides &amp; Paper</span>
                  <span className="font-bold">
                    {(order.print_options?.sides === 'double' || order.duplex) ? 'Double Sided' : 'Single Sided'}
                    {order.print_options?.paperSize ? ` · ${String(order.print_options.paperSize).toUpperCase()}` : ''}
                    {order.print_options?.paperThickness ? ` · ${order.print_options.paperThickness}` : ''}
                  </span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-slate-500 font-medium">Spiral Binding</span>
                  <span className="font-bold">
                    {order.print_options?.binding === 'spiral' || order.print_options?.spiralBinding
                      ? `Yes (${order.print_options.spiralColor || 'Black'})`
                      : 'No'}
                  </span>
                </div>
                {order.print_options?.binding && order.print_options.binding !== 'none' && order.print_options.binding !== 'spiral' && (
                  <div className="flex justify-between text-sm">
                    <span className="text-slate-500 font-medium">Binding</span>
                    <span className="font-bold capitalize">
                      {order.print_options.binding}
                      {order.print_options.bindingSubtype ? ` (${order.print_options.bindingSubtype})` : ''}
                      {order.print_options.bindingQuantity > 1 ? ` × ${order.print_options.bindingQuantity}` : ''}
                    </span>
                  </div>
                )}
                {order.print_options?.lamination && (
                  <div className="flex justify-between text-sm">
                    <span className="text-slate-500 font-medium">Lamination</span>
                    <span className="font-bold">
                      {String(order.print_options.laminationSize || 'A4').toUpperCase()} ×{' '}
                      {order.print_options.laminationQuantity || 1}
                    </span>
                  </div>
                )}
                {order.print_options?.passportPhoto && (
                  <div className="flex justify-between text-sm">
                    <span className="text-slate-500 font-medium">Passport Photo</span>
                    <span className="font-bold text-right">
                      {[
                        order.print_options.passportPhotoSize || '35 × 45 mm',
                        order.print_options.passportPhotoFinish || 'Glossy',
                        order.print_options.passportPhotoPackageLabel || 'Pack',
                      ].join(' · ')}{' '}
                      × {order.print_options.passportPhotoQuantity || 1}
                    </span>
                  </div>
                )}
                {order.print_options?.transparentCover && (
                  <div className="flex justify-between text-sm">
                    <span className="text-slate-500 font-medium">Transparent Cover</span>
                    <span className="font-bold">
                      × {order.print_options.transparentCoverQuantity || 1}
                    </span>
                  </div>
                )}
                {order.print_options?.pageNumbering && (
                  <div className="flex justify-between text-sm">
                    <span className="text-slate-500 font-medium">Page Numbering</span>
                    <span className="font-bold">Enabled</span>
                  </div>
                )}
                {Array.isArray(order.print_options?.priceSnapshot?.lineItems) &&
                  order.print_options.priceSnapshot.lineItems.length > 0 && (
                    <div className="pt-2 border-t border-gray-100 space-y-1.5">
                      {order.print_options.priceSnapshot.lineItems.map((item: any, idx: number) => (
                        <div key={`${item.key || item.label}-${idx}`} className="flex justify-between text-xs text-slate-600">
                          <span>
                            {item.label}
                            {item.detail ? ` (${item.detail})` : ''}
                          </span>
                          <span className="font-semibold text-slate-800">
                            ₹{(Number(item.amountPaise || 0) / 100).toFixed(2)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                <div className="flex justify-between text-sm font-bold text-[#2563EB] pt-2 border-t border-gray-100">
                  <span>Total Paid</span>
                  <span>₹{order.amount_paise ? (order.amount_paise / 100).toFixed(2) : order.totalAmount}</span>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Need Help */}
        <div className="text-center mt-4 mb-8">
          <p className="text-slate-500 text-sm font-medium mb-3">Need Help?</p>
          <div className="flex justify-center gap-3">
            <button onClick={handleChatSupport} className="bg-white border border-gray-200 text-slate-700 px-4 py-2 rounded-xl text-sm font-bold shadow-sm flex items-center gap-2 hover:bg-gray-50 transition-colors">
              <MessageCircle className="w-4 h-4" /> Chat Support
            </button>
            <button onClick={handleOpenDispute} className="bg-white border border-gray-200 text-slate-700 px-4 py-2 rounded-xl text-sm font-bold shadow-sm hover:bg-gray-50 transition-colors">
              Report Issue
            </button>
          </div>
        </div>

        {/* Real-time Chat */}
        <div ref={chatSectionRef} className="mb-4">
          <OrderChat orderId={orderId} />
        </div>

      </main>

      {showDisputeModal && (
        <div
          className="fixed inset-0 z-50 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => !submittingDispute && setShowDisputeModal(false)}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleSubmitDispute}
            className="bg-white rounded-3xl border border-slate-200 shadow-2xl max-w-md w-full p-6 space-y-4"
          >
            <div>
              <h3 className="text-lg font-bold text-slate-900">Report an Issue</h3>
              <p className="text-xs text-slate-500 mt-1">
                Describe what went wrong with {displayOrderTag}. The shop will review your report for resolution or refund.
              </p>
            </div>
            <textarea
              required
              minLength={10}
              maxLength={1000}
              rows={4}
              value={disputeReason}
              onChange={(e) => setDisputeReason(e.target.value)}
              placeholder="e.g. Pages are smudged / binding is damaged..."
              className="w-full p-3.5 rounded-2xl border border-slate-200 text-sm focus:outline-none focus:border-blue-600 resize-none"
            />
            <div className="flex gap-3">
              <button
                type="button"
                disabled={submittingDispute}
                onClick={() => setShowDisputeModal(false)}
                className="flex-1 py-3 rounded-2xl bg-slate-100 text-slate-700 text-sm font-bold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submittingDispute}
                className="flex-1 py-3 rounded-2xl bg-blue-600 text-white text-sm font-bold hover:bg-blue-700 disabled:opacity-50"
              >
                {submittingDispute ? "Submitting..." : "Submit Report"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
