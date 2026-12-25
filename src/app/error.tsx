"use client";

import React, { useEffect } from "react";
import Link from "next/link";
import { AlertTriangle, RefreshCw, Home } from "lucide-react";

export default function RootError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[RootError]", error?.message || "Unexpected application error");
  }, [error]);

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
          <h1 className="text-xl sm:text-2xl font-black text-slate-900">Something went wrong</h1>
          <p className="text-sm text-slate-600 leading-relaxed">
            This page couldn&apos;t finish loading, possibly due to a temporary network issue.
          </p>
        </div>
        <div className="flex flex-col sm:flex-row gap-3 pt-1">
          <button
            type="button"
            onClick={() => reset()}
            className="flex-1 min-h-[44px] px-5 bg-[#2563EB] hover:bg-[#1d4ed8] text-white font-bold text-sm rounded-2xl inline-flex items-center justify-center gap-2 transition-colors"
          >
            <RefreshCw className="w-4 h-4" />
            Try Again
          </button>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="flex-1 min-h-[44px] px-5 bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-sm rounded-2xl inline-flex items-center justify-center transition-colors"
          >
            Reload Page
          </button>
        </div>
        <Link
          href="/"
          className="inline-flex items-center justify-center gap-1.5 text-xs font-bold text-slate-500 hover:text-slate-800 py-1"
        >
          <Home className="w-3.5 h-3.5" />
          Back to Home
        </Link>
      </div>
    </div>
  );
}
