"use client";

import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import dynamic from "next/dynamic";
import { AnimatePresence } from "framer-motion";
import { 
  Search, 
  CheckCircle2, Clock, AlertCircle, RefreshCw,
  Columns, ArrowRight, Check, ChevronLeft, ChevronRight,
  ChevronDown, ChevronUp, FileText
} from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { formatSimpleOrderLabel, normalizeOrderSearchQuery } from "@/lib/orders/order-number";
import {
  extractOrderDocuments,
  extractOrderPricing,
  extractPrintingSpecs,
  isOrderPaid,
  resolveOrderHeading,
} from "@/lib/orders/shop-order-display";
import {
  fetchWithTimeout,
  getNetworkErrorMessage,
  isAbortError,
} from "@/lib/net/fetch-with-timeout";

const OrderDetailsPanel = dynamic(() => import("./OrderDetailsPanel"), {
  ssr: false,
});

type PrintOptions = {
  color: "bw" | "color";
  copies: number;
  sides: "single" | "double";
  binding: string;
  spiralBinding?: boolean;
  spiralColor?: string;
  lamination?: boolean;
  paperSize?: string;
};

type Order = {
  id: string;
  daily_order_number?: string | null;
  daily_order_date?: string | null;
  order_number?: string;
  status: "accepted" | "printing" | "ready" | "pending_payment" | "completed" | "cancelled" | "failed";
  created_at: string;
  paid_at?: string | null;
  razorpay_payment_id?: string | null;
  accepted_at?: string;
  printing_started_at?: string;
  ready_at?: string;
  completed_at?: string;
  print_options: PrintOptions;
  amount_paise: number;
  subtotal_paise?: number | null;
  platform_fee_paise?: number | null;
  customer_notes?: string | null;
  student?: {
    full_name: string;
    phone?: string;
  };
  document?: {
    id: string;
    original_filename: string;
    page_count: number;
    mime_type: string;
    size_bytes?: number;
  };
};

type QueueData = {
  accepted: Order[];
  printing: Order[];
  ready: Order[];
};

export default function BusinessDashboardClient({
  shopId,
  isOwner = true,
  staffRole = null,
}: {
  shopId: string;
  isOwner?: boolean;
  staffRole?: string | null;
}) {
  const [viewMode, setViewMode] = useState<"kanban" | "history">("kanban");
  const [mobileStage, setMobileStage] = useState<"accepted" | "printing" | "ready">("accepted");
  const [queue, setQueue] = useState<QueueData>({ accepted: [], printing: [], ready: [] });
  const [overview, setOverview] = useState<{
    pending_count: number;
    completed_today_count: number;
    revenue_today_paise: number;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const canViewOverview = isOwner || staffRole === "manager";
  const canViewHistory = isOwner || staffRole === "manager" || staffRole === "cashier";

  // History state
  const [historyOrders, setHistoryOrders] = useState<Order[]>([]);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyFilter, setHistoryFilter] = useState("paid");
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  // Search & Selected Order
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
  const [isUpdating, setIsUpdating] = useState<string | null>(null);
  const [realtimeConnected, setRealtimeConnected] = useState(false);
  const [newOrderBannerCount, setNewOrderBannerCount] = useState(0);

  const supabase = createClient();
  const selectedOrderRef = useRef<Order | null>(selectedOrder);
  selectedOrderRef.current = selectedOrder;
  const mountedRef = useRef(true);
  const hasLoadedOnceRef = useRef(false);
  const knownAcceptedIdsRef = useRef<Set<string>>(new Set());
  const notifiedOrderIdsRef = useRef<Set<string>>(new Set());
  const queueAbortRef = useRef<AbortController | null>(null);
  const inFlightQueueRef = useRef(false);
  const historyAbortRef = useRef<AbortController | null>(null);
  const inFlightHistoryRef = useRef(false);
  const lastQueueFetchAtRef = useRef(0);
  const errorRef = useRef<string | null>(error);
  errorRef.current = error;

  // ── Fetch Active Queue ───────────────────────────────────────────────────
  const fetchQueue = useCallback(async (isSilent = false) => {
    if (isSilent && inFlightQueueRef.current) return;
    if (!isSilent && queueAbortRef.current) {
      queueAbortRef.current.abort();
    }

    const controller = new AbortController();
    queueAbortRef.current = controller;
    inFlightQueueRef.current = true;

    if (!isSilent && mountedRef.current) {
      setLoading(true);
      setError(null);
    }

    try {
      const res = await fetchWithTimeout(`/api/shops/${shopId}/orders/queue`, {
        cache: "no-store",
        signal: controller.signal,
        timeoutMs: 10_000,
        timeoutMessage: "Live order queue took too long to load. Please retry.",
      });
      const data = await res.json().catch(() => ({}));
      if (!mountedRef.current || controller.signal.aborted) return;

      if (!res.ok) {
        throw new Error(data.error || `Failed to fetch queue (${res.status})`);
      }

      const q: QueueData = {
        accepted: data.queue?.accepted || [],
        printing: data.queue?.printing || [],
        ready: data.queue?.ready || [],
      };

      lastQueueFetchAtRef.current = Date.now();
      setQueue(q);
      setError(null);

      // Detect genuinely new accepted orders without duplicate alerts
      const nextAcceptedIds = new Set(q.accepted.map((o) => o.id));
      if (hasLoadedOnceRef.current) {
        const freshOrders = q.accepted.filter(
          (o) => !knownAcceptedIdsRef.current.has(o.id) && !notifiedOrderIdsRef.current.has(o.id)
        );
        if (freshOrders.length > 0) {
          freshOrders.forEach((o) => notifiedOrderIdsRef.current.add(o.id));
          setNewOrderBannerCount((prev) => prev + freshOrders.length);
          const firstLabel = formatSimpleOrderLabel(freshOrders[0]).label;
          toast.success(
            freshOrders.length === 1
              ? `New order ${firstLabel} received!`
              : `${freshOrders.length} new print orders received!`
          );
        }
      } else {
        hasLoadedOnceRef.current = true;
      }
      knownAcceptedIdsRef.current = nextAcceptedIds;

      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent("yp:shop-queue-count", {
            detail: {
              shopId,
              count: q.accepted.length + q.printing.length + q.ready.length,
            },
          })
        );
      }

      if (canViewOverview) {
        fetchWithTimeout(`/api/shops/${shopId}/analytics/overview`, {
          cache: "no-store",
          signal: controller.signal,
          timeoutMs: 8_000,
        })
          .then((r) => (r.ok ? r.json() : null))
          .then((ovData) => {
            if (!mountedRef.current || controller.signal.aborted) return;
            if (ovData?.overview) {
              setOverview({
                pending_count: Number(ovData.overview.pending_count || 0),
                completed_today_count: Number(ovData.overview.completed_today_count || 0),
                revenue_today_paise: Number(ovData.overview.revenue_today_paise || 0),
              });
            }
          })
          .catch(() => {});
      }

      // Keep selected order updated
      if (selectedOrderRef.current) {
        const curId = selectedOrderRef.current.id;
        const found =
          q.accepted.find((o) => o.id === curId) ||
          q.printing.find((o) => o.id === curId) ||
          q.ready.find((o) => o.id === curId);
        if (found) {
          setSelectedOrder(found);
        }
      }
    } catch (err: unknown) {
      if (isAbortError(err) || !mountedRef.current) return;
      const msg = getNetworkErrorMessage(err, "Failed to load orders");
      console.error(`[BusinessDashboard] Queue fetch error: shopId=${shopId}`, msg);
      if (!isSilent) {
        setError(msg);
      }
    } finally {
      if (queueAbortRef.current === controller) {
        queueAbortRef.current = null;
      }
      inFlightQueueRef.current = false;
      if (!isSilent && mountedRef.current) {
        setLoading(false);
      }
    }
  }, [shopId, canViewOverview]);

  // ── Fetch History ────────────────────────────────────────────────────────
  const fetchHistory = useCallback(async () => {
    historyAbortRef.current?.abort();
    const controller = new AbortController();
    historyAbortRef.current = controller;
    inFlightHistoryRef.current = true;

    if (mountedRef.current) {
      setHistoryLoading(true);
      setHistoryError(null);
    }

    try {
      const params = new URLSearchParams({
        page: historyPage.toString(),
        limit: "15",
        filter: historyFilter,
      });
      if (searchQuery.trim()) {
        params.set("search", searchQuery.trim());
      }
      const res = await fetchWithTimeout(`/api/shops/${shopId}/orders?${params.toString()}`, {
        cache: "no-store",
        signal: controller.signal,
        timeoutMs: 10_000,
        timeoutMessage: "Order history took too long to load. Please retry.",
      });
      const data = await res.json().catch(() => ({}));
      if (!mountedRef.current || controller.signal.aborted) return;

      if (!res.ok) {
        throw new Error(data.error || `Failed to fetch history (${res.status})`);
      }
      setHistoryOrders(data.orders || []);
      setHistoryTotal(data.total || 0);
      setHistoryError(null);
    } catch (err: unknown) {
      if (isAbortError(err) || !mountedRef.current) return;
      const msg = getNetworkErrorMessage(err, "Failed to load order history");
      console.error(`[BusinessDashboard] History fetch error: shopId=${shopId}`, msg);
      setHistoryError(msg);
      toast.error(msg);
    } finally {
      if (historyAbortRef.current === controller) {
        historyAbortRef.current = null;
      }
      inFlightHistoryRef.current = false;
      if (mountedRef.current) {
        setHistoryLoading(false);
      }
    }
  }, [shopId, historyPage, historyFilter, searchQuery]);

  // ── Realtime & Polling setup ─────────────────────────────────────────────
  useEffect(() => {
    mountedRef.current = true;
    fetchQueue();

    let debounceTimer: NodeJS.Timeout | null = null;
    const scheduleRefresh = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        fetchQueue(true);
      }, 300);
    };

    let realtimeActive = false;
    const channel = supabase
      .channel(`shop_orders_queue_${shopId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "orders",
          filter: `shop_id=eq.${shopId}`,
        },
        (payload) => {
          const nextStatus = (payload?.new as { status?: string } | undefined)?.status;
          const prevStatus = (payload?.old as { status?: string } | undefined)?.status;
          const paidStatuses = new Set(["accepted", "printing", "ready", "completed", "cancelled"]);
          if (
            (nextStatus && !paidStatuses.has(nextStatus)) &&
            (!prevStatus || !paidStatuses.has(prevStatus))
          ) {
            return;
          }
          scheduleRefresh();
        }
      )
      .subscribe((status) => {
        realtimeActive = status === "SUBSCRIBED";
        if (mountedRef.current) {
          setRealtimeConnected(realtimeActive);
        }
        if (realtimeActive && Date.now() - lastQueueFetchAtRef.current > 2_000) {
          scheduleRefresh();
        }
      });

    // Skip background polling while tab is hidden; stretch fallback interval to 45s when Realtime is healthy
    let lastPollAt = Date.now();
    const intervalId = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      const now = Date.now();
      if (realtimeActive && now - lastPollAt < 45000) return;
      lastPollAt = now;
      fetchQueue(true);
    }, 10000);

    const onVisibilityOrPageShow = () => {
      if (!mountedRef.current) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (!errorRef.current && Date.now() - lastQueueFetchAtRef.current < 4_000) return;
      fetchQueue(!errorRef.current);
    };
    document.addEventListener("visibilitychange", onVisibilityOrPageShow);
    window.addEventListener("pageshow", onVisibilityOrPageShow);
    window.addEventListener("online", onVisibilityOrPageShow);

    return () => {
      mountedRef.current = false;
      if (debounceTimer) clearTimeout(debounceTimer);
      clearInterval(intervalId);
      queueAbortRef.current?.abort();
      queueAbortRef.current = null;
      historyAbortRef.current?.abort();
      historyAbortRef.current = null;
      inFlightQueueRef.current = false;
      inFlightHistoryRef.current = false;
      document.removeEventListener("visibilitychange", onVisibilityOrPageShow);
      window.removeEventListener("pageshow", onVisibilityOrPageShow);
      window.removeEventListener("online", onVisibilityOrPageShow);
      supabase.removeChannel(channel);
    };
  }, [shopId, supabase, fetchQueue]);

  useEffect(() => {
    if (viewMode === "history") {
      fetchHistory();
    }
  }, [viewMode, fetchHistory]);

  // Open specific order when navigated from Notification Center, Browser Alert, or Web Push
  useEffect(() => {
    const syncOrderFromUrl = () => {
      const targetOrderId = new URLSearchParams(window.location.search).get("orderId");
      if (targetOrderId) {
        setSelectedOrder({ id: targetOrderId } as Order);
        fetchQueue(true);
      }
    };

    syncOrderFromUrl();

    const onOpenOrder = (e: Event) => {
      const orderId = (e as CustomEvent<{ orderId?: string }>).detail?.orderId;
      if (orderId) {
        setSelectedOrder({ id: orderId } as Order);
        fetchQueue(true);
      }
    };

    window.addEventListener("popstate", syncOrderFromUrl);
    window.addEventListener("yp:open-order", onOpenOrder);
    return () => {
      window.removeEventListener("popstate", syncOrderFromUrl);
      window.removeEventListener("yp:open-order", onOpenOrder);
    };
  }, [fetchQueue]);

  // ── Status Transition (Only updates UI after 2xx; surfaces 409) ─────────
  const updateStatus = async (orderId: string, newStatus: string) => {
    if (isUpdating === orderId) return;
    setIsUpdating(orderId);
    try {
      const res = await fetchWithTimeout(`/api/orders/${orderId}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: newStatus }),
        timeoutMs: 10_000,
        timeoutMessage: "Status update timed out. Refreshing queue...",
      });
      const data = await res.json().catch(() => ({}));
      if (!mountedRef.current) return;

      if (!res.ok) {
        throw new Error(data.error || `Status update failed (${res.status})`);
      }

      if (newStatus === "completed") {
        toast.success("Order marked as handed over");
      } else {
        toast.success(`Order status updated to ${newStatus}`);
      }

      if (newStatus === "completed" || newStatus === "cancelled") {
        if (selectedOrder?.id === orderId) {
          setSelectedOrder(null);
        }
      }

      await fetchQueue(true);
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      const msg = getNetworkErrorMessage(err, "Failed to update status");
      console.error(`[BusinessDashboard] Status transition error: orderId=${orderId} newStatus=${newStatus}`, msg);
      toast.error(msg);
      // Reload authoritative queue state so uncertain timeouts do not leave stale UI
      await fetchQueue(true);
    } finally {
      if (mountedRef.current) {
        setIsUpdating(null);
      }
    }
  };

  const getInitials = (fullName: string) => {
    const parts = (fullName || "Student").trim().split(" ");
    return `${parts[0]?.charAt(0) || ""}${parts[1]?.charAt(0) || ""}`.toUpperCase() || "ST";
  };

  const formatTime = (isoString: string) => {
    return new Date(isoString).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
  };

  const formatDate = (isoString: string) => {
    return new Date(isoString).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  // Filter queue by search (supports daily order number e.g. 01 / #01, order ID, and student name)
  const filterList = useCallback(
    (list: Order[]) => {
      const cleaned = normalizeOrderSearchQuery(searchQuery).toLowerCase();
      if (!cleaned) return list;
      return list.filter((o) => {
        const name = `${o.student?.full_name || ""}`.toLowerCase();
        const daily = `${o.daily_order_number || ""}`.toLowerCase();
        const num = `${o.order_number || ""}`.toLowerCase();
        const id = o.id.toLowerCase();
        return (
          daily === cleaned ||
          daily.includes(cleaned) ||
          num.includes(cleaned) ||
          name.includes(cleaned) ||
          id.includes(cleaned)
        );
      });
    },
    [searchQuery]
  );

  const acceptedOrders = useMemo(() => filterList(queue.accepted), [queue.accepted, filterList]);
  const printingOrders = useMemo(() => filterList(queue.printing), [queue.printing, filterList]);
  const readyOrders = useMemo(() => filterList(queue.ready), [queue.ready, filterList]);

  const totalActive = acceptedOrders.length + printingOrders.length + readyOrders.length;

  // ── Render Loading State ─────────────────────────────────────────────────
  if (loading) {
    return (
      <div className="h-full bg-[#F8FAFC] p-4 sm:p-6 space-y-6 animate-pulse">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-4 rounded-2xl border border-slate-200">
          <div className="space-y-2">
            <div className="h-6 w-40 bg-slate-200 rounded" />
            <div className="h-4 w-56 bg-slate-100 rounded" />
          </div>
          <div className="flex gap-2">
            <div className="h-10 w-24 bg-slate-200 rounded-xl" />
            <div className="h-10 w-24 bg-slate-100 rounded-xl" />
          </div>
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          {[1, 2, 3].map((col) => (
            <div key={col} className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3">
              <div className="h-5 w-28 bg-slate-200 rounded" />
              <div className="h-28 bg-slate-100 rounded-xl" />
              <div className="h-28 bg-slate-100 rounded-xl" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  // ── Render Error State ───────────────────────────────────────────────────
  if (error) {
    return (
      <div className="h-full flex flex-col items-center justify-center bg-[#F9FAFB] p-8">
        <div className="bg-white rounded-3xl p-8 max-w-md w-full text-center shadow-lg border border-red-100 flex flex-col items-center">
          <div className="w-12 h-12 rounded-full bg-red-100 text-red-600 flex items-center justify-center mb-4">
            <AlertCircle className="w-6 h-6" />
          </div>
          <h2 className="text-xl font-bold text-slate-900 mb-2">Unable to Load Orders</h2>
          <p className="text-sm text-slate-600 mb-6">{error}</p>
          <button
            onClick={() => fetchQueue()}
            className="w-full py-3 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-xl flex items-center justify-center gap-2 transition"
          >
            <RefreshCw className="w-4 h-4" />
            Try Again
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full w-full overflow-x-hidden">
      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-h-0 overflow-y-auto lg:overflow-hidden relative bg-[#F8FAFC]">
        {/* Top Header */}
        <header className="flex flex-col sm:flex-row sm:items-center justify-between px-4 sm:px-6 py-4 shrink-0 bg-white border-b border-slate-200/80 gap-3">
          <div className="flex flex-wrap items-center justify-between sm:justify-start gap-3">
            <div className="flex items-center gap-2">
              <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">Shop Orders</h1>
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${
                  realtimeConnected
                    ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                    : "bg-slate-100 text-slate-500 border border-slate-200"
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    realtimeConnected ? "bg-emerald-500 animate-pulse" : "bg-slate-400"
                  }`}
                />
                {realtimeConnected ? "Live" : "Syncing"}
              </span>
            </div>
            <div className="flex items-center bg-slate-100 p-1 rounded-xl">
              <button
                type="button"
                onClick={() => setViewMode("kanban")}
                className={`min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 ${
                  viewMode === "kanban" ? "bg-white text-[#2A5BE9] shadow-xs" : "text-slate-600 hover:text-slate-900"
                }`}
              >
                <Columns className="w-3.5 h-3.5" />
                Live Queue ({totalActive})
              </button>
              {canViewHistory && (
                <button
                  type="button"
                  onClick={() => setViewMode("history")}
                  className={`min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 ${
                    viewMode === "history" ? "bg-white text-[#2A5BE9] shadow-xs" : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  <Clock className="w-3.5 h-3.5" />
                  History
                </button>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <div className="relative flex-1 sm:w-64">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                aria-label="Search orders by daily number, ID, or student"
                placeholder="Search #01, order ID, or student..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full min-h-[44px] pl-9 pr-3 py-2 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#2A5BE9]/20 focus:border-[#2A5BE9] text-xs sm:text-sm font-medium text-slate-800"
              />
            </div>
            <button
              type="button"
              onClick={() => (viewMode === "kanban" ? fetchQueue() : fetchHistory())}
              aria-label="Refresh orders"
              className="min-w-[44px] min-h-[44px] flex items-center justify-center text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-xl border border-slate-200 transition shrink-0"
              title="Refresh"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
          </div>
        </header>

        {newOrderBannerCount > 0 && (
          <div className="px-4 sm:px-6 pt-3 shrink-0">
            <div className="bg-[#2A5BE9] text-white rounded-2xl px-4 py-2.5 flex items-center justify-between gap-3 shadow-sm">
              <button
                type="button"
                onClick={() => {
                  setViewMode("kanban");
                  setMobileStage("accepted");
                  setNewOrderBannerCount(0);
                }}
                className="text-xs font-bold text-left flex-1"
              >
                {newOrderBannerCount === 1
                  ? "New paid order arrived — tap to view"
                  : `${newOrderBannerCount} new paid orders arrived — tap to view`}
              </button>
              <button
                type="button"
                onClick={() => setNewOrderBannerCount(0)}
                className="px-2.5 py-1 rounded-lg bg-white/20 hover:bg-white/30 text-[11px] font-bold shrink-0"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {/* Dashboard Summary Cards (Real DB counts + revenue for Owner/Manager) */}
        <section aria-label="Queue summary" className="px-4 sm:px-6 pt-4 shrink-0">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
            <div className="bg-white rounded-2xl p-3 border border-slate-200/80 shadow-xs">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">New / Accepted</span>
              <p className="text-xl font-black text-[#2A5BE9] mt-0.5">{queue.accepted.length}</p>
            </div>
            <div className="bg-white rounded-2xl p-3 border border-slate-200/80 shadow-xs">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Printing</span>
              <p className="text-xl font-black text-orange-600 mt-0.5">{queue.printing.length}</p>
            </div>
            <div className="bg-white rounded-2xl p-3 border border-slate-200/80 shadow-xs">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Ready Pickup</span>
              <p className="text-xl font-black text-emerald-600 mt-0.5">{queue.ready.length}</p>
            </div>
            {canViewOverview && (
              <>
                <div className="bg-white rounded-2xl p-3 border border-slate-200/80 shadow-xs">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Pending Pay</span>
                  <p className="text-xl font-black text-slate-700 mt-0.5">
                    {overview ? overview.pending_count : "—"}
                  </p>
                </div>
                <div className="bg-white rounded-2xl p-3 border border-slate-200/80 shadow-xs">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Completed Today</span>
                  <p className="text-xl font-black text-slate-900 mt-0.5">
                    {overview ? overview.completed_today_count : "—"}
                  </p>
                </div>
                <div className="bg-white rounded-2xl p-3 border border-slate-200/80 shadow-xs">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Today Revenue</span>
                  <p className="text-xl font-black text-slate-900 mt-0.5">
                    {overview ? `₹${(overview.revenue_today_paise / 100).toFixed(0)}` : "—"}
                  </p>
                </div>
              </>
            )}
          </div>
        </section>

        {/* View Content */}
        {viewMode === "kanban" ? (
          /* Adaptive Queue: Status Tabs on Mobile/Tablet (<1024px), 3-Column Board on Desktop (>=1024px) */
          <div className="flex-1 lg:overflow-hidden p-4 sm:p-6 flex flex-col min-h-0">
            {/* Mobile / Tablet Stage Tabs */}
            <div className="grid grid-cols-3 gap-2 mb-4 lg:hidden shrink-0">
              {[
                { key: "accepted" as const, label: "New", count: acceptedOrders.length, activeCls: "bg-[#2A5BE9] text-white" },
                { key: "printing" as const, label: "Printing", count: printingOrders.length, activeCls: "bg-orange-500 text-white" },
                { key: "ready" as const, label: "Ready", count: readyOrders.length, activeCls: "bg-emerald-600 text-white" },
              ].map((st) => (
                <button
                  key={st.key}
                  type="button"
                  onClick={() => setMobileStage(st.key)}
                  className={`min-h-[44px] px-2 rounded-2xl text-xs font-bold flex items-center justify-center gap-1.5 border transition-all ${
                    mobileStage === st.key
                      ? `${st.activeCls} border-transparent shadow-sm`
                      : "bg-white text-slate-600 border-slate-200"
                  }`}
                >
                  <span>{st.label}</span>
                  <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-black ${mobileStage === st.key ? "bg-white/20 text-white" : "bg-slate-100 text-slate-700"}`}>
                    {st.count}
                  </span>
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 flex-1 min-h-0">
              {/* 1. Accepted Column */}
              <div className={`${mobileStage === "accepted" ? "flex" : "hidden lg:flex"} flex-col bg-slate-100/70 rounded-2xl p-3.5 sm:p-4 lg:h-full lg:overflow-hidden border border-slate-200/70`}>
                <div className="flex items-center justify-between pb-3 mb-3 border-b border-slate-200">
                  <div className="flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full bg-[#2A5BE9]"></span>
                    <h2 className="font-bold text-slate-800 text-sm">Accepted</h2>
                  </div>
                  <span className="bg-[#E9F0FF] text-[#2A5BE9] text-xs font-black px-2 py-0.5 rounded-full">
                    {acceptedOrders.length}
                  </span>
                </div>

                <div className="flex-1 lg:overflow-y-auto grid grid-cols-1 md:grid-cols-2 lg:grid-cols-1 gap-3 content-start">
                  {acceptedOrders.length === 0 ? (
                    <div className="md:col-span-2 lg:col-span-1 h-40 flex flex-col items-center justify-center text-center p-4">
                      <p className="text-xs font-semibold text-slate-400">No new orders waiting</p>
                    </div>
                  ) : (
                    acceptedOrders.map((order) => (
                      <KanbanCard
                        key={order.id}
                        order={order}
                        selected={selectedOrder?.id === order.id}
                        onClick={() => setSelectedOrder(order)}
                        getInitials={getInitials}
                        formatTime={formatTime}
                        actionButton={
                          <button
                            type="button"
                            disabled={isUpdating === order.id || !isOrderPaid(order)}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (!isOrderPaid(order)) return;
                              updateStatus(order.id, "printing");
                            }}
                            className="flex-1 min-h-[44px] py-2 px-3 bg-[#2A5BE9] hover:bg-[#1f4cd9] text-white text-xs font-bold rounded-xl transition shadow-sm disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-1.5"
                          >
                            <span>Start Printing</span>
                            <ArrowRight className="w-3.5 h-3.5" />
                          </button>
                        }
                      />
                    ))
                  )}
                </div>
              </div>

              {/* 2. Printing Column */}
              <div className={`${mobileStage === "printing" ? "flex" : "hidden lg:flex"} flex-col bg-slate-100/70 rounded-2xl p-3.5 sm:p-4 lg:h-full lg:overflow-hidden border border-slate-200/70`}>
                <div className="flex items-center justify-between pb-3 mb-3 border-b border-slate-200">
                  <div className="flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full bg-orange-500 animate-pulse"></span>
                    <h2 className="font-bold text-slate-800 text-sm">Printing</h2>
                  </div>
                  <span className="bg-orange-100 text-orange-800 text-xs font-black px-2 py-0.5 rounded-full">
                    {printingOrders.length}
                  </span>
                </div>

                <div className="flex-1 lg:overflow-y-auto grid grid-cols-1 md:grid-cols-2 lg:grid-cols-1 gap-3 content-start">
                  {printingOrders.length === 0 ? (
                    <div className="md:col-span-2 lg:col-span-1 h-40 flex flex-col items-center justify-center text-center p-4">
                      <p className="text-xs font-semibold text-slate-400">No print jobs in progress</p>
                    </div>
                  ) : (
                    printingOrders.map((order) => (
                      <KanbanCard
                        key={order.id}
                        order={order}
                        selected={selectedOrder?.id === order.id}
                        onClick={() => setSelectedOrder(order)}
                        getInitials={getInitials}
                        formatTime={formatTime}
                        actionButton={
                          <button
                            type="button"
                            disabled={isUpdating === order.id}
                            onClick={(e) => {
                              e.stopPropagation();
                              updateStatus(order.id, "ready");
                            }}
                            className="flex-1 min-h-[44px] py-2 px-3 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl transition shadow-sm disabled:opacity-50 flex items-center justify-center gap-1.5"
                          >
                            <Check className="w-3.5 h-3.5" />
                            <span>Mark Ready</span>
                          </button>
                        }
                      />
                    ))
                  )}
                </div>
              </div>

              {/* 3. Ready Column */}
              <div className={`${mobileStage === "ready" ? "flex" : "hidden lg:flex"} flex-col bg-slate-100/70 rounded-2xl p-3.5 sm:p-4 lg:h-full lg:overflow-hidden border border-slate-200/70`}>
                <div className="flex items-center justify-between pb-3 mb-3 border-b border-slate-200">
                  <div className="flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full bg-emerald-500"></span>
                    <h2 className="font-bold text-slate-800 text-sm">Ready for Pickup</h2>
                  </div>
                  <span className="bg-emerald-100 text-emerald-800 text-xs font-black px-2 py-0.5 rounded-full">
                    {readyOrders.length}
                  </span>
                </div>

                <div className="flex-1 lg:overflow-y-auto grid grid-cols-1 md:grid-cols-2 lg:grid-cols-1 gap-3 content-start">
                  {readyOrders.length === 0 ? (
                    <div className="md:col-span-2 lg:col-span-1 h-40 flex flex-col items-center justify-center text-center p-4">
                      <p className="text-xs font-semibold text-slate-400">No orders awaiting pickup</p>
                    </div>
                  ) : (
                    readyOrders.map((order) => (
                      <KanbanCard
                        key={order.id}
                        order={order}
                        selected={selectedOrder?.id === order.id}
                        onClick={() => setSelectedOrder(order)}
                        getInitials={getInitials}
                        formatTime={formatTime}
                        actionButton={
                          <button
                            type="button"
                            disabled={
                              isUpdating === order.id ||
                              (!order.paid_at && !order.razorpay_payment_id)
                            }
                            onClick={(e) => {
                              e.stopPropagation();
                              updateStatus(order.id, "completed");
                            }}
                            className="flex-1 min-h-[44px] py-2 px-3 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-xl transition shadow-sm disabled:opacity-50 flex items-center justify-center gap-1.5"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Mark Handed Over</span>
                          </button>
                        }
                      />
                    ))
                  )}
                </div>
              </div>
            </div>
          </div>
        ) : (
          /* History View: Mobile Cards + Desktop Table */
          <div className="flex-1 flex flex-col min-h-0 p-4 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
              <div className="flex items-center gap-2 overflow-x-auto pb-1">
                {[
                  { id: "paid", label: "Paid Orders" },
                  { id: "completed", label: "Completed" },
                  { id: "cancelled", label: "Cancelled" },
                ].map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => {
                      setHistoryFilter(f.id);
                      setHistoryPage(1);
                    }}
                    className={`min-h-[40px] px-3.5 rounded-xl text-xs font-bold transition ${
                      historyFilter === f.id
                        ? "bg-slate-900 text-white shadow-sm"
                        : "bg-white text-slate-600 hover:bg-slate-100 border border-slate-200"
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              <span className="text-xs font-medium text-slate-500">
                Total: {historyTotal} orders
              </span>
            </div>

            <div className="flex-1 bg-white rounded-2xl border border-slate-200 overflow-y-auto">
              {historyLoading ? (
                <div className="p-6 space-y-3 animate-pulse">
                  {[1, 2, 3, 4].map((row) => (
                    <div key={row} className="h-12 bg-slate-100 rounded-xl" />
                  ))}
                </div>
              ) : historyError && historyOrders.length === 0 ? (
                <div className="h-64 flex flex-col items-center justify-center p-6 text-center gap-3">
                  <AlertCircle className="w-8 h-8 text-red-500" />
                  <p className="text-sm font-semibold text-red-700">{historyError}</p>
                  <button
                    type="button"
                    onClick={() => fetchHistory()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold hover:bg-slate-800"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Retry
                  </button>
                </div>
              ) : historyOrders.length === 0 ? (
                <div className="h-64 flex flex-col items-center justify-center text-slate-400">
                  <Search className="w-8 h-8 mb-2 text-slate-300" />
                  <p className="text-sm font-semibold">No orders found in history</p>
                </div>
              ) : (
                <>
                  {/* Mobile History Cards */}
                  <div className="md:hidden divide-y divide-slate-100">
                    {historyOrders.map((ord) => (
                      <div
                        key={ord.id}
                        onClick={() => setSelectedOrder(ord)}
                        className="p-4 space-y-2 hover:bg-slate-50 cursor-pointer"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-sm text-slate-900">
                            {formatSimpleOrderLabel(ord).label}
                          </span>
                          <span className="px-2 py-0.5 rounded-full font-bold uppercase text-[10px] bg-slate-100 text-slate-700">
                            {ord.status.replace("_", " ")}
                          </span>
                        </div>
                        <div className="flex justify-between text-xs text-slate-600">
                          <span>{ord.student?.full_name || "Student"}</span>
                          <span className="font-bold text-slate-900">
                            ₹{((ord.amount_paise || 0) / 100).toFixed(2)}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Desktop History Table */}
                  <table className="hidden md:table w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-100 text-[11px] font-bold text-slate-400 uppercase tracking-wider">
                        <th className="py-3 px-4">Order #</th>
                        <th className="py-3 px-4">Student</th>
                        <th className="py-3 px-4">Date</th>
                        <th className="py-3 px-4">Status</th>
                        <th className="py-3 px-4 text-right">Amount</th>
                        <th className="py-3 px-4 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {historyOrders.map((ord) => (
                        <tr
                          key={ord.id}
                          onClick={() => setSelectedOrder(ord)}
                          className="hover:bg-slate-50 cursor-pointer transition"
                        >
                          <td className="py-3 px-4 font-bold text-slate-800">
                            {formatSimpleOrderLabel(ord).label}
                          </td>
                          <td className="py-3 px-4 font-semibold text-slate-700">
                            {ord.student?.full_name || "Student"}
                          </td>
                          <td className="py-3 px-4 text-slate-500">{formatDate(ord.created_at)}</td>
                          <td className="py-3 px-4">
                            <span
                              className={`px-2 py-0.5 rounded-full font-bold uppercase text-[10px] ${
                                ord.status === "completed"
                                  ? "bg-emerald-100 text-emerald-800"
                                  : ord.status === "cancelled"
                                  ? "bg-red-100 text-red-800"
                                  : "bg-slate-100 text-slate-700"
                              }`}
                            >
                              {ord.status}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right font-bold text-slate-800">
                            ₹{((ord.amount_paise || 0) / 100).toFixed(2)}
                          </td>
                          <td className="py-3 px-4 text-right">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedOrder(ord);
                              }}
                              className="min-h-[36px] px-3 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-[11px] transition"
                            >
                              View
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              )}
            </div>

            {/* Pagination Controls */}
            <div className="flex items-center justify-between mt-4 px-2">
              <span className="text-xs text-slate-500">
                Page {historyPage} of {Math.max(1, Math.ceil(historyTotal / 15))}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={historyPage <= 1}
                  onClick={() => setHistoryPage((p) => Math.max(1, p - 1))}
                  aria-label="Previous history page"
                  className="min-w-[44px] min-h-[44px] flex items-center justify-center bg-white border border-slate-200 rounded-xl text-slate-700 disabled:opacity-40 hover:bg-slate-50 transition"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  disabled={historyPage >= Math.ceil(historyTotal / 15)}
                  onClick={() => setHistoryPage((p) => p + 1)}
                  aria-label="Next history page"
                  className="min-w-[44px] min-h-[44px] flex items-center justify-center bg-white border border-slate-200 rounded-xl text-slate-700 disabled:opacity-40 hover:bg-slate-50 transition"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Details Side Panel */}
      <AnimatePresence>
        {selectedOrder && (
          <OrderDetailsPanel
            key={selectedOrder.id}
            orderId={selectedOrder.id}
            onClose={() => setSelectedOrder(null)}
            onStatusUpdated={() => {
              fetchQueue(true);
              if (viewMode === "history") fetchHistory();
            }}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

// Subcomponent: Kanban Card
function KanbanCard({
  order,
  selected,
  onClick,
  getInitials,
  formatTime,
  actionButton,
}: {
  order: Order;
  selected: boolean;
  onClick: () => void;
  getInitials: (name: string) => string;
  formatTime: (iso: string) => string;
  actionButton: React.ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const [showAllDocs, setShowAllDocs] = useState(false);

  const fullName = order.student?.full_name || "Guest Student";
  const heading = resolveOrderHeading(order);
  const isPaidOrder = isOrderPaid(order);
  const { documents, totalDocuments, totalPages } = extractOrderDocuments(order);
  const specs = extractPrintingSpecs(order);
  const pricing = extractOrderPricing(order);

  const statusBadgeMap: Record<string, { label: string; cls: string }> = {
    accepted: { label: "ACCEPTED", cls: "bg-[#E9F0FF] text-[#2A5BE9]" },
    printing: { label: "PRINTING", cls: "bg-orange-100 text-orange-800" },
    ready: { label: "READY", cls: "bg-emerald-100 text-emerald-800" },
    pending_payment: { label: "PENDING", cls: "bg-amber-100 text-amber-800" },
  };
  const statusBadge = statusBadgeMap[order.status] || {
    label: order.status.replace("_", " ").toUpperCase(),
    cls: "bg-slate-100 text-slate-700",
  };

  const visibleDocs = expanded || showAllDocs ? documents : documents.slice(0, 3);
  const hasHiddenDocs = !expanded && documents.length > 3;

  return (
    <div
      onClick={onClick}
      className={`bg-white rounded-2xl p-4 cursor-pointer transition-all border min-w-0 ${
        selected
          ? "border-[#2A5BE9] shadow-md ring-2 ring-[#2A5BE9]/15"
          : "border-slate-200/80 shadow-sm hover:shadow-md hover:border-slate-300"
      }`}
    >
      {/* A. Order Header */}
      <div className="flex items-start justify-between gap-2.5 mb-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="min-w-[44px] h-11 px-2.5 rounded-xl bg-[#2A5BE9] text-white font-black text-sm flex items-center justify-center shrink-0 shadow-xs">
            {heading.badgeLabel}
          </div>
          <div className="min-w-0">
            <h4 className="font-extrabold text-slate-900 text-sm leading-tight break-words">
              {fullName}
            </h4>
            <p className="text-[11px] text-slate-500 font-medium mt-0.5">
              {formatTime(order.created_at)}
              {totalDocuments > 0 ? ` • ${totalDocuments} ${totalDocuments === 1 ? "file" : "files"}` : ` • ${getInitials(fullName)}`}
            </p>
          </div>
        </div>
        <div className="flex flex-col items-end gap-1 shrink-0">
          <span
            className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider ${
              isPaidOrder
                ? "bg-emerald-100 text-emerald-800"
                : "bg-amber-100 text-amber-800"
            }`}
          >
            {isPaidOrder ? "PAID" : "PENDING"}
          </span>
          <span
            className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider ${statusBadge.cls}`}
          >
            {statusBadge.label}
          </span>
        </div>
      </div>

      {/* B. Document Information */}
      <div className="bg-slate-50 rounded-xl p-3 mb-2.5 border border-slate-100 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500 flex items-center gap-1">
            <FileText className="w-3 h-3 text-[#2A5BE9]" />
            Documents ({totalDocuments})
          </span>
          <span className="text-[11px] font-extrabold text-[#2A5BE9]">
            TOTAL: {totalPages} {totalPages === 1 ? "page" : "pages"}
          </span>
        </div>

        {documents.length > 0 ? (
          <div className="space-y-1.5">
            {visibleDocs.map((doc, idx) => (
              <div
                key={`${doc.id}-${idx}`}
                className="flex items-start justify-between gap-2 text-xs leading-snug"
                title={doc.originalFilename}
              >
                <div className="min-w-0 flex-1 flex items-start gap-1.5">
                  <span className="text-slate-400 font-bold shrink-0">{idx + 1}.</span>
                  <span className="font-semibold text-slate-800 break-all sm:break-words">
                    {doc.originalFilename}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <span className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-[10px] font-bold text-slate-600">
                    {doc.fileTypeLabel}
                  </span>
                  <span className="text-[11px] font-semibold text-slate-600 whitespace-nowrap">
                    {doc.isImage ? "Image" : `${doc.pageCount} ${doc.pageCount === 1 ? "page" : "pages"}`}
                  </span>
                </div>
              </div>
            ))}
            {hasHiddenDocs && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setShowAllDocs((v) => !v);
                }}
                className="text-[11px] font-bold text-[#2A5BE9] hover:underline pt-0.5"
              >
                {showAllDocs ? "Show fewer documents" : `Show all ${documents.length} documents`}
              </button>
            )}
          </div>
        ) : (
          <p className="text-xs text-slate-500">Document details unavailable</p>
        )}
      </div>

      {/* C. Printing Requirements */}
      <div className="bg-slate-50/70 rounded-xl p-2.5 mb-2.5 border border-slate-100 text-xs space-y-1.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-700 font-semibold">
          <span>{specs.paperSize}</span>
          <span className="text-slate-300">•</span>
          <span>{specs.colorLabel}</span>
          <span className="text-slate-300">•</span>
          <span>{specs.sidesLabel}</span>
          <span className="text-slate-300">•</span>
          <span>
            {specs.copies} {specs.copies === 1 ? "Copy" : "Copies"}
          </span>
          {specs.orientation && (
            <>
              <span className="text-slate-300">•</span>
              <span>{specs.orientation}</span>
            </>
          )}
        </div>
        {(specs.bindingLabel || specs.extras.length > 0 || specs.pageRangeText) && (
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-slate-600">
            {specs.hasSpiral ? (
              <span className="font-semibold text-slate-800">
                Spiral ({specs.spiralColor || "Black"})
              </span>
            ) : specs.bindingLabel ? (
              <span className="font-semibold text-slate-800">{specs.bindingLabel}</span>
            ) : null}
            {specs.pageRangeText && <span>Pages: {specs.pageRangeText}</span>}
            {specs.extras.map((extra) => (
              <span key={extra} className="text-slate-700 font-medium">
                {extra}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* D. Order Pricing + Quick Expand */}
      <div className="bg-white rounded-xl border border-slate-200/80 px-3 py-2 mb-3 space-y-1.5">
        {expanded && (
          <div className="space-y-1 pb-1.5 border-b border-slate-100 text-xs text-slate-600">
            <div className="flex justify-between">
              <span>Subtotal</span>
              <span className="font-semibold text-slate-800">
                ₹{(pricing.subtotalPaise / 100).toFixed(2)}
              </span>
            </div>
            {pricing.platformFeePaise > 0 && (
              <div className="flex justify-between">
                <span>Platform Fee</span>
                <span className="font-semibold text-slate-800">
                  ₹{(pricing.platformFeePaise / 100).toFixed(2)}
                </span>
              </div>
            )}
            {order.customer_notes && (
              <p className="text-[11px] text-amber-800 bg-amber-50 rounded-lg px-2 py-1 mt-1">
                Note: {order.customer_notes}
              </p>
            )}
          </div>
        )}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-baseline gap-2 min-w-0">
            <span className="text-xs font-bold text-slate-500">Total</span>
            <span className="text-base font-black text-slate-900">
              ₹{(pricing.totalAmountPaise / 100).toFixed(2)}
            </span>
            {!expanded && pricing.platformFeePaise > 0 && (
              <span className="text-[10px] text-slate-400 font-medium truncate">
                (incl. ₹{(pricing.platformFeePaise / 100).toFixed(2)} fee)
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setExpanded((v) => !v);
            }}
            aria-expanded={expanded}
            className="min-h-[34px] px-2.5 rounded-lg text-[11px] font-bold text-[#2A5BE9] hover:bg-[#E9F0FF]/70 inline-flex items-center gap-1 transition-colors shrink-0"
          >
            <span>{expanded ? "Less" : "Quick Expand"}</span>
            {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* E. Action Buttons */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onClick();
          }}
          className="min-h-[44px] px-3 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 font-bold text-xs shrink-0 transition-colors"
        >
          View Details
        </button>
        {actionButton}
      </div>
    </div>
  );
}
