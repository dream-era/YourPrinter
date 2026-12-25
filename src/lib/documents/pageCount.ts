/**
 * lib/documents/pageCount.ts
 * Determines page count from the uploaded file itself — this is what
 * lib/pricing/calculate.ts trusts, never a client-supplied number.
 *
 * PDF: exact, via pdf-parse.
 * Images (PNG/JPG): always 1.
 * PPTX: exact — counts slideN.xml entries inside the .pptx zip.
 * DOCX: ESTIMATE ONLY — word count / 500 words-per-page heuristic, rounded
 *   up. Docx page count genuinely depends on rendering (fonts, margins),
 *   there's no exact answer without an actual layout engine. Flag this to
 *   shop owners in the UI ("estimated pages — final count confirmed by
 *   shop") if precision matters for your pricing model.
 */


import AdmZip from "adm-zip";
import mammoth from "mammoth";
import { PDFDocument } from "pdf-lib";

export interface PageCountResult {
  pageCount: number;
  isEstimate: boolean;
}

const WORDS_PER_PAGE_ESTIMATE = 500;
const MAX_DOCUMENT_PAGES = 10_000;
const MAX_ZIP_ENTRIES = 2_000;
const MAX_ZIP_ENTRY_BYTES = 50 * 1024 * 1024;
const MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES = 100 * 1024 * 1024;

function validateZipEntryLimits(entries: AdmZip.IZipEntry[]): void {
  if (entries.length > MAX_ZIP_ENTRIES) {
    throw new Error("Archive contains too many entries.");
  }
  let totalUncompressed = 0;
  for (const entry of entries) {
    const declaredSize = Number(entry.header?.size || 0);
    if (!Number.isFinite(declaredSize) || declaredSize < 0 || declaredSize > MAX_ZIP_ENTRY_BYTES) {
      throw new Error("Archive entry exceeds maximum allowed uncompressed size.");
    }
    totalUncompressed += declaredSize;
    if (totalUncompressed > MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES) {
      throw new Error("Archive declared uncompressed size exceeds safety limit.");
    }
  }
}

export async function extractPageCount(
  buffer: Buffer,
  mimeType: string
): Promise<PageCountResult> {
  if (!Buffer.isBuffer(buffer) || buffer.byteLength === 0) {
    throw new Error("Document buffer is empty or unreadable.");
  }

  if (mimeType === "application/pdf") {
    let numPages = 0;
    try {
      const pdfDoc = await PDFDocument.load(buffer, { ignoreEncryption: true });
      numPages = pdfDoc.getPageCount();
    } catch {
      throw new Error("Unable to read valid page count from PDF document.");
    }
    if (!Number.isInteger(numPages) || numPages < 1 || numPages > MAX_DOCUMENT_PAGES) {
      throw new Error("Unable to read valid page count from PDF document.");
    }
    return { pageCount: numPages, isEstimate: false };
  }

  if (mimeType === "image/png" || mimeType === "image/jpeg" || mimeType === "image/jpg") {
    if (buffer.byteLength < 8) {
      throw new Error("Corrupted image file.");
    }
    return { pageCount: 1, isEstimate: false };
  }

  if (
    mimeType ===
    "application/vnd.openxmlformats-officedocument.presentationml.presentation"
  ) {
    const zip = new AdmZip(buffer);
    const entries = zip.getEntries();
    validateZipEntryLimits(entries);
    const hasPresentationRoot = entries.some((e) => e.entryName === "ppt/presentation.xml");
    const slideEntries = entries.filter((e) => /^ppt\/slides\/slide\d+\.xml$/.test(e.entryName));
    if (!hasPresentationRoot && slideEntries.length === 0) {
      throw new Error("Invalid or corrupted PPTX archive.");
    }
    const pageCount = Math.max(slideEntries.length, 1);
    if (pageCount > MAX_DOCUMENT_PAGES) {
      throw new Error("PPTX slide count exceeds supported limit.");
    }
    return { pageCount, isEstimate: false };
  }

  if (
    mimeType ===
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  ) {
    const zip = new AdmZip(buffer);
    const entries = zip.getEntries();
    validateZipEntryLimits(entries);
    const hasDocXml = entries.some((e) => e.entryName === "word/document.xml");
    if (!hasDocXml) {
      throw new Error("Invalid or corrupted DOCX archive.");
    }
    const { value: text } = await mammoth.extractRawText({ buffer });
    const wordCount = text.trim().split(/\s+/).filter(Boolean).length;
    const estimatedPages = Math.min(
      MAX_DOCUMENT_PAGES,
      Math.max(Math.ceil(wordCount / WORDS_PER_PAGE_ESTIMATE), 1)
    );
    return { pageCount: estimatedPages, isEstimate: true };
  }

  throw new Error(`Unsupported file type for page counting: ${mimeType}`);
}

export const SUPPORTED_MIME_TYPES = [
  "application/pdf",
  "image/png",
  "image/jpeg",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
];

export const MAX_FILE_SIZE_BYTES = 50 * 1024 * 1024; // 50MB, adjust as needed
