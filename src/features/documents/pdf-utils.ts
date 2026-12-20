/**
 * Document File Validation & Magic-Byte Utilities for YourPrinter
 */

export const MAX_UPLOAD_SIZE_BYTES = 50 * 1024 * 1024; // 50 MB

const EXTENSION_TO_MIME: Record<string, string> = {
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

export const SUPPORTED_UPLOAD_MIME_TYPES = [
  "application/pdf",
  "image/png",
  "image/jpeg",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
];

/**
 * Resolves a canonical MIME type from File.type, falling back to extension
 * mapping when OS/browsers leave File.type blank for .docx/.pptx files.
 */
export function resolveSupportedMimeType(file: File): string {
  const raw = (file.type || "").trim().toLowerCase();
  if (SUPPORTED_UPLOAD_MIME_TYPES.includes(raw)) {
    return raw;
  }
  const lowerName = (file.name || "").toLowerCase();
  for (const [ext, mime] of Object.entries(EXTENSION_TO_MIME)) {
    if (lowerName.endsWith(ext)) {
      return mime;
    }
  }
  return raw;
}

/**
 * Verifies leading magic bytes match the declared document MIME type.
 */
export function matchesMagicBytes(mimeType: string, bytes: Uint8Array): boolean {
  if (!bytes || bytes.length < 4) return false;

  switch (mimeType) {
    case "application/pdf":
      // %PDF-
      return bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;
    case "image/png":
      // 89 50 4E 47
      return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
    case "image/jpeg":
      // FF D8 FF
      return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    case "application/vnd.openxmlformats-officedocument.presentationml.presentation":
      // ZIP local file header PK\x03\x04 (or empty ZIP PK\x05\x06)
      return (
        bytes[0] === 0x50 &&
        bytes[1] === 0x4b &&
        (bytes[2] === 0x03 || bytes[2] === 0x05) &&
        (bytes[3] === 0x04 || bytes[3] === 0x06)
      );
    default:
      return false;
  }
}

export async function validateFileHeaderSignature(
  file: File,
  mimeType: string
): Promise<{ isValid: boolean; error?: string }> {
  try {
    const slice = await file.slice(0, 16).arrayBuffer();
    const bytes = new Uint8Array(slice);
    if (!matchesMagicBytes(mimeType, bytes)) {
      return {
        isValid: false,
        error: "File contents do not match its file extension. Please upload a valid PDF, DOCX, PPTX, PNG, or JPG.",
      };
    }
    return { isValid: true };
  } catch {
    return { isValid: false, error: "Unable to read the selected file." };
  }
}

/**
 * Validate if uploaded file is an allowed type and within size limits.
 */
export function validatePDFFile(
  file: File
): { isValid: boolean; mimeType?: string; error?: string } {
  if (!file) {
    return { isValid: false, error: "No file provided." };
  }
  if (file.size <= 0) {
    return { isValid: false, error: "Selected file is empty (0 bytes)." };
  }

  const lowerName = (file.name || "").toLowerCase();
  const hasAllowedExt = Object.keys(EXTENSION_TO_MIME).some((ext) => lowerName.endsWith(ext));
  const resolvedMime = resolveSupportedMimeType(file);
  const hasAllowedMime = SUPPORTED_UPLOAD_MIME_TYPES.includes(resolvedMime);

  if (!hasAllowedExt || !hasAllowedMime) {
    return {
      isValid: false,
      error: "Only PDF, DOCX, PPTX, PNG, and JPG files are allowed.",
    };
  }

  const expectedExtMime = Object.entries(EXTENSION_TO_MIME).find(([ext]) =>
    lowerName.endsWith(ext)
  )?.[1];
  if (expectedExtMime && resolvedMime !== expectedExtMime) {
    return {
      isValid: false,
      error: "File extension does not match its content type.",
    };
  }

  if (file.size > MAX_UPLOAD_SIZE_BYTES) {
    return {
      isValid: false,
      error: "File size exceeds the 50MB limit.",
    };
  }

  return { isValid: true, mimeType: resolvedMime };
}
