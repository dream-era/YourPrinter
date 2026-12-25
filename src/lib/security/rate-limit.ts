import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";

let _redis: Redis | null = null;
let _staffLoginLimiter: Ratelimit | null = null;
let _standardLimiter: Ratelimit | null = null;
let _strictLimiter: Ratelimit | null = null;

function getRedis(): Redis | null {
  if (_redis) return _redis;
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token || url.includes("mock-redis") || url.includes("placeholder")) {
    return null;
  }
  _redis = new Redis({ url, token });
  return _redis;
}

export function getStaffLoginLimiter(): Ratelimit | null {
  if (_staffLoginLimiter) return _staffLoginLimiter;
  const redis = getRedis();
  if (!redis) return null;
  _staffLoginLimiter = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(5, "15 m"),
    prefix: "printq:ratelimit:staff-login",
  });
  return _staffLoginLimiter;
}

// Used for orders, document uploads
export function getStandardLimiter(): Ratelimit | null {
  if (_standardLimiter) return _standardLimiter;
  const redis = getRedis();
  if (!redis) return null;
  _standardLimiter = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(20, "15 m"),
    prefix: "printq:ratelimit:standard",
  });
  return _standardLimiter;
}

// Used for payment verification, webhooks
export function getStrictLimiter(): Ratelimit | null {
  if (_strictLimiter) return _strictLimiter;
  const redis = getRedis();
  if (!redis) return null;
  _strictLimiter = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(5, "1 m"),
    prefix: "printq:ratelimit:strict",
  });
  return _strictLimiter;
}

export interface RateLimitCheckResult {
  allowed: boolean;
  remaining: number;
  resetAt: number; // unix ms
  unavailable?: boolean;
}

const inMemoryFallbackBuckets = new Map<string, { count: number; resetAt: number }>();

function checkInMemoryFallbackLimit(
  key: string,
  maxRequests = 20,
  windowMs = 15 * 60 * 1000
): RateLimitCheckResult {
  const now = Date.now();
  const existing = inMemoryFallbackBuckets.get(key);
  if (!existing || existing.resetAt <= now) {
    const resetAt = now + windowMs;
    inMemoryFallbackBuckets.set(key, { count: 1, resetAt });
    return { allowed: true, remaining: maxRequests - 1, resetAt };
  }
  if (existing.count >= maxRequests) {
    return { allowed: false, remaining: 0, resetAt: existing.resetAt };
  }
  existing.count += 1;
  return {
    allowed: true,
    remaining: Math.max(0, maxRequests - existing.count),
    resetAt: existing.resetAt,
  };
}

export async function checkRateLimit(
  limiter: Ratelimit | null,
  key: string,
  options?: { failClosed?: boolean; fallbackLimit?: number; fallbackWindowMs?: number }
): Promise<RateLimitCheckResult> {
  const failClosed = Boolean(options?.failClosed);
  const fallbackLimit = options?.fallbackLimit ?? 20;
  const fallbackWindowMs = options?.fallbackWindowMs ?? 15 * 60 * 1000;

  if (!limiter) {
    if (failClosed && process.env.NODE_ENV === "production") {
      console.error("[rate-limit] Redis unavailable on fail-closed route; rejecting request");
      return { allowed: false, remaining: 0, resetAt: Date.now() + 60000, unavailable: true };
    }
    return checkInMemoryFallbackLimit(key, fallbackLimit, fallbackWindowMs);
  }

  try {
    const { success, remaining, reset } = await limiter.limit(key);
    return { allowed: success, remaining, resetAt: reset };
  } catch (error) {
    if (failClosed) {
      console.error("[rate-limit] Redis check failed on fail-closed route:", error);
      return { allowed: false, remaining: 0, resetAt: Date.now() + 60000, unavailable: true };
    }
    console.warn("[rate-limit] Redis check failed, using in-memory fallback limiter:", error);
    return checkInMemoryFallbackLimit(key, fallbackLimit, fallbackWindowMs);
  }
}
