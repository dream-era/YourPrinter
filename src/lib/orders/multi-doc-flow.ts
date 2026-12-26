import type { PrintFlowState } from "@/lib/orders/print-options-params";

export interface MultiOrderDocumentItem {
  documentId: string;
  name: string;
  pages: number;
  size: string;
  mimeType: string;
  copies?: number;
  colorMode?: "bw" | "color";
  duplex?: boolean;
  paperSize?: "A4" | "A3";
}

const STORAGE_PREFIX = "yp_multi_docs_";

export function saveMultiOrderDocuments(shopId: string, docs: MultiOrderDocumentItem[]): void {
  if (typeof window === "undefined" || !shopId) return;
  try {
    window.sessionStorage.setItem(`${STORAGE_PREFIX}${shopId}`, JSON.stringify(docs));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadMultiOrderDocuments(shopId: string): MultiOrderDocumentItem[] {
  if (typeof window === "undefined" || !shopId) return [];
  try {
    const raw = window.sessionStorage.getItem(`${STORAGE_PREFIX}${shopId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is MultiOrderDocumentItem =>
        Boolean(item && typeof item.documentId === "string" && typeof item.name === "string")
    );
  } catch {
    return [];
  }
}

export function clearMultiOrderDocuments(shopId: string): void {
  if (typeof window === "undefined" || !shopId) return;
  try {
    window.sessionStorage.removeItem(`${STORAGE_PREFIX}${shopId}`);
  } catch {
    // Ignore storage errors
  }
}

export function buildMultiDocumentsPayload(
  docs: MultiOrderDocumentItem[],
  basePrintOptions: Record<string, unknown>,
  fallbackFlow?: Partial<PrintFlowState>
) {
  return docs.map((doc) => ({
    documentId: doc.documentId,
    printOptions: {
      ...basePrintOptions,
      copies: Math.max(1, doc.copies ?? fallbackFlow?.copies ?? 1),
      color: doc.colorMode ?? fallbackFlow?.colorMode ?? "bw",
      sides:
        doc.duplex !== undefined
          ? doc.duplex
            ? ("double" as const)
            : ("single" as const)
          : fallbackFlow?.duplex
          ? ("double" as const)
          : ("single" as const),
      paperSize: doc.paperSize ?? fallbackFlow?.paperSize ?? "A4",
    },
  }));
}
