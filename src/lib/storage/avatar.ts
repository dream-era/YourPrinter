export const ALLOWED_AVATAR_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;

export type AvatarMimeType = (typeof ALLOWED_AVATAR_MIME_TYPES)[number];

export const MAX_AVATAR_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function normalizeAvatarMimeType(raw?: string | null): AvatarMimeType | null {
  const lower = (raw || "").trim().toLowerCase();
  if (lower === "image/jpg" || lower === "image/jpeg") return "image/jpeg";
  if (lower === "image/png") return "image/png";
  if (lower === "image/webp") return "image/webp";
  return null;
}

/**
 * Predictable, single-slot object key per authenticated user.
 * Repeated uploads overwrite the same key in-place so zero duplicate files accumulate.
 */
export function buildAvatarObjectKey(userId: string): string {
  if (!UUID_REGEX.test(userId)) {
    throw new Error("Invalid user identifier for avatar key");
  }
  return `avatars/${userId}/avatar`;
}

export function buildAvatarRouteUrl(userId: string, version: number = Date.now()): string {
  if (!UUID_REGEX.test(userId)) {
    throw new Error("Invalid user identifier for avatar URL");
  }
  return `/api/profile/avatar?uid=${userId}&v=${version}`;
}

/**
 * Verifies leading header bytes match a real JPEG, PNG, or WEBP image.
 */
export function detectImageMimeFromMagicBytes(bytes: Uint8Array): AvatarMimeType | null {
  if (!bytes || bytes.length < 12) return null;

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }

  // WEBP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }

  return null;
}
