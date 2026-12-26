"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  fetchWithTimeout,
  getNetworkErrorMessage,
  isAbortError,
} from "@/lib/net/fetch-with-timeout";
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  FileText,
  Layers,
  Loader2,
  Printer,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Store,
  Eye,
} from "lucide-react";
import { toast } from "sonner";
import { formatBindingLabel } from "@/lib/validations/payment";
import { getSpiralSwatch } from "@/lib/orders/spiral-swatches";
import {
  buildPrintOptionsPayload,
  parsePrintFlowParams,
  serializePrintFlowParams,
} from "@/lib/orders/print-options-params";
import {
  buildMultiDocumentsPayload,
  loadMultiOrderDocuments,
  type MultiOrderDocumentItem,
} from "@/lib/orders/multi-doc-flow";
import DocumentPreviewModal from "@/components/customer/DocumentPreviewModal";

interface PriceLineItem {
  key: string;
  label: string;
  detail?: string;
  quantity?: number;
  amountPaise: number;
}

export default function ReviewClient() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const flow = useMemo(
    () => parsePrintFlowParams(new URLSearchParams(searchParams.toString())),
    [searchParams]
  );

  const [isLoadingPrice, setIsLoadingPrice] = useState(true);
  const [priceError, setPriceError] = useState<string | null>(null);
  const [serverPages, setServerPages] = useState<number>(flow.pages);
  const [effectivePages, setEffectivePages] = useState<number>(flow.pages);
  const [totalAmountPaise, setTotalAmountPaise] = useState<number | null>(null);
  const [subtotalPaise, setSubtotalPaise] = useState<number | null>(null);
  const [platformFeePaise, setPlatformFeePaise] = useState<number | null>(null);
  const [multiDocs, setMultiDocs] = useState<MultiOrderDocumentItem[]>([]);
  const [previewDoc, setPreviewDoc] = useState<{
    documentId: string;
    name: string;
    mimeType?: string;
    pages?: number;
  } | null>(null);
  const [lineItems, setLineItems] = useState<PriceLineItem[]>([]);
  const [shopBlockReason, setShopBlockReason] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);

  const loadSummary = useCallback(async () => {
    if (!flow.shopId || !flow.documentId) return;
    if (inFlightRef.current) return;

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    inFlightRef.current = true;

    if (mountedRef.current) {
      setIsLoadingPrice(true);
      setPriceError(null);
    }

    try {
      const storedMultiDocs = loadMultiOrderDocuments(flow.shopId);
      setMultiDocs(storedMultiDocs);
      const baseOptions = buildPrintOptionsPayload(flow);
      const documentsPayload =
        storedMultiDocs.length > 0
          ? buildMultiDocumentsPayload(storedMultiDocs, baseOptions, flow)
          : undefined;

      const [priceRes, shopRes] = await Promise.all([
        fetchWithTimeout("/api/pricing/calculate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            shopId: flow.shopId,
            documentId: flow.documentId,
            printOptions: baseOptions,
            ...(documentsPayload ? { documents: documentsPayload } : {}),
          }),
          signal: controller.signal,
          timeoutMs: 10_000,
          timeoutMessage: "Server price verification timed out. Please retry.",
        }),
        fetchWithTimeout(`/api/shops/${flow.shopId}`, {
          cache: "no-store",
          signal: controller.signal,
          timeoutMs: 10_000,
          timeoutMessage: "Shop details took too long to load. Please retry.",
        }),
      ]);

      const priceData = await priceRes.json().catch(() => ({}));
      const shopData = shopRes.ok ? await shopRes.json().catch(() => ({})) : null;
      if (!mountedRef.current || controller.signal.aborted) return;

      if (shopData && shopData.orderReady === false) {
        setShopBlockReason(
          shopData.paymentUnavailableReason ||
            "This shop is not currently accepting online orders."
        );
      } else {
        setShopBlockReason(null);
      }

      if (!priceRes.ok) {
        setPriceError(priceData.error || "Unable to verify order price from server.");
        setTotalAmountPaise(null);
        setSubtotalPaise(null);
        setPlatformFeePaise(null);
      } else {
        setTotalAmountPaise(priceData.totalAmountPaise ?? 0);
        setSubtotalPaise(priceData.subtotalPaise ?? null);
        setPlatformFeePaise(priceData.platformFeePaise ?? null);
        setServerPages(priceData.totalPages ?? priceData.pageCount ?? flow.pages);
        setEffectivePages(priceData.effectivePages ?? priceData.pageCount ?? flow.pages);
        setLineItems(Array.isArray(priceData.lineItems) ? priceData.lineItems : []);
      }
    } catch (err) {
      if (isAbortError(err) || !mountedRef.current) return;
      setPriceError(getNetworkErrorMessage(err, "Failed to verify order breakdown."));
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      inFlightRef.current = false;
      if (mountedRef.current) {
        setIsLoadingPrice(false);
      }
    }
  }, [flow]);

  useEffect(() => {
    mountedRef.current = true;
    if (!flow.shopId || !flow.documentId) {
      toast.error("Missing shop or document. Please upload your file again.");
      router.replace(flow.shopId ? `/customer/upload?shopId=${flow.shopId}` : "/customer/shops");
      return () => {
        mountedRef.current = false;
      };
    }

    loadSummary();

    const handleResume = () => {
      if (!mountedRef.current) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }
      if (priceError && !inFlightRef.current) {
        loadSummary();
      }
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleResume);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("pageshow", handleResume);
    }

    return () => {
      mountedRef.current = false;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      inFlightRef.current = false;
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleResume);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("pageshow", handleResume);
      }
    };
  }, [flow.shopId, flow.documentId, loadSummary, priceError, router]);

  const handleEditOptions = () => {
    const params = new URLSearchParams({
      shopId: flow.shopId,
      shopName: flow.shopName,
      documentId: flow.documentId,
      file: flow.fileName,
      pages: String(serverPages),
    });
    if (flow.passportPhotoOnly) {
      params.set("mode", "passport_only");
    }
    router.replace(`/customer/options?${params.toString()}`);
  };

  const handleProceedToPayment = () => {
    if (shopBlockReason) {
      toast.error(shopBlockReason);
      return;
    }
    if (priceError || totalAmountPaise === null) {
      toast.error(priceError || "Price verification is still loading.");
      return;
    }
    const params = serializePrintFlowParams({
      ...flow,
      pages: serverPages,
    });
    router.push(`/customer/payment?${params.toString()}`);
  };

  const totalRupees = totalAmountPaise !== null ? (totalAmountPaise / 100).toFixed(2) : "0.00";

  return (
    <div className="min-h-screen bg-[#E9F0FF]/45 pb-36 font-sans text-[#111827]">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-md border-b border-[#E5EAF5] px-4 py-3">
        <div className="max-w-2xl mx-auto">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={handleEditOptions}
                className="w-10 h-10 rounded-full hover:bg-slate-100 flex items-center justify-center transition-colors shrink-0"
                aria-label="Back to options"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
              <div className="min-w-0">
                <h1 className="text-[18px] font-black tracking-tight text-[#111827]">
                  Review &amp; Pay
                </h1>
                <p className="text-[12px] text-slate-500 font-semibold truncate">
                  Verify options and itemized price
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleEditOptions}
              className="text-[13px] font-bold text-[#2A5BE9] hover:underline shrink-0"
            >
              Edit Options
            </button>
          </div>

          <div className="flex items-center justify-between gap-2 mt-3 px-2 py-2 bg-[#E9F0FF]/55 rounded-xl text-[12px] font-bold">
            <span className="flex items-center gap-1.5 text-emerald-700">
              <span className="w-5 h-5 rounded-full bg-emerald-600 text-white text-[11px] flex items-center justify-center">
                <Check className="w-3 h-3" />
              </span>
              Upload
            </span>
            <span className="h-[2px] flex-1 bg-emerald-500/40 rounded-full" />
            <span className="flex items-center gap-1.5 text-emerald-700">
              <span className="w-5 h-5 rounded-full bg-emerald-600 text-white text-[11px] flex items-center justify-center">
                <Check className="w-3 h-3" />
              </span>
              Options
            </span>
            <span className="h-[2px] flex-1 bg-[#2A5BE9]/40 rounded-full" />
            <span className="flex items-center gap-1.5 text-[#2A5BE9]">
              <span className="w-5 h-5 rounded-full bg-[#2A5BE9] text-white text-[11px] flex items-center justify-center">
                3
              </span>
              Review
            </span>
          </div>
        </div>
      </header>

      <main className="max-w-2xl mx-auto px-4 pt-4 space-y-4">
        {shopBlockReason && (
          <div className="bg-red-50 border border-red-200 rounded-2xl p-4 text-[13px] font-semibold text-red-700">
            {shopBlockReason}
          </div>
        )}

        {/* Shop + Document Card */}
        <section className="bg-white rounded-[18px] border border-[#E5EAF5] p-4 space-y-3 shadow-2xs">
          <div className="flex items-center gap-3 pb-3 border-b border-slate-100">
            <div className="w-10 h-10 rounded-xl bg-[#E9F0FF] text-[#2A5BE9] flex items-center justify-center shrink-0">
              <Store className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-400">
                Selected Shop
              </p>
              <p className="text-[15px] font-extrabold text-[#111827] truncate">{flow.shopName}</p>
            </div>
          </div>

          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-600 flex items-center justify-center shrink-0">
                <FileText className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <p className="text-[14px] font-bold text-[#111827] truncate">
                  {multiDocs.length > 1
                    ? `${multiDocs.length} Documents (${serverPages} total pages)`
                    : flow.fileName}
                </p>
                <p className="text-[12px] text-slate-500">
                  {flow.passportPhotoOnly ? (
                    <>
                      Passport Photo Only &middot; {flow.passportPhotoSize || "35 × 45 mm"} &middot;{" "}
                      {flow.passportPhotoFinish || "Glossy"}
                    </>
                  ) : (
                    <>
                      {effectivePages} {effectivePages === 1 ? "page" : "pages"} to print
                      {flow.pageRangeText ? ` (Range: ${flow.pageRangeText})` : ""} &middot;{" "}
                      {flow.copies} {flow.copies === 1 ? "copy" : "copies"}
                    </>
                  )}
                </p>
              </div>
            </div>
            {multiDocs.length <= 1 && !flow.passportPhotoOnly && flow.documentId && (
              <button
                type="button"
                onClick={() =>
                  setPreviewDoc({
                    documentId: flow.documentId,
                    name: flow.fileName,
                    pages: serverPages,
                  })
                }
                className="min-h-[34px] px-3 rounded-xl border border-blue-200 bg-blue-50 text-blue-700 text-xs font-bold flex items-center gap-1.5 shrink-0 hover:bg-blue-100"
              >
                <Eye className="w-3.5 h-3.5" />
                Preview
              </button>
            )}
          </div>

          {multiDocs.length > 1 && (
            <div className="pt-2 border-t border-slate-100 space-y-2">
              {multiDocs.map((docItem, idx) => (
                <div
                  key={docItem.documentId}
                  className="flex items-center justify-between gap-2 text-xs bg-slate-50 rounded-xl px-3 py-2"
                >
                  <div className="min-w-0">
                    <p className="font-bold text-slate-800 truncate">
                      {idx + 1}. {docItem.name}
                    </p>
                    <p className="text-slate-500">
                      {docItem.pages} pg · {docItem.copies ?? flow.copies}{" "}
                      {(docItem.copies ?? flow.copies) === 1 ? "copy" : "copies"} ·{" "}
                      {(docItem.colorMode ?? flow.colorMode) === "color" ? "Color" : "B&W"}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setPreviewDoc({
                        documentId: docItem.documentId,
                        name: docItem.name,
                        mimeType: docItem.mimeType,
                        pages: docItem.pages,
                      })
                    }
                    className="px-2.5 py-1 rounded-lg border border-blue-200 bg-white text-blue-700 font-bold flex items-center gap-1 shrink-0"
                  >
                    <Eye className="w-3 h-3" />
                    Preview
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Grouped Configuration Summary */}
        <section className="bg-white rounded-[18px] border border-[#E5EAF5] p-4 space-y-4 shadow-2xs">
          {/* Basic Printing (hidden for passport-photo-only orders) */}
          {!flow.passportPhotoOnly && (
            <div>
              <div className="flex items-center gap-2 text-[12px] font-extrabold uppercase tracking-wider text-[#2A5BE9] mb-2.5">
                <Printer className="w-4 h-4" />
                Order Summary
              </div>
              <div className="grid grid-cols-2 gap-y-2.5 gap-x-4 text-[13px]">
                <div>
                  <span className="text-slate-500">Print Type:</span>{" "}
                  <strong className="text-[#111827]">
                    {flow.passportPhoto ? "Document + Passport Photo" : "Document Printing"}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500">Paper Size:</span>{" "}
                  <strong className="text-[#111827]">{flow.paperSize}</strong>
                </div>
                <div>
                  <span className="text-slate-500">Number of Copies:</span>{" "}
                  <strong className="text-[#111827]">{flow.copies}</strong>
                </div>
                <div>
                  <span className="text-slate-500">Colour Mode:</span>{" "}
                  <strong className="text-[#111827]">
                    {flow.colorMode === "color" ? "Color" : "Black & White"}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500">Sides:</span>{" "}
                  <strong className="text-[#111827]">
                    {flow.duplex ? "Double Sided" : "Single Sided"}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500">Orientation:</span>{" "}
                  <strong className="text-[#111827] capitalize">{flow.orientation}</strong>
                </div>
                <div>
                  <span className="text-slate-500">Spiral Binding:</span>{" "}
                  <strong className="text-[#111827]">
                    {flow.binding === "spiral" ? "Yes" : "No"}
                  </strong>
                </div>
                {flow.binding === "spiral" && (
                  <div className="col-span-2 flex items-center gap-2">
                    <span className="text-slate-500">Spiral Colour:</span>
                    <span
                      className={`inline-block w-3.5 h-3.5 rounded-full border ${
                        getSpiralSwatch(flow.spiralColor)?.swatchClass || "bg-slate-900 border-slate-900"
                      }`}
                      style={getSpiralSwatch(flow.spiralColor)?.style}
                    />
                    <strong className="text-[#111827]">{flow.spiralColor || "Black"}</strong>
                  </div>
                )}
              </div>
            </div>
          )}

          {flow.passportPhotoOnly && (
            <div>
              <div className="flex items-center gap-2 text-[12px] font-extrabold uppercase tracking-wider text-[#2A5BE9] mb-2">
                <Printer className="w-4 h-4" />
                Order Summary
              </div>
              <p className="text-[13px]">
                <span className="text-slate-500">Print Type:</span>{" "}
                <strong className="text-[#111827]">Passport Photo Only</strong>
              </p>
            </div>
          )}

          {/* Binding & Finishing */}
          {flow.binding !== "none" && (
            <div className="pt-3 border-t border-slate-100">
              <div className="flex items-center gap-2 text-[12px] font-extrabold uppercase tracking-wider text-[#2A5BE9] mb-1.5">
                <BookOpen className="w-4 h-4" />
                Binding &amp; Finishing
              </div>
              <p className="text-[13px] font-bold text-[#111827]">
                {formatBindingLabel(flow.binding)}
                {flow.binding === "spiral" && flow.spiralColor ? ` — ${flow.spiralColor}` : ""}
                {flow.bindingSubtype ? ` (${flow.bindingSubtype})` : ""} &times; {flow.bindingQuantity}
              </p>
            </div>
          )}

          {/* Additional Services */}
          {(flow.lamination || flow.passportPhoto || flow.transparentCover || flow.pageNumbering) && (
            <div className="pt-3 border-t border-slate-100 space-y-1.5">
              <div className="flex items-center gap-2 text-[12px] font-extrabold uppercase tracking-wider text-[#2A5BE9]">
                <Layers className="w-4 h-4" />
                Additional Services
              </div>
              <ul className="text-[13px] space-y-1 font-semibold text-[#111827]">
                {flow.lamination && (
                  <li>
                    Lamination ({flow.laminationSize}) &times; {flow.laminationQuantity} sheets
                  </li>
                )}
                {flow.passportPhoto && (
                  <li>
                    Passport-size Photo ({flow.passportPhotoPackageLabel || "Pack"}) &times;{" "}
                    {flow.passportPhotoQuantity}
                    {flow.passportPhotoFileName ? ` (${flow.passportPhotoFileName})` : ""}
                  </li>
                )}
                {flow.transparentCover && (
                  <li>Transparent Cover &times; {flow.transparentCoverQuantity}</li>
                )}
                {flow.pageNumbering && <li>Page Numbering Enabled</li>}
              </ul>
            </div>
          )}

          {/* Extras */}
          {(flow.highQuality || flow.autoBothSides || flow.specialInstructions.trim()) && (
            <div className="pt-3 border-t border-slate-100 space-y-1.5">
              <div className="flex items-center gap-2 text-[12px] font-extrabold uppercase tracking-wider text-[#2A5BE9]">
                <Sparkles className="w-4 h-4" />
                Extras &amp; Notes
              </div>
              <div className="flex flex-wrap gap-2">
                {flow.highQuality && (
                  <span className="px-2.5 py-1 rounded-lg bg-[#E9F0FF] text-[#2A5BE9] text-[12px] font-bold">
                    High Quality
                  </span>
                )}
                {flow.autoBothSides && (
                  <span className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 text-[12px] font-bold">
                    Auto Both Sides
                  </span>
                )}
              </div>
              {flow.specialInstructions.trim() && (
                <p className="text-[12px] text-slate-600 bg-slate-50 p-2.5 rounded-xl border border-slate-100">
                  &ldquo;{flow.specialInstructions.trim()}&rdquo;
                </p>
              )}
            </div>
          )}
        </section>

        {/* Server-Calculated Itemized Breakdown */}
        <section className="bg-white rounded-[18px] border border-[#E5EAF5] p-4 shadow-2xs space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-[14px] font-black text-[#111827]">Itemized Price Breakdown</h2>
            <span className="text-[11px] font-bold text-emerald-700 bg-emerald-50 px-2.5 py-0.5 rounded-full flex items-center gap-1">
              <ShieldCheck className="w-3.5 h-3.5" />
              Server Verified
            </span>
          </div>

          {isLoadingPrice ? (
            <div className="space-y-3 py-2 animate-pulse" aria-label="Loading server price breakdown">
              <div className="flex items-center justify-between gap-4">
                <div className="h-4 w-40 bg-slate-200 rounded" />
                <div className="h-4 w-16 bg-slate-200 rounded" />
              </div>
              <div className="flex items-center justify-between gap-4">
                <div className="h-3.5 w-28 bg-slate-100 rounded" />
                <div className="h-3.5 w-14 bg-slate-100 rounded" />
              </div>
              <div className="flex items-center justify-center gap-2 pt-2 text-xs font-bold text-slate-400">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#2A5BE9]" />
                Calculating exact shop total...
              </div>
            </div>
          ) : priceError ? (
            <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-[13px] font-semibold flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
              <span>{priceError}</span>
              <button
                type="button"
                onClick={() => loadSummary()}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-white border border-red-200 text-red-700 hover:bg-red-100/60 font-bold text-xs shrink-0"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry
              </button>
            </div>
          ) : (
            <div className="space-y-2.5 text-[13px]">
              {lineItems.map((item) => (
                <div key={item.key} className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <p className="font-bold text-[#111827]">{item.label}</p>
                    {item.detail && <p className="text-[12px] text-slate-500">{item.detail}</p>}
                  </div>
                  <span className="font-bold text-[#111827] shrink-0">
                    ₹{(item.amountPaise / 100).toFixed(2)}
                  </span>
                </div>
              ))}

              {subtotalPaise !== null && platformFeePaise !== null && (
                <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-[13px] text-slate-600">
                  <span>Printing Subtotal</span>
                  <span className="font-bold text-slate-800">₹{(subtotalPaise / 100).toFixed(2)}</span>
                </div>
              )}

              <div className="pt-3 border-t border-slate-100 flex items-center justify-between">
                <span className="text-[15px] font-black text-[#111827]">Grand Total</span>
                <span className="text-[20px] font-black text-[#2A5BE9]">₹{totalRupees}</span>
              </div>
            </div>
          )}
        </section>
      </main>

      {/* Sticky Footer */}
      <footer className="fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-[#E5EAF5] px-4 py-3.5 shadow-[0_-8px_24px_rgba(17,24,39,0.06)]">
        <div className="max-w-2xl mx-auto flex items-center justify-between gap-4">
          <div>
            <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-400">
              Amount to Pay
            </p>
            <p className="text-[22px] font-black text-[#111827]">
              {isLoadingPrice ? "Calculating..." : `₹${totalRupees}`}
            </p>
          </div>
          <button
            type="button"
            disabled={isLoadingPrice || Boolean(priceError) || Boolean(shopBlockReason) || totalAmountPaise === null}
            onClick={handleProceedToPayment}
            className="min-h-[48px] px-6 rounded-xl bg-[#2A5BE9] hover:bg-[#1E4AD1] disabled:bg-slate-200 disabled:text-slate-400 text-white font-bold text-[15px] flex items-center gap-2 shadow-md shadow-[#2A5BE9]/20 shrink-0"
          >
            Proceed to Payment
            <ArrowRight className="w-4 h-4 stroke-[2.5]" />
          </button>
        </div>
      </footer>

      <DocumentPreviewModal
        documentId={previewDoc?.documentId ?? null}
        fileName={previewDoc?.name ?? "Document"}
        mimeType={previewDoc?.mimeType}
        totalPages={previewDoc?.pages}
        onClose={() => setPreviewDoc(null)}
      />
    </div>
  );
}
