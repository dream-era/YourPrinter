"use client";

import React, { useState, useEffect, useCallback, useRef } from "react";
import {
  fetchWithTimeout,
  getNetworkErrorMessage,
  isAbortError,
} from "@/lib/net/fetch-with-timeout";
import {
  TrendingUp,
  FileText,
  Clock,
  CreditCard,
  Calendar as CalendarIcon,
  Download,
  RefreshCw,
  AlertCircle,
  Users,
  Printer,
  CheckCircle2,
} from "lucide-react";

interface OverviewData {
  orders_today: number;
  revenue_today_paise: number;
  pending_count: number;
  accepted_count: number;
  printing_count: number;
  ready_count: number;
  completed_today_count: number;
  cancelled_today_count: number;
}

interface RevenuePoint {
  day: string;
  revenue_paise: number;
  order_count: number;
}

interface PeakHourPoint {
  hour_of_day: number;
  order_count: number;
}

interface PopularServicesData {
  color_orders: number;
  bw_orders: number;
  double_sided_orders: number;
  single_sided_orders: number;
  binding_none: number;
  binding_staple: number;
  binding_spiral: number;
  binding_hardbound: number;
  lamination_orders: number;
  urgent_orders: number;
}

interface RepeatCustomer {
  student_id: string;
  full_name: string | null;
  order_count: number;
  total_spent_paise: number;
  last_order_at: string;
}

export default function ReportsClient({ shopId }: { shopId: string }) {
  const [days, setDays] = useState<number>(30);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [revenue, setRevenue] = useState<RevenuePoint[]>([]);
  const [peakHours, setPeakHours] = useState<PeakHourPoint[]>([]);
  const [services, setServices] = useState<PopularServicesData | null>(null);
  const [repeatCustomers, setRepeatCustomers] = useState<RepeatCustomer[]>([]);
  const mountedRef = useRef(true);
  const abortControllerRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef(false);
  const lastFetchAtRef = useRef(0);
  const errorRef = useRef<string | null>(null);
  errorRef.current = error;

  const fetchAnalytics = useCallback(async () => {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    inFlightRef.current = true;

    if (mountedRef.current) {
      setLoading(true);
      setError(null);
    }
    try {
      const [ovRes, revRes, peakRes, svcRes, repRes] = await Promise.all([
        fetchWithTimeout(`/api/shops/${shopId}/analytics/overview`, {
          cache: "no-store",
          signal: controller.signal,
          timeoutMs: 10_000,
          timeoutMessage: "Reports timed out while loading overview.",
        }),
        fetchWithTimeout(`/api/shops/${shopId}/analytics/revenue?days=${days}`, {
          cache: "no-store",
          signal: controller.signal,
          timeoutMs: 10_000,
        }),
        fetchWithTimeout(`/api/shops/${shopId}/analytics/peak-hours?days=${days}`, {
          cache: "no-store",
          signal: controller.signal,
          timeoutMs: 10_000,
        }),
        fetchWithTimeout(`/api/shops/${shopId}/analytics/popular-services?days=${days}`, {
          cache: "no-store",
          signal: controller.signal,
          timeoutMs: 10_000,
        }),
        fetchWithTimeout(`/api/shops/${shopId}/analytics/repeat-customers?minOrders=2&limit=10`, {
          cache: "no-store",
          signal: controller.signal,
          timeoutMs: 10_000,
        }),
      ]);

      const [ovJson, revJson, peakJson, svcJson, repJson] = await Promise.all([
        ovRes.json().catch(() => ({})),
        revRes.json().catch(() => ({})),
        peakRes.json().catch(() => ({})),
        svcRes.json().catch(() => ({})),
        repRes.json().catch(() => ({})),
      ]);

      if (!mountedRef.current || controller.signal.aborted) return;
      if (!ovRes.ok) throw new Error(ovJson.error || "Failed to load analytics overview");

      lastFetchAtRef.current = Date.now();
      setOverview(ovJson.overview || null);
      setRevenue(Array.isArray(revJson.revenue) ? revJson.revenue : []);
      setPeakHours(Array.isArray(peakJson.peakHours) ? peakJson.peakHours : []);
      setServices(svcJson.services || null);
      setRepeatCustomers(Array.isArray(repJson.repeatCustomers) ? repJson.repeatCustomers : []);
    } catch (err: unknown) {
      if (isAbortError(err) || !mountedRef.current) return;
      setError(getNetworkErrorMessage(err, "Failed to load reports"));
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      inFlightRef.current = false;
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, [shopId, days]);

  useEffect(() => {
    mountedRef.current = true;
    fetchAnalytics();

    const handleResumeRecovery = () => {
      if (!mountedRef.current || inFlightRef.current) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (!errorRef.current && Date.now() - lastFetchAtRef.current < 15_000) return;
      fetchAnalytics();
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
    };
  }, [fetchAnalytics]);

  const handleExportCsv = () => {
    const header = "Date,Order Count,Revenue (INR)";
    const rows = revenue.map(
      (r) => `${r.day},${r.order_count},${((r.revenue_paise || 0) / 100).toFixed(2)}`
    );
    const csv = [header, ...rows].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `yourprinter-revenue-${days}d.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const totalWindowRevenue = revenue.reduce((acc, r) => acc + Number(r.revenue_paise || 0), 0);
  const totalWindowOrders = revenue.reduce((acc, r) => acc + Number(r.order_count || 0), 0);
  const maxDayRevenue = Math.max(...revenue.map((r) => Number(r.revenue_paise || 0)), 1);
  const maxHourCount = Math.max(...peakHours.map((h) => Number(h.order_count || 0)), 1);

  return (
    <div className="flex min-h-full lg:h-full w-full bg-[#F9FAFB] lg:overflow-hidden">
      <div className="flex-1 flex flex-col min-h-0 lg:h-full lg:overflow-hidden relative">
        {/* Header Row */}
        <header className="flex items-center justify-between px-4 sm:px-8 py-6 shrink-0 bg-[#F9FAFB]">
          <div>
            <h1 className="text-[26px] font-bold text-slate-900 tracking-tight">Reports & Analytics</h1>
            <p className="text-sm text-slate-500 font-medium mt-0.5">
              Live revenue, queue activity, and service breakdown
            </p>
          </div>

          <button
            onClick={fetchAnalytics}
            disabled={loading}
            className="p-2.5 rounded-xl bg-white border border-slate-200 text-slate-500 hover:text-slate-700 transition-colors shadow-sm"
            title="Refresh analytics"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
          </button>
        </header>

        {/* Filters Row */}
        <div className="px-4 sm:px-8 pb-6 shrink-0 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2 bg-white border border-slate-200 rounded-xl p-1 shadow-sm">
            <CalendarIcon className="w-4 h-4 text-[#FF6B57] ml-2.5" />
            {[
              { label: "Last 7 Days", value: 7 },
              { label: "Last 30 Days", value: 30 },
              { label: "Last 90 Days", value: 90 },
            ].map((opt) => (
              <button
                key={opt.value}
                onClick={() => setDays(opt.value)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                  days === opt.value
                    ? "bg-[#FF6B57] text-white"
                    : "text-slate-600 hover:bg-slate-50"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            onClick={handleExportCsv}
            disabled={loading || revenue.length === 0}
            className="bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 px-5 py-2.5 rounded-xl font-bold flex items-center gap-2 text-[14px] shadow-sm transition-all active:scale-95 disabled:opacity-50"
          >
            <Download className="w-4 h-4" />
            Export CSV
          </button>
        </div>

        {/* Scrollable Dashboard */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-8 pb-8 hide-scrollbar space-y-6">
          {loading ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 animate-pulse">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="h-28 bg-white rounded-2xl border border-slate-200" />
              ))}
            </div>
          ) : error ? (
            <div className="bg-red-50 border border-red-200 rounded-2xl p-6 text-center max-w-md mx-auto mt-10">
              <AlertCircle className="w-8 h-8 text-red-500 mx-auto mb-2" />
              <p className="text-sm font-semibold text-red-700 mb-4">{error}</p>
              <button
                onClick={fetchAnalytics}
                className="px-4 py-2 bg-red-600 text-white rounded-xl text-sm font-bold hover:bg-red-700"
              >
                Retry
              </button>
            </div>
          ) : (
            <>
              {/* Overview Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-sm">
                  <div className="flex items-center justify-between text-slate-500 text-xs font-bold uppercase tracking-wider mb-2">
                    <span>Today&apos;s Revenue</span>
                    <CreditCard className="w-4 h-4 text-emerald-500" />
                  </div>
                  <p className="text-2xl font-black text-slate-900">
                    ₹{((overview?.revenue_today_paise || 0) / 100).toFixed(2)}
                  </p>
                  <p className="text-xs text-slate-500 mt-1">
                    {overview?.orders_today || 0} orders today
                  </p>
                </div>

                <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-sm">
                  <div className="flex items-center justify-between text-slate-500 text-xs font-bold uppercase tracking-wider mb-2">
                    <span>{days}-Day Revenue</span>
                    <TrendingUp className="w-4 h-4 text-blue-600" />
                  </div>
                  <p className="text-2xl font-black text-slate-900">
                    ₹{(totalWindowRevenue / 100).toFixed(2)}
                  </p>
                  <p className="text-xs text-slate-500 mt-1">{totalWindowOrders} paid orders</p>
                </div>

                <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-sm">
                  <div className="flex items-center justify-between text-slate-500 text-xs font-bold uppercase tracking-wider mb-2">
                    <span>Active Queue</span>
                    <Printer className="w-4 h-4 text-orange-500" />
                  </div>
                  <p className="text-2xl font-black text-slate-900">
                    {Number(overview?.accepted_count || 0) +
                      Number(overview?.printing_count || 0) +
                      Number(overview?.ready_count || 0)}
                  </p>
                  <p className="text-xs text-slate-500 mt-1">
                    {overview?.accepted_count || 0} queued · {overview?.printing_count || 0} printing ·{" "}
                    {overview?.ready_count || 0} ready
                  </p>
                </div>

                <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-sm">
                  <div className="flex items-center justify-between text-slate-500 text-xs font-bold uppercase tracking-wider mb-2">
                    <span>Completed Today</span>
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  </div>
                  <p className="text-2xl font-black text-slate-900">
                    {overview?.completed_today_count || 0}
                  </p>
                  <p className="text-xs text-slate-500 mt-1">
                    {overview?.cancelled_today_count || 0} cancelled today
                  </p>
                </div>
              </div>

              {/* Revenue & Peak Hours */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="bg-white rounded-2xl p-6 border border-slate-200 shadow-sm">
                  <div className="flex items-center gap-2 mb-4">
                    <FileText className="w-4 h-4 text-blue-600" />
                    <h2 className="font-bold text-slate-900">Daily Revenue ({days}d)</h2>
                  </div>
                  {revenue.length === 0 ? (
                    <p className="text-sm text-slate-500 py-8 text-center">
                      No paid orders in the selected window yet.
                    </p>
                  ) : (
                    <div className="space-y-3 max-h-72 overflow-y-auto pr-1">
                      {revenue.map((point) => {
                        const pct = Math.max(
                          6,
                          Math.round((Number(point.revenue_paise || 0) / maxDayRevenue) * 100)
                        );
                        return (
                          <div key={point.day} className="space-y-1">
                            <div className="flex justify-between text-xs font-semibold text-slate-600">
                              <span>{new Date(point.day).toLocaleDateString()}</span>
                              <span>
                                ₹{(Number(point.revenue_paise || 0) / 100).toFixed(2)} ({point.order_count} orders)
                              </span>
                            </div>
                            <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
                              <div
                                className="h-full bg-blue-600 rounded-full"
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="bg-white rounded-2xl p-6 border border-slate-200 shadow-sm">
                  <div className="flex items-center gap-2 mb-4">
                    <Clock className="w-4 h-4 text-[#FF6B57]" />
                    <h2 className="font-bold text-slate-900">Peak Hours ({days}d)</h2>
                  </div>
                  {peakHours.length === 0 ? (
                    <p className="text-sm text-slate-500 py-8 text-center">
                      No hourly order activity recorded yet.
                    </p>
                  ) : (
                    <div className="space-y-2.5 max-h-72 overflow-y-auto pr-1">
                      {peakHours.map((h) => {
                        const pct = Math.max(
                          6,
                          Math.round((Number(h.order_count || 0) / maxHourCount) * 100)
                        );
                        const label = `${String(h.hour_of_day).padStart(2, "0")}:00`;
                        return (
                          <div key={h.hour_of_day} className="flex items-center gap-3 text-xs">
                            <span className="w-12 font-bold text-slate-600">{label}</span>
                            <div className="flex-1 h-2.5 bg-slate-100 rounded-full overflow-hidden">
                              <div
                                className="h-full bg-[#FF6B57] rounded-full"
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                            <span className="w-16 text-right font-semibold text-slate-700">
                              {h.order_count} orders
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              {/* Popular Services & Repeat Customers */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="bg-white rounded-2xl p-6 border border-slate-200 shadow-sm">
                  <h2 className="font-bold text-slate-900 mb-4">Popular Services ({days}d)</h2>
                  {!services ? (
                    <p className="text-sm text-slate-500 py-6 text-center">No service data yet.</p>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                      {[
                        { label: "B&W Orders", val: services.bw_orders },
                        { label: "Color Orders", val: services.color_orders },
                        { label: "Single-Sided", val: services.single_sided_orders },
                        { label: "Double-Sided", val: services.double_sided_orders },
                        { label: "Spiral Binding", val: services.binding_spiral },
                        { label: "Stapled", val: services.binding_staple },
                        { label: "Hardbound", val: services.binding_hardbound },
                        { label: "Lamination", val: services.lamination_orders },
                      ].map((item) => (
                        <div
                          key={item.label}
                          className="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-slate-50 border border-slate-100"
                        >
                          <span className="text-slate-600 font-medium">{item.label}</span>
                          <span className="font-bold text-slate-900">{item.val || 0}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="bg-white rounded-2xl p-6 border border-slate-200 shadow-sm">
                  <div className="flex items-center gap-2 mb-4">
                    <Users className="w-4 h-4 text-emerald-600" />
                    <h2 className="font-bold text-slate-900">Repeat Customers</h2>
                  </div>
                  {repeatCustomers.length === 0 ? (
                    <p className="text-sm text-slate-500 py-6 text-center">
                      No repeat customers (2+ orders) yet.
                    </p>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {repeatCustomers.map((c) => (
                        <div
                          key={c.student_id}
                          className="py-3 flex items-center justify-between text-sm"
                        >
                          <div>
                            <p className="font-bold text-slate-900">
                              {c.full_name || "Customer"}
                            </p>
                            <p className="text-xs text-slate-500">
                              {c.order_count} orders · Last:{" "}
                              {new Date(c.last_order_at).toLocaleDateString()}
                            </p>
                          </div>
                          <span className="font-bold text-emerald-700">
                            ₹{(Number(c.total_spent_paise || 0) / 100).toFixed(2)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
