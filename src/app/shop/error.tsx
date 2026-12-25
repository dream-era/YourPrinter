"use client";

import React from "react";
import Link from "next/link";
import { AlertTriangle, RefreshCw, ClipboardList } from "lucide-react";

export default function ShopError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div
      role="alert"
      className="min-h-[100dvh] w-full bg-[#F8FAFC] flex items-center justify-center p-4 sm:p-6"
    >
      <div className="w-full max-w-md bg-white rounded-3xl border border-slate-200 p-6 sm:p-8 shadow-sm text-center space-y-5">
        <div className="w-14 h-14 rounded-2xl bg-red-50 text-red-600 flex items-center justify-center mx-auto">
          <AlertTriangle className="w-7 h-7" />
        </div>
        <div className="space-y-2">
          <h1 className="text-xl font-black text-slate-900">Unable to load shop dashboard</h1>
          <p className="text-sm text-slate-600">
            There was a temporary issue loading this page. Please retry or open your live queue.
          </p>
        </div>
        <div className="flex flex-col sm:flex-row gap-3">
          <button
            type="button"
            onClick={() => reset()}
            className="flex-1 min-h-[44px] px-5 bg-[#FF6B57] hover:bg-[#F25C47] text-white font-bold text-sm rounded-2xl inline-flex items-center justify-center gap-2 transition-colors"
          >
            <RefreshCw className="w-4 h-4" />
            Try Again
          </button>
          <Link
            href="/shop/orders"
            className="flex-1 min-h-[44px] px-5 bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-sm rounded-2xl inline-flex items-center justify-center gap-1.5 transition-colors"
          >
            <ClipboardList className="w-4 h-4" />
            Live Queue
          </Link>
        </div>
      </div>
    </div>
  );
}
