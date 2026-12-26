"use client";

import React, { useCallback, useEffect, useState } from "react";
import { X, ZoomIn, ZoomOut, ChevronLeft, ChevronRight, RefreshCw, AlertCircle, FileText } from "lucide-react";

interface DocumentPreviewModalProps {
  documentId: string | null;
  fileName: string;
  mimeType?: string;
  totalPages?: number;
  onClose: () => void;
}

export default function DocumentPreviewModal({
  documentId,
  fileName,
  mimeType = "application/pdf",
  totalPages = 1,
  onClose,
}: DocumentPreviewModalProps) {
  const [signedUrl, setSignedUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [zoom, setZoom] = useState(100);

  const safeTotalPages = Math.max(1, totalPages || 1);
  const isImage =
    mimeType.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(fileName);
  const isPdf =
    mimeType === "application/pdf" || /\.pdf$/i.test(fileName);

  const loadPreviewUrl = useCallback(async () => {
    if (!documentId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/documents/${documentId}/download-url`, {
        cache: "no-store",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.url) {
        throw new Error(data?.error || "Unable to load secure document preview.");
      }
      setSignedUrl(data.url);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load document preview."
      );
      setSignedUrl(null);
    } finally {
      setLoading(false);
    }
  }, [documentId]);

  useEffect(() => {
    if (!documentId) return;
    setCurrentPage(1);
    setZoom(100);
    void loadPreviewUrl();
  }, [documentId, loadPreviewUrl]);

  if (!documentId) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/70 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Preview ${fileName}`}
    >
      <div className="bg-white rounded-3xl w-full max-w-4xl h-[90vh] flex flex-col overflow-hidden shadow-2xl border border-slate-200">
        {/* Header */}
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2 bg-slate-50">
          <div className="flex items-center gap-2 min-w-0">
            <FileText className="w-5 h-5 text-blue-600 shrink-0" />
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-slate-900 truncate">{fileName}</h3>
              <p className="text-xs text-slate-500">
                {isImage ? "Image Preview" : `${safeTotalPages} ${safeTotalPages === 1 ? "page" : "pages"}`}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(50, z - 25))}
              aria-label="Zoom out"
              className="min-w-[36px] min-h-[36px] rounded-xl border border-slate-200 bg-white flex items-center justify-center text-slate-700 hover:bg-slate-100"
            >
              <ZoomOut className="w-4 h-4" />
            </button>
            <span className="text-xs font-bold text-slate-700 w-11 text-center">{zoom}%</span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(200, z + 25))}
              aria-label="Zoom in"
              className="min-w-[36px] min-h-[36px] rounded-xl border border-slate-200 bg-white flex items-center justify-center text-slate-700 hover:bg-slate-100"
            >
              <ZoomIn className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={loadPreviewUrl}
              aria-label="Refresh preview link"
              title="Refresh preview link"
              className="min-w-[36px] min-h-[36px] rounded-xl border border-slate-200 bg-white flex items-center justify-center text-slate-700 hover:bg-slate-100"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close preview"
              className="min-w-[36px] min-h-[36px] rounded-xl bg-slate-900 text-white flex items-center justify-center hover:bg-slate-700 ml-1"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 bg-slate-100 overflow-auto flex items-center justify-center p-2 sm:p-4">
          {loading ? (
            <div className="flex flex-col items-center gap-3 text-slate-600">
              <RefreshCw className="w-7 h-7 animate-spin text-blue-600" />
              <p className="text-sm font-semibold">Loading secure preview…</p>
            </div>
          ) : error ? (
            <div className="bg-white border border-red-200 rounded-2xl p-5 max-w-sm text-center space-y-3">
              <AlertCircle className="w-8 h-8 text-red-500 mx-auto" />
              <p className="text-sm font-semibold text-slate-800">{error}</p>
              <button
                type="button"
                onClick={loadPreviewUrl}
                className="px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-bold hover:bg-blue-700"
              >
                Retry Preview
              </button>
            </div>
          ) : signedUrl && isImage ? (
            <div className="w-full h-full overflow-auto flex items-center justify-center">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={signedUrl}
                alt={fileName}
                style={{ width: `${zoom}%`, maxWidth: "none" }}
                className="rounded-xl shadow-md object-contain max-h-full"
              />
            </div>
          ) : signedUrl && isPdf ? (
            <iframe
              key={`${signedUrl}-${currentPage}-${zoom}`}
              src={`${signedUrl}#page=${currentPage}&zoom=${zoom}`}
              title={fileName}
              className="w-full h-full rounded-xl bg-white border border-slate-200"
            />
          ) : signedUrl ? (
            <div className="bg-white border border-slate-200 rounded-2xl p-6 text-center space-y-3 max-w-sm">
              <FileText className="w-10 h-10 text-blue-600 mx-auto" />
              <p className="text-sm font-bold text-slate-900">
                Inline preview is available for PDF and image files.
              </p>
              <a
                href={signedUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-bold hover:bg-blue-700"
              >
                Open Document
              </a>
            </div>
          ) : null}
        </div>

        {/* PDF Page Controls */}
        {isPdf && signedUrl && !loading && !error && (
          <div className="px-4 py-2.5 border-t border-slate-200 bg-white flex items-center justify-center gap-4">
            <button
              type="button"
              disabled={currentPage <= 1}
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              className="min-h-[36px] px-3 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 flex items-center gap-1 disabled:opacity-40"
            >
              <ChevronLeft className="w-4 h-4" />
              Prev
            </button>
            <span className="text-xs font-bold text-slate-700">
              Page {currentPage} of {safeTotalPages}
            </span>
            <button
              type="button"
              disabled={currentPage >= safeTotalPages}
              onClick={() => setCurrentPage((p) => Math.min(safeTotalPages, p + 1))}
              className="min-h-[36px] px-3 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 flex items-center gap-1 disabled:opacity-40"
            >
              Next
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
