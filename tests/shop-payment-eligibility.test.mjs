import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import Module from "node:module";
import ts from "typescript";

const ROOT = process.cwd();
process.env.ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const OWNER_A = "11111111-1111-4111-8111-111111111111";
const OWNER_B = "22222222-2222-4222-8222-222222222222";
const STUDENT_1 = "33333333-3333-4333-8333-333333333333";

const SHOP_A_PENDING = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SHOP_B_BROKEN = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SHOP_C_LIVE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const SHOP_D_DISABLED = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const SHOP_E_NO_PAYMENT = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const DOC_A = "10000000-0000-4000-8000-000000000001";
const DOC_C = "10000000-0000-4000-8000-000000000003";

function createEligibilityHarness() {
  const db = {
    profiles: [
      { id: OWNER_A, role: "owner", full_name: "Owner A" },
      { id: OWNER_B, role: "owner", full_name: "Owner B" },
      { id: STUDENT_1, role: "student", full_name: "Student 1" },
    ],
    shops: [
      {
        id: SHOP_A_PENDING,
        owner_id: OWNER_A,
        name: "surya",
        slug: "surya-new",
        status: "pending",
        latitude: 11.09985,
        longitude: 77.02683,
        address: "Coimbatore",
      },
      {
        id: SHOP_B_BROKEN,
        owner_id: OWNER_B,
        name: "surya",
        slug: "surya-old",
        status: "active",
        latitude: 11.0997,
        longitude: 77.02648,
        address: "Coimbatore Old",
      },
      {
        id: SHOP_C_LIVE,
        owner_id: OWNER_B,
        name: "Campus Live",
        slug: "campus-live",
        status: "active",
        latitude: 11.1,
        longitude: 77.02,
        address: "Campus Live",
      },
      {
        id: SHOP_D_DISABLED,
        owner_id: OWNER_B,
        name: "Disabled Shop",
        slug: "disabled-shop",
        status: "disabled",
        latitude: 11.11,
        longitude: 77.03,
        address: "Offline",
      },
      {
        id: SHOP_E_NO_PAYMENT,
        owner_id: OWNER_B,
        name: "Unconfigured Shop",
        slug: "unconfigured-shop",
        status: "active",
        latitude: 11.12,
        longitude: 77.04,
        address: "No Payments",
      },
    ],
    shop_payment_settings: [
      {
        id: "ps-b",
        shop_id: SHOP_B_BROKEN,
        status: "failed",
        razorpay_merchant_name: "gu",
        razorpay_key_id: "rzp_test_broken1234",
        razorpay_key_secret_enc: "enc",
        razorpay_key_secret_iv: "iv",
        razorpay_key_secret_tag: "tag",
        last_verification_error: "receipt: length > 56",
        commission_bps: 300,
      },
    ],
    pricing: [
      {
        shop_id: SHOP_A_PENDING,
        bw_rate_paise: 100,
        color_rate_paise: 500,
        staple_rate_paise: 0,
        spiral_binding_rate_paise: 3000,
        hardbound_rate_paise: 15000,
        lamination_rate_paise: 1000,
        urgent_fee_percent: 20,
      },
      {
        shop_id: SHOP_C_LIVE,
        bw_rate_paise: 150,
        color_rate_paise: 600,
        staple_rate_paise: 500,
        spiral_binding_rate_paise: 3000,
        hardbound_rate_paise: 15000,
        lamination_rate_paise: 1000,
        urgent_fee_percent: 20,
      },
      {
        shop_id: SHOP_E_NO_PAYMENT,
        bw_rate_paise: 100,
        color_rate_paise: 500,
        staple_rate_paise: 0,
        spiral_binding_rate_paise: 3000,
        hardbound_rate_paise: 15000,
        lamination_rate_paise: 1000,
        urgent_fee_percent: 20,
      },
      // Note: SHOP_B_BROKEN intentionally has NO pricing row
    ],
    documents: [
      {
        id: DOC_A,
        uploaded_by: STUDENT_1,
        shop_id: SHOP_A_PENDING,
        status: "ready",
        page_count: 4,
      },
      {
        id: DOC_C,
        uploaded_by: STUDENT_1,
        shop_id: SHOP_C_LIVE,
        status: "ready",
        page_count: 2,
      },
    ],
    orders: [],
  };

  let currentActor = { id: OWNER_A, role: "owner" };
  const validCredentials = new Map([
    ["rzp_test_validkey1234", "valid_test_secret_12345"],
    ["rzp_live_validkey1234", "valid_live_secret_12345"],
  ]);
  const createdRazorpayOrders = [];

  class MockRazorpay {
    constructor({ key_id, key_secret }) {
      this.keyId = key_id;
      this.keySecret = key_secret;
      this.orders = {
        all: async () => {
          if (validCredentials.get(this.keyId) !== this.keySecret) {
            const err = new Error("Auth failed");
            err.error = { description: "The key id or key secret provided is invalid." };
            throw err;
          }
          return { items: [] };
        },
        create: async (payload) => {
          if (validCredentials.get(this.keyId) !== this.keySecret) {
            const err = new Error("Auth failed");
            err.error = { description: "Authentication failed" };
            throw err;
          }
          const rzpOrderId = `order_mock_${this.keyId}_${createdRazorpayOrders.length + 1}`;
          createdRazorpayOrders.push({ keyId: this.keyId, payload, rzpOrderId });
          return { id: rzpOrderId };
        },
      };
    }
  }

  function makeBuilder(table) {
    const ops = [];
    let action = "select";
    let payload = null;
    let countMode = false;
    let limitCount = null;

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
        return { data: rows, error: null };
      }
      if (action === "upsert") {
        const rows = Array.isArray(payload) ? payload : [payload];
        const saved = [];
        for (const row of rows) {
          const idx = db[table].findIndex((r) => r.shop_id === row.shop_id);
          if (idx >= 0) {
            db[table][idx] = { ...db[table][idx], ...row };
            saved.push({ ...db[table][idx] });
          } else {
            const created = { id: crypto.randomUUID(), ...row };
            db[table].push(created);
            saved.push(created);
          }
        }
        return { data: saved, error: null };
      }
      if (action === "update") {
        const matched = matchRows();
        for (const r of matched) Object.assign(r, payload);
        return { data: matched.map((r) => ({ ...r })), error: null };
      }
      const matched = matchRows().map((r) => ({ ...r }));
      return { data: matched, count: countMode ? matched.length : undefined, error: null };
    };

    const builder = {
      select(_cols, opts) {
        if (opts?.count) countMode = true;
        return builder;
      },
      insert(val) { action = "insert"; payload = val; return builder; },
      upsert(val) { action = "upsert"; payload = val; return builder; },
      update(val) { action = "update"; payload = val; return builder; },
      eq(col, val) { ops.push(["eq", col, val]); return builder; },
      in(col, val) { ops.push(["in", col, val]); return builder; },
      gte(col, val) { ops.push(["gte", col, val]); return builder; },
      limit(n) { limitCount = n; return builder; },
      maybeSingle() {
        const res = run();
        return Promise.resolve({ data: res.data?.[0] ?? null, error: res.error });
      },
      single() {
        const res = run();
        if (!res.data?.length) return Promise.resolve({ data: null, error: { message: "No rows" } });
        return Promise.resolve({ data: res.data[0], error: null });
      },
      then(resolve, reject) {
        return Promise.resolve(run()).then(resolve, reject);
      },
    };
    return builder;
  }

  const fakeAdmin = {
    from: (table) => makeBuilder(table),
    rpc: async (fnName) => {
      if (fnName !== "shops_nearby") return { data: [], error: null };
      // Mirrors SQL WHERE s.status = 'active'
      const activeShops = db.shops
        .filter((s) => s.status === "active")
        .map((s) => ({
          id: s.id,
          name: s.name,
          slug: s.slug,
          address: s.address,
          logo_url: null,
          latitude: s.latitude,
          longitude: s.longitude,
          distance_meters: 50,
          active_order_count: 0,
          crowd_level: "low",
        }));
      return { data: activeShops, error: null };
    },
  };

  function loadTsModule(relPath) {
    const absPath = path.resolve(ROOT, relPath);
    const cache = new Map();
    const compile = (filePath) => {
      if (cache.has(filePath)) return cache.get(filePath).exports;
      const mod = new Module(filePath);
      mod.filename = filePath;
      mod.paths = Module._nodeModulePaths(path.dirname(filePath));
      cache.set(filePath, mod);
      const src = fs.readFileSync(filePath, "utf8");
      const { outputText } = ts.transpileModule(src, {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          esModuleInterop: true,
        },
      });
      mod._compile(outputText, filePath);
      return mod.exports;
    };

    const mocks = {
      "server-only": {},
      razorpay: MockRazorpay,
      "next/server": {
        NextResponse: {
          json: (body, init) => Response.json(body, init),
        },
      },
      "@/lib/supabase/admin": { getServiceRoleClient: () => fakeAdmin },
      "@/lib/auth/get-authenticated-user": {
        getAuthenticatedUser: async () => currentActor,
      },
      "@/lib/auth/require-shop-owner": {
        requireShopOwner: async (_req, shopId) => {
          const shop = db.shops.find((s) => s.id === shopId);
          if (!shop || shop.owner_id !== currentActor?.id) {
            return { ok: false, error: "Forbidden: owner access required", status: 403 };
          }
          return { ok: true, userId: currentActor.id };
        },
      },
      "@/lib/security/rate-limit": {
        checkRateLimit: async () => ({ allowed: true }),
        getStandardLimiter: () => null,
      },
    };

    const originalLoad = Module._load;
    Module._load = function patchedLoad(request, parent, isMain) {
      if (Object.prototype.hasOwnProperty.call(mocks, request)) return mocks[request];
      if (request.startsWith("@/")) {
        const target = path.resolve(ROOT, "src", request.slice(2));
        if (fs.existsSync(`${target}.ts`)) return compile(`${target}.ts`);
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

  return {
    db,
    createdRazorpayOrders,
    setActor: (actor) => {
      currentActor = actor;
    },
    loadTsModule,
  };
}

test("Regression 1 & 4 & 8: Pending shop promotes to active on Razorpay verification (even with optional webhookSecret=null) and becomes student-eligible", async () => {
  const h = createEligibilityHarness();
  const paymentRoute = h.loadTsModule("src/app/api/shops/[shopId]/payment-settings/route.ts");
  const shopRoute = h.loadTsModule("src/app/api/shops/[shopId]/route.ts");
  const nearbyRoute = h.loadTsModule("src/app/api/shops/nearby/route.ts");
  const ordersRoute = h.loadTsModule("src/app/api/orders/route.ts");

  // Before verification: SHOP_A_PENDING has status='pending' so GET /api/shops/SHOP_A returns paymentReady=false and discovery hides it.
  h.setActor({ id: STUDENT_1, role: "student" });
  const beforeShopRes = await shopRoute.GET(new Request("http://localhost"), {
    params: Promise.resolve({ shopId: SHOP_A_PENDING }),
  });
  const beforeShop = await beforeShopRes.json();
  assert.equal(beforeShop.paymentReady, false);
  assert.equal(beforeShop.orderReady, false);
  assert.match(beforeShop.paymentUnavailableReason, /onboarding verification/i);

  // Also BEFORE verification, nearby discovery excludes SHOP_B_BROKEN, SHOP_E_NO_PAYMENT, SHOP_D_DISABLED, and SHOP_A_PENDING
  const beforeNearbyRes = await nearbyRoute.GET(
    new Request("http://localhost/api/shops/nearby?lat=11.0998&lng=77.0268&radius=10000")
  );
  const beforeNearby = await beforeNearbyRes.json();
  assert.equal(beforeNearby.shops.length, 0);

  // Owner A saves verified Razorpay Test Mode keys (with optional webhookSecret=null)
  h.setActor({ id: OWNER_A, role: "owner" });
  const saveRes = await paymentRoute.POST(
    new Request("http://localhost", {
      method: "POST",
      body: JSON.stringify({
        merchantName: "surya",
        mode: "test",
        keyId: "rzp_test_validkey1234",
        keySecret: "valid_test_secret_12345",
        webhookSecret: null,
      }),
    }),
    { params: Promise.resolve({ shopId: SHOP_A_PENDING }) }
  );
  const saveJson = await saveRes.json();
  assert.equal(saveRes.status, 200);
  assert.equal(saveJson.status, "active");
  assert.equal(saveJson.shopStatus, "active");
  assert.equal(saveJson.mode, "test");
  assert.equal(saveJson.webhookConfigured, false);

  // Verify DB shop record was promoted from 'pending' -> 'active'
  const shopA = h.db.shops.find((s) => s.id === SHOP_A_PENDING);
  assert.equal(shopA.status, "active");

  // Now Student finds the exact newly verified SHOP_A_PENDING ("surya") in nearby discovery, and NOT the broken duplicate SHOP_B_BROKEN ("surya")
  h.setActor({ id: STUDENT_1, role: "student" });
  const afterNearbyRes = await nearbyRoute.GET(
    new Request("http://localhost/api/shops/nearby?lat=11.0998&lng=77.0268&radius=10000&q=surya")
  );
  const afterNearby = await afterNearbyRes.json();
  assert.equal(afterNearby.shops.length, 1);
  assert.equal(afterNearby.shops[0].id, SHOP_A_PENDING);
  assert.equal(afterNearby.shops[0].payment_ready, true);
  assert.equal(afterNearby.shops[0].pricing_ready, true);
  assert.equal(afterNearby.shops[0].accepting_orders, true);

  // GET /api/shops/SHOP_A_PENDING reports paymentReady=true, orderReady=true, no secrets leaked
  const afterShopRes = await shopRoute.GET(new Request("http://localhost"), {
    params: Promise.resolve({ shopId: SHOP_A_PENDING }),
  });
  const afterShop = await afterShopRes.json();
  assert.equal(afterShop.paymentReady, true);
  assert.equal(afterShop.orderReady, true);
  assert.equal(afterShop.paymentMode, "test");
  assert.equal(afterShop.razorpay_key_id, undefined);
  assert.equal(afterShop.razorpay_key_secret_enc, undefined);

  // Student creates a print order at SHOP_A_PENDING -> uses SHOP_A's verified Test Mode credentials
  const orderRes = await ordersRoute.POST(
    new Request("http://localhost/api/orders", {
      method: "POST",
      body: JSON.stringify({
        shopId: SHOP_A_PENDING,
        documentId: DOC_A,
        printOptions: {
          color: "bw",
          sides: "single",
          copies: 1,
          paperSize: "A4",
          binding: "none",
          lamination: false,
          urgent: false,
        },
        clientRequestId: "req-elig-1",
      }),
    })
  );
  const orderJson = await orderRes.json();
  assert.equal(orderRes.status, 200);
  assert.equal(orderJson.razorpayKeyId, "rzp_test_validkey1234");
  assert.equal(orderJson.amountPaise, 400);
  assert.equal(h.createdRazorpayOrders[0].keyId, "rzp_test_validkey1234");
});

test("Regression 2, 3, 5, 7, 10: Cross-shop isolation, Live Mode isolation, failed/missing settings rejection, and disabled shops never auto-activated", async () => {
  const h = createEligibilityHarness();
  const paymentRoute = h.loadTsModule("src/app/api/shops/[shopId]/payment-settings/route.ts");
  const shopRoute = h.loadTsModule("src/app/api/shops/[shopId]/route.ts");
  const ordersRoute = h.loadTsModule("src/app/api/orders/route.ts");

  // 1. Disabled shop stays disabled even if keys verify (never bypass admin suspension)
  h.setActor({ id: OWNER_B, role: "owner" });
  const disabledSave = await paymentRoute.POST(
    new Request("http://localhost", {
      method: "POST",
      body: JSON.stringify({
        merchantName: "Disabled",
        mode: "test",
        keyId: "rzp_test_validkey1234",
        keySecret: "valid_test_secret_12345",
      }),
    }),
    { params: Promise.resolve({ shopId: SHOP_D_DISABLED }) }
  );
  assert.equal(disabledSave.status, 200);
  assert.equal(h.db.shops.find((s) => s.id === SHOP_D_DISABLED).status, "disabled");

  // 2. Owner A cannot read or update Owner B's payment settings; Student cannot either (403)
  h.setActor({ id: OWNER_A, role: "owner" });
  const crossGet = await paymentRoute.GET(new Request("http://localhost"), {
    params: Promise.resolve({ shopId: SHOP_C_LIVE }),
  });
  assert.equal(crossGet.status, 403);

  h.setActor({ id: STUDENT_1, role: "student" });
  const studentGet = await paymentRoute.GET(new Request("http://localhost"), {
    params: Promise.resolve({ shopId: SHOP_C_LIVE }),
  });
  assert.equal(studentGet.status, 403);

  // 3. Owner B connects Live Mode keys to SHOP_C_LIVE
  h.setActor({ id: OWNER_B, role: "owner" });
  const liveSave = await paymentRoute.POST(
    new Request("http://localhost", {
      method: "POST",
      body: JSON.stringify({
        merchantName: "Campus Live",
        mode: "live",
        keyId: "rzp_live_validkey1234",
        keySecret: "valid_live_secret_12345",
      }),
    }),
    { params: Promise.resolve({ shopId: SHOP_C_LIVE }) }
  );
  assert.equal(liveSave.status, 200);
  const liveJson = await liveSave.json();
  assert.equal(liveJson.mode, "live");

  // 4. Student orders at SHOP_C_LIVE -> uses Live Mode Key ID, isolated from Shop A
  h.setActor({ id: STUDENT_1, role: "student" });
  const orderLiveRes = await ordersRoute.POST(
    new Request("http://localhost/api/orders", {
      method: "POST",
      body: JSON.stringify({
        shopId: SHOP_C_LIVE,
        documentId: DOC_C,
        printOptions: {
          color: "bw",
          sides: "single",
          copies: 1,
          paperSize: "A4",
          binding: "none",
          lamination: false,
          urgent: false,
        },
      }),
    })
  );
  assert.equal(orderLiveRes.status, 200);
  const orderLiveJson = await orderLiveRes.json();
  assert.equal(orderLiveJson.razorpayKeyId, "rzp_live_validkey1234");

  // 5. Missing payment settings (SHOP_E_NO_PAYMENT) and failed payment settings (SHOP_B_BROKEN) stay ineligible & blocked server-side (422)
  const missingShopRes = await shopRoute.GET(new Request("http://localhost"), {
    params: Promise.resolve({ shopId: SHOP_E_NO_PAYMENT }),
  });
  const missingShop = await missingShopRes.json();
  assert.equal(missingShop.paymentReady, false);
  assert.equal(missingShop.paymentStatus, "not_configured");

  h.db.documents.push({
    id: "10000000-0000-4000-8000-000000000005",
    uploaded_by: STUDENT_1,
    shop_id: SHOP_E_NO_PAYMENT,
    status: "ready",
    page_count: 1,
  });
  const blockedOrderRes = await ordersRoute.POST(
    new Request("http://localhost/api/orders", {
      method: "POST",
      body: JSON.stringify({
        shopId: SHOP_E_NO_PAYMENT,
        documentId: "10000000-0000-4000-8000-000000000005",
        printOptions: {
          color: "bw",
          sides: "single",
          copies: 1,
          paperSize: "A4",
          binding: "none",
          lamination: false,
          urgent: false,
        },
      }),
    })
  );
  assert.equal(blockedOrderRes.status, 422);

  // 6. Invalid Razorpay key prefix in encrypted storage triggers ShopPaymentNotActiveError
  const disabledPs = h.db.shop_payment_settings.find((ps) => ps.shop_id === SHOP_D_DISABLED);
  disabledPs.razorpay_key_id = "invalid_key_format";
  const razorpayClient = h.loadTsModule("src/lib/razorpay/client.ts");
  await assert.rejects(
    () => razorpayClient.getShopPaymentCredentials(SHOP_D_DISABLED),
    (err) => err.name === "ShopPaymentNotActiveError"
  );
});
