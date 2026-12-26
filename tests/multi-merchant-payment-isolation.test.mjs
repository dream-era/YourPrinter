import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import Module from "node:module";
import ts from "typescript";

const ROOT = process.cwd();

const OWNER_A_ID = "11111111-1111-4111-8111-111111111111";
const OWNER_B_ID = "22222222-2222-4222-8222-222222222222";
const STAFF_A_ID = "33333333-3333-4333-8333-333333333333";
const STUDENT_1_ID = "44444444-4444-4444-8444-444444444444";
const STUDENT_2_ID = "55555555-5555-4555-8555-555555555555";

const SHOP_A_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SHOP_B_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const DOC_A_ID = "d0ca0000-0000-4000-8000-000000000001";
const DOC_B_ID = "d0cb0000-0000-4000-8000-000000000002";

const PRIMARY_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const ROTATED_KEY = "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";
process.env.ENCRYPTION_KEY = PRIMARY_KEY;

function createMultiMerchantHarness() {
  const db = {
    profiles: [
      { id: OWNER_A_ID, role: "owner", full_name: "Owner Alpha", phone: "9000000001" },
      { id: OWNER_B_ID, role: "owner", full_name: "Owner Beta", phone: "9000000002" },
      { id: STAFF_A_ID, role: "staff", full_name: "Staff Alpha", phone: "9000000003" },
      { id: STUDENT_1_ID, role: "student", full_name: "Student One", phone: "9000000004" },
      { id: STUDENT_2_ID, role: "student", full_name: "Student Two", phone: "9000000005" },
    ],
    shops: [
      { id: SHOP_A_ID, owner_id: OWNER_A_ID, name: "Shop Alpha Print", status: "active", autoprint_enabled: false },
      { id: SHOP_B_ID, owner_id: OWNER_B_ID, name: "Shop Beta Print", status: "active", autoprint_enabled: false },
    ],
    shop_staff: [
      { id: "st-a-1", shop_id: SHOP_A_ID, user_id: STAFF_A_ID, active: true, role: "manager" },
    ],
    pricing: [
      {
        id: "pr-a",
        shop_id: SHOP_A_ID,
        bw_rate_paise: 200,
        color_rate_paise: 500,
        staple_rate_paise: 0,
        spiral_binding_rate_paise: 3000,
        hardbound_rate_paise: 8000,
        lamination_rate_paise: 2000,
        urgent_fee_percent: 0,
        config: {},
      },
      {
        id: "pr-b",
        shop_id: SHOP_B_ID,
        bw_rate_paise: 300,
        color_rate_paise: 800,
        staple_rate_paise: 0,
        spiral_binding_rate_paise: 4000,
        hardbound_rate_paise: 9000,
        lamination_rate_paise: 2500,
        urgent_fee_percent: 0,
        config: {},
      },
    ],
    shop_payment_settings: [],
    documents: [
      {
        id: DOC_A_ID,
        shop_id: SHOP_A_ID,
        uploaded_by: STUDENT_1_ID,
        original_filename: "alpha-notes.pdf",
        page_count: 5,
        status: "ready",
        mime_type: "application/pdf",
      },
      {
        id: DOC_B_ID,
        shop_id: SHOP_B_ID,
        uploaded_by: STUDENT_2_ID,
        original_filename: "beta-notes.pdf",
        page_count: 4,
        status: "ready",
        mime_type: "application/pdf",
      },
    ],
    orders: [],
    order_status_history: [],
    platform_commission_ledger: [],
    razorpay_webhook_events: [],
    notifications: [],
    push_subscriptions: [],
    notification_preferences: [],
    print_jobs: [],
  };

  let activeActorId = OWNER_A_ID;
  const setActor = (id) => {
    activeActorId = id;
  };

  // Valid merchant credentials keyed cleanly by Key ID
  const validCredentials = new Map([
    ["rzp_test_shopAkey01", "shopA_test_secret_12345"],
    ["rzp_test_shopArot02", "shopA_rotated_secret_99"],
    ["rzp_live_shopBkey01", "shopB_live_secret_67890"],
  ]);

  // Track every Razorpay SDK order creation and payment fetch with its merchant keyId
  const sdkOrderCreates = [];
  const sdkPaymentFetches = [];
  const paymentOverrides = new Map();

  class MockRazorpay {
    constructor({ key_id, key_secret }) {
      this.keyId = key_id;
      this.keySecret = key_secret;
      this.orders = {
        all: async () => {
          if (validCredentials.get(this.keyId) !== this.keySecret) {
            const err = new Error("Authentication failed");
            err.error = { description: "Invalid Razorpay key credentials" };
            throw err;
          }
          return { items: [] };
        },
        create: async (payload) => {
          if (validCredentials.get(this.keyId) !== this.keySecret) {
            throw new Error("Authentication failed");
          }
          // Simulate brief async delay to prove concurrent isolation
          await new Promise((r) => setTimeout(r, 10));
          const rzpOrderId = `order_${this.keyId}_${sdkOrderCreates.length + 1}`;
          sdkOrderCreates.push({ keyId: this.keyId, keySecret: this.keySecret, payload, rzpOrderId });
          return { id: rzpOrderId, amount: payload.amount, currency: payload.currency };
        },
      };
      this.payments = {
        fetch: async (paymentId) => {
          sdkPaymentFetches.push({ keyId: this.keyId, paymentId });
          if (paymentOverrides.has(paymentId)) {
            return paymentOverrides.get(paymentId);
          }
          const matching = db.orders.find((o) => o.id && (o.razorpay_payment_id === paymentId || o.status === "pending_payment"));
          return {
            id: paymentId,
            entity: "payment",
            status: "captured",
            currency: "INR",
            amount: matching?.amount_paise ?? 1000,
            order_id: matching?.razorpay_order_id ?? null,
          };
        },
      };
    }
  }

  function makeBuilder(table) {
    const ops = [];
    let action = "select";
    let payload = null;

    const matchRows = () =>
      (db[table] || []).filter((row) =>
        ops.every(([op, col, val]) => {
          if (op === "eq") return row[col] === val;
          if (op === "in") return Array.isArray(val) && val.includes(row[col]);
          if (op === "is") return val === null ? row[col] == null : row[col] === val;
          return true;
        })
      );

    const run = () => {
      if (action === "insert") {
        const inputRows = Array.isArray(payload) ? payload : [payload];
        for (const r of inputRows) {
          if (table === "razorpay_webhook_events") {
            const dup = db[table].find(
              (ev) => ev.shop_id === r.shop_id && ev.event_id === r.event_id
            );
            if (dup) {
              return { data: null, error: { code: "23505", message: "duplicate key" } };
            }
          }
          if (table === "orders" && r.client_request_id) {
            const dup = db.orders.find(
              (o) => o.student_id === r.student_id && o.client_request_id === r.client_request_id
            );
            if (dup) {
              return { data: null, error: { code: "23505", message: "duplicate key" } };
            }
          }
        }
        const rows = inputRows.map((r) => ({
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
      if (action === "delete") {
        const matchedSet = new Set(matchRows());
        const removed = db[table].filter((r) => matchedSet.has(r));
        db[table] = db[table].filter((r) => !matchedSet.has(r));
        return { data: removed, error: null };
      }
      return { data: matchRows().map((r) => ({ ...r })), error: null };
    };

    const builder = {
      select() { return builder; },
      insert(val) { action = "insert"; payload = val; return builder; },
      upsert(val) { action = "upsert"; payload = val; return builder; },
      update(val) { action = "update"; payload = val; return builder; },
      delete() { action = "delete"; return builder; },
      eq(col, val) { ops.push(["eq", col, val]); return builder; },
      in(col, val) { ops.push(["in", col, val]); return builder; },
      is(col, val) { ops.push(["is", col, val]); return builder; },
      order() { return builder; },
      limit() { return builder; },
      maybeSingle() {
        const res = run();
        return Promise.resolve({ data: res.data?.[0] ?? null, error: res.error });
      },
      single() {
        const res = run();
        if (res.error) return Promise.resolve({ data: null, error: res.error });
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
    from: (t) => makeBuilder(t),
    rpc: async () => ({ data: null, error: { code: "PGRST202", message: "No RPC in mock" } }),
    auth: { admin: { getUserById: async () => ({ data: { user: null } }) } },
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
      "next/server": {
        NextResponse: {
          json: (body, init) => Response.json(body, init),
        },
      },
      razorpay: MockRazorpay,
      "@/lib/supabase/admin": { getServiceRoleClient: () => fakeAdmin },
      "@/lib/supabase/server": { getServiceRoleClient: () => fakeAdmin },
      "@/lib/auth/require-shop-owner": {
        requireShopOwner: async (req, shopId) => {
          const actor = req?.headers?.get("x-test-actor") || activeActorId;
          const shop = db.shops.find((s) => s.id === shopId);
          if (!shop) return { ok: false, status: 404, error: "Shop not found" };
          if (shop.owner_id !== actor) {
            return { ok: false, status: 403, error: "You do not own this shop" };
          }
          return { ok: true, userId: actor };
        },
      },
      "@/lib/auth/get-authenticated-user": {
        getAuthenticatedUser: async (req) => {
          const actor = req?.headers?.get("x-test-actor") || activeActorId;
          const p = db.profiles.find((u) => u.id === actor);
          return p ? { id: p.id, role: p.role } : null;
        },
      },
      "@/lib/security/rate-limit": {
        checkRateLimit: async () => ({ allowed: true, remaining: 10, resetAt: Date.now() + 60000 }),
        getStrictLimiter: () => null,
        getStandardLimiter: () => null,
      },
      "@/lib/async/after": {
        runAfter: async (fn) => {
          await fn();
        },
      },
      "@/lib/notifications/email": { isSyntheticEmail: () => false, sendEmail: async () => {} },
      "@/lib/notifications/sms": { toE164India: (p) => p, sendSms: async () => {} },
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

  return { db, setActor, sdkOrderCreates, sdkPaymentFetches, paymentOverrides, loadTsModule };
}

function hmacHex(secret, payload) {
  return crypto.createHmac("sha256", secret).update(payload).digest("hex");
}

test("Multi-merchant isolation: 15-point cross-shop, checkout, verification, webhook, key rotation & UI audit", async () => {
  const h = createMultiMerchantHarness();
  const paymentSettingsRoute = h.loadTsModule("src/app/api/shops/[shopId]/payment-settings/route.ts");
  const ordersRoute = h.loadTsModule("src/app/api/orders/route.ts");
  const verifyRoute = h.loadTsModule("src/app/api/payments/verify/route.ts");
  const webhookRoute = h.loadTsModule("src/app/api/webhooks/razorpay/[shopId]/route.ts");
  const encMod = h.loadTsModule("src/lib/security/encryption.ts");

  // Setup Shop A (Test Mode) as Owner A
  h.setActor(OWNER_A_ID);
  const setupARes = await paymentSettingsRoute.POST(
    new Request(`http://localhost/api/shops/${SHOP_A_ID}/payment-settings`, {
      method: "POST",
      body: JSON.stringify({
        merchantName: "Shop Alpha Print",
        mode: "test",
        keyId: "rzp_test_shopAkey01",
        keySecret: "shopA_test_secret_12345",
        webhookSecret: "whsec_shopA_secret_111",
      }),
    }),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal(setupARes.status, 200);

  // Setup Shop B (Live Mode) as Owner B
  h.setActor(OWNER_B_ID);
  const setupBRes = await paymentSettingsRoute.POST(
    new Request(`http://localhost/api/shops/${SHOP_B_ID}/payment-settings`, {
      method: "POST",
      body: JSON.stringify({
        merchantName: "Shop Beta Print",
        mode: "live",
        keyId: "rzp_live_shopBkey01",
        keySecret: "shopB_live_secret_67890",
        webhookSecret: "whsec_shopB_secret_222",
      }),
    }),
    { params: Promise.resolve({ shopId: SHOP_B_ID }) }
  );
  assert.equal(setupBRes.status, 200);

  // 1 & 2. Cross-shop & staff credential isolation
  h.setActor(OWNER_A_ID);
  const ownerAReadsB = await paymentSettingsRoute.GET(
    new Request(`http://localhost/api/shops/${SHOP_B_ID}/payment-settings`),
    { params: Promise.resolve({ shopId: SHOP_B_ID }) }
  );
  assert.equal(ownerAReadsB.status, 403);

  const ownerAUpdatesB = await paymentSettingsRoute.PATCH(
    new Request(`http://localhost/api/shops/${SHOP_B_ID}/payment-settings`, {
      method: "PATCH",
      body: JSON.stringify({ action: "disable" }),
    }),
    { params: Promise.resolve({ shopId: SHOP_B_ID }) }
  );
  assert.equal(ownerAUpdatesB.status, 403);

  h.setActor(STAFF_A_ID);
  const staffReadsA = await paymentSettingsRoute.GET(
    new Request(`http://localhost/api/shops/${SHOP_A_ID}/payment-settings`),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal(staffReadsA.status, 403);

  // Masked Key ID in authorized GET, zero secrets returned
  h.setActor(OWNER_A_ID);
  const ownerAReadsA = await paymentSettingsRoute.GET(
    new Request(`http://localhost/api/shops/${SHOP_A_ID}/payment-settings`),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  const ownerAJson = await ownerAReadsA.json();
  assert.equal(ownerAReadsA.status, 200);
  assert.equal(ownerAJson.maskedKeyId, "rzp_test_••••ey01");
  assert.equal(JSON.stringify(ownerAJson).includes("shopA_test_secret"), false);
  assert.equal(JSON.stringify(ownerAJson).includes("whsec_shopA"), false);

  // 3. Student cannot submit merchant credentials in POST /api/orders
  h.setActor(STUDENT_1_ID);
  const injectCredRes = await ordersRoute.POST(
    new Request("http://localhost/api/orders", {
      method: "POST",
      body: JSON.stringify({
        shopId: SHOP_A_ID,
        documentId: DOC_A_ID,
        razorpayKeyId: "rzp_live_shopBkey01",
        keySecret: "shopB_live_secret_67890",
        printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none" },
      }),
    })
  );
  assert.equal(injectCredRes.status, 400);

  // 4, 5 & 13. Orders use selected shop's credentials concurrently without mixing Test vs Live Mode
  const [orderARes, orderBRes] = await Promise.all([
    ordersRoute.POST(
      new Request("http://localhost/api/orders", {
        method: "POST",
        headers: { "x-test-actor": STUDENT_1_ID },
        body: JSON.stringify({
          shopId: SHOP_A_ID,
          documentId: DOC_A_ID,
          clientRequestId: "req-a-1",
          printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none" },
        }),
      })
    ),
    ordersRoute.POST(
      new Request("http://localhost/api/orders", {
        method: "POST",
        headers: { "x-test-actor": STUDENT_2_ID },
        body: JSON.stringify({
          shopId: SHOP_B_ID,
          documentId: DOC_B_ID,
          clientRequestId: "req-b-1",
          printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none" },
        }),
      })
    ),
  ]);
  assert.equal(orderARes.status, 200);
  assert.equal(orderBRes.status, 200);
  const orderA = await orderARes.json();
  const orderB = await orderBRes.json();

  // Shop A: 5 pages * 200 = 1000 + 2% (20) = 1020 paise, Test Mode Key A
  // Shop B: 4 pages * 300 = 1200 + 2% (24) = 1224 paise, Live Mode Key B
  assert.equal(orderA.amountPaise, 1020);
  assert.equal(orderA.razorpayKeyId, "rzp_test_shopAkey01");
  assert.equal(orderB.amountPaise, 1224);
  assert.equal(orderB.razorpayKeyId, "rzp_live_shopBkey01");

  // 6 & 7. Shop A webhook cannot update Shop B order, and invalid webhook signatures are rejected
  const orderBWebhookPayload = JSON.stringify({
    event: "payment.captured",
    payload: {
      payment: {
        entity: {
          id: "pay_cross_1",
          order_id: orderB.razorpayOrderId,
          status: "captured",
          currency: "INR",
          amount: orderB.amountPaise,
        },
      },
    },
  });
  const badSigRes = await webhookRoute.POST(
    new Request(`http://localhost/api/webhooks/razorpay/${SHOP_B_ID}`, {
      method: "POST",
      headers: {
        "x-razorpay-signature": hmacHex("whsec_shopA_secret_111", orderBWebhookPayload),
        "x-razorpay-event-id": "evt_cross_sig",
      },
      body: orderBWebhookPayload,
    }),
    { params: Promise.resolve({ shopId: SHOP_B_ID }) }
  );
  assert.equal(badSigRes.status, 400);

  // Even when signed validly by Shop A, Shop A's endpoint cannot mark Shop B's order paid
  const crossShopWhRes = await webhookRoute.POST(
    new Request(`http://localhost/api/webhooks/razorpay/${SHOP_A_ID}`, {
      method: "POST",
      headers: {
        "x-razorpay-signature": hmacHex("whsec_shopA_secret_111", orderBWebhookPayload),
        "x-razorpay-event-id": "evt_cross_shop",
      },
      body: orderBWebhookPayload,
    }),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal(crossShopWhRes.status, 200);
  assert.equal(h.db.orders.find((o) => o.id === orderB.orderId).status, "pending_payment");

  // 8 & 9. Incorrect amount & uncaptured payment rejected during verify
  h.setActor(STUDENT_1_ID);
  h.paymentOverrides.set("pay_wrong_amt", {
    id: "pay_wrong_amt",
    status: "captured",
    currency: "INR",
    amount: 500, // expected 1000
    order_id: orderA.razorpayOrderId,
  });
  const wrongAmtRes = await verifyRoute.POST(
    new Request("http://localhost/api/payments/verify", {
      method: "POST",
      body: JSON.stringify({
        orderId: orderA.orderId,
        razorpayOrderId: orderA.razorpayOrderId,
        razorpayPaymentId: "pay_wrong_amt",
        razorpaySignature: hmacHex("shopA_test_secret_12345", `${orderA.razorpayOrderId}|pay_wrong_amt`),
      }),
    })
  );
  assert.equal(wrongAmtRes.status, 400);

  h.paymentOverrides.set("pay_uncaptured", {
    id: "pay_uncaptured",
    status: "authorized",
    currency: "INR",
    amount: 1000,
    order_id: orderA.razorpayOrderId,
  });
  const uncapturedRes = await verifyRoute.POST(
    new Request("http://localhost/api/payments/verify", {
      method: "POST",
      body: JSON.stringify({
        orderId: orderA.orderId,
        razorpayOrderId: orderA.razorpayOrderId,
        razorpayPaymentId: "pay_uncaptured",
        razorpaySignature: hmacHex("shopA_test_secret_12345", `${orderA.razorpayOrderId}|pay_uncaptured`),
      }),
    })
  );
  assert.equal(uncapturedRes.status, 402);

  // 10. Duplicate webhook event ID replay is idempotent (only 1 paid transition & 1 commission entry)
  const validWhA = JSON.stringify({
    event: "payment.captured",
    payload: {
      payment: {
        entity: {
          id: "pay_shopA_ok_1",
          order_id: orderA.razorpayOrderId,
          status: "captured",
          currency: "INR",
          amount: 1020,
        },
      },
    },
  });
  const sigA = hmacHex("whsec_shopA_secret_111", validWhA);
  const wh1 = await webhookRoute.POST(
    new Request(`http://localhost/api/webhooks/razorpay/${SHOP_A_ID}`, {
      method: "POST",
      headers: { "x-razorpay-signature": sigA, "x-razorpay-event-id": "evt_shopA_1" },
      body: validWhA,
    }),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal((await wh1.json()).received, true);
  assert.equal(h.db.orders.find((o) => o.id === orderA.orderId).status, "accepted");
  assert.equal(h.db.platform_commission_ledger.filter((c) => c.order_id === orderA.orderId).length, 1);

  const whReplay = await webhookRoute.POST(
    new Request(`http://localhost/api/webhooks/razorpay/${SHOP_A_ID}`, {
      method: "POST",
      headers: { "x-razorpay-signature": sigA, "x-razorpay-event-id": "evt_shopA_1" },
      body: validWhA,
    }),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal((await whReplay.json()).duplicate, true);
  assert.equal(h.db.platform_commission_ledger.filter((c) => c.order_id === orderA.orderId).length, 1);

  // 11 & 12. Missing/invalid ENCRYPTION_KEY + planned key rotation (ENCRYPTION_KEY_PREVIOUS)
  const shopASecretPayload = (() => {
    const row = h.db.shop_payment_settings.find((r) => r.shop_id === SHOP_A_ID);
    return {
      ciphertext: row.razorpay_key_secret_enc,
      iv: row.razorpay_key_secret_iv,
      authTag: row.razorpay_key_secret_tag,
    };
  })();

  // Rotate primary key safely while keeping PRIMARY_KEY in ENCRYPTION_KEY_PREVIOUS
  process.env.ENCRYPTION_KEY = ROTATED_KEY;
  process.env.ENCRYPTION_KEY_PREVIOUS = PRIMARY_KEY;
  assert.equal(encMod.decryptSecret(shopASecretPayload), "shopA_test_secret_12345");

  // Removing ENCRYPTION_KEY_PREVIOUS produces safe HTTP 422 SecretDecryptionError on checkout
  delete process.env.ENCRYPTION_KEY_PREVIOUS;
  h.setActor(STUDENT_1_ID);
  const badKeyCheckout = await ordersRoute.POST(
    new Request("http://localhost/api/orders", {
      method: "POST",
      body: JSON.stringify({
        shopId: SHOP_A_ID,
        documentId: DOC_A_ID,
        clientRequestId: "req-a-badkey",
        printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none" },
      }),
    })
  );
  assert.equal(badKeyCheckout.status, 422);

  // Missing primary ENCRYPTION_KEY produces safe HTTP 500 without leaking secrets
  delete process.env.ENCRYPTION_KEY;
  const missingKeyCheckout = await ordersRoute.POST(
    new Request("http://localhost/api/orders", {
      method: "POST",
      body: JSON.stringify({
        shopId: SHOP_A_ID,
        documentId: DOC_A_ID,
        clientRequestId: "req-a-missingkey",
        printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none" },
      }),
    })
  );
  assert.equal(missingKeyCheckout.status, 500);
  const missingKeyBody = await missingKeyCheckout.json();
  assert.ok(missingKeyBody.error.includes("ENCRYPTION_KEY"));

  // Restore primary key
  process.env.ENCRYPTION_KEY = PRIMARY_KEY;

  // 14 & 15. Disabled shop payments block checkout without affecting Shop B; updating Shop A preserves Shop B
  h.setActor(OWNER_A_ID);
  const disableRes = await paymentSettingsRoute.PATCH(
    new Request(`http://localhost/api/shops/${SHOP_A_ID}/payment-settings`, {
      method: "PATCH",
      body: JSON.stringify({ action: "disable" }),
    }),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal((await disableRes.json()).status, "disabled");

  h.setActor(STUDENT_1_ID);
  const disabledCheckout = await ordersRoute.POST(
    new Request("http://localhost/api/orders", {
      method: "POST",
      body: JSON.stringify({
        shopId: SHOP_A_ID,
        documentId: DOC_A_ID,
        clientRequestId: "req-a-disabled",
        printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none" },
      }),
    })
  );
  assert.equal(disabledCheckout.status, 422);

  // Shop B remains unaffected and accepts orders from Student 2
  const shopBStillWorks = await ordersRoute.POST(
    new Request("http://localhost/api/orders", {
      method: "POST",
      headers: { "x-test-actor": STUDENT_2_ID },
      body: JSON.stringify({
        shopId: SHOP_B_ID,
        documentId: DOC_B_ID,
        clientRequestId: "req-b-still-ok",
        printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none" },
      }),
    })
  );
  assert.equal(shopBStillWorks.status, 200);

  // Owner A re-enables and rotates Shop A credentials; Shop B untouched
  h.setActor(OWNER_A_ID);
  const enableRes = await paymentSettingsRoute.PATCH(
    new Request(`http://localhost/api/shops/${SHOP_A_ID}/payment-settings`, {
      method: "PATCH",
      body: JSON.stringify({ action: "enable" }),
    }),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal((await enableRes.json()).status, "active");

  const rotateARes = await paymentSettingsRoute.POST(
    new Request(`http://localhost/api/shops/${SHOP_A_ID}/payment-settings`, {
      method: "POST",
      body: JSON.stringify({
        merchantName: "Shop Alpha Print",
        mode: "test",
        keyId: "rzp_test_shopArot02",
        keySecret: "shopA_rotated_secret_99",
        webhookSecret: "",
      }),
    }),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal(rotateARes.status, 200);

  const shopBRow = h.db.shop_payment_settings.find((r) => r.shop_id === SHOP_B_ID);
  assert.equal(shopBRow.razorpay_key_id, "rzp_live_shopBkey01");
  assert.equal(shopBRow.status, "active");
});
