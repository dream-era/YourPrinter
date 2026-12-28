import { formatSimpleOrderLabel } from "@/lib/orders/order-number";

export interface ShopOrderDocumentItem {
  id: string;
  originalFilename: string;
  fileTypeLabel: string;
  isImage: boolean;
  pageCount: number;
  copies?: number;
  color?: "bw" | "color";
  sides?: "single" | "double";
  paperSize?: string;
  sizeBytes?: number;
  mimeType?: string;
  subtotalPaise?: number;
}

export interface ShopOrderPricingSummary {
  subtotalPaise: number;
  platformFeePaise: number;
  totalAmountPaise: number;
  lineItems: Array<{
    key?: string;
    label: string;
    detail?: string;
    amountPaise: number;
  }>;
}

export interface ShopOrderPrintingSpecs {
  paperSize: string;
  colorLabel: string;
  sidesLabel: string;
  copies: number;
  orientation: string | null;
  hasSpiral: boolean;
  spiralColor: string | null;
  bindingLabel: string | null;
  extras: string[];
  pageRangeText: string | null;
}

function inferFileTypeLabel(filename?: string | null, mimeType?: string | null): {
  label: string;
  isImage: boolean;
} {
  const mime = (mimeType || "").toLowerCase();
  const extMatch = (filename || "").trim().toLowerCase().match(/\.([a-z0-9]+)$/);
  const ext = extMatch?.[1] || "";

  if (mime.includes("pdf") || ext === "pdf") {
    return { label: "PDF", isImage: false };
  }
  if (mime.includes("wordprocessingml") || mime.includes("msword") || ext === "docx" || ext === "doc") {
    return { label: ext === "doc" ? "DOC" : "DOCX", isImage: false };
  }
  if (mime.includes("presentationml") || ext === "pptx" || ext === "ppt") {
    return { label: ext === "ppt" ? "PPT" : "PPTX", isImage: false };
  }
  if (mime.startsWith("image/") || ["jpg", "jpeg", "png", "webp", "heic"].includes(ext)) {
    return { label: ext ? ext.toUpperCase() : "IMAGE", isImage: true };
  }
  return { label: ext ? ext.toUpperCase() : "FILE", isImage: false };
}

/**
 * Returns a consistent, human-readable order title (e.g. "Order #01") and badge label ("#01"),
 * never producing "Order Order".
 */
export function resolveOrderHeading(
  order: {
    id: string;
    daily_order_number?: string | null;
    daily_order_date?: string | null;
    order_number?: string | null;
  },
  precomputedSimple?: { label: string; isSequential: boolean }
): { badgeLabel: string; fullTitle: string; isSequential: boolean } {
  const simple = precomputedSimple ?? formatSimpleOrderLabel(order);
  const cleanBadge =
    simple.label === "Order"
      ? `#${order.id.replace(/-/g, "").slice(0, 6).toUpperCase()}`
      : simple.label.startsWith("#")
        ? simple.label
        : `#${simple.label}`;

  return {
    badgeLabel: cleanBadge,
    fullTitle: `Order ${cleanBadge}`,
    isSequential: simple.isSequential,
  };
}

/**
 * Normalizes single-document and multi-document orders into a unified document list
 * with individual page counts and total page count.
 */
export function extractOrderDocuments(order: any): {
  documents: ShopOrderDocumentItem[];
  totalDocuments: number;
  totalPages: number;
} {
  const pOpts = order?.print_options || {};
  const baseDocs = Array.isArray(order?.document)
    ? order.document
    : order?.document
      ? [order.document]
      : [];

  const rawMulti = Array.isArray(pOpts.documents) && pOpts.documents.length > 0 ? pOpts.documents : null;

  const documents: ShopOrderDocumentItem[] = rawMulti
    ? rawMulti.map((d: any, idx: number) => {
        const matched = baseDocs.find((bd: any) => bd?.id === d.documentId);
        const filename = d.originalFilename || matched?.original_filename || `Document ${idx + 1}`;
        const mimeType = d.mimeType || matched?.mime_type;
        const { label, isImage } = inferFileTypeLabel(filename, mimeType);
        const rawPages = Number(d.pageCount ?? matched?.page_count ?? (isImage ? 1 : 0));
        const pageCount = Number.isFinite(rawPages) && rawPages > 0 ? rawPages : isImage ? 1 : 0;

        return {
          id: String(d.documentId || matched?.id || `doc-${idx}`),
          originalFilename: filename,
          fileTypeLabel: label,
          isImage,
          pageCount,
          copies: typeof d.copies === "number" ? d.copies : undefined,
          color: d.color === "color" || d.color === "bw" ? d.color : undefined,
          sides: d.sides === "double" || d.sides === "single" ? d.sides : undefined,
          paperSize: typeof d.paperSize === "string" ? d.paperSize : undefined,
          sizeBytes: typeof matched?.size_bytes === "number" ? matched.size_bytes : undefined,
          mimeType,
          subtotalPaise: typeof d.subtotalPaise === "number" ? d.subtotalPaise : undefined,
        };
      })
    : baseDocs.map((bd: any, idx: number) => {
        const filename = bd?.original_filename || `Document ${idx + 1}`;
        const { label, isImage } = inferFileTypeLabel(filename, bd?.mime_type);
        const rawPages = Number(bd?.page_count ?? (isImage ? 1 : 0));
        const pageCount = Number.isFinite(rawPages) && rawPages > 0 ? rawPages : isImage ? 1 : 0;

        return {
          id: String(bd?.id || order?.document_id || `doc-${idx}`),
          originalFilename: filename,
          fileTypeLabel: label,
          isImage,
          pageCount,
          copies: typeof pOpts.copies === "number" ? pOpts.copies : undefined,
          color: pOpts.color === "color" || pOpts.color === "bw" ? pOpts.color : undefined,
          sides: pOpts.sides === "double" || pOpts.sides === "single" ? pOpts.sides : undefined,
          paperSize: typeof pOpts.paperSize === "string" ? pOpts.paperSize : undefined,
          sizeBytes: typeof bd?.size_bytes === "number" ? bd.size_bytes : undefined,
          mimeType: bd?.mime_type,
        };
      });

  const totalPages = documents.reduce((sum, doc) => sum + (doc.pageCount || 0), 0);

  return {
    documents,
    totalDocuments: documents.length,
    totalPages,
  };
}

/**
 * Extracts authoritative server-calculated subtotal, platform fee, and final total.
 */
export function extractOrderPricing(order: any): ShopOrderPricingSummary {
  const pOpts = order?.print_options || {};
  const snapshot = pOpts.priceSnapshot || {};
  const totalAmountPaise = Number(order?.amount_paise ?? snapshot.totalAmountPaise ?? 0) || 0;

  const rawFee =
    typeof order?.platform_fee_paise === "number"
      ? order.platform_fee_paise
      : typeof snapshot.platformFeePaise === "number"
        ? snapshot.platformFeePaise
        : 0;
  const platformFeePaise = Math.max(0, Number(rawFee) || 0);

  const rawSubtotal =
    typeof order?.subtotal_paise === "number"
      ? order.subtotal_paise
      : typeof snapshot.subtotalPaise === "number"
        ? snapshot.subtotalPaise
        : Math.max(0, totalAmountPaise - platformFeePaise);
  const subtotalPaise = Math.max(0, Number(rawSubtotal) || 0);

  const lineItems = Array.isArray(snapshot.lineItems) ? snapshot.lineItems : [];

  return {
    subtotalPaise,
    platformFeePaise,
    totalAmountPaise,
    lineItems,
  };
}

/**
 * Extracts clean, non-empty printing requirements for shop cards and details.
 */
export function extractPrintingSpecs(order: any): ShopOrderPrintingSpecs {
  const pOpts = order?.print_options || {};
  const rawBinding = String(pOpts.binding || "").trim().toLowerCase();
  const hasSpiral = Boolean(pOpts.spiralBinding) || rawBinding === "spiral";
  const bindingLabel = hasSpiral
    ? "Spiral Binding"
    : rawBinding && rawBinding !== "none"
      ? `${rawBinding.charAt(0).toUpperCase()}${rawBinding.slice(1)} Binding`
      : null;

  const extras: string[] = [];
  if (pOpts.lamination) {
    extras.push(`Lamination (${String(pOpts.laminationSize || "A4").toUpperCase()})`);
  }
  if (pOpts.transparentCover) extras.push("Transparent Cover");
  if (pOpts.pageNumbering) extras.push("Page Numbering");
  if (pOpts.highQuality) extras.push("High Quality");
  if (pOpts.autoBothSides) extras.push("Auto Both Sides");
  if (pOpts.passportPhoto) extras.push("Passport Photos");

  return {
    paperSize: String(pOpts.paperSize || "A4").toUpperCase(),
    colorLabel: pOpts.color === "color" ? "Color" : "Black & White",
    sidesLabel: pOpts.sides === "double" ? "Double-sided" : "Single-sided",
    copies: Math.max(1, Number(pOpts.copies || 1) || 1),
    orientation:
      typeof pOpts.orientation === "string" && pOpts.orientation.trim()
        ? `${pOpts.orientation.trim().charAt(0).toUpperCase()}${pOpts.orientation.trim().slice(1).toLowerCase()}`
        : null,
    hasSpiral,
    spiralColor: hasSpiral ? String(pOpts.spiralColor || "Black") : null,
    bindingLabel,
    extras,
    pageRangeText:
      typeof pOpts.pageRangeText === "string" && pOpts.pageRangeText.trim()
        ? pOpts.pageRangeText.trim()
        : null,
  };
}

/**
 * Only paid orders in eligible states may enter printing.
 */
export function isOrderPaid(order: any): boolean {
  if (!order) return false;
  return (
    Boolean(order.paid_at || order.razorpay_payment_id) ||
    ["accepted", "printing", "ready", "completed"].includes(order.status)
  );
}
