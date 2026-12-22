export const PRODUCTION_CANONICAL_APP_URL = "https://your-printer5.vercel.app";

export function normalizeAppOrigin(raw?: string | null): string | null {
  const value = (raw || "").trim();
  if (!value) return null;
  try {
    const parsed = new URL(value.startsWith("http") ? value : `https://${value}`);
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return null;
  }
}

export function isLocalhostOrigin(url?: string | null): boolean {
  if (!url) return false;
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(url.trim());
}

/**
 * Resolves the canonical application base URL without falling back to an
 * ephemeral `VERCEL_URL` deployment hostname in production (which expires and
 * causes 404 DEPLOYMENT_NOT_FOUND on emailed verification/reset links).
 */
export function getAppBaseUrl(requestOrigin?: string | null): string {
  const envUrl = normalizeAppOrigin(process.env.NEXT_PUBLIC_APP_URL);

  if (typeof window !== "undefined") {
    if (process.env.NODE_ENV === "production") {
      if (envUrl && !isLocalhostOrigin(envUrl)) {
        return envUrl;
      }
      const winOrigin = normalizeAppOrigin(window.location.origin);
      if (winOrigin && !isLocalhostOrigin(winOrigin)) {
        return winOrigin;
      }
      return PRODUCTION_CANONICAL_APP_URL;
    }

    return normalizeAppOrigin(window.location.origin) || envUrl || "http://localhost:3000";
  }

  const isProd = process.env.NODE_ENV === "production" || process.env.VERCEL_ENV === "production";
  if (isProd) {
    if (envUrl && !isLocalhostOrigin(envUrl)) {
      return envUrl;
    }
    const prodAlias = normalizeAppOrigin(process.env.VERCEL_PROJECT_PRODUCTION_URL);
    if (prodAlias) {
      return prodAlias;
    }
    const reqOrigin = normalizeAppOrigin(requestOrigin);
    if (reqOrigin && !isLocalhostOrigin(reqOrigin)) {
      return reqOrigin;
    }
    return PRODUCTION_CANONICAL_APP_URL;
  }

  const reqOrigin = normalizeAppOrigin(requestOrigin);
  if (reqOrigin) return reqOrigin;
  if (envUrl) return envUrl;
  const vercelPreview = normalizeAppOrigin(process.env.VERCEL_URL);
  return vercelPreview || "http://localhost:3000";
}

export function getAuthCallbackUrl(requestOrigin?: string | null): string {
  return `${getAppBaseUrl(requestOrigin)}/auth/callback`;
}

export function getPasswordResetRedirectUrl(requestOrigin?: string | null): string {
  return `${getAppBaseUrl(requestOrigin)}/auth/reset-password`;
}
