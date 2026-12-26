"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import {
  fetchWithTimeout,
  getNetworkErrorMessage,
  isAbortError,
} from "@/lib/net/fetch-with-timeout";
import {
  ArrowLeft,
  BookOpen,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  Layers,
  Loader2,
  Minus,
  Plus,
  Printer,
  RefreshCw,
  Sparkles,
  UploadCloud,
  X,
  Eye,
} from "lucide-react";
import { toast } from "sonner";
import {
  buildMultiDocumentsPayload,
  loadMultiOrderDocuments,
  saveMultiOrderDocuments,
  type MultiOrderDocumentItem,
} from "@/lib/orders/multi-doc-flow";
import DocumentPreviewModal from "@/components/customer/DocumentPreviewModal";
import {
  buildDefaultShopServicesConfig,
  DEFAULT_PRICING_CONFIG,
  hydrateShopServices,
  type ShopServicesConfig,
} from "@/lib/validations/pricing";
import {
  parsePageRangeExpression,
  type SpiralColorOption,
} from "@/lib/validations/payment";
import { SPIRAL_SWATCHES } from "@/lib/orders/spiral-swatches";
import {
  buildPrintOptionsPayload,
  serializePrintFlowParams,
  type PrintFlowState,
} from "@/lib/orders/print-options-params";

const MAX_PHOTO_BYTES = 15 * 1024 * 1024; // 15 MB

async function validatePassportImageFile(
  file: File
): Promise<{ ok: true; mimeType: "image/jpeg" | "image/png" } | { ok: false; error: string }> {
  const nameLower = file.name.toLowerCase();
  const isJpgExt = nameLower.endsWith(".jpg") || nameLower.endsWith(".jpeg");
  const isPngExt = nameLower.endsWith(".png");
  if (!isJpgExt && !isPngExt) {
    return { ok: false, error: "Only JPG, JPEG, or PNG images are accepted for Passport Photos." };
  }

  if (file.size <= 0 || file.size > MAX_PHOTO_BYTES) {
    return { ok: false, error: "Photo file size must be between 1 KB and 15 MB." };
  }

  const normalizedMime: "image/jpeg" | "image/png" = isPngExt ? "image/png" : "image/jpeg";
  if (
    file.type &&
    !["image/jpeg", "image/jpg", "image/png"].includes(file.type.toLowerCase())
  ) {
    return { ok: false, error: "Unsupported image format. Please choose a JPG or PNG photo." };
  }

  // Magic-byte signature check
  const buf = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  if (normalizedMime === "image/jpeg") {
    if (buf.length < 3 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) {
      return { ok: false, error: "File does not appear to be a valid JPEG image." };
    }
  } else if (
    buf.length < 4 ||
    buf[0] !== 0x89 ||
    buf[1] !== 0x50 ||
    buf[2] !== 0x4e ||
    buf[3] !== 0x47
  ) {
    return { ok: false, error: "File does not appear to be a valid PNG image." };
  }

  return { ok: true, mimeType: normalizedMime };
}

function CollapsibleSection({
  title,
  subtitle,
  icon,
  isOpen,
  onToggle,
  badge,
  children,
}: {
  title: string;
  subtitle?: string;
  icon: React.ReactNode;
  isOpen: boolean;
  onToggle: () => void;
  badge?: string | null;
  children: React.ReactNode;
}) {
  return (
    <div className="bg-white rounded-[18px] border border-[#E5EAF5] shadow-xs overflow-hidden">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={isOpen}
        className="w-full px-4 py-4 flex items-center justify-between gap-3 text-left hover:bg-slate-50/70 transition-colors min-h-[56px]"
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-[#E9F0FF] text-[#2A5BE9] flex items-center justify-center shrink-0">
            {icon}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-[15px] font-extrabold text-[#111827]">{title}</span>
              {badge && (
                <span className="px-2 py-0.5 rounded-full bg-[#E9F0FF] text-[#2A5BE9] text-[11px] font-bold">
                  {badge}
                </span>
              )}
            </div>
            {subtitle && (
              <p className="text-[12px] text-slate-500 truncate mt-0.5">{subtitle}</p>
            )}
          </div>
        </div>
        <ChevronDown
          className={`w-5 h-5 text-slate-400 shrink-0 transition-transform duration-200 ${
            isOpen ? "rotate-180 text-[#2A5BE9]" : ""
          }`}
        />
      </button>

      <AnimatePresence initial={false}>
        {isOpen && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="overflow-hidden border-t border-[#E5EAF5]"
          >
            <div className="p-4 space-y-5">{children}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function Stepper({
  value,
  onChange,
  min = 1,
  max = 500,
  label,
}: {
  value: number;
  onChange: (next: number) => void;
  min?: number;
  max?: number;
  label?: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      {label && <span className="text-[13px] font-bold text-[#111827]">{label}</span>}
      <div className="flex items-center bg-[#E9F0FF]/70 rounded-xl p-1 border border-[#A5B4DE]/40">
        <button
          type="button"
          onClick={() => onChange(Math.max(min, value - 1))}
          disabled={value <= min}
          className="w-10 h-10 rounded-lg bg-white text-[#111827] disabled:opacity-40 flex items-center justify-center shadow-2xs active:scale-95 transition-transform"
          aria-label="Decrease quantity"
        >
          <Minus className="w-4 h-4 stroke-[2.5]" />
        </button>
        <span className="min-w-[42px] text-center font-black text-[15px] text-[#111827]">
          {value}
        </span>
        <button
          type="button"
          onClick={() => onChange(Math.min(max, value + 1))}
          disabled={value >= max}
          className="w-10 h-10 rounded-lg bg-[#2A5BE9] text-white disabled:opacity-40 flex items-center justify-center shadow-2xs active:scale-95 transition-transform"
          aria-label="Increase quantity"
        >
          <Plus className="w-4 h-4 stroke-[2.5]" />
        </button>
      </div>
    </div>
  );
}

export default function OptionsClient() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const shopId = searchParams.get("shopId") || "";
  const urlShopName = searchParams.get("shopName") || "Print Shop";
  const urlMode = searchParams.get("mode");
  const passportOnlyMode = urlMode === "passport_only";
  const documentId = searchParams.get("documentId") || "";
  const fileName = searchParams.get("file") || (passportOnlyMode ? "Passport Photo" : "Document.pdf");
  const totalPages = Math.max(1, parseInt(searchParams.get("pages") || "1", 10) || 1);

  const [shopName, setShopName] = useState(urlShopName);
  const [services, setServices] = useState<ShopServicesConfig>(() =>
    buildDefaultShopServicesConfig(DEFAULT_PRICING_CONFIG)
  );
  const [loadingShopServices, setLoadingShopServices] = useState(true);
  const [shopLoadError, setShopLoadError] = useState<string | null>(null);
  const [shopBlockedReason, setShopBlockedReason] = useState<string | null>(null);
  const [pricingBlockedReason, setPricingBlockedReason] = useState<string | null>(null);
  const [priceCalcRetryKey, setPriceCalcRetryKey] = useState(0);
  const [multiDocs, setMultiDocs] = useState<MultiOrderDocumentItem[]>([]);
  const [previewDoc, setPreviewDoc] = useState<MultiOrderDocumentItem | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    if (!shopId || passportOnlyMode) return;
    const loaded = loadMultiOrderDocuments(shopId);
    if (loaded.length > 0) {
      setMultiDocs(loaded);
    }
  }, [shopId, passportOnlyMode]);

  const updateMultiDocOption = useCallback(
    (docId: string, patch: Partial<MultiOrderDocumentItem>) => {
      setMultiDocs((prev) => {
        const next = prev.map((d) => (d.documentId === docId ? { ...d, ...patch } : d));
        saveMultiOrderDocuments(shopId, next);
        return next;
      });
    },
    [shopId]
  );
  const shopAbortRef = useRef<AbortController | null>(null);
  const inFlightShopRef = useRef(false);

  // Accordion open state: Basic Printing open by default in document mode; Additional Services open in passport-only mode
  const [openBasic, setOpenBasic] = useState(!passportOnlyMode);
  const [openBinding, setOpenBinding] = useState(false);
  const [openAdditional, setOpenAdditional] = useState(passportOnlyMode);
  const [openExtras, setOpenExtras] = useState(false);

  // Basic Printing state
  const [colorMode, setColorMode] = useState<"bw" | "color">("bw");
  const [duplex, setDuplex] = useState(false);
  const [copies, setCopies] = useState(1);
  const [pageRangeText, setPageRangeText] = useState("");
  const [paperSize, setPaperSize] = useState<"A4" | "A3">("A4");
  const [orientation, setOrientation] = useState<"portrait" | "landscape">("portrait");

  // Binding state
  const [binding, setBinding] = useState<"none" | "spiral" | "soft" | "hard">("none");
  const [spiralColor, setSpiralColor] = useState<SpiralColorOption>("Black");
  const [bindingSubtype, setBindingSubtype] = useState<string>("");
  const [bindingQuantity, setBindingQuantity] = useState<number>(1);

  // Additional services state
  const [lamination, setLamination] = useState(false);
  const [laminationSize, setLaminationSize] = useState<"A4" | "A3">("A4");
  const [laminationQuantity, setLaminationQuantity] = useState(1);

  const [passportPhoto, setPassportPhoto] = useState(passportOnlyMode);
  const [passportPhotoSize, setPassportPhotoSize] = useState("35 × 45 mm");
  const [passportPhotoFinish, setPassportPhotoFinish] = useState<"Glossy" | "Matte">("Glossy");
  const [passportPhotoDocId, setPassportPhotoDocId] = useState("");
  const [passportPhotoFileName, setPassportPhotoFileName] = useState("");
  const [passportPhotoPreviewUrl, setPassportPhotoPreviewUrl] = useState<string | null>(null);
  const [passportPhotoPkgIdx, setPassportPhotoPkgIdx] = useState(0);
  const [passportPhotoQty, setPassportPhotoQty] = useState(1);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const photoInputRef = useRef<HTMLInputElement | null>(null);

  const [transparentCover, setTransparentCover] = useState(false);
  const [transparentCoverQty, setTransparentCoverQty] = useState(1);
  const [pageNumbering, setPageNumbering] = useState(false);

  // Extras state
  const [highQualityExtra, setHighQualityExtra] = useState(false);
  const [autoBothSides, setAutoBothSides] = useState(false);
  const [specialInstructions, setSpecialInstructions] = useState("");

  // Server calculation state
  const [totalAmountPaise, setTotalAmountPaise] = useState<number | null>(null);
  const [effectivePages, setEffectivePages] = useState<number>(totalPages);
  const [calculatingPrice, setCalculatingPrice] = useState<boolean>(!passportOnlyMode);
  const [priceCalcError, setPriceCalcError] = useState<string | null>(null);

  // Cleanup local preview blob URL on unmount or replacement
  useEffect(() => {
    return () => {
      if (passportPhotoPreviewUrl) {
        URL.revokeObjectURL(passportPhotoPreviewUrl);
      }
    };
  }, [passportPhotoPreviewUrl]);

  // Redirect only if shopId missing OR (normal mode and documentId missing)
  useEffect(() => {
    if (!shopId || (!documentId && !passportOnlyMode)) {
      toast.error("Please select a shop and upload a document first.");
      router.replace(shopId ? `/customer/upload?shopId=${shopId}` : "/customer/shops");
    }
  }, [shopId, documentId, passportOnlyMode, router]);

  // Fetch shop details + supported printing services
  const loadShop = useCallback(async () => {
    if (!shopId || inFlightShopRef.current) return;
    shopAbortRef.current?.abort();
    const controller = new AbortController();
    shopAbortRef.current = controller;
    inFlightShopRef.current = true;

    if (mountedRef.current) {
      setLoadingShopServices(true);
      setShopLoadError(null);
    }

    try {
      const res = await fetchWithTimeout(`/api/shops/${shopId}`, {
        cache: "no-store",
        signal: controller.signal,
        timeoutMs: 10_000,
        timeoutMessage: "Shop printing options took too long to load. Please retry.",
      });
      const data = await res.json().catch(() => ({}));
      if (!mountedRef.current || controller.signal.aborted) return;

      if (!res.ok) {
        const message = data.error || "Unable to load selected shop details.";
        setShopLoadError(message);
        toast.error(message);
        return;
      }

      if (data.name) setShopName(data.name);

      if (data.paymentReady === false) {
        setShopBlockedReason(
          data.paymentUnavailableReason ||
            "This shop has not finished Razorpay payment setup and cannot accept orders yet."
        );
      } else {
        setShopBlockedReason(null);
      }

      if (data.pricingReady === false) {
        setPricingBlockedReason("This shop has not configured pricing yet.");
      } else {
        setPricingBlockedReason(null);
      }

      let resolvedServices: ShopServicesConfig | null = data.serviceConfig || null;
      if (!resolvedServices && data.pricing) {
        resolvedServices = hydrateShopServices(data.pricing);
      }
      if (resolvedServices) {
        setServices(resolvedServices);

        setColorMode((prev) => {
          if (prev === "bw" && !resolvedServices!.standard.bw && resolvedServices!.standard.color) {
            return "color";
          }
          if (prev === "color" && !resolvedServices!.standard.color && resolvedServices!.standard.bw) {
            return "bw";
          }
          return prev;
        });
        setDuplex((prev) => {
          if (!prev && !resolvedServices!.standard.singleSide && resolvedServices!.standard.doubleSide) {
            return true;
          }
          if (prev && !resolvedServices!.standard.doubleSide && resolvedServices!.standard.singleSide) {
            return false;
          }
          return prev;
        });
        setPaperSize((prev) => {
          if (prev === "A3" && !resolvedServices!.standard.a3 && resolvedServices!.standard.a4) {
            return "A4";
          }
          if (prev === "A4" && !resolvedServices!.standard.a4 && resolvedServices!.standard.a3) {
            return "A3";
          }
          return prev;
        });
        setOrientation((prev) => {
          if (
            prev === "portrait" &&
            !resolvedServices!.standard.portrait &&
            resolvedServices!.standard.landscape
          ) {
            return "landscape";
          }
          if (
            prev === "landscape" &&
            !resolvedServices!.standard.landscape &&
            resolvedServices!.standard.portrait
          ) {
            return "portrait";
          }
          return prev;
        });
        setLaminationSize(resolvedServices.additional.lamination.a4Enabled ? "A4" : "A3");

        const pp = resolvedServices.additional.passportPhoto;
        if (pp.dimensions.length > 0) {
          setPassportPhotoSize((prev) =>
            pp.dimensions.includes(prev) ? prev : pp.dimensions[0]
          );
        }
        setPassportPhotoFinish((prev) => {
          if (prev === "Glossy" && !pp.glossyEnabled && pp.matteEnabled) return "Matte";
          if (prev === "Matte" && !pp.matteEnabled && pp.glossyEnabled) return "Glossy";
          return prev;
        });
      }
      setShopLoadError(null);
    } catch (err) {
      if (isAbortError(err) || !mountedRef.current) return;
      const message = getNetworkErrorMessage(
        err,
        "Failed to fetch shop printing capabilities."
      );
      setShopLoadError(message);
    } finally {
      if (shopAbortRef.current === controller) {
        shopAbortRef.current = null;
      }
      inFlightShopRef.current = false;
      if (mountedRef.current) {
        setLoadingShopServices(false);
      }
    }
  }, [shopId]);

  useEffect(() => {
    mountedRef.current = true;
    loadShop();

    return () => {
      mountedRef.current = false;
      shopAbortRef.current?.abort();
      shopAbortRef.current = null;
      inFlightShopRef.current = false;
    };
  }, [loadShop]);

  useEffect(() => {
    const handleResumeRecovery = () => {
      if (!mountedRef.current) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }
      if (shopLoadError && !inFlightShopRef.current) {
        loadShop();
      } else if (priceCalcError) {
        setPriceCalcRetryKey((k) => k + 1);
      }
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleResumeRecovery);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("pageshow", handleResumeRecovery);
    }

    return () => {
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleResumeRecovery);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("pageshow", handleResumeRecovery);
      }
    };
  }, [shopLoadError, priceCalcError, loadShop]);

  const parsedPageRange = useMemo(() => {
    if (!pageRangeText.trim()) {
      return { valid: true, effectivePages: totalPages, message: null as string | null };
    }
    const result = parsePageRangeExpression(pageRangeText, totalPages);
    const valid = !result.error;
    return {
      valid,
      effectivePages: valid ? (result.totalPages ?? totalPages) : totalPages,
      message: result.error || null,
    };
  }, [pageRangeText, totalPages]);

  const selectedPhotoPackage = useMemo(() => {
    const pkgs = services.additional.passportPhoto.packages;
    return pkgs[passportPhotoPkgIdx] || pkgs[0] || { label: "8 Photos", count: 8, price: "50.00" };
  }, [services.additional.passportPhoto.packages, passportPhotoPkgIdx]);

  const resolvedDocumentId = passportOnlyMode ? passportPhotoDocId : documentId;
  const resolvedFileName = passportOnlyMode
    ? passportPhotoFileName || "Passport Photo"
    : fileName;

  const flowState: PrintFlowState = useMemo(
    () => ({
      shopId,
      shopName,
      documentId: resolvedDocumentId,
      fileName: resolvedFileName,
      pages: passportOnlyMode ? 1 : totalPages,
      colorMode,
      duplex,
      copies,
      pageRangeText,
      paperSize,
      paperQuality: "Standard",
      orientation,
      binding,
      spiralColor,
      bindingSubtype,
      bindingQuantity,
      lamination,
      laminationSize,
      laminationQuantity,
      transparentCover,
      transparentCoverQuantity: transparentCoverQty,
      pageNumbering,
      passportPhoto,
      passportPhotoOnly: passportOnlyMode,
      passportPhotoSize,
      passportPhotoFinish,
      passportPhotoDocumentId: passportPhotoDocId,
      passportPhotoFileName,
      passportPhotoPackageIndex: passportPhotoPkgIdx,
      passportPhotoPackageLabel: selectedPhotoPackage.label,
      passportPhotoQuantity: passportPhotoQty,
      highQuality: highQualityExtra,
      autoBothSides,
      specialInstructions,
    }),
    [
      shopId,
      shopName,
      resolvedDocumentId,
      resolvedFileName,
      passportOnlyMode,
      totalPages,
      colorMode,
      duplex,
      copies,
      pageRangeText,
      paperSize,
      orientation,
      binding,
      spiralColor,
      bindingSubtype,
      bindingQuantity,
      lamination,
      laminationSize,
      laminationQuantity,
      transparentCover,
      transparentCoverQty,
      pageNumbering,
      passportPhoto,
      passportPhotoSize,
      passportPhotoFinish,
      passportPhotoDocId,
      passportPhotoFileName,
      passportPhotoPkgIdx,
      selectedPhotoPackage.label,
      passportPhotoQty,
      highQualityExtra,
      autoBothSides,
      specialInstructions,
    ]
  );

  // Estimated preview before photo uploaded in passport_only mode, then server-verified total once doc exists
  useEffect(() => {
    if (!shopId || !parsedPageRange.valid) return;

    if (!resolvedDocumentId) {
      if (passportOnlyMode) {
        const pkgPaise = Math.round(Number(selectedPhotoPackage.price || "0") * 100) * passportPhotoQty;
        setTotalAmountPaise(pkgPaise);
        setCalculatingPrice(false);
        setPriceCalcError(null);
      }
      return;
    }

    let active = true;
    const controller = new AbortController();
    const calculatePrice = async () => {
      setCalculatingPrice(true);
      setPriceCalcError(null);
      try {
        const baseOptions = buildPrintOptionsPayload(flowState);
        const documentsPayload =
          !passportOnlyMode && multiDocs.length > 0
            ? buildMultiDocumentsPayload(multiDocs, baseOptions, flowState)
            : undefined;
        const res = await fetchWithTimeout("/api/pricing/calculate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            shopId,
            documentId: resolvedDocumentId,
            printOptions: baseOptions,
            ...(documentsPayload ? { documents: documentsPayload } : {}),
          }),
          signal: controller.signal,
          timeoutMs: 10_000,
          timeoutMessage: "Price calculation timed out. Please retry.",
        });
        const data = await res.json().catch(() => ({}));
        if (!active || controller.signal.aborted) return;
        if (!res.ok) {
          setPriceCalcError(data.error || "Unable to compute price");
          setTotalAmountPaise(null);
        } else {
          setTotalAmountPaise(data.totalAmountPaise ?? 0);
          setEffectivePages(
            data.totalPages ?? data.effectivePages ?? data.pageCount ?? parsedPageRange.effectivePages
          );
        }
      } catch (err) {
        if (isAbortError(err) || !active) return;
        setPriceCalcError(
          getNetworkErrorMessage(err, "Network error while calculating price")
        );
      } finally {
        if (active) setCalculatingPrice(false);
      }
    };

    const timer = setTimeout(calculatePrice, 180);
    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [
    shopId,
    resolvedDocumentId,
    passportOnlyMode,
    parsedPageRange.valid,
    parsedPageRange.effectivePages,
    flowState,
    selectedPhotoPackage.price,
    passportPhotoQty,
    priceCalcRetryKey,
    multiDocs,
  ]);

  const handlePassportPhotoUpload = async (file: File) => {
    const check = await validatePassportImageFile(file);
    if (!check.ok) {
      toast.error(check.error);
      return;
    }

    setUploadingPhoto(true);
    try {
      const initRes = await fetchWithTimeout("/api/documents/upload-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shopId,
          fileName: file.name,
          fileType: check.mimeType,
          fileSize: file.size,
          pageCount: 1,
        }),
        timeoutMs: 10_000,
        timeoutMessage: "Upload preparation timed out. Please retry.",
      });
      const initData = await initRes.json().catch(() => ({}));
      if (!initRes.ok || !initData.signedUrl || !initData.documentId) {
        throw new Error(initData.error || "Unable to initialize passport photo upload.");
      }

      const putRes = await fetchWithTimeout(initData.signedUrl, {
        method: "PUT",
        headers: {
          "Content-Type": check.mimeType,
        },
        body: file,
        timeoutMs: 15_000,
        timeoutMessage: "Passport photo upload timed out. Please retry.",
      });
      if (!putRes.ok) {
        throw new Error("Passport photo upload to cloud storage failed. Please retry.");
      }

      const procRes = await fetchWithTimeout(`/api/documents/${initData.documentId}/process`, {
        method: "POST",
        timeoutMs: 10_000,
        timeoutMessage: "Passport photo verification timed out. Please retry.",
      });
      const procData = await procRes.json().catch(() => ({}));
      if (!procRes.ok) {
        throw new Error(procData.error || "Could not verify uploaded passport photo.");
      }

      if (!mountedRef.current) return;
      const nextPreviewUrl = URL.createObjectURL(file);
      setPassportPhotoPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return nextPreviewUrl;
      });
      setPassportPhotoDocId(initData.documentId);
      setPassportPhotoFileName(file.name);
      toast.success("Passport photo uploaded and verified!");
    } catch (err) {
      if (mountedRef.current) {
        toast.error(getNetworkErrorMessage(err, "Failed to upload passport photo"));
      }
    } finally {
      if (mountedRef.current) {
        setUploadingPhoto(false);
      }
    }
  };

  const hasAnyBinding =
    !passportOnlyMode &&
    (services.binding.spiral.enabled ||
      services.binding.soft.enabled ||
      services.binding.hard.enabled);

  const hasAnyAdditional = passportOnlyMode
    ? services.additional.passportPhoto.enabled
    : services.additional.lamination.enabled ||
      services.additional.passportPhoto.enabled ||
      services.additional.transparentCover.enabled ||
      services.additional.pageNumbering.enabled;

  const passportPhotoMissing = passportPhoto && !passportPhotoDocId;

  const handleContinue = () => {
    if (shopBlockedReason || pricingBlockedReason) {
      toast.error(shopBlockedReason || pricingBlockedReason || "Shop unavailable");
      return;
    }
    if (!passportOnlyMode && !parsedPageRange.valid) {
      toast.error(parsedPageRange.message || "Check your page range format.");
      setOpenBasic(true);
      return;
    }
    if (passportOnlyMode && !services.additional.passportPhoto.enabled) {
      toast.error("This shop has not enabled Passport Photo Printing.");
      return;
    }
    if (passportPhotoMissing) {
      toast.error("Please upload your JPG/PNG photo for Passport Photo Printing.");
      setOpenAdditional(true);
      return;
    }
    const params = serializePrintFlowParams({
      ...flowState,
      pages: passportOnlyMode ? 1 : effectivePages,
    });
    router.push(`/customer/review?${params.toString()}`);
  };

  const activeAdditionalCount =
    (!passportOnlyMode && lamination ? 1 : 0) +
    (passportPhoto ? 1 : 0) +
    (!passportOnlyMode && transparentCover ? 1 : 0) +
    (!passportOnlyMode && pageNumbering ? 1 : 0);

  return (
    <div className="min-h-screen bg-[#E9F0FF]/45 pb-36 font-sans text-[#111827]">
      {/* Header & 3-Step Indicator */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-md border-b border-[#E5EAF5] px-4 py-3">
        <div className="max-w-2xl mx-auto">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() =>
                router.replace(shopId ? `/customer/upload?shopId=${shopId}` : "/customer/shops")
              }
              className="w-10 h-10 rounded-full hover:bg-slate-100 flex items-center justify-center transition-colors shrink-0"
              aria-label="Back to upload"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <div className="min-w-0 flex-1">
              <h1 className="text-[18px] font-black tracking-tight text-[#111827]">
                {passportOnlyMode ? "Passport Photo Order" : "Print Options"}
              </h1>
              <p className="text-[12px] text-slate-500 font-semibold truncate">
                {shopName}
                {!passportOnlyMode &&
                  ` · ${totalPages} ${totalPages === 1 ? "page" : "pages"}`}
              </p>
            </div>
          </div>
          {!passportOnlyMode && multiDocs.length > 1 && (
            <div className="mt-3 pt-3 border-t border-slate-100 space-y-2">
              <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-400">
                Per-Document Settings ({multiDocs.length} files)
              </p>
              <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                {multiDocs.map((docItem, idx) => (
                  <div
                    key={docItem.documentId}
                    className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 rounded-xl px-3 py-2 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="font-bold text-slate-800 truncate">
                        {idx + 1}. {docItem.name}
                      </p>
                      <p className="text-slate-500">{docItem.pages} pg</p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          updateMultiDocOption(docItem.documentId, {
                            colorMode: (docItem.colorMode ?? colorMode) === "color" ? "bw" : "color",
                          })
                        }
                        className={`px-2 py-1 rounded-lg font-bold border ${
                          (docItem.colorMode ?? colorMode) === "color"
                            ? "bg-blue-600 text-white border-blue-600"
                            : "bg-white text-slate-700 border-slate-200"
                        }`}
                      >
                        {(docItem.colorMode ?? colorMode) === "color" ? "Color" : "B&W"}
                      </button>
                      <div className="flex items-center border border-slate-200 rounded-lg bg-white">
                        <button
                          type="button"
                          onClick={() =>
                            updateMultiDocOption(docItem.documentId, {
                              copies: Math.max(1, (docItem.copies ?? copies) - 1),
                            })
                          }
                          className="px-2 py-1 font-bold text-slate-600"
                          aria-label="Decrease copies"
                        >
                          -
                        </button>
                        <span className="px-1.5 font-bold text-slate-800">
                          {docItem.copies ?? copies}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            updateMultiDocOption(docItem.documentId, {
                              copies: Math.min(500, (docItem.copies ?? copies) + 1),
                            })
                          }
                          className="px-2 py-1 font-bold text-slate-600"
                          aria-label="Increase copies"
                        >
                          +
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => setPreviewDoc(docItem)}
                        className="px-2 py-1 rounded-lg border border-blue-200 bg-white text-blue-700 font-bold flex items-center gap-1"
                      >
                        <Eye className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex items-center justify-between gap-2 mt-3 px-2 py-2 bg-[#E9F0FF]/55 rounded-xl text-[12px] font-bold">
            <span className="flex items-center gap-1.5 text-emerald-700">
              <span className="w-5 h-5 rounded-full bg-emerald-600 text-white text-[11px] flex items-center justify-center">
                <Check className="w-3 h-3" />
              </span>
              Upload
            </span>
            <span className="h-[2px] flex-1 bg-[#2A5BE9]/30 rounded-full" />
            <span className="flex items-center gap-1.5 text-[#2A5BE9]">
              <span className="w-5 h-5 rounded-full bg-[#2A5BE9] text-white text-[11px] flex items-center justify-center">
                2
              </span>
              Options
            </span>
            <span className="h-[2px] flex-1 bg-slate-200 rounded-full" />
            <span className="flex items-center gap-1.5 text-slate-400">
              <span className="w-5 h-5 rounded-full bg-slate-200 text-slate-600 text-[11px] flex items-center justify-center">
                3
              </span>
              Review
            </span>
          </div>
        </div>
      </header>

      <main className="max-w-2xl mx-auto px-4 pt-4 space-y-3.5">
        {/* Document pill (shown in document mode) */}
        {!passportOnlyMode && (
          <div className="bg-white rounded-2xl border border-[#E5EAF5] p-3.5 flex items-center gap-3 shadow-2xs">
            <div className="w-10 h-10 rounded-xl bg-[#E9F0FF] text-[#2A5BE9] flex items-center justify-center shrink-0">
              <FileText className="w-5 h-5" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-[14px] font-extrabold text-[#111827] truncate">{fileName}</p>
              <p className="text-[12px] text-slate-500">
                Selected pages:{" "}
                <strong className="text-[#111827]">{parsedPageRange.effectivePages}</strong> of{" "}
                {totalPages}
              </p>
            </div>
            {loadingShopServices && <Loader2 className="w-4 h-4 text-[#2A5BE9] animate-spin shrink-0" />}
          </div>
        )}

        {shopLoadError && (
          <div className="bg-red-50 border border-red-200 rounded-2xl p-4 text-[13px] font-semibold text-red-700 flex items-center justify-between gap-3">
            <span>{shopLoadError}</span>
            <button
              type="button"
              onClick={() => loadShop()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-red-200 text-red-700 hover:bg-red-100/60 font-bold text-xs shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Retry
            </button>
          </div>
        )}

        {(shopBlockedReason || pricingBlockedReason) && (
          <div className="bg-red-50 border border-red-200 rounded-2xl p-4 text-[13px] font-semibold text-red-700">
            {shopBlockedReason || pricingBlockedReason}
          </div>
        )}

        {passportOnlyMode && !loadingShopServices && !services.additional.passportPhoto.enabled && (
          <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 text-[13px] font-semibold text-amber-800">
            Passport Photo Printing is currently disabled at {shopName}. Please choose another shop or upload a standard document.
          </div>
        )}

        {/* SECTION 1: BASIC PRINTING (Expanded by default in document mode; hidden in passport-only mode) */}
        {!passportOnlyMode && (
          <CollapsibleSection
            title="Basic Printing"
            subtitle={`${colorMode === "bw" ? "B&W" : "Color"} · ${duplex ? "Double" : "Single"} · ${copies} ${copies === 1 ? "copy" : "copies"} · ${paperSize}`}
            icon={<Printer className="w-5 h-5" />}
            isOpen={openBasic}
            onToggle={() => setOpenBasic((o) => !o)}
          >
            {/* 1. Color Mode */}
            <div>
              <p className="text-[12px] font-extrabold uppercase tracking-wider text-slate-500 mb-2">
                Color Mode
              </p>
              <div className="grid grid-cols-2 gap-2.5">
                {services.standard.bw && (
                  <button
                    type="button"
                    onClick={() => setColorMode("bw")}
                    className={`min-h-[48px] px-4 rounded-xl border-2 font-bold text-[14px] transition-all flex items-center justify-center gap-2 ${
                      colorMode === "bw"
                        ? "border-[#2A5BE9] bg-[#E9F0FF]/70 text-[#2A5BE9]"
                        : "border-[#E5EAF5] bg-slate-50 text-slate-700"
                    }`}
                  >
                    <span className="w-3.5 h-3.5 rounded-full bg-slate-900 inline-block" />
                    B&amp;W
                  </button>
                )}
                {services.standard.color && (
                  <button
                    type="button"
                    onClick={() => setColorMode("color")}
                    className={`min-h-[48px] px-4 rounded-xl border-2 font-bold text-[14px] transition-all flex items-center justify-center gap-2 ${
                      colorMode === "color"
                        ? "border-[#2A5BE9] bg-[#E9F0FF]/70 text-[#2A5BE9]"
                        : "border-[#E5EAF5] bg-slate-50 text-slate-700"
                    }`}
                  >
                    <span className="w-3.5 h-3.5 rounded-full bg-gradient-to-tr from-[#2A5BE9] via-pink-500 to-amber-400 inline-block" />
                    Color
                  </button>
                )}
              </div>
            </div>

            {/* 2. Sides */}
            <div>
              <p className="text-[12px] font-extrabold uppercase tracking-wider text-slate-500 mb-2">
                Sides
              </p>
              <div className="grid grid-cols-2 gap-2.5">
                {services.standard.singleSide && (
                  <button
                    type="button"
                    onClick={() => setDuplex(false)}
                    className={`min-h-[48px] px-4 rounded-xl border-2 font-bold text-[14px] transition-all ${
                      !duplex
                        ? "border-[#2A5BE9] bg-[#E9F0FF]/70 text-[#2A5BE9]"
                        : "border-[#E5EAF5] bg-slate-50 text-slate-700"
                    }`}
                  >
                    Single
                  </button>
                )}
                {services.standard.doubleSide && (
                  <button
                    type="button"
                    onClick={() => setDuplex(true)}
                    className={`min-h-[48px] px-4 rounded-xl border-2 font-bold text-[14px] transition-all ${
                      duplex
                        ? "border-[#2A5BE9] bg-[#E9F0FF]/70 text-[#2A5BE9]"
                        : "border-[#E5EAF5] bg-slate-50 text-slate-700"
                    }`}
                  >
                    Double
                  </button>
                )}
              </div>
            </div>

            {/* 3. Copies */}
            <div className="p-3.5 rounded-xl bg-slate-50 border border-[#E5EAF5]">
              <Stepper label="Copies" value={copies} onChange={setCopies} min={1} max={100} />
            </div>

            {/* 4. Page Range */}
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label
                  htmlFor="page-range-input"
                  className="text-[12px] font-extrabold uppercase tracking-wider text-slate-500"
                >
                  Page Range{" "}
                  <span className="font-semibold normal-case text-slate-400">(Optional)</span>
                </label>
                <span className="text-[11px] font-bold text-[#2A5BE9]">
                  {pageRangeText.trim()
                    ? parsedPageRange.valid
                      ? `${parsedPageRange.effectivePages} pages selected`
                      : "Invalid range"
                    : `All ${totalPages} pages`}
                </span>
              </div>
              <input
                id="page-range-input"
                type="text"
                value={pageRangeText}
                onChange={(e) => setPageRangeText(e.target.value)}
                placeholder="e.g. 1-5, 3, 1-3, 7-10 (blank = all pages)"
                className={`w-full min-h-[46px] px-3.5 rounded-xl border text-[14px] font-semibold focus:outline-none ${
                  !parsedPageRange.valid
                    ? "border-red-400 bg-red-50/40 text-red-700"
                    : "border-[#E5EAF5] bg-slate-50 focus:bg-white focus:border-[#2A5BE9]"
                }`}
              />
              {!parsedPageRange.valid && parsedPageRange.message && (
                <p className="text-[12px] font-semibold text-red-600 mt-1">
                  {parsedPageRange.message}
                </p>
              )}
            </div>

            {/* 5. Paper Size */}
            <div>
              <p className="text-[12px] font-extrabold uppercase tracking-wider text-slate-500 mb-2">
                Paper Size
              </p>
              <div className="grid grid-cols-2 gap-2.5">
                {services.standard.a4 && (
                  <button
                    type="button"
                    onClick={() => setPaperSize("A4")}
                    className={`min-h-[46px] rounded-xl border-2 font-bold text-[14px] transition-all ${
                      paperSize === "A4"
                        ? "border-[#2A5BE9] bg-[#E9F0FF]/70 text-[#2A5BE9]"
                        : "border-[#E5EAF5] bg-slate-50 text-slate-700"
                    }`}
                  >
                    A4
                  </button>
                )}
                {services.standard.a3 && (
                  <button
                    type="button"
                    onClick={() => setPaperSize("A3")}
                    className={`min-h-[46px] rounded-xl border-2 font-bold text-[14px] transition-all ${
                      paperSize === "A3"
                        ? "border-[#2A5BE9] bg-[#E9F0FF]/70 text-[#2A5BE9]"
                        : "border-[#E5EAF5] bg-slate-50 text-slate-700"
                    }`}
                  >
                    A3
                  </button>
                )}
              </div>
            </div>

            {/* 6. Orientation */}
            <div>
              <p className="text-[12px] font-extrabold uppercase tracking-wider text-slate-500 mb-2">
                Orientation
              </p>
              <div className="grid grid-cols-2 gap-2.5">
                {services.standard.portrait && (
                  <button
                    type="button"
                    onClick={() => setOrientation("portrait")}
                    className={`min-h-[46px] rounded-xl border-2 font-bold text-[14px] transition-all ${
                      orientation === "portrait"
                        ? "border-[#2A5BE9] bg-[#E9F0FF]/70 text-[#2A5BE9]"
                        : "border-[#E5EAF5] bg-slate-50 text-slate-700"
                    }`}
                  >
                    Portrait
                  </button>
                )}
                {services.standard.landscape && (
                  <button
                    type="button"
                    onClick={() => setOrientation("landscape")}
                    className={`min-h-[46px] rounded-xl border-2 font-bold text-[14px] transition-all ${
                      orientation === "landscape"
                        ? "border-[#2A5BE9] bg-[#E9F0FF]/70 text-[#2A5BE9]"
                        : "border-[#E5EAF5] bg-slate-50 text-slate-700"
                    }`}
                  >
                    Landscape
                  </button>
                )}
              </div>
            </div>
          </CollapsibleSection>
        )}

        {/* SECTION 2: BINDING & FINISHING */}
        {hasAnyBinding && (
          <CollapsibleSection
            title="Binding & Finishing"
            subtitle={
              binding === "none"
                ? "No binding selected"
                : `${binding.charAt(0).toUpperCase() + binding.slice(1)} Binding${
                    binding === "spiral" ? ` (${spiralColor})` : bindingSubtype ? ` (${bindingSubtype})` : ""
                  } × ${bindingQuantity}`
            }
            badge={binding !== "none" ? "Selected" : null}
            icon={<BookOpen className="w-5 h-5" />}
            isOpen={openBinding}
            onToggle={() => setOpenBinding((o) => !o)}
          >
            {/* Dedicated Spiral Binding ON/OFF Toggle */}
            {services.binding.spiral.enabled && (
              <div className="rounded-2xl border border-[#A5B4DE]/60 bg-[#E9F0FF]/35 p-3.5 space-y-3.5">
                <button
                  type="button"
                  role="switch"
                  aria-checked={binding === "spiral"}
                  onClick={() => {
                    if (binding === "spiral") {
                      setBinding("none");
                      setBindingSubtype("");
                    } else {
                      setBinding("spiral");
                      setBindingSubtype(
                        services.binding.spiral.plasticEnabled ? "Plastic" : "Metal"
                      );
                    }
                  }}
                  className="w-full flex items-center justify-between gap-3 text-left min-h-[44px]"
                >
                  <div>
                    <p className="text-[14px] font-extrabold text-[#111827]">Spiral Binding</p>
                    <p className="text-[12px] text-slate-500">
                      from ₹
                      {services.binding.spiral.plasticEnabled
                        ? services.binding.spiral.plasticPrice
                        : services.binding.spiral.metalPrice}{" "}
                      &middot; Choose sheet colour
                    </p>
                  </div>
                  <span
                    className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${
                      binding === "spiral" ? "bg-[#2A5BE9]" : "bg-slate-300"
                    }`}
                  >
                    <span
                      className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-xs transition-transform ${
                        binding === "spiral" ? "translate-x-6" : "translate-x-1"
                      }`}
                    />
                  </span>
                </button>

                {binding === "spiral" && (
                  <div className="pt-3 border-t border-[#A5B4DE]/40 space-y-3.5">
                    {/* Spiral Sheet Colour Swatches */}
                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <p className="text-[12px] font-extrabold text-[#111827] uppercase tracking-wider">
                          Spiral Sheet Colour
                        </p>
                        <span className="text-[12px] font-bold text-[#2A5BE9]">
                          {spiralColor}
                        </span>
                      </div>
                      <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
                        {SPIRAL_SWATCHES.map((swatch) => {
                          const selected = spiralColor === swatch.color;
                          return (
                            <button
                              key={swatch.color}
                              type="button"
                              onClick={() => setSpiralColor(swatch.color)}
                              aria-pressed={selected}
                              className={`min-h-[56px] p-2 rounded-xl border-2 flex flex-col items-center justify-center gap-1.5 transition-all ${
                                selected
                                  ? "border-[#2A5BE9] bg-white shadow-xs ring-2 ring-[#2A5BE9]/20"
                                  : "border-slate-200 bg-white/80 hover:border-slate-300"
                              }`}
                            >
                              <span
                                className={`w-6 h-6 rounded-full border flex items-center justify-center ${swatch.swatchClass}`}
                                style={swatch.style}
                              >
                                {selected && (
                                  <Check
                                    className={`w-3.5 h-3.5 stroke-[3] ${
                                      swatch.color === "White" || swatch.color === "Transparent"
                                        ? "text-[#2A5BE9]"
                                        : "text-white"
                                    }`}
                                  />
                                )}
                              </span>
                              <span className="text-[11px] font-bold text-[#111827] truncate max-w-full">
                                {swatch.label}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Spiral Type */}
                    <div>
                      <p className="text-[12px] font-extrabold text-[#111827] uppercase tracking-wider mb-2">
                        Spiral Type
                      </p>
                      <div className="grid grid-cols-2 gap-2.5">
                        {services.binding.spiral.plasticEnabled && (
                          <button
                            type="button"
                            onClick={() => setBindingSubtype("Plastic")}
                            className={`min-h-[44px] rounded-xl border-2 font-bold text-[13px] ${
                              bindingSubtype === "Plastic"
                                ? "border-[#2A5BE9] bg-white text-[#2A5BE9]"
                                : "border-slate-200 bg-white/70 text-slate-700"
                            }`}
                          >
                            Plastic (₹{services.binding.spiral.plasticPrice})
                          </button>
                        )}
                        {services.binding.spiral.metalEnabled && (
                          <button
                            type="button"
                            onClick={() => setBindingSubtype("Metal")}
                            className={`min-h-[44px] rounded-xl border-2 font-bold text-[13px] ${
                              bindingSubtype === "Metal"
                                ? "border-[#2A5BE9] bg-white text-[#2A5BE9]"
                                : "border-slate-200 bg-white/70 text-slate-700"
                            }`}
                          >
                            Metal (₹{services.binding.spiral.metalPrice})
                          </button>
                        )}
                      </div>
                    </div>

                    <Stepper
                      label="Quantity"
                      value={bindingQuantity}
                      onChange={setBindingQuantity}
                      min={1}
                      max={50}
                    />
                  </div>
                )}
              </div>
            )}

            {/* Other Binding Options (Soft / Hard) */}
            {(services.binding.soft.enabled || services.binding.hard.enabled) && (
              <div className="grid grid-cols-2 gap-2.5">
                {services.binding.soft.enabled && (
                  <button
                    type="button"
                    onClick={() => {
                      if (binding === "soft") {
                        setBinding("none");
                        setBindingSubtype("");
                      } else {
                        setBinding("soft");
                        setBindingSubtype(services.binding.soft.types[0] || "Standard");
                      }
                    }}
                    className={`min-h-[48px] px-3 rounded-xl border-2 font-bold text-[13px] transition-all flex flex-col items-center justify-center ${
                      binding === "soft"
                        ? "border-[#2A5BE9] bg-[#E9F0FF]/70 text-[#2A5BE9]"
                        : "border-[#E5EAF5] bg-slate-50 text-slate-700"
                    }`}
                  >
                    <span>Soft Binding</span>
                    <span className="text-[11px] font-semibold opacity-80">
                      ₹{services.binding.soft.price}/doc
                    </span>
                  </button>
                )}

                {services.binding.hard.enabled && (
                  <button
                    type="button"
                    onClick={() => {
                      if (binding === "hard") {
                        setBinding("none");
                        setBindingSubtype("");
                      } else {
                        setBinding("hard");
                        setBindingSubtype(services.binding.hard.types[0] || "Rexine Cover");
                      }
                    }}
                    className={`min-h-[48px] px-3 rounded-xl border-2 font-bold text-[13px] transition-all flex flex-col items-center justify-center ${
                      binding === "hard"
                        ? "border-[#2A5BE9] bg-[#E9F0FF]/70 text-[#2A5BE9]"
                        : "border-[#E5EAF5] bg-slate-50 text-slate-700"
                    }`}
                  >
                    <span>Hard Binding</span>
                    <span className="text-[11px] font-semibold opacity-80">
                      ₹{services.binding.hard.price}/doc
                    </span>
                  </button>
                )}
              </div>
            )}

            {(binding === "soft" || binding === "hard") && (
              <div className="p-3.5 rounded-xl bg-[#E9F0FF]/45 border border-[#A5B4DE]/40 space-y-3">
                <p className="text-[12px] font-extrabold text-[#111827] uppercase tracking-wider">
                  {binding === "soft" ? "Soft Binding Option" : "Hard Binding Option"}
                </p>
                <div className="flex flex-wrap gap-2">
                  {(binding === "soft" ? services.binding.soft.types : services.binding.hard.types).map(
                    (opt) => (
                      <button
                        key={opt}
                        type="button"
                        onClick={() => setBindingSubtype(opt)}
                        className={`min-h-[40px] px-3.5 rounded-xl border text-[13px] font-bold ${
                          bindingSubtype === opt
                            ? "border-[#2A5BE9] bg-white text-[#2A5BE9]"
                            : "border-slate-200 bg-white/70 text-slate-700"
                        }`}
                      >
                        {opt}
                      </button>
                    )
                  )}
                </div>
                <div className="flex items-center justify-between text-[13px] font-bold text-slate-700">
                  <span>Price per document</span>
                  <span className="text-[#2A5BE9]">
                    ₹{binding === "soft" ? services.binding.soft.price : services.binding.hard.price}
                  </span>
                </div>
                <Stepper
                  label="Quantity"
                  value={bindingQuantity}
                  onChange={setBindingQuantity}
                  min={1}
                  max={50}
                />
              </div>
            )}
          </CollapsibleSection>
        )}

        {/* SECTION 3: ADDITIONAL SERVICES */}
        {hasAnyAdditional && (
          <CollapsibleSection
            title="Additional Services"
            subtitle={
              activeAdditionalCount > 0
                ? `${activeAdditionalCount} add-on ${activeAdditionalCount === 1 ? "service" : "services"} selected`
                : "Lamination, Passport Photo, Covers & Page Numbering"
            }
            badge={activeAdditionalCount > 0 ? `${activeAdditionalCount}` : null}
            icon={<Layers className="w-5 h-5" />}
            isOpen={openAdditional}
            onToggle={() => setOpenAdditional((o) => !o)}
          >
            {/* A. Lamination (hidden in passport-only mode) */}
            {!passportOnlyMode && services.additional.lamination.enabled && (
              <div className="p-3.5 rounded-xl border border-[#E5EAF5] bg-slate-50/70 space-y-3">
                <label className="flex items-center justify-between gap-3 cursor-pointer min-h-[36px]">
                  <div>
                    <p className="text-[14px] font-bold text-[#111827]">Lamination</p>
                    <p className="text-[12px] text-slate-500">
                      ₹
                      {laminationSize === "A3"
                        ? services.additional.lamination.a3Price
                        : services.additional.lamination.a4Price}{" "}
                      per sheet
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={lamination}
                    onChange={(e) => setLamination(e.target.checked)}
                    className="w-5 h-5 accent-[#2A5BE9] rounded"
                  />
                </label>

                {lamination && (
                  <div className="pt-2 border-t border-slate-200/80 space-y-3">
                    <div className="grid grid-cols-2 gap-2">
                      {services.additional.lamination.a4Enabled && (
                        <button
                          type="button"
                          onClick={() => setLaminationSize("A4")}
                          className={`min-h-[42px] rounded-xl border text-[13px] font-bold ${
                            laminationSize === "A4"
                              ? "border-[#2A5BE9] bg-white text-[#2A5BE9]"
                              : "border-slate-200 bg-white/70 text-slate-600"
                          }`}
                        >
                          A4 (₹{services.additional.lamination.a4Price}/sheet)
                        </button>
                      )}
                      {services.additional.lamination.a3Enabled && (
                        <button
                          type="button"
                          onClick={() => setLaminationSize("A3")}
                          className={`min-h-[42px] rounded-xl border text-[13px] font-bold ${
                            laminationSize === "A3"
                              ? "border-[#2A5BE9] bg-white text-[#2A5BE9]"
                              : "border-slate-200 bg-white/70 text-slate-600"
                          }`}
                        >
                          A3 (₹{services.additional.lamination.a3Price}/sheet)
                        </button>
                      )}
                    </div>
                    <Stepper
                      label="Sheets to laminate"
                      value={laminationQuantity}
                      onChange={setLaminationQuantity}
                      min={1}
                      max={200}
                    />
                  </div>
                )}
              </div>
            )}

            {/* B. PASSPORT PHOTO */}
            {services.additional.passportPhoto.enabled && (
              <div
                data-testid="passport-photo-card"
                className="p-4 rounded-2xl border border-[#A5B4DE]/60 bg-[#E9F0FF]/35 space-y-3.5"
              >
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-[11px] font-black uppercase tracking-[0.16em] text-[#2A5BE9]">
                      PASSPORT PHOTO
                    </p>
                    <label className="flex items-center gap-2.5 mt-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={passportPhoto}
                        disabled={passportOnlyMode}
                        onChange={(e) => setPassportPhoto(e.target.checked)}
                        className="w-5 h-5 accent-[#2A5BE9] rounded"
                      />
                      <span className="text-[15px] font-extrabold text-[#111827] flex items-center gap-1.5">
                        <Camera className="w-4 h-4 text-[#2A5BE9]" />
                        Passport Photo Printing
                      </span>
                    </label>
                  </div>
                  <span className="text-[12px] font-bold text-[#2A5BE9] bg-white px-2.5 py-1 rounded-lg border border-[#A5B4DE]/40 shrink-0">
                    from ₹{services.additional.passportPhoto.packages[0]?.price || "30.00"}
                  </span>
                </div>

                {passportPhoto && (
                  <div className="pt-3 border-t border-[#A5B4DE]/40 space-y-4">
                    {/* Photo Size */}
                    <div>
                      <p className="text-[12px] font-extrabold uppercase tracking-wider text-slate-600 mb-2">
                        Photo Size
                      </p>
                      <div className="flex flex-wrap gap-2">
                        {services.additional.passportPhoto.dimensions.map((dim) => (
                          <button
                            key={dim}
                            type="button"
                            onClick={() => setPassportPhotoSize(dim)}
                            className={`min-h-[42px] px-3.5 rounded-xl border-2 text-[13px] font-bold transition-all ${
                              passportPhotoSize === dim
                                ? "border-[#2A5BE9] bg-white text-[#2A5BE9]"
                                : "border-slate-200 bg-white/75 text-slate-700"
                            }`}
                          >
                            {dim}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Paper Finish */}
                    <div>
                      <p className="text-[12px] font-extrabold uppercase tracking-wider text-slate-600 mb-2">
                        Paper Finish
                      </p>
                      <div className="grid grid-cols-2 gap-2.5">
                        {services.additional.passportPhoto.glossyEnabled && (
                          <button
                            type="button"
                            onClick={() => setPassportPhotoFinish("Glossy")}
                            className={`min-h-[44px] rounded-xl border-2 text-[13px] font-bold transition-all ${
                              passportPhotoFinish === "Glossy"
                                ? "border-[#2A5BE9] bg-white text-[#2A5BE9]"
                                : "border-slate-200 bg-white/75 text-slate-700"
                            }`}
                          >
                            Glossy
                          </button>
                        )}
                        {services.additional.passportPhoto.matteEnabled && (
                          <button
                            type="button"
                            onClick={() => setPassportPhotoFinish("Matte")}
                            className={`min-h-[44px] rounded-xl border-2 text-[13px] font-bold transition-all ${
                              passportPhotoFinish === "Matte"
                                ? "border-[#2A5BE9] bg-white text-[#2A5BE9]"
                                : "border-slate-200 bg-white/75 text-slate-700"
                            }`}
                          >
                            Matte
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Package */}
                    <div>
                      <p className="text-[12px] font-extrabold uppercase tracking-wider text-slate-600 mb-2">
                        Package
                      </p>
                      <div className="grid grid-cols-2 gap-2.5">
                        {services.additional.passportPhoto.packages.map((pkg, idx) => (
                          <button
                            key={`${idx}-${pkg.count}-${pkg.label}`}
                            type="button"
                            onClick={() => setPassportPhotoPkgIdx(idx)}
                            className={`min-h-[54px] px-3 py-2 rounded-xl border-2 text-[13px] font-bold flex items-center justify-between gap-2 transition-all ${
                              passportPhotoPkgIdx === idx
                                ? "border-[#2A5BE9] bg-white text-[#2A5BE9] shadow-2xs"
                                : "border-slate-200 bg-white/75 text-slate-700"
                            }`}
                          >
                            <span className="truncate">{pkg.label}</span>
                            <span className="text-[13px] font-black shrink-0">₹{pkg.price}</span>
                          </button>
                        ))}
                      </div>
                    </div>

                    <Stepper
                      label="Package Quantity"
                      value={passportPhotoQty}
                      onChange={setPassportPhotoQty}
                      min={1}
                      max={20}
                    />

                    {/* Independent Upload Photo */}
                    <div className="space-y-2.5">
                      <p className="text-[12px] font-extrabold uppercase tracking-wider text-slate-600">
                        Upload Photo <span className="font-semibold normal-case text-slate-400">(JPG, JPEG, PNG · Max 15 MB)</span>
                      </p>
                      <input
                        ref={photoInputRef}
                        type="file"
                        accept=".jpg,.jpeg,.png,image/jpeg,image/png"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) void handlePassportPhotoUpload(file);
                          e.target.value = "";
                        }}
                      />

                      {passportPhotoDocId ? (
                        <div className="bg-white rounded-2xl border border-emerald-200 p-3 space-y-3">
                          <div className="flex items-center gap-3">
                            {passportPhotoPreviewUrl && (
                              <div className="w-16 h-20 rounded-xl bg-slate-100 border border-slate-200 overflow-hidden shrink-0 flex items-center justify-center">
                                <img
                                  src={passportPhotoPreviewUrl}
                                  alt="Passport photo preview"
                                  className="w-full h-full object-contain"
                                />
                              </div>
                            )}
                            <div className="min-w-0 flex-1">
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 text-[11px] font-bold mb-1">
                                Original Image Preserved
                              </span>
                              <p className="text-[13px] font-extrabold text-slate-900 truncate">
                                {passportPhotoFileName || "Uploaded Photo"}
                              </p>
                              <p className="text-[11px] text-slate-500">
                                {passportPhotoSize} · {passportPhotoFinish} ·{" "}
                                {selectedPhotoPackage.label}
                              </p>
                            </div>
                          </div>
                          <div className="flex gap-2">
                            <button
                              type="button"
                              disabled={uploadingPhoto}
                              onClick={() => photoInputRef.current?.click()}
                              className="flex-1 min-h-[40px] px-3 rounded-xl border border-[#A5B4DE] bg-[#E9F0FF]/50 text-[#2A5BE9] font-bold text-[12px] flex items-center justify-center gap-1.5"
                            >
                              <RefreshCw className={`w-3.5 h-3.5 ${uploadingPhoto ? "animate-spin" : ""}`} />
                              Replace Photo
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setPassportPhotoDocId("");
                                setPassportPhotoFileName("");
                                if (passportPhotoPreviewUrl) {
                                  URL.revokeObjectURL(passportPhotoPreviewUrl);
                                  setPassportPhotoPreviewUrl(null);
                                }
                              }}
                              className="min-h-[40px] px-3 rounded-xl bg-red-50 text-red-600 font-bold text-[12px] flex items-center justify-center gap-1"
                              aria-label="Remove uploaded photo"
                            >
                              <X className="w-3.5 h-3.5" />
                              Remove
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={uploadingPhoto}
                          onClick={() => photoInputRef.current?.click()}
                          className="w-full min-h-[50px] px-4 rounded-xl border-2 border-dashed border-[#2A5BE9]/60 bg-white text-[#2A5BE9] font-bold text-[14px] flex items-center justify-center gap-2 hover:bg-[#E9F0FF]/60 transition-colors"
                        >
                          {uploadingPhoto ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <UploadCloud className="w-4 h-4" />
                          )}
                          {uploadingPhoto ? "Uploading Photo..." : "Upload Photo"}
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* C. Transparent Cover */}
            {!passportOnlyMode && services.additional.transparentCover.enabled && (
              <div className="p-3.5 rounded-xl border border-[#E5EAF5] bg-slate-50/70 space-y-3">
                <label className="flex items-center justify-between gap-3 cursor-pointer min-h-[36px]">
                  <div>
                    <p className="text-[14px] font-bold text-[#111827]">Transparent Cover</p>
                    <p className="text-[12px] text-slate-500">
                      ₹{services.additional.transparentCover.price} per cover
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={transparentCover}
                    onChange={(e) => setTransparentCover(e.target.checked)}
                    className="w-5 h-5 accent-[#2A5BE9] rounded"
                  />
                </label>

                {transparentCover && (
                  <div className="pt-2 border-t border-slate-200/80">
                    <Stepper
                      label="Covers"
                      value={transparentCoverQty}
                      onChange={setTransparentCoverQty}
                      min={1}
                      max={50}
                    />
                  </div>
                )}
              </div>
            )}

            {/* D. Page Numbering */}
            {!passportOnlyMode && services.additional.pageNumbering.enabled && (
              <label className="p-3.5 rounded-xl border border-[#E5EAF5] bg-slate-50/70 flex items-center justify-between gap-3 cursor-pointer min-h-[52px]">
                <div>
                  <p className="text-[14px] font-bold text-[#111827]">Page Numbering</p>
                  <p className="text-[12px] text-slate-500">
                    {Number(services.additional.pageNumbering.price || 0) > 0
                      ? `₹${services.additional.pageNumbering.price} ${
                          services.additional.pageNumbering.pricingMode === "per_page"
                            ? "per page"
                            : "per document"
                        }`
                      : "Included free on request"}
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={pageNumbering}
                  onChange={(e) => setPageNumbering(e.target.checked)}
                  className="w-5 h-5 accent-[#2A5BE9] rounded"
                />
              </label>
            )}
          </CollapsibleSection>
        )}

        {/* SECTION 4: EXTRAS */}
        <CollapsibleSection
          title="Extras"
          subtitle="Special instructions & print preferences"
          badge={highQualityExtra || autoBothSides || specialInstructions.trim() ? "Active" : null}
          icon={<Sparkles className="w-5 h-5" />}
          isOpen={openExtras}
          onToggle={() => setOpenExtras((o) => !o)}
        >
          {!passportOnlyMode && services.extras.highQuality.enabled && (
            <label className="p-3.5 rounded-xl border border-[#E5EAF5] bg-slate-50/70 flex items-center justify-between gap-3 cursor-pointer min-h-[52px]">
              <div>
                <p className="text-[14px] font-bold text-[#111827]">High Quality Printing</p>
                <p className="text-[12px] text-slate-500">
                  +₹{services.extras.highQuality.price} for high-resolution print output
                </p>
              </div>
              <input
                type="checkbox"
                checked={highQualityExtra}
                onChange={(e) => setHighQualityExtra(e.target.checked)}
                className="w-5 h-5 accent-[#2A5BE9] rounded"
              />
            </label>
          )}

          {!passportOnlyMode && services.standard.doubleSide && (
            <label className="p-3.5 rounded-xl border border-[#E5EAF5] bg-slate-50/70 flex items-center justify-between gap-3 cursor-pointer min-h-[52px]">
              <div>
                <p className="text-[14px] font-bold text-[#111827]">
                  Print Both Sides Automatically
                </p>
                <p className="text-[12px] text-slate-500">
                  Auto-align duplex feed when double-sided tray is available
                </p>
              </div>
              <input
                type="checkbox"
                checked={autoBothSides}
                onChange={(e) => setAutoBothSides(e.target.checked)}
                className="w-5 h-5 accent-[#2A5BE9] rounded"
              />
            </label>
          )}

          <div>
            <label
              htmlFor="special-instructions-input"
              className="block text-[12px] font-extrabold uppercase tracking-wider text-slate-500 mb-1.5"
            >
              Special Instructions
            </label>
            <textarea
              id="special-instructions-input"
              rows={3}
              maxLength={500}
              value={specialInstructions}
              onChange={(e) => setSpecialInstructions(e.target.value)}
              placeholder="e.g. Spiral bind from left edge, call on arrival…"
              className="w-full p-3.5 rounded-xl border border-[#E5EAF5] bg-slate-50 focus:bg-white focus:border-[#2A5BE9] text-[14px] font-medium focus:outline-none resize-none"
            />
          </div>
        </CollapsibleSection>
      </main>

      {/* Mobile-first sticky bottom footer */}
      <footer className="fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-[#E5EAF5] px-4 py-3.5 shadow-[0_-8px_24px_rgba(17,24,39,0.06)]">
        <div className="max-w-2xl mx-auto flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-400">
              Total Amount
            </p>
            <div className="flex items-center gap-2">
              {calculatingPrice ? (
                <span className="inline-flex items-center gap-1.5 text-[18px] font-black text-[#2A5BE9]">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Calculating...
                </span>
              ) : priceCalcError ? (
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[13px] font-bold text-red-600">{priceCalcError}</span>
                  <button
                    type="button"
                    onClick={() => setPriceCalcRetryKey((k) => k + 1)}
                    className="inline-flex items-center gap-1 text-[12px] font-bold text-[#2A5BE9] hover:underline shrink-0"
                  >
                    <RefreshCw className="w-3 h-3" />
                    Retry
                  </button>
                </div>
              ) : (
                <span className="text-[22px] font-black text-[#111827]">
                  ₹{((totalAmountPaise ?? 0) / 100).toFixed(2)}
                </span>
              )}
            </div>
          </div>

          <button
            type="button"
            disabled={
              calculatingPrice ||
              uploadingPhoto ||
              Boolean(shopBlockedReason) ||
              Boolean(pricingBlockedReason) ||
              Boolean(priceCalcError) ||
              (!passportOnlyMode && !parsedPageRange.valid) ||
              passportPhotoMissing ||
              totalAmountPaise === null
            }
            onClick={handleContinue}
            className="min-h-[48px] px-6 rounded-xl bg-[#2A5BE9] hover:bg-[#1E4AD1] disabled:bg-slate-200 disabled:text-slate-400 text-white font-bold text-[15px] flex items-center gap-1.5 shadow-md shadow-[#2A5BE9]/20 transition-all shrink-0"
          >
            Continue
            <ChevronRight className="w-4 h-4 stroke-[2.5]" />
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
