"use client";

import React, { useState, useRef } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import { ArrowLeft, Camera, CloudUpload, FileText, MoreHorizontal, Folder, CheckCircle2, AlertCircle, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import {
  validatePDFFile,
  validateFileHeaderSignature,
  resolveSupportedMimeType,
} from "@/features/documents/pdf-utils";

interface UploadedFile {
  id: string;
  name: string;
  pages: number;
  size: string;
  fingerprint?: string;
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

  const [recentFiles, setRecentFiles] = useState<UploadedFile[]>([]);
  const [selectedFileId, setSelectedFileId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Upload state
  const [uploadPhase, setUploadPhase] = useState<UploadPhase>("idle");
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [activeDocumentId, setActiveDocumentId] = useState<string | null>(null);
  const [uploadedToB2, setUploadedToB2] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [shopUnavailableReason, setShopUnavailableReason] = useState<string | null>(null);
  const [supportsPassportPhoto, setSupportsPassportPhoto] = useState<boolean>(false);
  const [resolvedShopName, setResolvedShopName] = useState<string>("");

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

  const isUploading =
    uploadPhase !== "idle" &&
    uploadPhase !== "completed" &&
    uploadPhase !== "failed";
  const uploadBlocked = isUploading || Boolean(shopUnavailableReason);

  const getFileFingerprint = (f: File) => `${f.name}:${f.size}:${f.lastModified}`;

  const handleSelectedFile = async (file: File) => {
    const existingCompleted = recentFiles.find(
      (f) => f.fingerprint === getFileFingerprint(file)
    );
    if (existingCompleted) {
      setSelectedFileId(existingCompleted.id);
      setUploadPhase("completed");
      setUploadError(null);
      toast.info("This file is already uploaded and selected.");
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }

    const validation = validatePDFFile(file);
    if (!validation.isValid) {
      toast.error(validation.error);
      setUploadPhase("failed");
      setUploadError(validation.error || "Unsupported file.");
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }

    setPendingFile(file);
    setActiveDocumentId(null);
    setUploadedToB2(false);
    await doUpload(file, { reuseDocumentId: null, skipB2Upload: false });
  };

  const phaseLabel: Record<UploadPhase, string> = {
    idle: "",
    validating: "Validating document…",
    preparing: "Preparing secure upload…",
    uploading: `Uploading to secure cloud… ${uploadProgress}%`,
    verifying: "Verifying uploaded document…",
    completed: "Upload complete!",
    failed: uploadError || "Upload failed",
  };

  const doUpload = async (
    file: File,
    opts?: { reuseDocumentId?: string | null; skipB2Upload?: boolean }
  ) => {
    setUploadPhase("validating");
    setUploadError(null);
    setUploadProgress(0);

    try {
      const mimeType = resolveSupportedMimeType(file);
      const headerCheck = await validateFileHeaderSignature(file, mimeType);
      if (!headerCheck.isValid) {
        throw new UploadStageError(
          headerCheck.error || "File content does not match declared file type.",
          "validation"
        );
      }

      let pageCount = 1;
      if (mimeType === "application/pdf") {
        const { PDFDocument } = await import("pdf-lib");
        const arrayBuffer = await file.arrayBuffer();
        const pdfDoc = await PDFDocument.load(arrayBuffer, { ignoreEncryption: true });
        pageCount = Math.max(1, pdfDoc.getPageCount());
      }

      let documentId = opts?.reuseDocumentId ?? activeDocumentId;

      if (!opts?.skipB2Upload || !documentId) {
        setUploadPhase("preparing");
        const urlRes = await fetch("/api/documents/upload-url", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            fileName: file.name,
            fileType: mimeType,
            fileSize: file.size,
            shopId,
            pageCount,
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
        setActiveDocumentId(documentId);

        setUploadPhase("uploading");
        await uploadWithProgress(urlData.signedUrl, file, mimeType, (pct) => {
          setUploadProgress(pct);
        });
        setUploadedToB2(true);
      }

      setUploadPhase("verifying");
      const processRes = await fetch(`/api/documents/${documentId}/process`, {
        method: "POST",
      });
      const processData = await processRes.json().catch(() => ({}));
      if (!processRes.ok) {
        if (processData.retryUpload) {
          setUploadedToB2(false);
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
      const newFile: UploadedFile = {
        id: doc.id,
        name: doc.original_filename,
        pages: doc.page_count,
        size: (doc.size_bytes / (1024 * 1024)).toFixed(1) + " MB",
        fingerprint: getFileFingerprint(file),
      };
      setRecentFiles((prev) => [newFile, ...prev.filter((p) => p.id !== newFile.id)]);
      setSelectedFileId(newFile.id);
      setActiveDocumentId(null);
      setUploadedToB2(false);
      setUploadPhase("completed");
      toast.success("File uploaded and verified!");
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to upload file";
      setUploadPhase("failed");
      setUploadError(message);
      toast.error(message);
    }

    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await handleSelectedFile(file);
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    if (isUploading) return;
    const file = e.dataTransfer.files?.[0];
    if (file) {
      await handleSelectedFile(file);
    }
  };

  const handleRetry = async () => {
    if (!pendingFile) return;
    await doUpload(pendingFile, {
      reuseDocumentId: activeDocumentId,
      skipB2Upload: uploadedToB2,
    });
  };

  const handleContinue = () => {
    if (!shopId) {
      toast.error("No shop selected.");
      return;
    }
    const selectedFile = recentFiles.find((f) => f.id === selectedFileId);
    if (!selectedFile) {
      toast.error("Please upload and select a PDF file to print.");
      return;
    }
    router.push(
      `/customer/options?shopId=${shopId}&documentId=${selectedFile.id}&file=${encodeURIComponent(selectedFile.name)}&pages=${selectedFile.pages}`
    );
  };

  return (
    <div className="min-h-screen bg-white pb-[120px] font-sans">
      {/* Header */}
      <header className="bg-white px-4 pt-4 pb-3 flex items-center shadow-xs sticky top-0 z-40 max-w-3xl mx-auto w-full border-b border-slate-100">
        <button
          type="button"
          onClick={() => router.back()}
          aria-label="Go back"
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
              <Folder className="w-4 h-4" />
              Select File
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

          {/* Upload Progress / Status */}
          <AnimatePresence mode="wait">
            {uploadPhase !== "idle" && (
              <motion.div
                key={uploadPhase}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.2 }}
                className={`mb-6 p-4 rounded-2xl border flex flex-col gap-3 ${
                  uploadPhase === "failed"
                    ? "bg-red-50 border-red-200"
                    : uploadPhase === "completed"
                    ? "bg-green-50 border-green-200"
                    : "bg-blue-50 border-blue-100"
                }`}
              >
                <div className="flex items-center gap-3">
                  {uploadPhase === "completed" ? (
                    <CheckCircle2 className="w-5 h-5 text-green-600 shrink-0" />
                  ) : uploadPhase === "failed" ? (
                    <AlertCircle className="w-5 h-5 text-red-500 shrink-0" />
                  ) : (
                    <RefreshCw className="w-5 h-5 text-blue-600 animate-spin shrink-0" />
                  )}
                  <p
                    className={`text-sm font-semibold ${
                      uploadPhase === "failed"
                        ? "text-red-700"
                        : uploadPhase === "completed"
                        ? "text-green-700"
                        : "text-blue-700"
                    }`}
                  >
                    {phaseLabel[uploadPhase]}
                  </p>
                </div>

                {/* Progress bar */}
                {uploadPhase === "uploading" && (
                  <div className="w-full bg-blue-100 rounded-full h-2 overflow-hidden">
                    <motion.div
                      className="h-full bg-blue-600 rounded-full"
                      initial={{ width: 0 }}
                      animate={{ width: `${uploadProgress}%` }}
                      transition={{ ease: "linear" }}
                    />
                  </div>
                )}

                {/* Retry button */}
                {uploadPhase === "failed" && pendingFile && (
                  <button
                    type="button"
                    onClick={handleRetry}
                    className="self-start min-h-[40px] flex items-center gap-2 text-sm font-semibold text-red-700 bg-red-100 hover:bg-red-200 px-4 py-2 rounded-xl transition-colors"
                  >
                    <RefreshCw className="w-4 h-4" />
                    {uploadedToB2 ? "Retry Verification" : "Retry Upload"}
                  </button>
                )}
              </motion.div>
            )}
          </AnimatePresence>

          {/* Recent Files */}
          {recentFiles.length > 0 && (
            <div>
              <h2 className="text-[15px] font-bold text-slate-900 mb-4 ml-1">Recent Files</h2>
              <div className="space-y-3">
                {recentFiles.map((file) => (
                  <div
                    key={file.id}
                    onClick={() => setSelectedFileId(file.id)}
                    className={`flex items-center justify-between p-4 rounded-[16px] border transition-all cursor-pointer ${
                      selectedFileId === file.id
                        ? "border-blue-600 bg-blue-50/30 shadow-sm"
                        : "border-slate-100 bg-white hover:border-slate-200"
                    }`}
                  >
                    <div className="flex items-center gap-4">
                      <div className="w-10 h-10 rounded-lg bg-red-50 flex items-center justify-center shrink-0 border border-red-100">
                        <FileText className="w-5 h-5 text-red-500" />
                      </div>
                      <div>
                        <h3 className="font-bold text-[14px] text-slate-900 line-clamp-1 break-all pr-2 max-w-[200px]">
                          {file.name}
                        </h3>
                        <p className="text-xs text-slate-500 mt-0.5">
                          {file.pages} pages · {file.size}
                        </p>
                      </div>
                    </div>
                    <button className="w-8 h-8 flex items-center justify-center rounded-full text-slate-400 hover:bg-slate-100 hover:text-slate-600 shrink-0">
                      <MoreHorizontal className="w-5 h-5" />
                    </button>
                  </div>
                ))}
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
            disabled={isUploading || !selectedFileId}
            className="w-full min-h-[48px] bg-[#2A5BE9] hover:bg-[#1f4cd9] text-white font-bold text-base sm:text-lg py-3.5 rounded-[20px] shadow-xl shadow-[#2A5BE9]/20 transition-colors flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Continue
          </motion.button>
        </div>
      </div>
    </div>
  );
}
