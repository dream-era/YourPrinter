import { NextRequest } from "next/server";
import { getAppBaseUrl } from "@/lib/config/app-url";

/**
 * Verifies Origin / Referer on cookie-authenticated mutating requests (CSRF defense).
 * Requests authenticated via explicit Bearer/X-Agent-Key headers bypass Origin checks.
 */
export function verifySameOrigin(req: NextRequest): boolean {
  const authHeader = req.headers.get("authorization");
  if (authHeader?.startsWith("Bearer ") || req.headers.has("x-agent-key")) {
    return true;
  }

  const originHeader = req.headers.get("origin");
  if (!originHeader) {
    // Non-browser or same-origin fetch without Origin header in SSR/tests
    return true;
  }

  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  const canonicalOrigin = (() => {
    try {
      return new URL(getAppBaseUrl()).origin;
    } catch {
      return null;
    }
  })();

  try {
    const parsedOrigin = new URL(originHeader).origin;
    if (canonicalOrigin && parsedOrigin === canonicalOrigin) return true;
    if (host && (parsedOrigin === `https://${host}` || parsedOrigin === `http://${host}`)) {
      return true;
    }
  } catch {
    return false;
  }

  return false;
}

const ALLOWED_NEXT_PREFIXES = ["/customer/", "/shop/", "/admin/", "/auth/reset-password"];
const ALLOWED_NEXT_EXACT = new Set(["/customer", "/shop", "/admin", "/auth/reset-password"]);

export function sanitizeOAuthNextParam(rawNext: string | null): string | null {
  if (!rawNext) return null;
  let decoded = rawNext;
  try {
    decoded = decodeURIComponent(rawNext);
  } catch {
    return null;
  }
  const trimmed = decoded.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("\\")) {
    return null;
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return null;
  }
  const pathOnly = trimmed.split("?")[0];
  if (ALLOWED_NEXT_EXACT.has(pathOnly)) return trimmed;
  if (ALLOWED_NEXT_PREFIXES.some((prefix) => pathOnly.startsWith(prefix))) {
    return trimmed;
  }
  return null;
}
