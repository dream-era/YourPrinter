import React from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import {
  ClipboardList,
  IndianRupee,
  Printer,
  CheckCircle2,
  Clock,
  Users,
  BarChart3,
  Settings,
  CreditCard,
  ArrowRight,
} from "lucide-react";
import { resolveUserShop } from "@/lib/auth/resolve-user-shop";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import { formatSimpleOrderLabel, getDisplayOrderNumber } from "@/lib/orders/order-number";

export const dynamic = "force-dynamic";

export default async function BusinessOverviewPage() {
  const { shopId, isOwner, staffRole } = await resolveUserShop();

  if (!isOwner && staffRole !== "manager") {
    redirect("/shop/orders");
  }

  const admin = getServiceRoleClient();
  const [
    { data: shop },
    { data: overviewRows, error: overviewError },
    { data: activeOrders, error: ordersError },
  ] = await Promise.all([
    admin.from("shops").select("name, status").eq("id", shopId).maybeSingle(),
    admin.rpc("shop_dashboard_overview", { p_shop_id: shopId }),
    admin
      .from("orders")
      .select("*")
      .eq("shop_id", shopId)
      .in("status", ["accepted", "printing", "ready"])
      .order("created_at", { ascending: false })
      .limit(6),
  ]);

  const ov = !overviewError
    ? Array.isArray(overviewRows)
      ? overviewRows[0]
      : overviewRows
    : null;
  const safeActiveOrders = !ordersError && Array.isArray(activeOrders) ? activeOrders : [];
  const acceptedCount = Number(ov?.accepted_count || 0);
  const printingCount = Number(ov?.printing_count || 0);
  const readyCount = Number(ov?.ready_count || 0);
  const pendingCount = Number(ov?.pending_count || 0);
  const completedToday = Number(ov?.completed_today_count || 0);
  const revenueTodayPaise = Number(ov?.revenue_today_paise || 0);

  const isShopOnline = shop?.status === "active";

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-6xl mx-auto w-full space-y-5 sm:space-y-6">
      <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight truncate">
              {shop?.name || "Shop"}
            </h1>
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-bold ${
                isShopOnline
                  ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                  : "bg-amber-50 text-amber-700 border border-amber-200"
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  isShopOnline ? "bg-emerald-500" : "bg-amber-500"
                }`}
              />
              {isShopOnline ? "Online" : shop?.status || "Offline"}
            </span>
          </div>
          <p className="text-sm text-slate-500 font-medium mt-1">
            Live order queue metrics and quick shop controls
          </p>
        </div>
        <Link
          href="/shop/orders"
          className="w-full sm:w-auto min-h-[48px] px-5 bg-[#2A5BE9] hover:bg-[#1f4cd9] text-white font-bold text-sm rounded-2xl inline-flex items-center justify-center gap-2 shadow-lg shadow-[#2A5BE9]/20 transition-colors shrink-0"
        >
          <ClipboardList className="w-4 h-4" />
          Open Orders
          <ArrowRight className="w-4 h-4" />
        </Link>
      </header>

      {/* Real DB Summary Cards: 4 operational cards on mobile, all 6 on desktop */}
      <section aria-label="Dashboard summary" className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3 sm:gap-3.5">
        <div className="bg-white rounded-2xl p-4 border border-slate-200/80 shadow-xs">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">New Orders</p>
          <p className="text-2xl font-black text-[#2A5BE9] mt-1">{acceptedCount}</p>
        </div>
        <div className="hidden md:block bg-white rounded-2xl p-4 border border-slate-200/80 shadow-xs">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Pending Pay</p>
          <p className="text-2xl font-black text-slate-700 mt-1">{pendingCount}</p>
        </div>
        <div className="bg-white rounded-2xl p-4 border border-slate-200/80 shadow-xs">
          <div className="flex items-center justify-between">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Printing</p>
            <Printer className="w-4 h-4 text-orange-500" />
          </div>
          <p className="text-2xl font-black text-orange-600 mt-1">{printingCount}</p>
        </div>
        <div className="bg-white rounded-2xl p-4 border border-slate-200/80 shadow-xs">
          <div className="flex items-center justify-between">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Ready</p>
            <Clock className="w-4 h-4 text-emerald-600" />
          </div>
          <p className="text-2xl font-black text-emerald-600 mt-1">{readyCount}</p>
        </div>
        <div className="bg-white rounded-2xl p-4 border border-slate-200/80 shadow-xs">
          <div className="flex items-center justify-between">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Completed Today</p>
            <CheckCircle2 className="w-4 h-4 text-slate-500" />
          </div>
          <p className="text-2xl font-black text-slate-900 mt-1">{completedToday}</p>
        </div>
        <div className="hidden md:block bg-white rounded-2xl p-4 border border-slate-200/80 shadow-xs">
          <div className="flex items-center justify-between">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Today Revenue</p>
            <IndianRupee className="w-4 h-4 text-[#2A5BE9]" />
          </div>
          <p className="text-2xl font-black text-slate-900 mt-1">
            ₹{(revenueTodayPaise / 100).toFixed(2)}
          </p>
        </div>
      </section>

      {/* Active Queue Snapshot & Shortcuts */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <section className="lg:col-span-7 bg-white rounded-3xl p-5 border border-slate-200/80 shadow-xs">
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-bold text-base text-slate-900">Active Queue Preview</h2>
            <Link href="/shop/orders" className="text-xs font-bold text-[#2A5BE9] hover:underline">
              Manage All
            </Link>
          </div>
          {overviewError || ordersError ? (
            <div className="py-6 px-4 rounded-2xl bg-amber-50 border border-amber-200 text-xs sm:text-sm text-amber-900 font-medium">
              Unable to load some live queue metrics right now. Open Live Queue to manage active orders.
            </div>
          ) : safeActiveOrders.length === 0 ? (
            <div className="py-10 text-center text-sm text-slate-500">
              No active orders in queue right now.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {safeActiveOrders.map((o: any) => (
                <Link
                  key={o.id}
                  href="/shop/orders"
                  className="py-3 flex items-center justify-between gap-3 hover:bg-slate-50 px-2 rounded-xl transition-colors"
                >
                  <div className="min-w-0">
                    <p className="font-bold text-sm text-slate-900">
                      {formatSimpleOrderLabel(o).isSequential
                        ? formatSimpleOrderLabel(o).label
                        : `#${getDisplayOrderNumber(o)}`}
                    </p>
                    <p className="text-xs text-slate-500 capitalize">{o.status.replace("_", " ")}</p>
                  </div>
                  <span className="font-bold text-sm text-slate-900 shrink-0">
                    ₹{(Number(o.amount_paise || 0) / 100).toFixed(2)}
                  </span>
                </Link>
              ))}
            </div>
          )}
        </section>

        <section className="lg:col-span-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-3">
          {[
            { href: "/shop/settings/services", title: "Printing Services", desc: "Toggle supported services, binding & add-ons", icon: IndianRupee, show: true, desktopOnly: false },
            { href: "/shop/pricing", title: "Pricing & Matrix", desc: "Update page rates, binding, and rules", icon: IndianRupee, show: true, desktopOnly: false },
            { href: "/shop/staff", title: "Staff Management", desc: "Invite counter staff and manage PINs", icon: Users, show: isOwner, desktopOnly: true },
            { href: "/shop/reports", title: "Reports & Analytics", desc: "View revenue trends and peak hours", icon: BarChart3, show: true, desktopOnly: true },
            { href: "/shop/settings", title: "Shop Settings", desc: "Edit shop hours, address, and contact", icon: Settings, show: true, desktopOnly: false },
            { href: "/shop/settings/payment", title: "Razorpay Payments", desc: "Verify keys and webhook status", icon: CreditCard, show: isOwner, desktopOnly: false },
          ]
            .filter((item) => item.show)
            .map((item) => {
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`${item.desktopOnly ? "hidden md:flex" : "flex"} bg-white hover:border-[#A5B4DE] rounded-2xl p-4 border border-slate-200/80 shadow-xs items-center gap-3.5 transition-all`}
                >
                  <div className="w-10 h-10 rounded-xl bg-[#E9F0FF] text-[#2A5BE9] flex items-center justify-center shrink-0">
                    <Icon className="w-5 h-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="font-bold text-sm text-slate-900">{item.title}</p>
                    <p className="text-xs text-slate-500 truncate">{item.desc}</p>
                  </div>
                  <ArrowRight className="w-4 h-4 text-slate-400 shrink-0" />
                </Link>
              );
            })}
        </section>
      </div>
    </div>
  );
}
