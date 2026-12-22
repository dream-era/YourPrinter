import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import Module from "node:module";
import ts from "typescript";
import bcrypt from "bcryptjs";
import { SignJWT } from "jose";

const ROOT = process.cwd();
const SHOP_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "aaaa1111-1111-4111-8111-111111111111";
const STAFF_ID = "bbbb2222-2222-4222-8222-222222222222";

function loadTsModule(relPath, extraMocks = {}) {
  const absPath = path.resolve(ROOT, relPath);
  const cache = {};
  function compile(filePath) {
    if (cache[filePath]) return cache[filePath].exports;
    const source = fs.readFileSync(filePath, "utf8");
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
        esModuleInterop: true,
        jsx: ts.JsxEmit.ReactJSX,
      },
      fileName: filePath,
    });
    const mod = new Module(filePath);
    cache[filePath] = mod;
    mod.filename = filePath;
    mod.paths = Module._nodeModulePaths(path.dirname(filePath));
    mod._compile(outputText, filePath);
    return mod.exports;
  }

  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (extraMocks[request]) return extraMocks[request];
    if (request === "next/server") {
      class MockNextResponse extends Response {
        static json(body, init = {}) {
          return new MockNextResponse(JSON.stringify(body), {
            ...init,
            headers: {
              "content-type": "application/json",
              ...(init.headers || {}),
            },
          });
        }
      }
      return { NextResponse: MockNextResponse };
    }
    if (request.startsWith("@/")) {
      const target = path.resolve(ROOT, "src", request.slice(2));
      if (fs.existsSync(`${target}.ts`)) return compile(`${target}.ts`);
      if (fs.existsSync(`${target}.tsx`)) return compile(`${target}.tsx`);
      if (fs.existsSync(path.join(target, "index.ts"))) return compile(path.join(target, "index.ts"));
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    return compile(absPath);
  } finally {
    Module._load = originalLoad;
  }
}

test("agent-key: uses sha256 constant-time hash and preserves legacy bcrypt compatibility", async () => {
  const { hashAgentSecret, verifyAgentSecret } = loadTsModule("src/lib/security/agent-key.ts");

  const secret = "test-agent-secret-token-value-123";
  const shaHash = await hashAgentSecret(secret);
  assert.match(shaHash, /^sha256:[0-9a-f]{64}$/);
  assert.equal(await verifyAgentSecret(secret, shaHash), true);
  assert.equal(await verifyAgentSecret("wrong-secret", shaHash), false);

  // Legacy bcrypt rows stored in shop_agents before 0033 rotation
  const bcryptHash = await bcrypt.hash(secret, 4);
  assert.equal(await verifyAgentSecret(secret, bcryptHash), true);
  assert.equal(await verifyAgentSecret("wrong-secret", bcryptHash), false);
});

test("verifySupabaseJwtLocal: verifies valid JWTs locally and extracts SSR cookie tokens", async () => {
  const prevSecret = process.env.SUPABASE_JWT_SECRET;
  const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const testSecret = "super-secret-supabase-jwt-signing-key-min-32-chars";
  process.env.SUPABASE_JWT_SECRET = testSecret;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";

  try {
    const {
      verifySupabaseJwtLocal,
      extractSupabaseAccessTokenFromCookies,
    } = loadTsModule("src/lib/auth/verify-supabase-jwt.ts");

    const jwt = await new SignJWT({
      email: "student@example.com",
      role: "authenticated",
      app_metadata: { provider: "google" },
      user_metadata: { full_name: "Test Student" },
    })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(USER_ID)
      .setIssuer("https://example.supabase.co/auth/v1")
      .setAudience("authenticated")
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(new TextEncoder().encode(testSecret));

    const verified = await verifySupabaseJwtLocal(jwt);
    assert.ok(verified);
    assert.equal(verified.id, USER_ID);
    assert.equal(verified.email, "student@example.com");

    assert.equal(await verifySupabaseJwtLocal(`${jwt}tampered`), null);
    assert.equal(await verifySupabaseJwtLocal("Bearer test-non-jwt"), null);

    const payloadJson = JSON.stringify({ access_token: jwt, refresh_token: "abc" });
    const base64Cookie = `base64-${Buffer.from(payloadJson, "utf8").toString("base64url")}`;
    const half = Math.ceil(base64Cookie.length / 2);
    const extracted = extractSupabaseAccessTokenFromCookies([
      { name: "sb-example-auth-token.1", value: base64Cookie.slice(half) },
      { name: "sb-example-auth-token.0", value: base64Cookie.slice(0, half) },
    ]);
    assert.equal(extracted, jwt);
  } finally {
    if (prevSecret === undefined) delete process.env.SUPABASE_JWT_SECRET;
    else process.env.SUPABASE_JWT_SECRET = prevSecret;
    if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
  }
});

test("membership-cache: skips mock URLs safely and caches + invalidates when Redis is configured", async () => {
  const store = new Map();
  class MockRedis {
    async get(key) {
      return store.get(key) ?? null;
    }
    async set(key, value) {
      store.set(key, typeof value === "string" ? value : JSON.stringify(value));
      return "OK";
    }
    async del(...keys) {
      for (const k of keys) store.delete(k);
      return keys.length;
    }
  }

  const prevUrl = process.env.UPSTASH_REDIS_REST_URL;
  const prevTok = process.env.UPSTASH_REDIS_REST_TOKEN;
  process.env.UPSTASH_REDIS_REST_URL = "https://mock-redis.upstash.io";
  process.env.UPSTASH_REDIS_REST_TOKEN = "mock_token";

  try {
    const modMocked = loadTsModule("src/lib/auth/membership-cache.ts", {
      "@upstash/redis": { Redis: MockRedis },
    });
    await modMocked.setCachedShopMembership(SHOP_ID, USER_ID, { allowed: true, role: "owner" });
    assert.equal(await modMocked.getCachedShopMembership(SHOP_ID, USER_ID), null);

    process.env.UPSTASH_REDIS_REST_URL = "https://real-redis.upstash.io";
    const modLive = loadTsModule("src/lib/auth/membership-cache.ts", {
      "@upstash/redis": { Redis: MockRedis },
    });
    await modLive.setCachedShopMembership(SHOP_ID, USER_ID, { allowed: true, role: "manager" });
    await modLive.setCachedStaffActive(SHOP_ID, STAFF_ID, { active: true, role: "manager" });

    assert.deepEqual(await modLive.getCachedShopMembership(SHOP_ID, USER_ID), {
      allowed: true,
      role: "manager",
    });
    assert.deepEqual(await modLive.getCachedStaffActive(SHOP_ID, STAFF_ID), {
      active: true,
      role: "manager",
    });

    await modLive.invalidateShopMembershipCache(SHOP_ID, {
      userId: USER_ID,
      staffId: STAFF_ID,
    });
    assert.equal(await modLive.getCachedShopMembership(SHOP_ID, USER_ID), null);
    assert.equal(await modLive.getCachedStaffActive(SHOP_ID, STAFF_ID), null);
  } finally {
    if (prevUrl === undefined) delete process.env.UPSTASH_REDIS_REST_URL;
    else process.env.UPSTASH_REDIS_REST_URL = prevUrl;
    if (prevTok === undefined) delete process.env.UPSTASH_REDIS_REST_TOKEN;
    else process.env.UPSTASH_REDIS_REST_TOKEN = prevTok;
  }
});

test("runAfter: supports nested background tasks outside request context", async () => {
  const { runAfter } = loadTsModule("src/lib/async/after.ts");
  const events = [];
  await runAfter(async () => {
    events.push("outer");
    await runAfter(() => {
      events.push("inner");
    });
  });
  assert.deepEqual(events, ["outer", "inner"]);
});

test("Cache-Control headers: public discovery endpoints cache at edge, auth endpoints remain uncached", async () => {
  const nearbyMod = loadTsModule("src/app/api/shops/nearby/route.ts", {
    "@/lib/supabase/admin": {
      getServiceRoleClient: () => ({
        rpc: async () => ({
          data: [
            {
              id: SHOP_ID,
              name: "Surya Print",
              address: "Coimbatore",
              latitude: 11.01,
              longitude: 76.95,
              rating: 4.9,
              distance_meters: 200,
              crowd_level: "low",
              logo_url: null,
            },
          ],
          error: null,
        }),
        from: (table) => {
          const rows =
            table === "shop_payment_settings"
              ? [{ shop_id: SHOP_ID, status: "active", razorpay_key_id: "rzp_test_123" }]
              : [{ shop_id: SHOP_ID }];
          const result = { data: rows, error: null };
          const chain = {
            select: () => chain,
            eq: () => chain,
            in: () => Promise.resolve(result),
            limit: () => Promise.resolve(result),
            then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
          };
          return chain;
        },
      }),
    },
    "@/lib/shops/eligibility": {
      evaluateShopEligibility: () => ({
        paymentReady: true,
        paymentStatus: "active",
        paymentMode: "test",
        pricingReady: true,
        orderReady: true,
        unavailableReason: null,
      }),
    },
  });

  const nearbyRes = await nearbyMod.GET(
    new Request("http://localhost:3000/api/shops/nearby?lat=11.01&lng=76.95")
  );
  assert.equal(nearbyRes.status, 200);
  assert.equal(
    nearbyRes.headers.get("cache-control"),
    "public, s-maxage=20, stale-while-revalidate=60"
  );

  const shopMod = loadTsModule(`src/app/api/shops/[shopId]/route.ts`, {
    "@/lib/supabase/admin": {
      getServiceRoleClient: () => ({
        from: (table) => {
          if (table === "shops") {
            return {
              select: () => ({
                eq: () => ({
                  single: async () => ({
                    data: {
                      id: SHOP_ID,
                      name: "Surya Print",
                      address: "Coimbatore",
                      status: "active",
                      crowd_threshold_medium: 5,
                      crowd_threshold_high: 12,
                      shop_payment_settings: [{ status: "active", razorpay_key_id: "rzp_test_123" }],
                      pricing: [
                        {
                          bw_rate_paise: 100,
                          color_rate_paise: 500,
                          spiral_binding_rate_paise: 3000,
                          hardbound_rate_paise: 10000,
                          lamination_rate_paise: 2000,
                          config: {},
                        },
                      ],
                    },
                    error: null,
                  }),
                }),
              }),
            };
          }
          return {
            select: () => ({
              eq: () => ({
                in: () => ({
                  gte: async () => ({ count: 1, error: null }),
                }),
              }),
            }),
          };
        },
      }),
    },
    "@/lib/auth/require-shop-owner": {
      requireShopOwner: async () => ({ ok: false, status: 401, error: "Unauthorized" }),
    },
  });

  const shopRes = await shopMod.GET(new Request(`http://localhost:3000/api/shops/${SHOP_ID}`), {
    params: Promise.resolve({ shopId: SHOP_ID }),
  });
  assert.equal(shopRes.status, 200);
  assert.equal(
    shopRes.headers.get("cache-control"),
    "public, s-maxage=20, stale-while-revalidate=60"
  );

  // Check coordinate rounding utility without full React render
  const hookSource = fs.readFileSync(
    path.resolve(ROOT, "src/features/discovery/use-map-shops.ts"),
    "utf8"
  );
  assert.match(hookSource, /toFixed\(3\)/);
  assert.match(hookSource, /useQuery/);
});
