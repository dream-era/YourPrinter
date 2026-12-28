"use client";

import React, { useEffect, useState, useCallback, useRef } from "react";
import { motion } from "framer-motion";
import { 
  X, Phone, Mail, FileText, 
  CheckCircle2, AlertCircle, RefreshCw, Eye, Download, 
  Image as ImageIcon, Trash2
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import {
  fetchWithTimeout,
  getNetworkErrorMessage,
  isAbortError,
} from "@/lib/net/fetch-with-timeout";
import { toast } from "sonner";
import OrderChat from "@/components/chat/OrderChat";
import { formatBindingLabel, normalizeBinding } from "@/lib/validations/payment";
import { formatSimpleOrderLabel } from "@/lib/orders/order-number";
import { getSpiralSwatch } from "@/lib/orders/spiral-swatches";
import {
  extractOrderDocuments,
  extractOrderPricing,
  isOrderPaid,
  resolveOrderHeading,
} from "@/lib/orders/shop-order-display";

export default function OrderDetailsPanel({ 
  orderId, 
  onClose,
  onStatusUpdated
}: { 
  orderId: string; 
  onClose: () => void;
  onStatusUpdated?: () => void;
}) {
  const [order, setOrder] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [savingNotes, setSavingNotes] = useState(false);
  const [shopNotes, setShopNotes] = useState("");
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const notesTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const notesInitializedRef = useRef(false);
  const mountedRef = useRef(true);
  const abortControllerRef = useRef<AbortController | null>(null);
  const inFlightFetchRef = useRef(false);
  const lastFetchAtRef = useRef(0);
  const orderRef = useRef<any>(null);
  orderRef.current = order;

  const supabase = createClient();

  const fetchOrder = useCallback(async ({ force = false }: { force?: boolean } = {}) => {
    if (inFlightFetchRef.current && !force) return;
    if (force && abortControllerRef.current) {
      abortControllerRef.current.abort();
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;
    inFlightFetchRef.current = true;

    try {
      if (!orderRef.current && mountedRef.current) {
        setLoading(true);
      }
      if (mountedRef.current) {
        setError(null);
      }

      const res = await fetchWithTimeout(`/api/orders/${orderId}`, {
        cache: "no-store",
        signal: controller.signal,
        timeoutMs: 10_000,
        timeoutMessage: "Order details took too long to load. Please retry.",
      });
      const data = await res.json().catch(() => ({}));
      if (!mountedRef.current || controller.signal.aborted) return;

      if (!res.ok || !data.order) {
        throw new Error(data.error || `Failed to load order (${res.status})`);
      }

      orderRef.current = data.order;
      lastFetchAtRef.current = Date.now();
      setOrder(data.order);
      if (!notesInitializedRef.current) {
        setShopNotes(data.order.shop_notes || "");
        notesInitializedRef.current = true;
      }
    } catch (err: unknown) {
      if (isAbortError(err) || !mountedRef.current) return;
      const msg = getNetworkErrorMessage(err, "Failed to load order details");
      if (!orderRef.current) {
        setError(msg);
      } else {
        toast.error(msg);
      }
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      inFlightFetchRef.current = false;
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, [orderId]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  useEffect(() => {
    mountedRef.current = true;
    fetchOrder();
    let realtimeActive = false;
    const channel = supabase.channel(`order_details_${orderId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "orders", filter: `id=eq.${orderId}` }, () => {
        fetchOrder(); 
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "order_status_history", filter: `order_id=eq.${orderId}` }, () => {
        fetchOrder();
      })
      .subscribe((status) => {
        realtimeActive = status === "SUBSCRIBED";
        if (realtimeActive && Date.now() - lastFetchAtRef.current > 2_000) {
          fetchOrder();
        }
      });

    // Skip aggressive polling while tab is hidden or Realtime is actively subscribed
    let lastFallbackAt = Date.now();
    const intervalId = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      const now = Date.now();
      if (realtimeActive && now - lastFallbackAt < 30000) return;
      lastFallbackAt = now;
      fetchOrder();
    }, 8000);

    const onVisibilityOrPageShow = () => {
      if (!mountedRef.current) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (Date.now() - lastFetchAtRef.current < 4_000) return;
      fetchOrder();
    };
    document.addEventListener("visibilitychange", onVisibilityOrPageShow);
    window.addEventListener("pageshow", onVisibilityOrPageShow);

    return () => {
      mountedRef.current = false;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      inFlightFetchRef.current = false;
      if (notesTimeoutRef.current) {
        clearTimeout(notesTimeoutRef.current);
        notesTimeoutRef.current = null;
      }
      clearInterval(intervalId);
      document.removeEventListener("visibilitychange", onVisibilityOrPageShow);
      window.removeEventListener("pageshow", onVisibilityOrPageShow);
      supabase.removeChannel(channel);
    };
  }, [orderId, fetchOrder, supabase]);

  const updateStatus = async (newStatus: string) => {
    if (updatingStatus) return;
    setUpdatingStatus(true);
    try {
      const res = await fetchWithTimeout(`/api/orders/${orderId}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: newStatus }),
        timeoutMs: 10_000,
        timeoutMessage: "Status update timed out. Refreshing order state...",
      });
      const data = await res.json().catch(() => ({}));
      if (!mountedRef.current) return;
      if (!res.ok) {
        throw new Error(data.error || `Status update failed (${res.status})`);
      }
      
      setOrder((prev: any) => ({
        ...prev,
        status: newStatus,
      }));

      if (newStatus === "completed") {
        toast.success("Order marked as handed over");
      } else {
        toast.success(`Order marked as ${newStatus}`);
      }

      if (onStatusUpdated) onStatusUpdated();
      fetchOrder({ force: true });
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      console.error(`[OrderDetailsPanel] Status update failed: code=${newStatus} orderId=${orderId}`);
      toast.error(getNetworkErrorMessage(err, "Failed to update order status"));
      // Reconcile authoritative server state in case the update succeeded before a timeout
      await fetchOrder({ force: true });
    } finally {
      if (mountedRef.current) {
        setUpdatingStatus(false);
      }
    }
  };

  const handleDocumentAction = async (docId: string, action: 'preview' | 'download') => {
    try {
      toast.loading(`Preparing document...`, { id: `doc_${docId}` });
      const res = await fetchWithTimeout(`/api/documents/${docId}/download-url`, {
        timeoutMs: 10_000,
        timeoutMessage: "Document link timed out. Please retry.",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to get document URL");
      
      toast.success("Ready", { id: `doc_${docId}` });
      
      if (action === 'preview') {
        window.open(data.url, '_blank');
      } else {
        const link = document.createElement('a');
        link.href = data.url;
        link.setAttribute('download', '');
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
      }
    } catch (err: unknown) {
      toast.error(getNetworkErrorMessage(err, "Failed to fetch document"), { id: `doc_${docId}` });
    }
  };

  const handleNotesChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    setShopNotes(val);
    
    if (notesTimeoutRef.current) clearTimeout(notesTimeoutRef.current);
    
    setSavingNotes(true);
    notesTimeoutRef.current = setTimeout(async () => {
      try {
        const res = await fetchWithTimeout(`/api/orders/${orderId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ shopNotes: val }),
          timeoutMs: 10_000,
          timeoutMessage: "Saving notes timed out. Your text is preserved locally.",
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error || "Failed to save notes");
        }
      } catch (err) {
        if (mountedRef.current) {
          toast.error(getNetworkErrorMessage(err, "Failed to save notes"));
        }
      } finally {
        if (mountedRef.current) {
          setSavingNotes(false);
        }
      }
    }, 1000);
  };

  if (loading && !order) {
    return (
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="Order details"
        initial={{ x: 400, opacity: 0 }}
        animate={{ x: 0, opacity: 1 }}
        exit={{ x: 400, opacity: 0 }}
        className="fixed inset-0 md:inset-y-0 md:left-auto md:right-0 md:w-[460px] bg-white border-l border-slate-200 shadow-2xl flex flex-col z-50 p-6 space-y-5 animate-pulse"
      >
        <div className="flex justify-between items-start">
          <div className="space-y-2">
            <div className="h-3 w-24 bg-slate-200 rounded" />
            <div className="h-8 w-40 bg-slate-200 rounded-lg" />
          </div>
          <div className="w-9 h-9 rounded-full bg-slate-100" />
        </div>
        <div className="h-20 bg-slate-100 rounded-2xl" />
        <div className="h-32 bg-slate-100 rounded-2xl" />
        <div className="h-28 bg-slate-100 rounded-2xl" />
      </motion.div>
    );
  }

  if (error) {
    return (
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="Order details error"
        initial={{ x: 400, opacity: 0 }}
        animate={{ x: 0, opacity: 1 }}
        exit={{ x: 400, opacity: 0 }}
        className="fixed inset-0 md:inset-y-0 md:left-auto md:right-0 md:w-[460px] bg-white border-l border-slate-200 shadow-2xl flex flex-col z-50 items-center justify-center p-8 text-center"
      >
        <AlertCircle className="w-12 h-12 text-red-500 mb-4" />
        <h3 className="font-bold text-slate-800 mb-2">Error loading order</h3>
        <p className="text-slate-500 mb-6 text-sm">{error}</p>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => fetchOrder({ force: true })}
            className="min-h-[44px] px-5 py-2 bg-[#2A5BE9] hover:bg-blue-700 text-white rounded-xl font-semibold inline-flex items-center gap-2"
          >
            <RefreshCw className="w-4 h-4" />
            Retry
          </button>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] px-5 py-2 bg-slate-100 rounded-xl font-semibold hover:bg-slate-200"
          >
            Close
          </button>
        </div>
      </motion.div>
    );
  }

  const getStatusColor = (status: string) => {
    switch (status) {
      case "accepted": return "bg-blue-100 text-blue-700";
      case "printing": return "bg-orange-100 text-orange-700";
      case "ready": return "bg-green-100 text-green-700";
      case "completed": return "bg-slate-800 text-white";
      case "cancelled": return "bg-red-100 text-red-700";
      case "pending_payment": return "bg-yellow-100 text-yellow-700";
      default: return "bg-slate-100 text-slate-700";
    }
  };

  const pOpts = order.print_options || {};
  const student = order.student || {};
  const isGuest = !student.role || student.role === 'guest';
  const { documents, totalDocuments, totalPages } = extractOrderDocuments(order);
  const pricing = extractOrderPricing(order);
  const revenue = pricing.totalAmountPaise / 100;
  const heading = resolveOrderHeading(order, formatSimpleOrderLabel(order));
  const isPaidOrder = isOrderPaid(order);

  return (
    <motion.div 
      role="dialog"
      aria-modal="true"
      aria-label="Order details"
      initial={{ x: "100%", opacity: 0 }}
      animate={{ x: 0, opacity: 1 }}
      exit={{ x: "100%", opacity: 0 }}
      transition={{ type: "spring", damping: 30, stiffness: 300 }}
      className="fixed inset-0 md:inset-y-0 md:left-auto md:right-0 md:w-[460px] bg-white border-l border-slate-200 shadow-2xl flex flex-col z-50 overflow-hidden"
    >
      <div className="flex-1 overflow-y-auto hide-scrollbar pb-32">
        
        {/* 1. ORDER SUMMARY */}
        <header className="p-4 sm:p-6 border-b border-slate-100 bg-slate-50">
          <div className="flex justify-between items-start mb-4 gap-3">
            <div className="min-w-0">
              <span className="text-[11px] font-extrabold uppercase tracking-wider text-[#2A5BE9]">
                Order Summary
              </span>
              <h2 className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight">
                {heading.fullTitle}
              </h2>
              <p className="text-sm font-bold text-slate-700 mt-1">
                {student.full_name || "Guest Customer"}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close order details"
              className="min-w-[44px] min-h-[44px] bg-white hover:bg-slate-100 rounded-full flex items-center justify-center text-slate-500 transition-colors shadow-xs border border-slate-200 shrink-0"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="flex items-center gap-2 mb-5">
            <span className={`px-3 py-1 rounded-full text-[11px] font-bold uppercase tracking-wider ${getStatusColor(order.status)}`}>
              {order.status.replace('_', ' ')}
            </span>
            <span
              className={`px-3 py-1 rounded-full text-[11px] font-black uppercase tracking-wider ${
                isPaidOrder ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"
              }`}
            >
              {isPaidOrder ? "PAID" : "PENDING"}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-4 text-[13px]">
            <div>
              <p className="text-slate-500 mb-1">Placed:</p>
              <p className="font-semibold text-slate-900">{new Date(order.created_at).toLocaleString('en-US', { day: '2-digit', month: 'short', year: 'numeric' })} &bull; {new Date(order.created_at).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}</p>
            </div>
            <div>
              <p className="text-slate-500 mb-1">Payment:</p>
              <p className="font-semibold text-slate-900">{isPaidOrder ? 'Paid' : 'Pending'}</p>
            </div>
            <div className="col-span-2 pt-2 border-t border-slate-200/70 flex items-baseline justify-between">
              <p className="text-slate-500 font-semibold">Total Amount</p>
              <p className="font-black text-xl text-slate-900">₹{revenue.toFixed(2)}</p>
            </div>
          </div>
        </header>

        <div className="p-6 flex flex-col gap-8">
          
          {/* 4. PRINT SETTINGS (Grouped Sections) */}
          <section className="space-y-3">
            <h3 className="text-[12px] font-bold text-slate-400 uppercase tracking-widest">Print Settings</h3>

            {/* Basic Printing */}
            {!pOpts.passportPhotoOnly && (
              <div className="bg-slate-50 p-4 rounded-xl border border-slate-100 shadow-xs space-y-3">
                <p className="text-[11px] font-extrabold uppercase tracking-wider text-[#2A5BE9]">
                  Basic Printing
                </p>
                <div className="grid grid-cols-2 gap-x-4 gap-y-3">
                  <div>
                    <p className="text-[11px] text-slate-500">Paper Size</p>
                    <p className="font-bold text-[13px] text-slate-900 uppercase">{pOpts.paperSize || 'A4'}</p>
                  </div>
                  {pOpts.paperThickness && (
                    <div>
                      <p className="text-[11px] text-slate-500">Paper Thickness</p>
                      <p className="font-bold text-[13px] text-slate-900">{pOpts.paperThickness}</p>
                    </div>
                  )}
                  <div>
                    <p className="text-[11px] text-slate-500">Spiral Binding</p>
                    <p className="font-bold text-[13px] text-slate-900">
                      {normalizeBinding(pOpts.binding) === 'spiral' || pOpts.spiralBinding ? 'Yes' : 'No'}
                    </p>
                  </div>
                  {(normalizeBinding(pOpts.binding) === 'spiral' || pOpts.spiralBinding) && (
                    <div>
                      <p className="text-[11px] text-slate-500">Spiral Colour</p>
                      <div className="flex items-center gap-1.5 mt-0.5">
                        <span
                          className={`inline-block w-3.5 h-3.5 rounded-full border ${
                            getSpiralSwatch(pOpts.spiralColor)?.swatchClass || 'bg-slate-900 border-slate-900'
                          }`}
                          style={getSpiralSwatch(pOpts.spiralColor)?.style}
                        />
                        <p className="font-bold text-[13px] text-slate-900">
                          {pOpts.spiralColor || 'Black'}
                        </p>
                      </div>
                    </div>
                  )}
                  <div>
                    <p className="text-[11px] text-slate-500">Color</p>
                    <p className="font-bold text-[13px] text-slate-900 capitalize">{pOpts.color === 'color' ? 'Color' : 'Black & White'}</p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500">Copies</p>
                    <p className="font-bold text-[13px] text-slate-900">{pOpts.copies || 1}</p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500">Sides</p>
                    <p className="font-bold text-[13px] text-slate-900">{pOpts.sides === 'double' ? 'Double Sided' : 'Single Sided'}</p>
                  </div>
                  {pOpts.pageRangeText && (
                    <div>
                      <p className="text-[11px] text-slate-500">Page Range</p>
                      <p className="font-bold text-[13px] text-slate-900">{pOpts.pageRangeText}</p>
                    </div>
                  )}
                  {pOpts.orientation && (
                    <div>
                      <p className="text-[11px] text-slate-500">Orientation</p>
                      <p className="font-bold text-[13px] text-slate-900 capitalize">{pOpts.orientation}</p>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Dedicated PASSPORT PHOTO ORDER block */}
            {pOpts.passportPhoto && (
              <div className="bg-[#E9F0FF]/55 p-4 rounded-xl border border-[#A5B4DE]/60 shadow-xs space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[11px] font-black uppercase tracking-wider text-[#2A5BE9]">
                    PASSPORT PHOTO ORDER
                  </p>
                  {typeof pOpts.priceSnapshot?.passportPhotoAmountPaise === "number" && (
                    <span className="text-[13px] font-black text-[#111827]">
                      ₹{(pOpts.priceSnapshot.passportPhotoAmountPaise / 100).toFixed(2)}
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-3 text-[13px]">
                  <div>
                    <p className="text-[11px] text-slate-500">Photo Size</p>
                    <p className="font-bold text-slate-900">{pOpts.passportPhotoSize || "35 × 45 mm"}</p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500">Finish</p>
                    <p className="font-bold text-slate-900">{pOpts.passportPhotoFinish || "Glossy"}</p>
                  </div>
                  <div className="col-span-2">
                    <p className="text-[11px] text-slate-500">Package</p>
                    <p className="font-bold text-slate-900">
                      {pOpts.passportPhotoPackageLabel || "Passport Pack"}
                      {Number(pOpts.passportPhotoQuantity || 1) > 1
                        ? ` × ${pOpts.passportPhotoQuantity}`
                        : ""}
                    </p>
                  </div>
                </div>
                {pOpts.passportPhotoDocumentId && (
                  <div className="flex items-center justify-between gap-2 bg-white p-2.5 rounded-lg border border-slate-200">
                    <span className="text-[12px] font-semibold text-slate-700 truncate">
                      Original Photo: {pOpts.passportPhotoFileName || "passport-photo"}
                    </span>
                    <div className="flex gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleDocumentAction(pOpts.passportPhotoDocumentId, "preview")}
                        className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-[11px] font-bold text-slate-700 hover:bg-slate-50"
                      >
                        View
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDocumentAction(pOpts.passportPhotoDocumentId, "download")}
                        className="px-2.5 py-1.5 rounded-lg bg-[#2A5BE9] text-white text-[11px] font-bold hover:bg-[#1E4AD1]"
                      >
                        Download
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Binding & Finishing */}
            {normalizeBinding(pOpts.binding) !== 'none' && (
              <div className="bg-slate-50 p-4 rounded-xl border border-slate-100 shadow-xs space-y-2">
                <p className="text-[11px] font-extrabold uppercase tracking-wider text-[#2A5BE9]">
                  Binding &amp; Finishing
                </p>
                <div className="grid grid-cols-2 gap-3 text-[13px]">
                  <div>
                    <p className="text-[11px] text-slate-500">Type</p>
                    <p className="font-bold text-slate-900">
                      {formatBindingLabel(normalizeBinding(pOpts.binding))}
                      {pOpts.bindingSubtype ? ` (${pOpts.bindingSubtype})` : ''}
                    </p>
                  </div>
                  {normalizeBinding(pOpts.binding) === 'spiral' && (
                    <div>
                      <p className="text-[11px] text-slate-500">Spiral Sheet Colour</p>
                      <div className="flex items-center gap-1.5 mt-0.5">
                        <span
                          className={`inline-block w-3.5 h-3.5 rounded-full border ${
                            getSpiralSwatch(pOpts.spiralColor)?.swatchClass || 'bg-slate-900 border-slate-900'
                          }`}
                          style={getSpiralSwatch(pOpts.spiralColor)?.style}
                        />
                        <p className="font-bold text-slate-900">
                          {pOpts.spiralColor || 'Black'}
                        </p>
                      </div>
                    </div>
                  )}
                  <div>
                    <p className="text-[11px] text-slate-500">Quantity</p>
                    <p className="font-bold text-slate-900">{pOpts.bindingQuantity || 1}</p>
                  </div>
                </div>
              </div>
            )}

            {/* Additional Services */}
            {(pOpts.lamination || pOpts.transparentCover || pOpts.pageNumbering) && (
              <div className="bg-slate-50 p-4 rounded-xl border border-slate-100 shadow-xs space-y-2.5">
                <p className="text-[11px] font-extrabold uppercase tracking-wider text-[#2A5BE9]">
                  Additional Services
                </p>
                <div className="space-y-2 text-[13px]">
                  {pOpts.lamination && (
                    <div className="flex justify-between">
                      <span className="text-slate-600">Lamination ({String(pOpts.laminationSize || 'A4').toUpperCase()})</span>
                      <span className="font-bold text-slate-900">&times; {pOpts.laminationQuantity || 1} sheets</span>
                    </div>
                  )}
                  {pOpts.transparentCover && (
                    <div className="flex justify-between">
                      <span className="text-slate-600">Transparent Cover</span>
                      <span className="font-bold text-slate-900">&times; {pOpts.transparentCoverQuantity || 1}</span>
                    </div>
                  )}
                  {pOpts.pageNumbering && (
                    <div className="flex justify-between">
                      <span className="text-slate-600">Page Numbering</span>
                      <span className="font-bold text-slate-900">Enabled</span>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Extras */}
            {(pOpts.highQuality || pOpts.autoBothSides) && (
              <div className="bg-slate-50 p-4 rounded-xl border border-slate-100 shadow-xs space-y-1.5">
                <p className="text-[11px] font-extrabold uppercase tracking-wider text-[#2A5BE9]">
                  Extras
                </p>
                <p className="font-bold text-[13px] text-slate-900">
                  {[
                    pOpts.highQuality ? 'High Quality Printing' : null,
                    pOpts.autoBothSides ? 'Auto Both Sides' : null,
                  ].filter(Boolean).join(' • ')}
                </p>
              </div>
            )}
          </section>

          {/* 6. CUSTOMER NOTES */}
          {(order.customer_notes || pOpts.specialInstructions) && (
            <section>
              <h3 className="text-[12px] font-bold text-slate-400 mb-3 uppercase tracking-widest">Customer Instructions</h3>
              <div className="bg-amber-50 rounded-xl p-4 border border-amber-100">
                <p className="text-[14px] text-amber-900 font-medium">"{order.customer_notes || pOpts.specialInstructions}"</p>
              </div>
            </section>
          )}

          {/* 3. DOCUMENTS */}
          {documents.length > 0 && (
            <section>
              <div className="flex items-center justify-between gap-2 mb-4">
                <h3 className="text-[12px] font-bold text-slate-400 uppercase tracking-widest">
                  Documents ({totalDocuments})
                </h3>
                <span className="text-xs font-extrabold text-[#2A5BE9]">
                  TOTAL: {totalPages} {totalPages === 1 ? "page" : "pages"}
                </span>
              </div>
              <div className="flex flex-col gap-3">
                {documents.map((doc, idx) => (
                  <div key={`${doc.id}-${idx}`} className="p-4 rounded-xl border border-slate-100 shadow-sm flex items-start gap-3.5">
                    <div className="w-10 h-10 rounded-lg bg-slate-100 flex items-center justify-center text-slate-600 shrink-0 mt-0.5">
                      {doc.isImage ? <ImageIcon className="w-5 h-5" /> : <FileText className="w-5 h-5" />}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-[10px] font-bold text-slate-700">
                          {doc.fileTypeLabel}
                        </span>
                        <p className="font-bold text-[13px] text-slate-900 break-words">
                          {doc.originalFilename}
                        </p>
                      </div>
                      <p className="text-[12px] text-slate-500 mt-1">
                        {doc.isImage ? "Image (1 page)" : `${doc.pageCount} ${doc.pageCount === 1 ? "page" : "pages"}`}
                        {doc.copies ? ` • ${doc.copies} ${doc.copies === 1 ? 'copy' : 'copies'}` : ''}
                        {doc.color ? ` • ${doc.color === 'color' ? 'Color' : 'B&W'}` : ''}
                        {typeof doc.subtotalPaise === 'number' ? ` • ₹${(doc.subtotalPaise / 100).toFixed(2)}` : ''}
                        {doc.sizeBytes ? ` • ${(doc.sizeBytes / 1024 / 1024).toFixed(2)} MB` : ''}
                      </p>
                    </div>
                    <div className="flex gap-2 shrink-0">
                      <button type="button" onClick={() => handleDocumentAction(doc.id, 'preview')} className="min-w-[44px] min-h-[44px] flex items-center justify-center text-slate-600 hover:text-slate-900 bg-white hover:bg-slate-50 rounded-xl transition-colors border border-slate-200 shadow-xs" title="Preview" aria-label="Preview document">
                        <Eye className="w-4 h-4" />
                      </button>
                      <button type="button" onClick={() => handleDocumentAction(doc.id, 'download')} className="min-h-[44px] px-3.5 sm:px-4 flex items-center justify-center gap-2 text-white bg-slate-900 hover:bg-slate-800 rounded-xl transition-all shadow-xs font-semibold text-xs sm:text-[13px]">
                        <Download className="w-4 h-4" />
                        Download
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* 2. CUSTOMER DETAILS */}
          <section>
            <h3 className="text-[12px] font-bold text-slate-400 mb-4 uppercase tracking-widest">Customer Details</h3>
            <div className="bg-white rounded-xl p-0">
              <h4 className="font-bold text-[15px] text-slate-900 mb-3">{student.full_name || 'Guest Customer'}</h4>
              <div className="flex flex-col gap-2 text-[13px] text-slate-600">
                {student.phone && <div className="flex items-center gap-3"><Phone className="w-4 h-4 text-slate-400" /> {student.phone}</div>}
                {student.email && <div className="flex items-center gap-3"><Mail className="w-4 h-4 text-slate-400" /> {student.email}</div>}
                {!isGuest && student.student_id_number && <div className="flex items-center gap-3 mt-1"><span className="text-slate-400 w-4 font-mono text-[10px]">ID</span> {student.student_id_number}</div>}
              </div>
            </div>
          </section>

          {/* 4. PRICING BREAKDOWN */}
          <section>
            <h3 className="text-[12px] font-bold text-slate-400 mb-4 uppercase tracking-widest">Pricing Breakdown</h3>
            <div className="flex flex-col gap-3 text-[13px] text-slate-600 border border-slate-100 rounded-xl p-5 shadow-sm">
              <div className="flex justify-between">
                <span>Payment Status</span>
                <span className="font-semibold text-slate-900">{isPaidOrder ? 'Paid via Razorpay' : 'Pending'}</span>
              </div>
              {pricing.lineItems.length > 0 && (
                <div className="pt-2 border-t border-slate-100 space-y-2">
                  {pricing.lineItems.map((item, idx) => (
                    <div key={`${item.key || item.label}-${idx}`} className="flex justify-between gap-2 text-[12px]">
                      <span className="text-slate-600">
                        {item.label}
                        {item.detail ? ` (${item.detail})` : ''}
                      </span>
                      <span className="font-semibold text-slate-900 shrink-0">
                        ₹{(Number(item.amountPaise || 0) / 100).toFixed(2)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              <div className="flex justify-between pt-2 border-t border-slate-100">
                <span>Subtotal</span>
                <span className="font-semibold text-slate-900">₹{(pricing.subtotalPaise / 100).toFixed(2)}</span>
              </div>
              {pricing.platformFeePaise > 0 && (
                <div className="flex justify-between">
                  <span>Platform Fee</span>
                  <span className="font-semibold text-slate-900">₹{(pricing.platformFeePaise / 100).toFixed(2)}</span>
                </div>
              )}
              {order.refunded_amount_paise > 0 && (
                <div className="flex justify-between text-rose-600">
                  <span>Refunded</span>
                  <span className="font-semibold">-₹{(order.refunded_amount_paise / 100).toFixed(2)}</span>
                </div>
              )}
              <div className="flex justify-between items-center pt-4 mt-1 border-t border-slate-100">
                <span className="font-bold text-[14px] text-slate-900">Final Total</span>
                <span className="font-black text-[18px] text-slate-900">₹{revenue.toFixed(2)}</span>
              </div>
            </div>
          </section>

          {/* 7. SHOP NOTES */}
          <section className="relative">
            <textarea 
              value={shopNotes}
              onChange={handleNotesChange}
              placeholder="Add internal staff notes here..."
              className="w-full h-24 p-4 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:outline-none focus:border-slate-900 focus:ring-1 focus:ring-slate-900 text-[13px] text-slate-900 resize-none transition-all placeholder:text-slate-400"
            />
            {savingNotes && (
              <div className="absolute top-4 right-4">
                <RefreshCw className="w-3.5 h-3.5 text-slate-400 animate-spin" />
              </div>
            )}
          </section>

          {/* 8. REAL-TIME CHAT */}
          <section>
            <OrderChat orderId={orderId} />
          </section>

        </div>
      </div>
      
      {/* 8. ACTION BUTTONS */}
      <div className="absolute bottom-0 left-0 right-0 bg-white border-t border-slate-100 p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-[0_-10px_40px_rgba(0,0,0,0.03)] z-30">
        <div className="flex gap-2">
          {order.status === 'pending_payment' && (
            <button disabled className="w-full min-h-[48px] py-3.5 rounded-xl bg-slate-100 text-slate-400 font-bold cursor-not-allowed text-[14px]">Waiting for Payment</button>
          )}
          
          {order.status === 'accepted' && (
            <>
              <button
                type="button"
                disabled={updatingStatus || !isPaidOrder}
                onClick={() => {
                  if (!isPaidOrder) return;
                  updateStatus('printing');
                }}
                className="flex-1 min-h-[48px] py-3.5 rounded-xl bg-slate-900 text-white font-bold hover:bg-slate-800 transition-all shadow-md text-[14px] disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {updatingStatus ? "Updating..." : isPaidOrder ? "Start Printing" : "Payment Required"}
              </button>
              <button type="button" disabled={updatingStatus} onClick={() => updateStatus('cancelled')} aria-label="Cancel order" className="w-14 min-h-[48px] bg-red-50 text-red-600 rounded-xl flex items-center justify-center hover:bg-red-100 disabled:opacity-50"><Trash2 className="w-5 h-5" /></button>
            </>
          )}

          {order.status === 'printing' && (
            <button type="button" disabled={updatingStatus} onClick={() => updateStatus('ready')} className="w-full min-h-[48px] py-3.5 rounded-xl bg-green-500 text-white font-bold hover:bg-green-600 transition-all shadow-md shadow-green-500/20 flex items-center justify-center gap-2 text-[14px] disabled:opacity-50">
              <CheckCircle2 className="w-4 h-4" /> {updatingStatus ? "Updating..." : "Mark Ready"}
            </button>
          )}

          {order.status === 'ready' && (
            <button
              type="button"
              disabled={updatingStatus || !isPaidOrder}
              onClick={() => updateStatus('completed')}
              className="w-full py-4 rounded-xl bg-slate-900 text-white font-bold hover:bg-slate-800 transition-all shadow-md flex items-center justify-center gap-2 text-[14px] disabled:opacity-50"
            >
              <CheckCircle2 className="w-4 h-4" />
              {updatingStatus ? "Updating..." : isPaidOrder ? "Mark Handed Over" : "Payment Unverified"}
            </button>
          )}

          {(order.status === 'completed' || order.status === 'cancelled' || order.status === 'failed') && (
            <button className="w-full py-4 rounded-xl bg-slate-100 text-slate-500 font-bold text-[14px]" disabled>Order Closed</button>
          )}
        </div>
      </div>
    </motion.div>
  );
}
