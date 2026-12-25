"use client";

import React, { useState, useEffect, useCallback, useRef } from "react";
import { Search, ChevronLeft, ChevronRight, FileText, User, Calendar, RefreshCw, AlertCircle } from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { formatSimpleOrderLabel } from "@/lib/orders/order-number";
import {
  fetchWithTimeout,
  getNetworkErrorMessage,
  isAbortError,
} from "@/lib/net/fetch-with-timeout";

const HISTORY_FILTERS = [
  { id: "paid", label: "Paid Orders" },
  { id: "today", label: "Today" },
  { id: "accepted", label: "New" },
  { id: "printing", label: "Printing" },
  { id: "ready", label: "Ready" },
  { id: "completed", label: "Completed" },
  { id: "cancelled", label: "Cancelled" },
  { id: "pending_payment", label: "Pending / Unpaid" },
] as const;

type Order = any; // We can use the same type from Dashboard if extracted, using any for now

function OrderNumberBadge({ order }: { order: Order }) {
  const { label, isSequential, isUnpaid } = formatSimpleOrderLabel(order);
  if (isSequential) {
    return (
      <span className="inline-flex items-center px-2.5 py-1 rounded-lg bg-[#E9F0FF] text-[#2A5BE9] font-extrabold text-sm tracking-tight">
        {label}
      </span>
    );
  }
  if (isUnpaid) {
    return (
      <span className="inline-flex items-center px-2.5 py-1 rounded-lg bg-amber-50 text-amber-700 font-bold text-xs">
        {label}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 font-bold text-xs">
      {label}
    </span>
  );
}

export default function ShopHistoryClient({ shopId }: { shopId: string }) {
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("paid");
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const limit = 15;

  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [updatingOrderId, setUpdatingOrderId] = useState<string | null>(null);

  const supabase = createClient();
  const mountedRef = useRef(true);
  const abortControllerRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef(false);
  const lastFetchAtRef = useRef(0);
  const errorRef = useRef<string | null>(null);
  errorRef.current = error;
  const ordersCountRef = useRef(0);
  ordersCountRef.current = orders.length;

  const fetchOrders = useCallback(async ({ isSilent = false }: { isSilent?: boolean } = {}) => {
    if (isSilent && inFlightRef.current) return;
    if (!isSilent && abortControllerRef.current) {
      abortControllerRef.current.abort();
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;
    inFlightRef.current = true;

    if (!isSilent && mountedRef.current) {
      setLoading(true);
      setError(null);
    }

    try {
      const params = new URLSearchParams({
        page: String(page),
        limit: String(limit),
        filter,
      });
      if (search.trim()) {
        params.set("search", search.trim());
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
        throw new Error(data.error || "Failed to fetch orders");
      }

      lastFetchAtRef.current = Date.now();
      setOrders(data.orders || []);
      setTotal(data.total || 0);
      setError(null);
    } catch (err: unknown) {
      if (isAbortError(err) || !mountedRef.current) return;
      const msg = getNetworkErrorMessage(err, "Could not load orders");
      if (!isSilent || ordersCountRef.current === 0) {
        setError(msg);
      } else {
        toast.error(msg);
      }
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      inFlightRef.current = false;
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, [shopId, page, filter, search]);

  useEffect(() => {
    mountedRef.current = true;
    fetchOrders();
    
    // Subscribe to realtime updates for this shop
    const channel = supabase.channel(`orders_history_${shopId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "orders",
          filter: `shop_id=eq.${shopId}`,
        },
        () => {
          fetchOrders({ isSilent: true });
        }
      )
      .subscribe();

    const handleResumeRecovery = () => {
      if (!mountedRef.current || inFlightRef.current) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (!errorRef.current && Date.now() - lastFetchAtRef.current < 4_000) return;
      fetchOrders({ isSilent: !errorRef.current && ordersCountRef.current > 0 });
    };

    document.addEventListener("visibilitychange", handleResumeRecovery);
    window.addEventListener("pageshow", handleResumeRecovery);

    return () => {
      mountedRef.current = false;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      inFlightRef.current = false;
      document.removeEventListener("visibilitychange", handleResumeRecovery);
      window.removeEventListener("pageshow", handleResumeRecovery);
      supabase.removeChannel(channel);
    };
  }, [shopId, supabase, fetchOrders]);

  const updateStatus = async (orderId: string, newStatus: string, note?: string) => {
    if (updatingOrderId === orderId) return;
    setUpdatingOrderId(orderId);
    try {
      const res = await fetchWithTimeout(`/api/orders/${orderId}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: newStatus, note }),
        timeoutMs: 10_000,
        timeoutMessage: "Status update timed out. Refreshing orders...",
      });
      if (!mountedRef.current) return;
      if (!res.ok) {
        const errData = await res.json().catch(()=>({}));
        throw new Error(errData.error || "Failed to update status");
      }
      toast.success(`Order status updated to ${newStatus}`);
      fetchOrders({ isSilent: true });
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      toast.error(getNetworkErrorMessage(err, "Failed to update status"));
      fetchOrders({ isSilent: true });
    } finally {
      if (mountedRef.current) {
        setUpdatingOrderId(null);
      }
    }
  };

  const totalPages = Math.ceil(total / limit);

  return (
    <div className="flex-1 flex flex-col h-full bg-[#F8FAFC]">
      {/* Top Header */}
      <header className="h-16 md:h-20 flex items-center justify-between px-4 md:px-8 border-b border-[#E5EAF5] bg-white shrink-0 sticky top-0 z-10">
        <div>
          <h1 className="text-xl md:text-[24px] font-bold text-[#111827] tracking-tight">All Orders</h1>
          <p className="text-xs md:text-[14px] text-[#6B7280] font-medium mt-0.5">Search, filter, and view full order history</p>
        </div>
      </header>

      <main className="flex-1 p-4 md:p-8 overflow-y-auto">
        {/* Controls */}
        <div className="flex flex-col md:flex-row gap-4 mb-6">
          <div className="relative flex-1 max-w-md">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
            <input 
              type="text" 
              placeholder="Search order # (e.g. 01, 02)..."
              value={search}
              onChange={(e) => { setSearch(e.target.value); setPage(1); }}
              className="w-full pl-10 pr-4 py-2 rounded-lg border border-slate-200 focus:border-blue-500 focus:ring-1 focus:ring-blue-500 outline-none transition-shadow text-sm"
            />
          </div>
          
          <div className="flex gap-2 overflow-x-auto pb-2 md:pb-0 hide-scrollbar">
            {HISTORY_FILTERS.map((f) => (
              <button 
                key={f.id}
                onClick={() => { setFilter(f.id); setPage(1); }}
                className={`px-4 py-2 rounded-lg text-sm font-medium whitespace-nowrap transition-colors ${filter === f.id ? "bg-blue-600 text-white" : "bg-white border border-slate-200 text-slate-600 hover:bg-slate-50"}`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        {filter === "pending_payment" && (
          <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-xs sm:text-sm text-amber-800">
            Showing incomplete or unpaid checkouts. Orders get a daily sequential number (<span className="font-bold">#01</span>, <span className="font-bold">#02</span>...) only once payment is confirmed.
          </div>
        )}

        {/* Table/Cards */}
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
          
          {/* Desktop Table */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left text-sm whitespace-nowrap">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-6 py-4 font-semibold">Order #</th>
                  <th className="px-6 py-4 font-semibold">Student</th>
                  <th className="px-6 py-4 font-semibold">Document</th>
                  <th className="px-6 py-4 font-semibold">Submitted</th>
                  <th className="px-6 py-4 font-semibold">Status</th>
                  <th className="px-6 py-4 font-semibold text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading && orders.length === 0 ? (
                  [1, 2, 3, 4].map((row) => (
                    <tr key={row} className="animate-pulse">
                      <td className="px-6 py-4"><div className="h-6 w-14 bg-slate-200 rounded-lg" /></td>
                      <td className="px-6 py-4"><div className="h-4 w-28 bg-slate-200 rounded" /></td>
                      <td className="px-6 py-4"><div className="h-4 w-36 bg-slate-100 rounded" /></td>
                      <td className="px-6 py-4"><div className="h-4 w-20 bg-slate-100 rounded" /></td>
                      <td className="px-6 py-4"><div className="h-5 w-16 bg-slate-200 rounded-full" /></td>
                      <td className="px-6 py-4 text-right"><div className="h-4 w-12 bg-slate-200 rounded ml-auto" /></td>
                    </tr>
                  ))
                ) : error && orders.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-6 py-10 text-center">
                      <div className="inline-flex flex-col items-center gap-3">
                        <AlertCircle className="w-7 h-7 text-red-500" />
                        <p className="text-sm font-semibold text-red-700">{error}</p>
                        <button
                          type="button"
                          onClick={() => fetchOrders()}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#2A5BE9] hover:bg-blue-700 text-white text-xs font-bold"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          Retry
                        </button>
                      </div>
                    </td>
                  </tr>
                ) : orders.length === 0 ? (
                  <tr><td colSpan={6} className="px-6 py-8 text-center text-slate-500">No orders found.</td></tr>
                ) : (
                  orders.map(order => (
                    <tr 
                      key={order.id} 
                      onClick={() => setSelectedOrder(order)}
                      className="hover:bg-blue-50/50 cursor-pointer transition-colors"
                    >
                      <td className="px-6 py-4">
                        <OrderNumberBadge order={order} />
                      </td>
                      <td className="px-6 py-4">
                        <div className="flex items-center">
                          <User className="w-4 h-4 text-slate-400 mr-2" />
                          <span className="text-slate-700">{order.student?.full_name || "Guest"}</span>
                        </div>
                      </td>
                      <td className="px-6 py-4">
                        <div className="flex items-center max-w-[200px]">
                          <FileText className="w-4 h-4 text-slate-400 mr-2 shrink-0" />
                          <span className="text-slate-700 truncate">{order.document?.original_filename || "Document.pdf"}</span>
                        </div>
                      </td>
                      <td className="px-6 py-4 text-slate-600">
                        <div className="flex items-center">
                          <Calendar className="w-4 h-4 text-slate-400 mr-2" />
                          {new Date(order.created_at).toLocaleDateString()}
                        </div>
                      </td>
                      <td className="px-6 py-4">
                        <span className={`px-2.5 py-1 rounded-full text-xs font-bold capitalize
                          ${order.status === 'completed' ? 'bg-green-100 text-green-700' : 
                            order.status === 'cancelled' ? 'bg-red-100 text-red-700' : 
                            order.status === 'ready' ? 'bg-blue-100 text-blue-700' : 
                            order.status === 'printing' ? 'bg-orange-100 text-orange-700' :
                            'bg-slate-100 text-slate-700'}
                        `}>
                          {order.status.replace("_", " ")}
                        </span>
                      </td>
                      <td className="px-6 py-4 text-right font-medium text-slate-900">
                        ₹{(order.amount_paise / 100).toFixed(2)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Mobile Cards */}
          <div className="md:hidden flex flex-col divide-y divide-slate-100">
            {loading && orders.length === 0 ? (
              <div className="p-4 space-y-3 animate-pulse">
                {[1, 2, 3].map((card) => (
                  <div key={card} className="p-4 rounded-xl bg-slate-50 space-y-2.5">
                    <div className="flex justify-between">
                      <div className="h-6 w-14 bg-slate-200 rounded-lg" />
                      <div className="h-5 w-16 bg-slate-200 rounded-full" />
                    </div>
                    <div className="h-4 w-36 bg-slate-200 rounded" />
                    <div className="h-3.5 w-24 bg-slate-100 rounded" />
                  </div>
                ))}
              </div>
            ) : error && orders.length === 0 ? (
              <div className="p-8 text-center space-y-3">
                <AlertCircle className="w-7 h-7 text-red-500 mx-auto" />
                <p className="text-sm font-semibold text-red-700">{error}</p>
                <button
                  type="button"
                  onClick={() => fetchOrders()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#2A5BE9] hover:bg-blue-700 text-white text-xs font-bold"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Retry
                </button>
              </div>
            ) : orders.length === 0 ? (
              <div className="p-8 text-center text-slate-500">No orders found.</div>
            ) : (
              orders.map(order => (
                <div 
                  key={order.id} 
                  className="p-4 hover:bg-blue-50/50 cursor-pointer transition-colors" 
                  onClick={() => setSelectedOrder(order)}
                >
                  <div className="flex justify-between items-start mb-3">
                    <OrderNumberBadge order={order} />
                    <span className={`px-2.5 py-1 rounded-full text-[10px] font-bold capitalize
                        ${order.status === 'completed' ? 'bg-green-100 text-green-700' : 
                          order.status === 'cancelled' ? 'bg-red-100 text-red-700' : 
                          order.status === 'ready' ? 'bg-blue-100 text-blue-700' : 
                          order.status === 'printing' ? 'bg-orange-100 text-orange-700' :
                          'bg-slate-100 text-slate-700'}
                      `}>
                        {order.status.replace("_", " ")}
                    </span>
                  </div>
                  <div className="text-xs text-slate-600 space-y-2">
                    <div className="flex justify-between">
                      <span className="text-slate-400">Student:</span>
                      <span className="font-medium text-slate-700">{order.student?.full_name || "Guest"}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-400">Document:</span>
                      <span className="font-medium text-slate-700 truncate max-w-[150px]">{order.document?.original_filename || "Document.pdf"}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-400">Date:</span>
                      <span className="font-medium text-slate-700">{new Date(order.created_at).toLocaleDateString()}</span>
                    </div>
                    <div className="flex justify-between items-center mt-3 pt-3 border-t border-slate-50">
                      <span className="text-slate-500 font-semibold text-sm">Total</span>
                      <span className="font-bold text-slate-900 text-sm">₹{(order.amount_paise / 100).toFixed(2)}</span>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
          
          {/* Pagination */}
          {totalPages > 1 && (
            <div className="px-4 sm:px-6 py-4 border-t border-slate-200 flex items-center justify-between gap-3 bg-slate-50">
              <span className="text-xs sm:text-sm text-slate-600">
                Showing {(page - 1) * limit + 1} to {Math.min(page * limit, total)} of {total} orders
              </span>
              <div className="flex gap-2">
                <button 
                  type="button"
                  disabled={page === 1}
                  onClick={() => setPage(p => p - 1)}
                  aria-label="Previous page"
                  className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button 
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setPage(p => p + 1)}
                  aria-label="Next page"
                  className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}
        </div>
      </main>

      {selectedOrder && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" onClick={() => setSelectedOrder(null)}>
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3 mb-4">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  {selectedOrder.daily_order_number ? "Daily Order Number" : "Order Summary"}
                </p>
                <h2 className="text-2xl font-extrabold text-slate-900">
                  {formatSimpleOrderLabel(selectedOrder).isSequential
                    ? `Order ${formatSimpleOrderLabel(selectedOrder).label}`
                    : `${formatSimpleOrderLabel(selectedOrder).label} Order`}
                </h2>
              </div>
              <OrderNumberBadge order={selectedOrder} />
            </div>
            <div className="mb-6 space-y-2.5 text-sm text-slate-600 bg-slate-50 rounded-xl p-4 border border-slate-100">
              <p className="flex justify-between gap-4">
                <strong className="text-slate-500 font-medium">Student</strong>
                <span className="font-semibold text-slate-900">{selectedOrder.student?.full_name || "Guest"}</span>
              </p>
              <p className="flex justify-between gap-4">
                <strong className="text-slate-500 font-medium">Document</strong>
                <span className="font-semibold text-slate-900 truncate max-w-[240px]">
                  {selectedOrder.document?.original_filename || "Document.pdf"}
                </span>
              </p>
              <p className="flex justify-between gap-4">
                <strong className="text-slate-500 font-medium">Status</strong>
                <span className="font-semibold text-slate-900 capitalize">{String(selectedOrder.status || "").replace("_", " ")}</span>
              </p>
              <p className="flex justify-between gap-4">
                <strong className="text-slate-500 font-medium">Amount</strong>
                <span className="font-bold text-slate-900">₹{((selectedOrder.amount_paise || 0) / 100).toFixed(2)}</span>
              </p>
            </div>
            <div className="flex justify-end gap-3">
              <button 
                onClick={() => setSelectedOrder(null)}
                className="px-4 py-2 bg-slate-100 text-slate-700 font-semibold rounded-lg hover:bg-slate-200"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
