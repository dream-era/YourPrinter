"use client";

import React, { useState, useRef } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import {
  ArrowLeft,
  Camera,
  CloudUpload,
  FileText,
  Folder,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  Eye,
  Trash2,
  Plus,
} from "lucide-react";
import { toast } from "sonner";
import {
  validatePDFFile,
  validateFileHeaderSignature,
  resolveSupportedMimeType,
} from "@/features/documents/pdf-utils";
import DocumentPreviewModal from "@/components/customer/DocumentPreviewModal";
import {
  loadMultiOrderDocuments,
  saveMultiOrderDocuments,
  type MultiOrderDocumentItem,
} from "@/lib/orders/multi-doc-flow";

interface UploadItem {
  localKey: string;
  file?: File;
  documentId: string | null;
  name: string;
  mimeType: string;
  size: string;
  pages: number;
  phase: UploadPhase;
  progress: number;
  error: string | null;
  uploadedToB2: boolean;
  fingerprint: string;
}

type UploadPhase =
  | "idle"
  | "validating"
  | "preparing"
  | "uploading"
  | "verifying"
  | "completed"
  | "failed";

class UploadStageError extends Error {
  stage: "auth" | "url" | "cors_or_network" | "timeout" | "expired" | "b2_rejected" | "verify" | "validation";
  needsReupload: boolean;
  constructor(
    message: string,
    stage: UploadStageError["stage"],
    needsReupload = false
  ) {
    super(message);
    this.stage = stage;
    this.needsReupload = needsReupload;
  }
}

function getSafeStorageHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname;
  } catch {
    return "unknown";
  }
}

function uploadWithProgress(
  url: string,
  file: File,
  contentType: string,
  onProgress: (percent: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const requestHostname = getSafeStorageHost(url);
    const requestOrigin = typeof window !== "undefined" ? window.location.origin : "unknown";
    xhr.timeout = 120_000;

    xhr.upload.addEventListener("progress", (e) => {
      if (e.lengthComputable) {
        onProgress(Math.round((e.loaded / e.total) * 100));
      }
    });

    xhr.addEventListener("load", () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(100);
        resolve();
        return;
      }

      const bodyText = xhr.responseText || "";
      console.error("[UploadClient] Cloud storage PUT returned non-2xx", {
        httpStatus: xhr.status,
        hostname: requestHostname,
        origin: requestOrigin,
        contentType,
        responseBody: bodyText.slice(0, 300),
      });

      if (xhr.status === 403 && /expired|Request has expired/i.test(bodyText)) {
        reject(
          new UploadStageError(
            "Your upload session expired. Please click Retry Upload to generate a new upload link.",
            "expired",
            true
          )
        );
        return;
      }
      if (xhr.status === 403) {
        reject(
          new UploadStageError(
            "Cloud storage rejected the upload authorization (HTTP 403). Please click Retry Upload.",
            "b2_rejected",
            true
          )
        );
        return;
      }
      if (xhr.status === 413) {
        reject(
          new UploadStageError(
            "File exceeds the maximum 50 MB upload size.",
            "validation",
            true
          )
        );
        return;
      }
      reject(
        new UploadStageError(
          `Cloud storage rejected the upload (HTTP ${xhr.status}). Please try again.`,
          "b2_rejected",
          true
        )
      );
    });

    xhr.addEventListener("error", () => {
      const offline = typeof navigator !== "undefined" && !navigator.onLine;
      console.error("[UploadClient] Cloud storage PUT failed before readable response", {
        httpStatus: xhr.status || 0,
        errorName: "XMLHttpRequestError",
        errorMessage: offline ? "Browser offline" : "Blocked by CORS or server error response missing Access-Control-Allow-Origin",
        hostname: requestHostname,
        origin: requestOrigin,
        contentType,
        aborted: false,
        timedOut: false,
      });

      if (offline) {
        reject(
          new UploadStageError(
            "Your document could not be uploaded because your internet connection dropped. Reconnect and click Retry Upload.",
            "cors_or_network",
            true
          )
        );
        return;
      }
      reject(
        new UploadStageError(
          "Cloud storage upload could not be completed (blocked by CORS policy, rejected storage credentials without CORS headers, or interrupted network). Check B2 credentials & CORS rules or click Retry Upload.",
          "cors_or_network",
          true
        )
      );
    });

    xhr.addEventListener("timeout", () => {
      console.error("[UploadClient] Cloud storage PUT timed out", {
        httpStatus: xhr.status || 0,
        errorName: "TimeoutError",
        hostname: requestHostname,
        origin: requestOrigin,
        contentType,
        aborted: false,
        timedOut: true,
      });
      reject(
        new UploadStageError(
          "Cloud storage upload timed out. Please check your connection and click Retry Upload.",
          "timeout",
          true
        )
      );
    });

    xhr.addEventListener("abort", () => {
      console.warn("[UploadClient] Cloud storage PUT aborted", {
        httpStatus: xhr.status || 0,
        hostname: requestHostname,
        origin: requestOrigin,
        contentType,
        aborted: true,
        timedOut: false,
      });
      reject(new UploadStageError("Upload was cancelled.", "cors_or_network", true));
    });

    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Type", contentType);
    xhr.send(file);
  });
}

export default function UploadClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const shopId = searchParams.get("shopId") || "";

  // Redirect to shops if no shop is selected
  React.useEffect(() => {
    if (!shopId) {
      toast.error("Please select a print shop first.");
      router.push("/customer/shops");
    }
  }, [shopId, router]);

  const [uploadItems, setUploadItems] = useState<UploadItem[]>([]);
  const [previewItem, setPreviewItem] = useState<UploadItem | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [isDragging, setIsDragging] = useState(false);
  const [shopUnavailableReason, setShopUnavailableReason] = useState<string | null>(null);
  const [supportsPassportPhoto, setSupportsPassportPhoto] = useState<boolean>(false);
  const [resolvedShopName, setResolvedShopName] = useState<string>("");

  // Restore previously uploaded files when navigating back from Options
  React.useEffect(() => {
    if (!shopId) return;
    const savedDocs = loadMultiOrderDocuments(shopId);
    if (savedDocs.length === 0) return;
    setUploadItems((prev) => {
      if (prev.length > 0) return prev;
      return savedDocs.map((doc) => ({
        localKey: `restored:${doc.documentId}`,
        documentId: doc.documentId,
        name: doc.name,
        mimeType: doc.mimeType || "application/pdf",
        size: doc.size || "Uploaded",
        pages: Math.max(1, Number(doc.pages || 1)),
        phase: "completed" as const,
        progress: 100,
        error: null,
        uploadedToB2: true,
        fingerprint: `restored:${doc.documentId}:${doc.name}`,
      }));
    });
  }, [shopId]);

  // Verify upfront that the selected shop is active, payment-verified, and has pricing configured
  React.useEffect(() => {
    if (!shopId) return;
    let mounted = true;
    fetch(`/api/shops/${shopId}`)
      .then(async (res) => {
        if (!res.ok) throw new Error("Shop not found");
        return res.json();
      })
      .then((data) => {
        if (!mounted) return;
        if (data.name) setResolvedShopName(data.name);
        setSupportsPassportPhoto(Boolean(data.serviceConfig?.additional?.passportPhoto?.enabled));
        const ready =
          data.orderReady !== undefined
            ? Boolean(data.orderReady)
            : Boolean(data.paymentReady);
        if (!ready) {
          setShopUnavailableReason(
            data.paymentUnavailableReason ||
              "This shop has not completed payment and pricing setup yet."
          );
        } else {
          setShopUnavailableReason(null);
        }
      })
      .catch(() => {
        if (mounted) {
          setShopUnavailableReason("Unable to verify this shop's availability.");
        }
      });
    return () => {
      mounted = false;
    };
  }, [shopId]);

  const isUploading = uploadItems.some(
    (item) =>
      item.phase === "validating" ||
      item.phase === "preparing" ||
      item.phase === "uploading" ||
      item.phase === "verifying"
  );
  const hasFailedUploads = uploadItems.some((item) => item.phase === "failed");
  const completedItems = uploadItems.filter(
    (item) => item.phase === "completed" && item.documentId
  );
  const totalPages = completedItems.reduce((sum, item) => sum + item.pages, 0);
  const uploadBlocked = Boolean(shopUnavailableReason);

  const getFileFingerprint = (f: File) => `${f.name}:${f.size}:${f.lastModified}`;

  const updateItem = (localKey: string, patch: Partial<UploadItem>) => {
    setUploadItems((prev) =>
      prev.map((item) => (item.localKey === localKey ? { ...item, ...patch } : item))
    );
  };

  const uploadSingleItem = async (
    localKey: string,
    file: File,
    opts?: { reuseDocumentId?: string | null; skipB2Upload?: boolean }
  ) => {
    updateItem(localKey, { phase: "validating", error: null, progress: 0 });

    try {
      const mimeType = resolveSupportedMimeType(file);
      const headerCheck = await validateFileHeaderSignature(file, mimeType);
      if (!headerCheck.isValid) {
        throw new UploadStageError(
          headerCheck.error || "File content does not match declared file type.",
          "validation"
        );
      }

      let documentId = opts?.reuseDocumentId ?? null;
      let uploadedB2Flag = Boolean(opts?.skipB2Upload && documentId);

      if (!uploadedB2Flag) {
        updateItem(localKey, { phase: "preparing", mimeType });
        const urlRes = await fetch("/api/documents/upload-url", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            fileName: file.name,
            fileType: mimeType,
            fileSize: file.size,
            shopId,
            ...(documentId ? { existingDocumentId: documentId } : {}),
          }),
        });
        const urlData = await urlRes.json().catch(() => ({}));
        if (!urlRes.ok) {
          if (urlRes.status === 401) {
            throw new UploadStageError(
              "Your session has expired. Please sign in again to upload documents.",
              "auth"
            );
          }
          if (urlRes.status === 413) {
            throw new UploadStageError(
              urlData.error || "File exceeds the 50 MB size limit.",
              "validation"
            );
          }
          if (urlRes.status === 415) {
            throw new UploadStageError(
              urlData.error || "Unsupported file format or extension mismatch.",
              "validation"
            );
          }
          throw new UploadStageError(
            urlData.error || "Unable to initialize upload. Please try again.",
            "url"
          );
        }

        documentId = urlData.documentId;
        updateItem(localKey, { documentId, phase: "uploading" });
        await uploadWithProgress(urlData.signedUrl, file, mimeType, (pct) => {
          updateItem(localKey, { progress: pct });
        });
        uploadedB2Flag = true;
        updateItem(localKey, { uploadedToB2: true });
      }

      updateItem(localKey, { phase: "verifying" });
      const processRes = await fetch(`/api/documents/${documentId}/process`, {
        method: "POST",
      });
      const processData = await processRes.json().catch(() => ({}));
      if (!processRes.ok) {
        if (processData.retryUpload) {
          updateItem(localKey, { uploadedToB2: false });
          throw new UploadStageError(
            "Document could not be verified in cloud storage. Please click Retry Upload.",
            "verify",
            true
          );
        }
        throw new UploadStageError(
          processData.error || "Document uploaded, but confirmation failed. Please retry verification.",
          "verify",
          false
        );
      }

      const doc = processData.document;
      if (!doc || doc.status !== "ready" || !doc.page_count || doc.page_count < 1) {
        throw new UploadStageError(
          "Document verification did not return a valid page count. Please retry.",
          "verify",
          false
        );
      }

      updateItem(localKey, {
        documentId: doc.id,
        name: doc.original_filename || file.name,
        pages: Number(doc.page_count),
        size: `${Math.max(0.1, doc.size_bytes / (1024 * 1024)).toFixed(1)} MB`,
        phase: "completed",
        progress: 100,
        error: null,
      });
      toast.success(`${doc.original_filename || file.name} uploaded (${doc.page_count} pg)`);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to upload file";
      updateItem(localKey, { phase: "failed", error: message });
      toast.error(`${file.name}: ${message}`);
    }
  };

  const handleSelectedFiles = async (fileList: FileList | File[]) => {
    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;

    const existingFingerprints = new Set(uploadItems.map((i) => i.fingerprint));
    const toProcess: Array<{ item: UploadItem; valid: boolean }> = [];

    for (const file of incoming) {
      const fp = getFileFingerprint(file);
      if (existingFingerprints.has(fp)) {
        toast.info(`${file.name} is already added.`);
        continue;
      }
      existingFingerprints.add(fp);

      const validation = validatePDFFile(file);
      const localKey = `${fp}:${Math.random().toString(36).slice(2, 8)}`;
      const mimeType = resolveSupportedMimeType(file);
      const sizeLabel = `${Math.max(0.1, file.size / (1024 * 1024)).toFixed(1)} MB`;

      if (!validation.isValid) {
        toProcess.push({
          valid: false,
          item: {
            localKey,
            file,
            documentId: null,
            name: file.name,
            mimeType,
            size: sizeLabel,
            pages: 0,
            phase: "failed",
            progress: 0,
            error: validation.error || "Unsupported file.",
            uploadedToB2: false,
            fingerprint: fp,
          },
        });
      } else {
        toProcess.push({
          valid: true,
          item: {
            localKey,
            file,
            documentId: null,
            name: file.name,
            mimeType,
            size: sizeLabel,
            pages: 0,
            phase: "validating",
            progress: 0,
            error: null,
            uploadedToB2: false,
            fingerprint: fp,
          },
        });
      }
    }

    if (toProcess.length > 0) {
      setUploadItems((prev) => [...prev, ...toProcess.map((p) => p.item)]);
      for (const entry of toProcess) {
        if (entry.valid && entry.item.file) {
          void uploadSingleItem(entry.item.localKey, entry.item.file);
        } else {
          toast.error(`${entry.item.name}: ${entry.item.error}`);
        }
      }
    }

    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files || e.target.files.length === 0) return;
    await handleSelectedFiles(e.target.files);
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    if (uploadBlocked) return;
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      await handleSelectedFiles(e.dataTransfer.files);
    }
  };

  const handleRetryItem = async (item: UploadItem) => {
    if (!item.file) return;
    await uploadSingleItem(item.localKey, item.file, {
      reuseDocumentId: item.documentId,
      skipB2Upload: item.uploadedToB2,
    });
  };

  const handleRemoveItem = (localKey: string) => {
    setUploadItems((prev) => {
      const next = prev.filter((item) => item.localKey !== localKey);
      if (shopId) {
        const remainingCompleted: MultiOrderDocumentItem[] = next
          .filter((item) => item.phase === "completed" && item.documentId)
          .map((item) => ({
            documentId: item.documentId!,
            name: item.name,
            pages: item.pages,
            size: item.size,
            mimeType: item.mimeType,
          }));
        saveMultiOrderDocuments(shopId, remainingCompleted);
      }
      return next;
    });
  };

  const handleContinue = () => {
    if (!shopId) {
      toast.error("No shop selected.");
      return;
    }
    if (isUploading) {
      toast.error("Please wait for all file uploads to finish.");
      return;
    }
    if (hasFailedUploads) {
      toast.error("Please retry or remove failed files before continuing.");
      return;
    }
    if (completedItems.length === 0) {
      toast.error("Please upload at least one document to print.");
      return;
    }

    const multiDocs: MultiOrderDocumentItem[] = completedItems.map((item) => ({
      documentId: item.documentId!,
      name: item.name,
      pages: item.pages,
      size: item.size,
      mimeType: item.mimeType,
    }));
    saveMultiOrderDocuments(shopId, multiDocs);

    const first = multiDocs[0];
    const displayName =
      multiDocs.length > 1
        ? `${first.name} + ${multiDocs.length - 1} more`
        : first.name;

    router.push(
      `/customer/options?shopId=${shopId}&documentId=${first.documentId}&file=${encodeURIComponent(
        displayName
      )}&pages=${totalPages}&multi=${multiDocs.length > 1 ? "1" : "0"}`
    );
  };

  return (
    <div className="min-h-screen bg-white pb-[120px] font-sans">
      {/* Header */}
      <header className="bg-white px-4 pt-4 pb-3 flex items-center shadow-xs sticky top-0 z-40 max-w-3xl mx-auto w-full border-b border-slate-100">
        <button
          type="button"
          onClick={() => router.replace("/customer/shops")}
          aria-label="Back to dashboard"
          className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full hover:bg-slate-100 transition -ml-1"
        >
          <ArrowLeft className="w-6 h-6 text-slate-800" />
        </button>
        <h1 className="text-lg sm:text-xl font-bold text-slate-900 ml-2">Upload &amp; Print</h1>
      </header>

      <div className="max-w-3xl mx-auto w-full">
        {/* Stepper */}
        <div className="bg-white px-6 pb-6 pt-2 shadow-sm mb-6 flex justify-between items-center relative rounded-b-3xl">
          <div className="absolute top-1/2 left-10 right-10 h-[2px] bg-slate-100 -z-10 -translate-y-1/2"></div>

          <div className="flex flex-col items-center gap-2 bg-white px-2">
            <div className="w-8 h-8 rounded-full bg-blue-600 text-white font-bold flex items-center justify-center border-2 border-white shadow-sm text-sm">
              1
            </div>
            <span className="text-xs font-bold text-blue-600">Upload</span>
          </div>

          <div className="flex flex-col items-center gap-2 bg-white px-2">
            <div className="w-8 h-8 rounded-full bg-slate-100 text-slate-500 font-bold flex items-center justify-center border-2 border-white shadow-sm text-sm">
              2
            </div>
            <span className="text-xs font-semibold text-slate-500">Options</span>
          </div>

          <div className="flex flex-col items-center gap-2 bg-white px-2">
            <div className="w-8 h-8 rounded-full bg-slate-100 text-slate-500 font-bold flex items-center justify-center border-2 border-white shadow-sm text-sm">
              3
            </div>
            <span className="text-xs font-semibold text-slate-500">Review</span>
          </div>
        </div>

        <div className="px-5">
          {shopUnavailableReason && (
            <div className="mb-5 bg-amber-50 border border-amber-200 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 text-amber-900">
                <AlertCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold text-sm">Shop cannot accept orders right now</p>
                  <p className="text-xs text-amber-800 mt-0.5">{shopUnavailableReason}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => router.push("/customer/shops")}
                className="min-h-[40px] px-4 rounded-xl bg-white border border-amber-300 text-amber-900 font-bold text-xs shrink-0 hover:bg-amber-100 transition-colors"
              >
                Choose Another Shop
              </button>
            </div>
          )}

          {/* Upload Dropzone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              if (!uploadBlocked) setIsDragging(true);
            }}
            onDragLeave={(e) => {
              e.preventDefault();
              setIsDragging(false);
            }}
            onDrop={(e) => {
              if (uploadBlocked) {
                e.preventDefault();
                return;
              }
              return handleDrop(e);
            }}
            className={`border-2 border-dashed rounded-[24px] p-6 sm:p-10 flex flex-col items-center justify-center mb-6 relative overflow-hidden transition-colors ${
              isDragging
                ? "border-[#2A5BE9] bg-[#E9F0FF]/70"
                : "border-[#A5B4DE] bg-[#F8FAFC]"
            }`}
          >
            <div className="mb-4 text-[#2A5BE9]">
              <CloudUpload className="w-12 h-12 stroke-[1.5]" />
            </div>
            <h2 className="text-lg font-bold text-slate-900 mb-1.5 text-center">Upload Document</h2>
            <p className="text-slate-600 text-sm mb-1 text-center">Drag &amp; drop on desktop or tap below to browse</p>
            <p className="text-slate-400 text-xs mb-6 text-center">PDF, DOCX, PPTX, PNG, JPG · Max 50 MB</p>

            <input
              type="file"
              multiple
              ref={fileInputRef}
              onChange={handleFileChange}
              accept="application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.presentationml.presentation,image/png,image/jpeg"
              className="hidden"
              disabled={uploadBlocked}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploadBlocked}
              className="min-h-[44px] flex items-center gap-2 px-6 py-2.5 rounded-2xl border-2 border-[#A5B4DE]/60 bg-white text-[#2A5BE9] font-bold hover:border-[#2A5BE9] transition-colors disabled:opacity-50 disabled:cursor-not-allowed shadow-xs"
            >
              {uploadItems.length > 0 ? <Plus className="w-4 h-4" /> : <Folder className="w-4 h-4" />}
              {uploadItems.length > 0 ? "Add More Files" : "Select Files"}
            </button>
          </div>

          {supportsPassportPhoto && !shopUnavailableReason && (
            <div className="mb-6 rounded-2xl border border-[#A5B4DE]/60 bg-[#E9F0FF]/55 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-white text-[#2A5BE9] flex items-center justify-center shrink-0 shadow-2xs">
                  <Camera className="w-5 h-5" />
                </div>
                <div>
                  <p className="text-sm font-extrabold text-slate-900">
                    Ordering Passport Photos only?
                  </p>
                  <p className="text-xs text-slate-600">
                    Skip document upload and go straight to passport photo sizes, finishes, and photo upload.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() =>
                  router.push(
                    `/customer/options?shopId=${shopId}&shopName=${encodeURIComponent(
                      resolvedShopName || "Print Shop"
                    )}&mode=passport_only`
                  )
                }
                className="min-h-[42px] px-4 rounded-xl bg-[#2A5BE9] hover:bg-[#1E4AD1] text-white font-bold text-xs shrink-0 transition-colors"
              >
                Order Passport Photos
              </button>
            </div>
          )}

          {/* Multi-File Upload List */}
          {uploadItems.length > 0 && (
            <div className="mb-6">
              <div className="flex items-center justify-between mb-3 px-1">
                <h2 className="text-[15px] font-bold text-slate-900">
                  Selected Documents ({uploadItems.length})
                </h2>
                <span className="text-xs font-bold text-blue-600">
                  Total verified pages: {totalPages}
                </span>
              </div>
              <div className="space-y-3">
                <AnimatePresence initial={false}>
                  {uploadItems.map((item) => (
                    <motion.div
                      key={item.localKey}
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -6 }}
                      className={`p-4 rounded-[18px] border bg-white space-y-2.5 ${
                        item.phase === "failed"
                          ? "border-red-200 bg-red-50/40"
                          : item.phase === "completed"
                          ? "border-emerald-200"
                          : "border-blue-200"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-10 h-10 rounded-xl bg-blue-50 flex items-center justify-center shrink-0 border border-blue-100">
                            <FileText className="w-5 h-5 text-blue-600" />
                          </div>
                          <div className="min-w-0">
                            <h3 className="font-bold text-sm text-slate-900 truncate">
                              {item.name}
                            </h3>
                            <p className="text-xs text-slate-500 mt-0.5">
                              {item.phase === "completed"
                                ? `${item.pages} ${item.pages === 1 ? "page" : "pages"} · ${item.size}`
                                : item.phase === "failed"
                                ? item.error || "Upload failed"
                                : item.phase === "uploading"
                                ? `Uploading… ${item.progress}%`
                                : "Processing…"}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {item.phase === "completed" && item.documentId && (
                            <button
                              type="button"
                              onClick={() => setPreviewItem(item)}
                              aria-label={`Preview ${item.name}`}
                              className="min-h-[36px] px-3 rounded-xl border border-blue-200 bg-blue-50 text-blue-700 text-xs font-bold flex items-center gap-1.5 hover:bg-blue-100 transition-colors"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              Preview
                            </button>
                          )}
                          {item.phase === "failed" && item.file && (
                            <button
                              type="button"
                              onClick={() => handleRetryItem(item)}
                              className="min-h-[36px] px-3 rounded-xl bg-red-100 text-red-700 text-xs font-bold flex items-center gap-1 hover:bg-red-200 transition-colors"
                            >
                              <RefreshCw className="w-3.5 h-3.5" />
                              Retry
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleRemoveItem(item.localKey)}
                            aria-label={`Remove ${item.name}`}
                            className="min-w-[36px] min-h-[36px] rounded-xl text-slate-400 hover:bg-slate-100 hover:text-red-600 flex items-center justify-center transition-colors"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      {item.phase === "uploading" && (
                        <div className="w-full bg-blue-100 rounded-full h-1.5 overflow-hidden">
                          <div
                            className="h-full bg-blue-600 rounded-full transition-all"
                            style={{ width: `${item.progress}%` }}
                          />
                        </div>
                      )}
                    </motion.div>
                  ))}
                </AnimatePresence>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Sticky Bottom Primary Action */}
      <div className="fixed bottom-0 left-0 lg:left-[256px] right-0 p-4 bg-white/95 backdrop-blur-md border-t border-slate-100 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-[0_-10px_40px_rgba(0,0,0,0.05)] z-40">
        <div className="max-w-3xl mx-auto">
          <motion.button
            whileTap={{ scale: 0.98 }}
            onClick={handleContinue}
            disabled={isUploading || hasFailedUploads || completedItems.length === 0}
            className="w-full min-h-[48px] bg-[#2A5BE9] hover:bg-[#1f4cd9] text-white font-bold text-base sm:text-lg py-3.5 rounded-[20px] shadow-xl shadow-[#2A5BE9]/20 transition-colors flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {completedItems.length > 1
              ? `Continue (${completedItems.length} files · ${totalPages} pages)`
              : "Continue"}
          </motion.button>
        </div>
      </div>

      <DocumentPreviewModal
        documentId={previewItem?.documentId ?? null}
        fileName={previewItem?.name ?? "Document"}
        mimeType={previewItem?.mimeType}
        totalPages={previewItem?.pages}
        onClose={() => setPreviewItem(null)}
      />
    </div>
  );
}
