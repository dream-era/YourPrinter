import { createRemoteJWKSet, decodeProtectedHeader, jwtVerify, type JWTPayload } from "jose";

export interface LocalSupabaseUser {
  id: string;
  email?: string;
  role?: string;
  app_metadata: Record<string, unknown>;
  user_metadata: Record<string, unknown>;
}

const JWKS_TIMEOUT_MS = 2500;

let cachedJwks: ReturnType<typeof createRemoteJWKSet> | null = null;
let cachedJwksUrl = "";

function getJwksClient(supabaseUrl: string) {
  const jwksUrl = `${supabaseUrl.replace(/\/+$/, "")}/auth/v1/.well-known/jwks.json`;
  if (!cachedJwks || cachedJwksUrl !== jwksUrl) {
    cachedJwksUrl = jwksUrl;
    cachedJwks = createRemoteJWKSet(new URL(jwksUrl), {
      cacheMaxAge: 60 * 60 * 1000, // cache public JWKS for 1 hour in memory
      cooldownDuration: 30 * 1000,
      timeoutDuration: JWKS_TIMEOUT_MS,
    });
  }
  return cachedJwks;
}

async function withJwtTimeout<T>(promise: Promise<T>, timeoutMs = JWKS_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("JWT verification timed out")), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function decodeBase64UrlToString(raw: string): string | null {
  try {
    const normalized = raw.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
    if (typeof atob === "function") {
      return atob(padded);
    }
    return Buffer.from(padded, "base64").toString("utf8");
  } catch {
    return null;
  }
}

export function extractSupabaseAccessTokenFromCookies(
  cookiesList: Array<{ name: string; value: string }>
): string | null {
  const baseNames = new Set<string>();
  const map = new Map<string, string>();
  for (const c of cookiesList) {
    map.set(c.name, c.value);
    if (c.name.startsWith("sb-") && c.name.includes("-auth-token")) {
      const base = c.name.replace(/\.\d+$/, "");
      baseNames.add(base);
    }
  }

  for (const base of baseNames) {
    let raw = map.get(base) || "";
    if (!raw) {
      const parts: string[] = [];
      for (let i = 0; i < 16; i++) {
        const part = map.get(`${base}.${i}`);
        if (part === undefined) break;
        parts.push(part);
      }
      raw = parts.join("");
    }
    if (!raw) continue;

    let decoded = raw;
    if (decoded.startsWith("base64-")) {
      const parsedB64 = decodeBase64UrlToString(decoded.slice(7));
      if (parsedB64) decoded = parsedB64;
    }

    try {
      const parsed = JSON.parse(decoded);
      if (typeof parsed?.access_token === "string" && parsed.access_token.includes(".")) {
        return parsed.access_token;
      }
      if (Array.isArray(parsed) && typeof parsed[0] === "string" && parsed[0].includes(".")) {
        return parsed[0];
      }
    } catch {
      try {
        const parsedUri = JSON.parse(decodeURIComponent(decoded));
        if (typeof parsedUri?.access_token === "string" && parsedUri.access_token.includes(".")) {
          return parsedUri.access_token;
        }
      } catch {
        if (decoded.split(".").length === 3) {
          return decoded;
        }
      }
    }
  }

  return null;
}

export async function verifySupabaseJwtLocal(
  token: string | null | undefined
): Promise<LocalSupabaseUser | null> {
  if (!token || token.split(".").length !== 3) {
    return null;
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!supabaseUrl) {
    return null;
  }

  const issuer = `${supabaseUrl.replace(/\/+$/, "")}/auth/v1`;

  let alg: string | undefined;
  try {
    alg = decodeProtectedHeader(token).alg;
  } catch {
    return null;
  }

  // Symmetric HS256 path (no JWKS fetch needed)
  if (alg?.startsWith("HS")) {
    const secret = process.env.SUPABASE_JWT_SECRET;
    if (!secret) return null;
    try {
      const key = new TextEncoder().encode(secret);
      const { payload } = await jwtVerify(token, key, {
        issuer,
        audience: "authenticated",
      });
      return mapJwtPayload(payload);
    } catch {
      return null;
    }
  }

  try {
    // Asymmetric JWKS verification (ES256 / RS256) bounded so Edge Middleware cannot stall
    const jwks = getJwksClient(supabaseUrl);
    const { payload } = await withJwtTimeout(
      jwtVerify(token, jwks, {
        issuer,
        audience: "authenticated",
      })
    );
    return mapJwtPayload(payload);
  } catch {
    return null;
  }
}

function mapJwtPayload(payload: JWTPayload): LocalSupabaseUser | null {
  if (!payload.sub) return null;
  return {
    id: payload.sub,
    email: typeof payload.email === "string" ? payload.email : undefined,
    role: typeof payload.role === "string" ? payload.role : undefined,
    app_metadata:
      typeof payload.app_metadata === "object" && payload.app_metadata !== null
        ? (payload.app_metadata as Record<string, unknown>)
        : {},
    user_metadata:
      typeof payload.user_metadata === "object" && payload.user_metadata !== null
        ? (payload.user_metadata as Record<string, unknown>)
        : {},
  };
}
