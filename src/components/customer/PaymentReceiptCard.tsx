"use client";

import React, { useState } from "react";
import { CheckCircle2, Download, ArrowRight, FileText, Loader2, Printer } from "lucide-react";
import { downloadReceiptPdf, type ReceiptData } from "@/lib/receipt/generate-receipt-pdf";

interface PaymentReceiptCardProps {
  receipt: ReceiptData;
  onViewOrder: () => void;
}

export default function PaymentReceiptCard({ receipt, onViewOrder }: PaymentReceiptCardProps) {
  const [isDownloading, setIsDownloading] = useState(false);

  const handleDownload = async () => {
    setIsDownloading(true);
    try {
      await downloadReceiptPdf(receipt);
    } finally {
      setIsDownloading(false);
    }
  };

  const formattedDate = (() => {
    const dt = receipt.paidAt ? new Date(receipt.paidAt) : new Date();
    const safe = Number.isNaN(dt.getTime()) ? new Date() : dt;
    return safe.toLocaleString("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "2-digit",
      month: "long",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    });
  })();

  return (
    <div className="min-h-screen bg-[#E9F0FF]/50 py-6 px-4 sm:py-10 font-sans">
      <div className="max-w-xl mx-auto space-y-5">
        {/* Success banner */}
        <div className="bg-emerald-600 text-white rounded-3xl p-5 shadow-lg shadow-emerald-600/20 flex items-center gap-4">
          <div className="w-12 h-12 rounded-2xl bg-white/20 flex items-center justify-center shrink-0">
            <CheckCircle2 className="w-7 h-7 text-white" />
          </div>
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-emerald-100">
              Payment Verified
            </p>
            <h1 className="text-xl font-black tracking-tight">Payment Successful</h1>
            <p className="text-xs text-emerald-50 mt-0.5">
              Show your order number or receipt at the shop counter to collect your printout.
            </p>
          </div>
        </div>

        {/* Receipt Sheet */}
        <div className="bg-white rounded-[28px] border border-slate-200/80 shadow-xl shadow-slate-900/5 overflow-hidden">
          <div className="px-6 py-5 border-b border-slate-100 flex items-start justify-between gap-4 bg-slate-50/70">
            <div>
              <div className="flex items-center gap-2 text-[#2A5BE9]">
                <Printer className="w-4 h-4" />
                <span className="text-xs font-black tracking-widest uppercase">
                  YOURPRINTER &ndash; PAYMENT RECEIPT
                </span>
              </div>
              <h2 className="text-lg font-extrabold text-slate-900 mt-1.5">{receipt.shopName}</h2>
              {receipt.shopAddress && (
                <p className="text-xs text-slate-500 mt-0.5">{receipt.shopAddress}</p>
              )}
              {receipt.shopContact && (
                <p className="text-xs text-slate-500 mt-0.5">Contact: {receipt.shopContact}</p>
              )}
            </div>
            <span className="px-3 py-1 rounded-full bg-emerald-100 text-emerald-800 text-xs font-black uppercase tracking-wider shrink-0">
              {receipt.paymentStatus}
            </span>
          </div>

          {/* Prominent Daily Order Number */}
          <div className="px-6 py-6 bg-[#E9F0FF]/60 border-b border-[#A5B4DE]/30 text-center">
            <p className="text-xs font-extrabold uppercase tracking-[0.2em] text-[#2A5BE9]">
              ORDER NUMBER
            </p>
            <p
              data-testid="receipt-daily-order-number"
              className="text-6xl font-black text-slate-900 tracking-tight mt-1 leading-none"
            >
              {receipt.dailyOrderNumber.startsWith("#") || !/^\d+$/.test(receipt.dailyOrderNumber)
                ? receipt.dailyOrderNumber
                : `#${receipt.dailyOrderNumber}`}
            </p>
            <p className="text-xs font-medium text-slate-500 mt-2">
              {receipt.shopName} &middot; {receipt.statusLabel || receipt.paymentStatus}
            </p>
          </div>

          {/* Details */}
          <div className="p-6 space-y-4 text-sm">
            <div className="space-y-2.5">
              <div className="flex justify-between gap-4">
                <span className="text-slate-500 font-medium">Payment Status</span>
                <span className="font-bold text-emerald-700">{receipt.paymentStatus}</span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-slate-500 font-medium">Date &amp; Time</span>
                <span className="font-semibold text-slate-900 text-right">{formattedDate}</span>
              </div>
              {receipt.razorpayPaymentId && (
                <div className="flex justify-between gap-4">
                  <span className="text-slate-500 font-medium">Payment Ref</span>
                  <span className="font-mono text-xs font-semibold text-slate-800">
                    {receipt.razorpayPaymentId}
                  </span>
                </div>
              )}
              {receipt.paymentMethod && (
                <div className="flex justify-between gap-4">
                  <span className="text-slate-500 font-medium">Payment Method</span>
                  <span className="font-semibold text-slate-900">{receipt.paymentMethod}</span>
                </div>
              )}
            </div>

            <div className="border-t border-dashed border-slate-200 pt-4 space-y-2.5">
              <div className="flex justify-between gap-4 items-center">
                <span className="text-slate-500 font-medium flex items-center gap-1.5">
                  <FileText className="w-4 h-4 text-slate-400" />
                  Document
                </span>
                <span className="font-bold text-slate-900 text-right truncate max-w-[240px]">
                  {receipt.documentName}
                </span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-slate-500 font-medium">Pages</span>
                <span className="font-semibold text-slate-900">{receipt.pages}</span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-slate-500 font-medium">Copies</span>
                <span className="font-semibold text-slate-900">{receipt.copies}</span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-slate-500 font-medium">Printing</span>
                <span className="font-semibold text-slate-900 text-right">
                  {receipt.printingOptionsSummary}
                </span>
              </div>
            </div>

            <div className="border-t border-slate-200 pt-4 space-y-2">
              {Array.isArray(receipt.lineItems) && receipt.lineItems.length > 0 ? (
                receipt.lineItems.map((item, idx) => (
                  <div key={`${item.label}-${idx}`} className="flex justify-between gap-4">
                    <div className="min-w-0">
                      <span className="text-slate-600 font-medium block">{item.label}</span>
                      {item.detail && (
                        <span className="text-xs text-slate-400 block">{item.detail}</span>
                      )}
                    </div>
                    <span className="font-semibold text-slate-900 shrink-0">
                      ₹{(item.amountPaise / 100).toFixed(2)}
                    </span>
                  </div>
                ))
              ) : (
                <>
                  <div className="flex justify-between gap-4">
                    <span className="text-slate-500 font-medium">Subtotal</span>
                    <span className="font-semibold text-slate-900">
                      ₹{(receipt.subtotalPaise / 100).toFixed(2)}
                    </span>
                  </div>
                  {receipt.additionalChargesPaise > 0 && (
                    <div className="flex justify-between gap-4">
                      <span className="text-slate-500 font-medium">Additional Charges</span>
                      <span className="font-semibold text-slate-900">
                        ₹{(receipt.additionalChargesPaise / 100).toFixed(2)}
                      </span>
                    </div>
                  )}
                </>
              )}
              <div className="flex justify-between items-baseline pt-2 border-t border-slate-100">
                <span className="text-base font-extrabold text-slate-900">Grand Total</span>
                <span className="text-2xl font-black text-[#2A5BE9]">
                  ₹{(receipt.grandTotalPaise / 100).toFixed(2)}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Actions */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <button
            type="button"
            onClick={handleDownload}
            disabled={isDownloading}
            className="min-h-[52px] px-5 rounded-2xl bg-white border-2 border-[#2A5BE9]/25 text-[#2A5BE9] font-bold text-sm hover:bg-blue-50 transition-colors flex items-center justify-center gap-2 disabled:opacity-60"
          >
            {isDownloading ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Download className="w-4 h-4" />
            )}
            Download Receipt (PDF)
          </button>
          <button
            type="button"
            onClick={onViewOrder}
            className="min-h-[52px] px-5 rounded-2xl bg-[#2A5BE9] hover:bg-[#1f4cd9] text-white font-bold text-sm shadow-lg shadow-[#2A5BE9]/25 transition-colors flex items-center justify-center gap-2"
          >
            View Order
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
