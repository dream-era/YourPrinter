"use client";

import React, { useState, useEffect } from "react";
import Link from "next/link";
import Image from "next/image";
import { usePathname, useRouter } from "next/navigation";
import {
  LayoutDashboard,
  ClipboardList,
  Clock,
  Users,
  IndianRupee,
  BarChart3,
  Settings,
  SlidersHorizontal,
  CreditCard,
  HelpCircle,
  Menu,
  X,
  LogOut,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { PaymentBanner } from "@/components/shop/PaymentBanner";
import BusinessNotificationCenter from "@/components/business/BusinessNotificationCenter";
import InstallAppButton from "@/components/pwa/InstallAppButton";
import { toast } from "sonner";

type EffectiveRole = "owner" | "manager" | "printer_operator" | "cashier";

interface BusinessShellProps {
  children: React.ReactNode;
  shopId: string;
  shopName: string;
  shopStatus: string;
  isOwner: boolean;
  staffRole: string | null;
}

const ROLE_LABELS: Record<EffectiveRole, string> = {
  owner: "Owner",
  manager: "Manager",
  printer_operator: "Operator",
  cashier: "Cashier",
};

export default function BusinessShell({
  children,
  shopId,
  shopName,
  shopStatus,
  isOwner,
  staffRole,
}: BusinessShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [activeOrdersCount, setActiveOrdersCount] = useState<number>(0);

  const effectiveRole: EffectiveRole = isOwner
    ? "owner"
    : ((staffRole as EffectiveRole) || "printer_operator");

  useEffect(() => {
    setDrawerOpen(false);
  }, [pathname]);

  useEffect(() => {
    let mounted = true;
    const supabase = createClient();
    const onOrdersPage = pathname?.startsWith("/shop/orders");

    const onQueueCountSync = (e: Event) => {
      const detail = (e as CustomEvent<{ shopId?: string; count?: number }>).detail;
      if (detail?.shopId === shopId && typeof detail.count === "number") {
        setActiveOrdersCount(detail.count);
      }
    };
    window.addEventListener("yp:shop-queue-count", onQueueCountSync);

    // When /shop/orders is active, BusinessDashboardClient owns the queue fetch & Realtime
    // subscription and syncs the badge via yp:shop-queue-count, avoiding duplicate requests.
    if (onOrdersPage) {
      return () => {
        mounted = false;
        window.removeEventListener("yp:shop-queue-count", onQueueCountSync);
      };
    }

    async function fetchQueueBadge() {
      try {
        const res = await fetch(`/api/shops/${shopId}/orders/queue`);
        if (!res.ok) return;
        const data = await res.json();
        if (!mounted || !data.queue) return;
        const count =
          (data.queue.accepted?.length || 0) +
          (data.queue.printing?.length || 0) +
          (data.queue.ready?.length || 0);
        setActiveOrdersCount(count);
      } catch {
        // Non-fatal badge poll
      }
    }

    fetchQueueBadge();
    let realtimeActive = false;
    const channel = supabase
      .channel(`shop_shell_badge_${shopId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "orders", filter: `shop_id=eq.${shopId}` },
        () => {
          fetchQueueBadge();
        }
      )
      .subscribe((status) => {
        realtimeActive = status === "SUBSCRIBED";
      });

    const intervalId = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      if (!realtimeActive) {
        fetchQueueBadge();
      }
    }, 15000);

    const onVisibility = () => {
      if (typeof document !== "undefined" && !document.hidden) {
        fetchQueueBadge();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      mounted = false;
      clearInterval(intervalId);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("yp:shop-queue-count", onQueueCountSync);
      supabase.removeChannel(channel);
    };
  }, [shopId, pathname]);

  const allNavItems = [
    {
      name: "Overview",
      href: "/shop",
      icon: LayoutDashboard,
      roles: ["owner", "manager"] as EffectiveRole[],
      exact: true,
    },
    {
      name: "Orders",
      href: "/shop/orders",
      icon: ClipboardList,
      roles: ["owner", "manager", "printer_operator", "cashier"] as EffectiveRole[],
    },
    {
      name: "Order History",
      href: "/shop/history",
      icon: Clock,
      roles: ["owner", "manager", "cashier"] as EffectiveRole[],
    },
    {
      name: "Staff Management",
      href: "/shop/staff",
      icon: Users,
      roles: ["owner"] as EffectiveRole[],
    },
    {
      name: "Pricing",
      href: "/shop/pricing",
      icon: IndianRupee,
      roles: ["owner", "manager", "cashier"] as EffectiveRole[],
    },
    {
      name: "Printing Services",
      href: "/shop/settings/services",
      icon: SlidersHorizontal,
      roles: ["owner", "manager"] as EffectiveRole[],
    },
    {
      name: "Reports",
      href: "/shop/reports",
      icon: BarChart3,
      roles: ["owner", "manager"] as EffectiveRole[],
    },
    {
      name: "Shop Settings",
      href: "/shop/settings",
      icon: Settings,
      roles: ["owner", "manager"] as EffectiveRole[],
      exact: true,
    },
    {
      name: "Payments",
      href: "/shop/settings/payment",
      icon: CreditCard,
      roles: ["owner"] as EffectiveRole[],
    },
  ];

  const desktopNav = allNavItems.filter((item) => item.roles.includes(effectiveRole));

  const mobileDrawerNav = desktopNav.filter((item) => {
    if (effectiveRole === "owner") {
      return item.href !== "/shop/staff" && item.href !== "/shop/reports";
    }
    return true;
  });

  const mobileTabs =
    effectiveRole === "owner" || effectiveRole === "manager"
      ? [
          { name: "Home", href: "/shop", icon: LayoutDashboard, exact: true },
          { name: "Orders", href: "/shop/orders", icon: ClipboardList, exact: false },
          { name: "Settings", href: "/shop/settings", icon: Settings, exact: true },
        ]
      : [
          { name: "Orders", href: "/shop/orders", icon: ClipboardList, exact: false },
          ...(effectiveRole === "cashier"
            ? [{ name: "History", href: "/shop/history", icon: Clock, exact: false }]
            : [{ name: "Pricing", href: "/shop/pricing", icon: IndianRupee, exact: false }]),
        ];

  const isNavActive = (href: string, exact?: boolean) => {
    if (exact) return pathname === href;
    return pathname === href || pathname.startsWith(href + "/");
  };

  const handleLogout = async () => {
    try {
      const supabase = createClient();
      await Promise.allSettled([
        supabase.auth.signOut(),
        fetch("/api/auth/staff-logout", { method: "POST" }),
      ]);
      toast.success("Signed out");
      router.push("/auth/login");
      router.refresh();
    } catch {
      toast.error("Failed to sign out");
    }
  };

  const isShopOnline = shopStatus === "active";

  return (
    <div className="flex flex-col md:flex-row min-h-[100dvh] md:h-[100dvh] w-full bg-[#F8FAFC] overflow-x-hidden md:overflow-hidden font-sans text-slate-900">
      {/* Mobile Navigation Drawer (< 768px) */}
      {drawerOpen && (
        <div className="md:hidden fixed inset-0 z-50 flex">
          <div
            className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs"
            onClick={() => setDrawerOpen(false)}
          />
          <aside
            aria-label="Business drawer navigation"
            className="relative w-72 max-w-[85vw] h-full bg-white shadow-2xl flex flex-col z-10"
          >
            <div className="h-16 px-4 flex items-center justify-between border-b border-slate-100">
              <div className="min-w-0">
                <p className="font-black text-slate-900 truncate">{shopName}</p>
                <p className="text-xs font-semibold text-[#2A5BE9]">
                  {ROLE_LABELS[effectiveRole]} Portal
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close navigation menu"
                className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl hover:bg-slate-100 text-slate-600"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
              {mobileDrawerNav.map((item) => {
                const Icon = item.icon;
                const active = isNavActive(item.href, item.exact);
                return (
                  <Link
                    key={item.name}
                    href={item.href}
                    className={`flex items-center gap-3 px-4 min-h-[44px] rounded-2xl text-sm transition-colors ${
                      active
                        ? "bg-[#E9F0FF] text-[#2A5BE9] font-bold"
                        : "text-slate-600 hover:bg-slate-50 font-semibold"
                    }`}
                  >
                    <Icon className="w-5 h-5 shrink-0" />
                    <span>{item.name}</span>
                  </Link>
                );
              })}
            </nav>

            <div className="p-3 border-t border-slate-100 space-y-1.5">
              <InstallAppButton variant="menu-item" />
              <Link
                href="/how-it-works"
                className="flex items-center gap-3 px-4 min-h-[44px] rounded-2xl text-sm font-semibold text-slate-600 hover:bg-slate-50"
              >
                <HelpCircle className="w-5 h-5 text-slate-400" />
                <span>Help Center</span>
              </Link>
              <button
                type="button"
                onClick={handleLogout}
                className="w-full flex items-center gap-3 px-4 min-h-[44px] rounded-2xl text-sm font-bold text-red-600 hover:bg-red-50"
              >
                <LogOut className="w-5 h-5" />
                <span>Sign Out</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Desktop & Tablet Sidebar (>= 768px) */}
      <aside className="hidden md:flex w-[224px] lg:w-[256px] h-full bg-white border-r border-slate-200/80 flex-col z-20 shrink-0">
        <div className="h-20 flex items-center gap-3 px-5 border-b border-slate-100">
          <div className="relative w-9 h-9 rounded-xl overflow-hidden bg-[#E9F0FF] p-1 shrink-0 shadow-xs">
            <Image src="/logo.png" alt="YourPrinter" fill className="object-contain" />
          </div>
          <div className="min-w-0 flex-1">
            <span className="block text-base font-black tracking-tight text-slate-900 truncate">
              {shopName}
            </span>
            <div className="flex items-center gap-1.5 mt-0.5">
              <span
                className={`w-2 h-2 rounded-full ${
                  isShopOnline ? "bg-emerald-500" : "bg-amber-500"
                }`}
              />
              <span className="text-[11px] font-semibold text-slate-500 truncate">
                {ROLE_LABELS[effectiveRole]} · {isShopOnline ? "Online" : shopStatus}
              </span>
            </div>
          </div>
        </div>

        <nav aria-label="Business sidebar navigation" className="flex-1 px-3 py-5 flex flex-col gap-1 overflow-y-auto">
          {desktopNav.map((item) => {
            const Icon = item.icon;
            const isActive = isNavActive(item.href, item.exact);
            return (
              <Link
                key={item.name}
                href={item.href}
                aria-current={isActive ? "page" : undefined}
                className={`flex items-center justify-between px-4 min-h-[44px] py-2.5 rounded-2xl text-[14px] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A5BE9] ${
                  isActive
                    ? "bg-[#E9F0FF] text-[#2A5BE9] font-bold"
                    : "text-slate-600 hover:bg-slate-50 hover:text-slate-900 font-semibold"
                }`}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <Icon
                    className={`w-5 h-5 shrink-0 ${isActive ? "text-[#2A5BE9]" : "text-slate-400"}`}
                    strokeWidth={isActive ? 2.4 : 2}
                  />
                  <span className="truncate">{item.name}</span>
                </span>
                {item.href === "/shop/orders" && activeOrdersCount > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-[#2A5BE9] text-white text-[11px] font-black">
                    {activeOrdersCount}
                  </span>
                )}
              </Link>
            );
          })}
        </nav>

        <div className="p-3 border-t border-slate-100 space-y-1.5">
          <InstallAppButton variant="menu-item" />
          <Link
            href="/how-it-works"
            className="flex items-center gap-3 px-4 min-h-[44px] rounded-2xl text-slate-600 hover:bg-slate-50 hover:text-slate-900 font-semibold text-sm transition-colors"
          >
            <HelpCircle className="w-5 h-5 text-slate-400 shrink-0" />
            <span>Help Center</span>
          </Link>
          <button
            type="button"
            onClick={handleLogout}
            className="w-full flex items-center gap-3 px-4 min-h-[44px] rounded-2xl text-red-600 hover:bg-red-50 font-semibold text-sm transition-colors"
          >
            <LogOut className="w-5 h-5 shrink-0" />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* Right Column: Unified Top Bar + Main Content */}
      <div className="flex-1 flex flex-col min-h-0 min-w-0">
        <header className="flex items-center justify-between min-h-[60px] px-3 sm:px-5 bg-white border-b border-slate-200/80 shrink-0 sticky top-0 z-30">
          {/* Left: Shop name & live status */}
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="md:hidden relative w-8 h-8 rounded-xl overflow-hidden bg-[#E9F0FF] p-1 shrink-0">
              <Image src="/logo.png" alt="YourPrinter" fill className="object-contain" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-sm sm:text-base font-black tracking-tight text-slate-900 truncate max-w-[140px] sm:max-w-[280px]">
                  {shopName}
                </span>
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${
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
                  {isShopOnline ? "Online" : shopStatus}
                </span>
              </div>
              <span className="md:hidden block text-[11px] font-semibold text-[#2A5BE9]">
                {ROLE_LABELS[effectiveRole]}
              </span>
            </div>
          </div>

          {/* Right: Single Notification Center Instance + Active Queue Pill + Mobile Menu */}
          <div className="flex items-center gap-2 shrink-0">
            <Link
              href="/shop/orders"
              className="hidden sm:inline-flex items-center gap-1.5 px-3 min-h-[40px] rounded-xl bg-[#E9F0FF]/70 hover:bg-[#E9F0FF] text-[#2A5BE9] text-xs font-bold transition-colors"
            >
              <span>Queue</span>
              <span className="px-1.5 py-0.5 rounded-full bg-[#2A5BE9] text-white text-[10px] font-black">
                {activeOrdersCount}
              </span>
            </Link>
            <BusinessNotificationCenter shopId={shopId} />
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label="Open business navigation menu"
              className="md:hidden min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200/70"
            >
              <Menu className="w-5 h-5" />
            </button>
          </div>
        </header>

        {/* Main Content Area */}
        <main className="flex-1 flex flex-col min-h-0 min-w-0 bg-[#F8FAFC] pb-[76px] md:pb-0 overflow-y-auto overflow-x-hidden">
          {isOwner && <PaymentBanner shopId={shopId} />}
          {children}
        </main>
      </div>

      {/* Mobile Bottom Navigation (< 768px): Home, Orders, Settings for Owners */}
      <nav
        aria-label="Business mobile navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 min-h-[72px] pb-[env(safe-area-inset-bottom)] bg-white/95 backdrop-blur-md border-t border-slate-200/80 flex items-center justify-around px-2 z-40 rounded-t-3xl shadow-[0_-6px_24px_rgba(42,91,233,0.08)]"
      >
        {mobileTabs.map((item) => {
          const Icon = item.icon;
          const isActive = isNavActive(item.href, item.exact);
          return (
            <Link
              key={item.name}
              href={item.href}
              aria-current={isActive ? "page" : undefined}
              className="relative flex flex-col items-center justify-center flex-1 min-h-[48px] min-w-[44px] py-1.5 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A5BE9]"
            >
              <div
                className={`relative transition-colors duration-200 ${
                  isActive ? "text-[#2A5BE9]" : "text-slate-400 hover:text-slate-600"
                }`}
              >
                <Icon className="w-5 h-5" strokeWidth={isActive ? 2.5 : 2} />
                {item.href === "/shop/orders" && activeOrdersCount > 0 && (
                  <span className="absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 rounded-full bg-[#2A5BE9] text-white text-[9px] font-black flex items-center justify-center">
                    {activeOrdersCount > 99 ? "99+" : activeOrdersCount}
                  </span>
                )}
              </div>
              <span
                className={`text-[10px] font-bold mt-1 transition-colors duration-200 truncate max-w-[68px] ${
                  isActive ? "text-[#2A5BE9]" : "text-slate-500"
                }`}
              >
                {item.name}
              </span>
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
