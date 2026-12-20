"use client";

import React from "react";
import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import {
  Home,
  Store,
  Printer,
  FileText,
  User,
  HelpCircle,
} from "lucide-react";

export default function CustomerLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();

  const desktopNav = [
    { name: "Dashboard", href: "/customer/shops", match: "/customer/shops", icon: Home },
    { name: "Find Shops", href: "/customer/shops#directory", match: "", icon: Store },
    { name: "Order Prints", href: "/customer/shops#order-prints", match: "", icon: Printer },
    { name: "My Orders", href: "/customer/orders", match: "/customer/orders", icon: FileText },
    { name: "Profile", href: "/customer/profile", match: "/customer/profile", icon: User },
    { name: "Help", href: "/customer/profile#help", match: "", icon: HelpCircle },
  ];

  const mobileTabs = [
    { name: "Home", href: "/customer/shops", icon: Home },
    { name: "Shops", href: "/customer/shops#directory", icon: Store },
    { name: "My Orders", href: "/customer/orders", icon: FileText },
    { name: "Profile", href: "/customer/profile", icon: User },
  ];

  const hideBottomNav = Boolean(
    pathname.match(/\/customer\/(shops\/[^/]+|upload|options|review|payment|order\/)/)
  );

  return (
    <div className="flex flex-col lg:flex-row min-h-[100dvh] lg:h-[100dvh] w-full bg-[#E9F0FF]/40 overflow-x-hidden lg:overflow-hidden font-sans text-slate-900">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex w-[256px] h-full bg-white border-r border-slate-200/80 flex-col z-30 shrink-0">
        <div className="h-20 flex items-center gap-3 px-6 border-b border-slate-100">
          <div className="relative w-9 h-9 rounded-xl overflow-hidden bg-[#E9F0FF] p-1 shrink-0 shadow-sm">
            <Image src="/logo.png" alt="YourPrinter" fill className="object-contain" />
          </div>
          <div className="min-w-0">
            <span className="block text-[17px] font-black tracking-tight text-slate-900 truncate">
              YourPrinter
            </span>
            <span className="block text-[11px] font-semibold text-[#4B74E5]">
              Student Print Portal
            </span>
          </div>
        </div>

        <nav aria-label="Student sidebar navigation" className="flex-1 px-3 py-5 space-y-1.5 overflow-y-auto">
          {desktopNav.map((item) => {
            const Icon = item.icon;
            const isActive =
              item.match !== "" &&
              (pathname === item.match || pathname.startsWith(item.match + "/"));
            return (
              <Link
                key={item.name}
                href={item.href}
                aria-current={isActive ? "page" : undefined}
                className={`flex items-center gap-3.5 px-4 min-h-[44px] py-2.5 rounded-2xl text-[14px] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A5BE9] ${
                  isActive
                    ? "bg-[#E9F0FF] text-[#2A5BE9] font-bold shadow-xs"
                    : "text-slate-600 hover:bg-slate-50 hover:text-slate-900 font-semibold"
                }`}
              >
                <Icon
                  className={`w-5 h-5 shrink-0 ${isActive ? "text-[#2A5BE9]" : "text-slate-400"}`}
                  strokeWidth={isActive ? 2.4 : 2}
                />
                <span className="truncate">{item.name}</span>
              </Link>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-100">
          <Link
            href="/customer/orders"
            className="block rounded-2xl bg-[#E9F0FF]/70 hover:bg-[#E9F0FF] p-3.5 transition-colors border border-[#A5B4DE]/40"
          >
            <p className="text-xs font-bold text-[#2A5BE9]">Track live prints</p>
            <p className="text-[11px] text-slate-600 mt-0.5 leading-snug">
              View queue progress, QR pickup pass, and receipts.
            </p>
          </Link>
        </div>
      </aside>

      {/* Main Content Area */}
      <main
        className={`flex-1 min-w-0 w-full relative overflow-y-auto overflow-x-hidden ${
          hideBottomNav ? "" : "pb-[84px] lg:pb-0"
        }`}
      >
        {children}
      </main>

      {/* Mobile & Tablet Bottom Navigation */}
      {!hideBottomNav && (
        <nav
          aria-label="Student mobile navigation"
          className="lg:hidden fixed bottom-0 left-0 right-0 min-h-[72px] pb-[env(safe-area-inset-bottom)] bg-white/95 backdrop-blur-md border-t border-slate-200/80 flex items-center justify-around px-2 z-50 rounded-t-3xl shadow-[0_-6px_24px_rgba(42,91,233,0.08)]"
        >
          {mobileTabs.map((tab) => {
            const Icon = tab.icon;
            const isActive =
              tab.name !== "Shops" &&
              (pathname === tab.href || pathname.startsWith(tab.href + "/"));

            return (
              <Link
                key={tab.name}
                href={tab.href}
                aria-current={isActive ? "page" : undefined}
                className="relative flex flex-col items-center justify-center flex-1 min-h-[48px] min-w-[44px] py-1.5 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A5BE9]"
              >
                <div
                  className={`transition-colors duration-200 ${
                    isActive ? "text-[#2A5BE9]" : "text-slate-400 hover:text-slate-600"
                  }`}
                >
                  <Icon className="w-5 h-5" strokeWidth={isActive ? 2.5 : 2} />
                </div>
                <span
                  className={`text-[11px] font-bold mt-1 transition-colors duration-200 ${
                    isActive ? "text-[#2A5BE9]" : "text-slate-500"
                  }`}
                >
                  {tab.name}
                </span>
              </Link>
            );
          })}
        </nav>
      )}
    </div>
  );
}
