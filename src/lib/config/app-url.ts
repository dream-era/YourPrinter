export const PRODUCTION_CANONICAL_APP_URL = "https://your-printer5.vercel.app";

export function normalizeAppOrigin(raw?: string | null): string | null {
  const value = (raw || "").trim();
  if (!value) return null;
  try {
    const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(value) ? value : `https://${value}`;
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return null;
  }
}

export function isLocalhostOrigin(url?: string | null): boolean {
  if (!url) return false;
  return /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?$/i.test(url.trim());
}

export function isSupabaseBackendOrigin(url?: string | null): boolean {
  const origin = normalizeAppOrigin(url);
  if (!origin) return false;
  const host = new URL(origin).hostname.toLowerCase();
  return host === "supabase.co" || host.endsWith(".supabase.co") || host.endsWith(".supabase.in");
}

export function isEphemeralVercelOrigin(url?: string | null): boolean {
  const origin = normalizeAppOrigin(url);
  if (!origin) return false;
  const host = new URL(origin).hostname.toLowerCase();
  if (!host.endsWith(".vercel.app")) return false;
  const canonicalHost = new URL(PRODUCTION_CANONICAL_APP_URL).hostname.toLowerCase();
  return host !== canonicalHost;
}

export function isAllowedProductionOrigin(url?: string | null): boolean {
  const origin = normalizeAppOrigin(url);
  if (!origin) return false;
  if (isLocalhostOrigin(origin)) return false;
  if (isSupabaseBackendOrigin(origin)) return false;
  if (isEphemeralVercelOrigin(origin)) return false;
  return new URL(origin).protocol === "https:";
}

/**
 * Resolves the canonical application base URL while rejecting Supabase backend
 * domains, localhost in production, and ephemeral Vercel preview hostnames.
 */
export function getAppBaseUrl(requestOrigin?: string | null): string {
  const rawEnvUrl = normalizeAppOrigin(process.env.NEXT_PUBLIC_APP_URL);
  const safeEnvUrl = rawEnvUrl && !isSupabaseBackendOrigin(rawEnvUrl) ? rawEnvUrl : null;

  const vercelEnv =
    typeof window !== "undefined"
      ? process.env.NEXT_PUBLIC_VERCEL_ENV
      : process.env.VERCEL_ENV;
  const isProd = vercelEnv ? vercelEnv === "production" : process.env.NODE_ENV === "production";
  const isPreview = vercelEnv === "preview";

  if (typeof window !== "undefined") {
    if (isProd) {
      if (safeEnvUrl && isAllowedProductionOrigin(safeEnvUrl)) {
        return safeEnvUrl;
      }
      const winOrigin = normalizeAppOrigin(window.location.origin);
      if (winOrigin && isAllowedProductionOrigin(winOrigin)) {
        return winOrigin;
      }
      return PRODUCTION_CANONICAL_APP_URL;
    }

    const winOrigin = normalizeAppOrigin(window.location.origin);
    if (winOrigin && !isSupabaseBackendOrigin(winOrigin)) {
      return winOrigin;
    }
    if (isPreview && safeEnvUrl && !isSupabaseBackendOrigin(safeEnvUrl)) {
      return safeEnvUrl;
    }
    return safeEnvUrl || "http://localhost:3000";
  }

  if (isProd) {
    if (safeEnvUrl && isAllowedProductionOrigin(safeEnvUrl)) {
      return safeEnvUrl;
    }
    const prodAlias = normalizeAppOrigin(process.env.VERCEL_PROJECT_PRODUCTION_URL);
    if (prodAlias && isAllowedProductionOrigin(prodAlias)) {
      return prodAlias;
    }
    const reqOrigin = normalizeAppOrigin(requestOrigin);
    if (reqOrigin && isAllowedProductionOrigin(reqOrigin)) {
      return reqOrigin;
    }
    return PRODUCTION_CANONICAL_APP_URL;
  }

  const reqOrigin = normalizeAppOrigin(requestOrigin);
  if (reqOrigin && !isSupabaseBackendOrigin(reqOrigin) && (isPreview || !isEphemeralVercelOrigin(reqOrigin))) {
    return reqOrigin;
  }
  const vercelPreview = normalizeAppOrigin(process.env.VERCEL_URL);
  if (isPreview && vercelPreview && !isSupabaseBackendOrigin(vercelPreview)) {
    return vercelPreview;
  }
  if (safeEnvUrl) return safeEnvUrl;
  if (vercelPreview && !isSupabaseBackendOrigin(vercelPreview)) {
    return vercelPreview;
  }
  return "http://localhost:3000";
}

export function getAuthCallbackUrl(requestOrigin?: string | null): string {
  return `${getAppBaseUrl(requestOrigin)}/auth/callback`;
}

export function getPasswordResetRedirectUrl(requestOrigin?: string | null): string {
  return `${getAppBaseUrl(requestOrigin)}/auth/reset-password`;
}
