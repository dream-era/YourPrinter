import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import Module from "node:module";
import ts from "typescript";

const ROOT = process.cwd();

const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const STUDENT_ID = "22222222-2222-4222-8222-222222222222";
const INACTIVE_SHOP_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function createDiscoveryHarness() {
  const db = {
    profiles: [
      { id: OWNER_ID, role: "owner", full_name: "Existing Owner" },
      { id: STUDENT_ID, role: "student", full_name: "Student User" },
    ],
    shops: [
      {
        id: INACTIVE_SHOP_ID,
        owner_id: OWNER_ID,
        name: "Hidden Pending Shop",
        slug: "hidden-pending",
        status: "pending",
        latitude: 10.787,
        longitude: 79.1378,
        address: "Thanjavur",
        crowd_level: "low",
        business_hours: null,
      },
    ],
    shop_payment_settings: [],
    pricing: [],
    shop_ratings: [],
    orders: [],
  };

  let activeUserId = OWNER_ID;

  function makeBuilder(table) {
    const ops = [];
    let action = "select";
    let payload = null;
    let countMode = false;
    let limitCount = null;
    let singleMode = null;

    const matchRows = () => {
      const matched = (db[table] || []).filter((row) =>
        ops.every(([op, col, val]) => {
          if (op === "eq") return row[col] === val;
          if (op === "in") return Array.isArray(val) && val.includes(row[col]);
          if (op === "gte") return row[col] >= val;
          return true;
        })
      );
      return limitCount !== null ? matched.slice(0, limitCount) : matched;
    };

    const run = () => {
      if (action === "insert") {
        const rows = (Array.isArray(payload) ? payload : [payload]).map((r) => ({
          id: r.id || crypto.randomUUID(),
          created_at: r.created_at || new Date().toISOString(),
          ...r,
        }));
        db[table].push(...rows);
        if (singleMode === "single" || singleMode === "maybeSingle") {
          return { data: rows[0] ? { ...rows[0] } : null, error: null };
        }
        return { data: rows, error: null };
      }

      if (action === "update") {
        const matched = matchRows();
        for (const r of matched) Object.assign(r, payload);
        if (singleMode === "single" || singleMode === "maybeSingle") {
          return {
            data: matched[0] ? { ...matched[0] } : null,
            error: matched[0] ? null : { message: "Not found", code: "PGRST116" },
          };
        }
        return { data: matched.map((r) => ({ ...r })), error: null };
      }

      const matched = matchRows().map((r) => {
        const copy = { ...r };
        if (table === "shops") {
          copy.shop_payment_settings = db.shop_payment_settings
            .filter((ps) => ps.shop_id === r.id)
            .map((ps) => ({ ...ps }));
          copy.pricing = db.pricing
            .filter((pr) => pr.shop_id === r.id)
            .map((pr) => ({ ...pr }));
        }
        return copy;
      });

      if (singleMode === "single") {
        return matched[0]
          ? { data: matched[0], error: null }
          : { data: null, error: { message: "Not found", code: "PGRST116" } };
      }
      if (singleMode === "maybeSingle") {
        return { data: matched[0] || null, error: null };
      }

      return {
        data: matched,
        count: countMode ? matched.length : undefined,
        error: null,
      };
    };

    const builder = {
      select(_cols, opts) {
        if (opts?.count) countMode = true;
        return builder;
      },
      insert(val) {
        action = "insert";
        payload = val;
        return builder;
      },
      update(val) {
        action = "update";
        payload = val;
        return builder;
      },
      eq(col, val) {
        ops.push(["eq", col, val]);
        return builder;
      },
      in(col, val) {
        ops.push(["in", col, val]);
        return builder;
      },
      gte(col, val) {
        ops.push(["gte", col, val]);
        return builder;
      },
      limit(n) {
        limitCount = n;
        return builder;
      },
      single() {
        singleMode = "single";
        return Promise.resolve(run());
      },
      maybeSingle() {
        singleMode = "maybeSingle";
        return Promise.resolve(run());
      },
      then(resolve, reject) {
        return Promise.resolve(run()).then(resolve, reject);
      },
    };
    return builder;
  }

  const supabaseClient = {
    auth: {
      getUser: async () => {
        if (!activeUserId) {
          return { data: { user: null }, error: { message: "Unauthorized" } };
        }
        return { data: { user: { id: activeUserId } }, error: null };
      },
    },
    from: (table) => makeBuilder(table),
    rpc: async (fnName, params) => {
      if (fnName === "shops_nearby") {
        // Simulate 25km PostGIS filter so remote shops are excluded when RPC runs
        const lat1 = params.lat;
        const lng1 = params.lng;
        const radiusMeters = params.radius_meters || 25000;
        const toRad = (d) => (d * Math.PI) / 180;
        const dist = (aLat, aLng, bLat, bLng) => {
          const R = 6371000;
          const dLat = toRad(bLat - aLat);
          const dLng = toRad(bLng - aLng);
          const x =
            Math.sin(dLat / 2) ** 2 +
            Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLng / 2) ** 2;
          return Math.round(R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x)));
        };

        const rows = db.shops
          .filter((s) => s.status === "active")
          .filter((s) => !(s.latitude === 0 && s.longitude === 0))
          .map((s) => ({
            ...s,
            distance_meters: dist(lat1, lng1, s.latitude, s.longitude),
          }))
          .filter((s) => s.distance_meters <= radiusMeters);
        return { data: rows, error: null };
      }
      return { data: null, error: { message: `Unknown RPC ${fnName}` } };
    },
  };

  function loadTsModule(relPath) {
    const absPath = path.join(ROOT, relPath);
    const cache = new Map();

    const compile = (file) => {
      if (cache.has(file)) return cache.get(file).exports;
      const source = fs.readFileSync(file, "utf8");
      const transpiled = ts.transpileModule(source, {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          esModuleInterop: true,
        },
        fileName: file,
      });

      const mod = { exports: {} };
      cache.set(file, mod);
      const localRequire = Module.createRequire(file);
      const customRequire = (spec) => {
        if (spec === "next/server") {
          return {
            NextResponse: {
              json: (body, init = {}) =>
                new Response(JSON.stringify(body), {
                  status: init.status || 200,
                  headers: { "content-type": "application/json", ...(init.headers || {}) },
                }),
            },
          };
        }
        if (spec === "@/lib/supabase/server") {
          return { createClient: async () => supabaseClient };
        }
        if (spec === "@/lib/supabase/admin") {
          return { getServiceRoleClient: () => supabaseClient };
        }
        if (spec === "@/lib/auth/require-shop-owner") {
          return {
            requireShopOwner: async (shopId) => {
              const shop = db.shops.find((s) => s.id === shopId);
              if (!shop || shop.owner_id !== activeUserId) {
                return {
                  ok: false,
                  response: new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 }),
                };
              }
              return { ok: true, userId: activeUserId, shop };
            },
          };
        }
        if (spec.startsWith("@/")) {
          const target = path.join(ROOT, "src", spec.slice(2));
          for (const ext of [".ts", ".tsx", "/index.ts"]) {
            if (fs.existsSync(target + ext)) return compile(target + ext);
          }
          if (fs.existsSync(target)) return compile(target);
        }
        if (spec.startsWith(".")) {
          const target = path.resolve(path.dirname(file), spec);
          for (const ext of [".ts", ".tsx", "/index.ts"]) {
            if (fs.existsSync(target + ext)) return compile(target + ext);
          }
        }
        return localRequire(spec);
      };

      const fn = new Function("require", "module", "exports", transpiled.outputText);
      fn(customRequire, mod, mod.exports);
      return mod.exports;
    };

    return compile(absPath);
  }

  return {
    db,
    setActiveUserId: (id) => {
      activeUserId = id;
    },
    loadTsModule,
  };
}

test("Newly registered shop by existing owner becomes discoverable to students across remote GPS & query variations", async () => {
  const h = createDiscoveryHarness();
  const shopsCreateRoute = h.loadTsModule("src/app/api/shops/route.ts");
  const shopDetailRoute = h.loadTsModule("src/app/api/shops/[shopId]/route.ts");
  const nearbyRoute = h.loadTsModule("src/app/api/shops/nearby/route.ts");

  // 1. Existing owner registers new shop "mohit" in "tanjavur"
  h.setActiveUserId(OWNER_ID);
  const createReq = new Request("https://your-printer5.vercel.app/api/shops", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "mohit",
      slug: "mohit",
      description: "Fast student prints",
      address: "tanjavur",
      latitude: 10.787,
      longitude: 79.1378,
    }),
  });

  const createRes = await shopsCreateRoute.POST(createReq);
  assert.equal(createRes.status, 201);
  const createdBody = await createRes.json();
  const mohitShopId = createdBody.shop.id;
  assert.equal(createdBody.shop.owner_id, OWNER_ID);
  assert.equal(createdBody.shop.status, "active");

  // Pricing row was auto-created
  assert.ok(h.db.pricing.some((p) => p.shop_id === mohitShopId));

  // 2. Before Razorpay connection, student discovery hides unconfigured shop (preserves eligibility gate)
  h.setActiveUserId(STUDENT_ID);
  const beforePayRes = await nearbyRoute.GET(
    new Request("https://your-printer5.vercel.app/api/shops/nearby?q=mohit")
  );
  assert.equal(beforePayRes.status, 200);
  const beforePayBody = await beforePayRes.json();
  assert.equal(beforePayBody.shops.length, 0);

  // 3. Owner connects Razorpay & updates shop profile via PATCH /api/shops/[shopId]
  h.db.shop_payment_settings.push({
    id: crypto.randomUUID(),
    shop_id: mohitShopId,
    status: "active",
    razorpay_key_id: "rzp_test_mohit1234",
    razorpay_key_secret_enc: "secret-enc-do-not-leak",
    razorpay_webhook_secret_enc: "webhook-enc-do-not-leak",
  });

  h.setActiveUserId(OWNER_ID);
  const patchRes = await shopDetailRoute.PATCH(
    new Request(`https://your-printer5.vercel.app/api/shops/${mohitShopId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ description: "Updated Thanjavur Print Hub" }),
    }),
    { params: Promise.resolve({ shopId: mohitShopId }) }
  );
  assert.equal(patchRes.status, 200);

  // 4. Separate student account discovers "mohit" immediately (no-store caching, browse-all, remote GPS + q, spelling variance)
  h.setActiveUserId(STUDENT_ID);

  // 4a. Browse-all (no lat/lng)
  const browseAllRes = await nearbyRoute.GET(
    new Request("https://your-printer5.vercel.app/api/shops/nearby")
  );
  assert.equal(browseAllRes.status, 200);
  assert.equal(browseAllRes.headers.get("Cache-Control"), "public, s-maxage=15, stale-while-revalidate=30");
  const browseAllBody = await browseAllRes.json();
  assert.deepEqual(
    browseAllBody.shops.map((s) => s.id),
    [mohitShopId],
    "Only active & payment-eligible shop should appear; pending shop remains hidden"
  );

  // 4b. Student has GPS in Chennai (~300km away) and searches q=mohit
  const remoteSearchRes = await nearbyRoute.GET(
    new Request(
      "https://your-printer5.vercel.app/api/shops/nearby?lat=13.0827&lng=80.2707&radius=25000&q=mohit"
    )
  );
  assert.equal(remoteSearchRes.status, 200);
  const remoteSearchBody = await remoteSearchRes.json();
  assert.equal(remoteSearchBody.shops.length, 1);
  assert.equal(remoteSearchBody.shops[0].id, mohitShopId);
  assert.ok(
    typeof remoteSearchBody.shops[0].distance_meters === "number" &&
      remoteSearchBody.shops[0].distance_meters > 25000
  );

  // 4c. Student searches "Thanjavur" against shop address "tanjavur" with remote GPS
  const fuzzyCityRes = await nearbyRoute.GET(
    new Request(
      "https://your-printer5.vercel.app/api/shops/nearby?lat=13.0827&lng=80.2707&radius=25000&q=Thanjavur"
    )
  );
  assert.equal(fuzzyCityRes.status, 200);
  const fuzzyCityBody = await fuzzyCityRes.json();
  assert.equal(fuzzyCityBody.shops.length, 1);
  assert.equal(fuzzyCityBody.shops[0].id, mohitShopId);

  // 4d. Shop with (0, 0) coordinates still appears in text search with null distance_meters
  const shopRow = h.db.shops.find((s) => s.id === mohitShopId);
  shopRow.latitude = 0;
  shopRow.longitude = 0;
  const zeroCoordSearchRes = await nearbyRoute.GET(
    new Request(
      "https://your-printer5.vercel.app/api/shops/nearby?lat=13.0827&lng=80.2707&radius=25000&q=mohit"
    )
  );
  assert.equal(zeroCoordSearchRes.status, 200);
  const zeroCoordBody = await zeroCoordSearchRes.json();
  assert.equal(zeroCoordBody.shops.length, 1);
  assert.equal(zeroCoordBody.shops[0].distance_meters, null);

  // 5. Student fetches shop detail endpoint and receives no-store cache header & zero secrets
  const detailRes = await shopDetailRoute.GET(
    new Request(`https://your-printer5.vercel.app/api/shops/${mohitShopId}`),
    { params: Promise.resolve({ shopId: mohitShopId }) }
  );
  assert.equal(detailRes.status, 200);
  assert.equal(detailRes.headers.get("Cache-Control"), "public, s-maxage=15, stale-while-revalidate=30");
  const detailText = await detailRes.text();
  assert.equal(detailText.includes("secret-enc-do-not-leak"), false);
  assert.equal(detailText.includes("webhook-enc-do-not-leak"), false);
  const detailBody = JSON.parse(detailText);
  assert.equal(detailBody.orderReady, true);
  assert.equal(detailBody.id, mohitShopId);
});
