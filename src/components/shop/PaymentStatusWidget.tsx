"use client";

import { CheckCircle2, AlertTriangle, IndianRupee, ExternalLink } from "lucide-react";

interface PaymentStatusWidgetProps {
  status: "pending" | "active" | "failed" | "disabled" | "not_configured";
  lastError: string | null;
  webhookConfigured?: boolean;
  maskedKeyId?: string | null;
  mode?: "test" | "live";
}

export function PaymentStatusWidget({
  status,
  lastError,
  webhookConfigured,
  maskedKeyId,
  mode,
}: PaymentStatusWidgetProps) {
  return (
    <div className={`w-full min-w-0 border rounded-2xl p-4 sm:p-5 flex flex-col md:flex-row gap-4 items-start md:items-center justify-between ${
      status === "active" ? "bg-green-50 border-green-200" : 
      status === "failed" ? "bg-red-50 border-red-200" : 
      status === "disabled" ? "bg-amber-50 border-amber-200" :
      "bg-slate-50 border-slate-200"
    }`}>
      <div className="flex items-start sm:items-center gap-3 sm:gap-4 min-w-0 w-full">
        <div className={`p-3 rounded-full shrink-0 ${
          status === "active" ? "bg-green-100 text-green-600" : 
          status === "failed" ? "bg-red-100 text-red-600" : 
          status === "disabled" ? "bg-amber-100 text-amber-700" :
          "bg-slate-200 text-slate-500"
        }`}>
          {status === "active" ? <CheckCircle2 className="w-6 h-6" /> : 
           status === "failed" || status === "disabled" ? <AlertTriangle className="w-6 h-6" /> : 
           <IndianRupee className="w-6 h-6" />}
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-slate-500 mb-0.5">Connection Status</p>
          <div className="flex items-center gap-2 flex-wrap">
            <h4 className={`text-lg font-bold ${
              status === "active" ? "text-green-700" : 
              status === "failed" ? "text-red-700" : 
              status === "disabled" ? "text-amber-800" :
              "text-slate-700"
            }`}>
              {status === "active" ? "Connected & Verified" : 
               status === "failed" ? "Verification Failed" : 
               status === "disabled" ? "Online Payments Paused" :
               "Not Connected"}
            </h4>
            {status === "active" && (
              <span className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded border ${
                mode === "live"
                  ? "text-emerald-800 bg-emerald-100 border-emerald-200"
                  : "text-blue-700 bg-blue-100 border-blue-200"
              }`}>
                {mode === "live" ? "Live Mode" : "Test Mode"}
              </span>
            )}
            {status === "active" && (
              webhookConfigured ? (
                <span className="text-[10px] font-bold uppercase tracking-wider text-green-700 bg-green-100 px-2 py-0.5 rounded flex items-center gap-1 border border-green-200">
                  <CheckCircle2 className="w-3 h-3" /> Webhook Active
                </span>
              ) : (
                <span className="text-[10px] font-bold uppercase tracking-wider text-amber-700 bg-amber-100 px-2 py-0.5 rounded flex items-center gap-1 border border-amber-200">
                  No Webhook
                </span>
              )
            )}
            {maskedKeyId && (
              <span className="text-[11px] font-mono font-semibold text-slate-600 bg-white px-2 py-0.5 rounded border border-slate-200 break-all">
                {maskedKeyId}
              </span>
            )}
          </div>
          {status === "disabled" && (
            <p className="text-xs text-amber-800 mt-1 max-w-md break-words">
              Online payments are paused for your shop. Students cannot place new orders until you re-enable them.
            </p>
          )}
          {status === "failed" && lastError && (
            <p className="text-xs text-red-600 mt-1 max-w-md break-words">{lastError}</p>
          )}
        </div>
      </div>
      {(status === "not_configured" || status === "failed") && (
        <a 
          href="https://dashboard.razorpay.com/app/keys" 
          target="_blank" 
          rel="noreferrer"
          className="w-full md:w-auto shrink-0 justify-center text-sm font-bold text-blue-600 hover:text-blue-700 flex items-center gap-1 bg-white px-4 py-2.5 md:py-2 rounded-xl shadow-sm border border-slate-100 transition-all hover:shadow"
        >
          Get API Keys <ExternalLink className="w-4 h-4" />
        </a>
      )}
    </div>
  );
}
