import { Redis } from "@upstash/redis";

const MEMBERSHIP_TTL_SECONDS = 60;

let _cacheRedis: Redis | null = null;
let _redisChecked = false;

function getCacheRedis(): Redis | null {
  if (_redisChecked) return _cacheRedis;
  _redisChecked = true;

  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;

  try {
    const hostname = new URL(url).hostname;
    if (!hostname || hostname.includes("mock-redis") || hostname.includes("placeholder")) {
      return null;
    }
    _cacheRedis = new Redis({ url, token });
    return _cacheRedis;
  } catch {
    return null;
  }
}

export interface CachedMembershipValue {
  allowed: boolean;
  role?: "owner" | "manager" | "printer_operator" | "cashier";
}

function membershipKey(shopId: string, userId: string): string {
  return `printq:membership:v1:${shopId}:${userId}`;
}

function staffPinKey(shopId: string, staffId: string): string {
  return `printq:staff-active:v1:${shopId}:${staffId}`;
}

export async function getCachedShopMembership(
  shopId: string,
  userId: string
): Promise<CachedMembershipValue | null> {
  const redis = getCacheRedis();
  if (!redis) return null;
  try {
    const val = await redis.get<CachedMembershipValue | string>(membershipKey(shopId, userId));
    if (!val) return null;
    return typeof val === "string" ? (JSON.parse(val) as CachedMembershipValue) : val;
  } catch {
    return null;
  }
}

export async function setCachedShopMembership(
  shopId: string,
  userId: string,
  value: CachedMembershipValue
): Promise<void> {
  const redis = getCacheRedis();
  if (!redis) return;
  try {
    await redis.set(membershipKey(shopId, userId), value, { ex: MEMBERSHIP_TTL_SECONDS });
  } catch {
    // Cache writes are best-effort
  }
}

export async function getCachedStaffActive(
  shopId: string,
  staffId: string
): Promise<{ active: boolean; role?: string } | null> {
  const redis = getCacheRedis();
  if (!redis) return null;
  try {
    const val = await redis.get<{ active: boolean; role?: string } | string>(
      staffPinKey(shopId, staffId)
    );
    if (!val) return null;
    return typeof val === "string"
      ? (JSON.parse(val) as { active: boolean; role?: string })
      : val;
  } catch {
    return null;
  }
}

export async function setCachedStaffActive(
  shopId: string,
  staffId: string,
  value: { active: boolean; role?: string }
): Promise<void> {
  const redis = getCacheRedis();
  if (!redis) return;
  try {
    await redis.set(staffPinKey(shopId, staffId), value, { ex: MEMBERSHIP_TTL_SECONDS });
  } catch {
    // Cache writes are best-effort
  }
}

export async function invalidateShopMembershipCache(
  shopId: string,
  identifiers?: { userId?: string | null; staffId?: string | null }
): Promise<void> {
  const redis = getCacheRedis();
  if (!redis) return;
  try {
    const keys: string[] = [];
    if (identifiers?.userId) {
      keys.push(membershipKey(shopId, identifiers.userId));
    }
    if (identifiers?.staffId) {
      keys.push(staffPinKey(shopId, identifiers.staffId));
    }
    if (keys.length > 0) {
      await redis.del(...keys);
    }
  } catch {
    // Best-effort invalidation
  }
}
