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
const SHOP_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORDER_ID = "99999999-9999-4999-8999-999999999999";

process.env.ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function createPaymentSetupHarness() {
  const db = {
    profiles: [
      { id: OWNER_ID, role: "owner", full_name: "Shop Owner" },
      { id: STUDENT_ID, role: "student", full_name: "Student A" },
    ],
    shops: [{ id: SHOP_ID, owner_id: OWNER_ID, name: "Campus Print", status: "active", autoprint_enabled: false }],
    shop_staff: [],
    shop_payment_settings: [],
    documents: [{ id: "doc-1", shop_id: SHOP_ID, student_id: STUDENT_ID, original_filename: "notes.pdf", page_count: 10 }],
    orders: [
      {
        id: ORDER_ID,
        order_number: "YP-TEST01",
        shop_id: SHOP_ID,
        student_id: STUDENT_ID,
        document_id: "doc-1",
        status: "pending_payment",
        amount_paise: 2500,
        razorpay_order_id: "order_rzp_test_1",
        razorpay_payment_id: null,
        print_options: { color: "bw", sides: "single", copies: 1 },
      },
    ],
    order_status_history: [],
    platform_commission_ledger: [],
    notifications: [],
    push_subscriptions: [],
    notification_preferences: [],
  };

  let authOwnerOk = true;
  let currentStudent = { id: STUDENT_ID };
  const validCredentials = new Map([
    ["rzp_test_validkey1234", "valid_test_secret_12345"],
    ["rzp_live_validkey1234", "valid_live_secret_12345"],
    ["rzp_test_rotated12345", "rotated_secret_1234567"],
  ]);

  class MockRazorpay {
    constructor({ key_id, key_secret }) {
      this.keyId = key_id;
      this.keySecret = key_secret;
      this.orders = {
        all: async () => {
          if (validCredentials.get(this.keyId) !== this.keySecret) {
            const err = new Error("Authentication failed");
            err.error = { description: "The key id or key secret provided is invalid." };
            throw err;
          }
          return { items: [] };
        },
        create: async () => {
          if (validCredentials.get(this.keyId) !== this.keySecret) {
            throw new Error("Authentication failed");
          }
          return { id: "order_verify_check" };
        },
      };
      this.payments = {
        fetch: async (paymentId) => {
          const matching = db.orders.find(
            (o) =>
              o.razorpay_order_id &&
              (o.razorpay_payment_id === paymentId || o.status === "pending_payment")
          );
          return {
            id: paymentId,
            entity: "payment",
            status: "captured",
            currency: "INR",
            amount: matching?.amount_paise ?? 2500,
            order_id: matching?.razorpay_order_id ?? "order_rzp_test_1",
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
        ops.every(([op, col, val]) => (op === "eq" ? row[col] === val : true))
      );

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
      return { data: matchRows().map((r) => ({ ...r })), error: null };
    };

    const builder = {
      select() { return builder; },
      insert(val) { action = "insert"; payload = val; return builder; },
      upsert(val) { action = "upsert"; payload = val; return builder; },
      update(val) { action = "update"; payload = val; return builder; },
      eq(col, val) { ops.push(["eq", col, val]); return builder; },
      is() { return builder; },
      order() { return builder; },
      limit() { return builder; },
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
    from: (t) => makeBuilder(t),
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
        requireShopOwner: async () =>
          authOwnerOk
            ? { ok: true, userId: OWNER_ID, shopId: SHOP_ID }
            : { ok: false, status: 403, error: "Forbidden" },
      },
      "@/lib/auth/get-authenticated-user": {
        getAuthenticatedUser: async () => currentStudent,
      },
      "@/lib/security/rate-limit": {
        checkRateLimit: async () => ({ allowed: true, remaining: 10, resetAt: Date.now() + 60000 }),
        getStrictLimiter: () => null,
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

  return { db, loadTsModule };
}

test("Test 1, 3, 6: Valid Test Mode credentials with missing or empty webhookSecret normalize to null and activate", async () => {
  const h = createPaymentSetupHarness();
  const route = h.loadTsModule("src/app/api/shops/[shopId]/payment-settings/route.ts");
  const razorpayClient = h.loadTsModule("src/lib/razorpay/client.ts");

  // Empty string webhookSecret (reproduces original bug scenario)
  const res1 = await route.POST(
    new Request("http://localhost/api/shops/x/payment-settings", {
      method: "POST",
      body: JSON.stringify({
        merchantName: "Campus Print",
        mode: "test",
        keyId: "rzp_test_validkey1234",
        keySecret: "valid_test_secret_12345",
        webhookSecret: "",
      }),
    }),
    { params: Promise.resolve({ shopId: SHOP_ID }) }
  );
  const j1 = await res1.json();
  assert.equal(res1.status, 200);
  assert.equal(j1.status, "active");
  assert.equal(j1.mode, "test");
  assert.equal(j1.webhookConfigured, false);
  assert.ok(j1.note.includes("Webhook secret is missing"));

  // Missing webhookSecret key entirely
  const res2 = await route.POST(
    new Request("http://localhost/api/shops/x/payment-settings", {
      method: "POST",
      body: JSON.stringify({
        merchantName: "Campus Print",
        mode: "test",
        keyId: "rzp_test_validkey1234",
        keySecret: "valid_test_secret_12345",
      }),
    }),
    { params: Promise.resolve({ shopId: SHOP_ID }) }
  );
  assert.equal(res2.status, 200);

  // Stored DB columns for webhook are null & decrypt works cleanly
  const creds = await razorpayClient.getShopPaymentCredentials(SHOP_ID);
  assert.equal(creds.keyId, "rzp_test_validkey1234");
  assert.equal(creds.keySecret, "valid_test_secret_12345");
  assert.equal(creds.webhookSecret, null);
});

test("Test 2, 4, 5, 10: Valid Live Mode + short/valid webhookSecret accepted; whitespace/invalid webhook rejected; GET never leaks secrets", async () => {
  const h = createPaymentSetupHarness();
  const route = h.loadTsModule("src/app/api/shops/[shopId]/payment-settings/route.ts");
  const razorpayClient = h.loadTsModule("src/lib/razorpay/client.ts");

  // Invalid webhook secret containing space/newline
  const badWebhookRes = await route.POST(
    new Request("http://localhost/api/shops/x/payment-settings", {
      method: "POST",
      body: JSON.stringify({
        merchantName: "Campus Print",
        mode: "live",
        keyId: "rzp_live_validkey1234",
        keySecret: "valid_live_secret_12345",
        webhookSecret: "bad secret\n",
      }),
    }),
    { params: Promise.resolve({ shopId: SHOP_ID }) }
  );
  assert.equal(badWebhookRes.status, 400);

  // Valid short webhook secret (no arbitrary min(10) block) in Live Mode
  const okLiveRes = await route.POST(
    new Request("http://localhost/api/shops/x/payment-settings", {
      method: "POST",
      body: JSON.stringify({
        merchantName: "Campus Print Live",
        mode: "live",
        keyId: "rzp_live_validkey1234",
        keySecret: "valid_live_secret_12345",
        webhookSecret: "whsec_8",
      }),
    }),
    { params: Promise.resolve({ shopId: SHOP_ID }) }
  );
  const okLiveJson = await okLiveRes.json();
  assert.equal(okLiveRes.status, 200);
  assert.equal(okLiveJson.mode, "live");
  assert.equal(okLiveJson.webhookConfigured, true);

  // Existing encrypted credentials decrypt cleanly
  const creds = await razorpayClient.getShopPaymentCredentials(SHOP_ID);
  assert.equal(creds.keySecret, "valid_live_secret_12345");
  assert.equal(creds.webhookSecret, "whsec_8");

  // GET never leaks keySecret, webhookSecret, or ciphertext
  const getRes = await route.GET(
    new Request("http://localhost/api/shops/x/payment-settings"),
    { params: Promise.resolve({ shopId: SHOP_ID }) }
  );
  const getJson = await getRes.json();
  assert.equal(getJson.status, "active");
  assert.equal(getJson.mode, "live");
  assert.equal(getJson.merchantName, "Campus Print Live");
  assert.equal(getJson.webhookConfigured, true);
  assert.equal(JSON.stringify(getJson).includes("valid_live_secret_12345"), false);
  assert.equal(JSON.stringify(getJson).includes("whsec_8"), false);
});

test("Test 7, 8, 9: Environment mismatch, malformed Key ID, and bad Key Secret rejected without saving invalid credentials", async () => {
  const h = createPaymentSetupHarness();
  const route = h.loadTsModule("src/app/api/shops/[shopId]/payment-settings/route.ts");

  // Environment mismatch: live mode with test key
  const envMismatch = await route.POST(
    new Request("http://localhost/api/shops/x/payment-settings", {
      method: "POST",
      body: JSON.stringify({
        merchantName: "Campus Print",
        mode: "live",
        keyId: "rzp_test_validkey1234",
        keySecret: "valid_test_secret_12345",
        webhookSecret: null,
      }),
    }),
    { params: Promise.resolve({ shopId: SHOP_ID }) }
  );
  assert.equal(envMismatch.status, 400);

  // Incorrect Key ID format
  const badKeyId = await route.POST(
    new Request("http://localhost/api/shops/x/payment-settings", {
      method: "POST",
      body: JSON.stringify({
        merchantName: "Campus Print",
        mode: "test",
        keyId: "invalid_key_123",
        keySecret: "valid_test_secret_12345",
      }),
    }),
    { params: Promise.resolve({ shopId: SHOP_ID }) }
  );
  assert.equal(badKeyId.status, 400);

  // Wrong Key Secret (including 'dummy' bypass check removed!) -> 422 and zero saved rows
  const badSecret = await route.POST(
    new Request("http://localhost/api/shops/x/payment-settings", {
      method: "POST",
      body: JSON.stringify({
        merchantName: "Campus Print",
        mode: "test",
        keyId: "rzp_test_dummy123456",
        keySecret: "dummy_secret_value_123",
      }),
    }),
    { params: Promise.resolve({ shopId: SHOP_ID }) }
  );
  assert.equal(badSecret.status, 422);
  assert.equal(h.db.shop_payment_settings.length, 0);
});

test("Test 11, 12, 13: Independent webhook update/preserve, webhook HMAC verify, and checkout verify without webhookSecret", async () => {
  const h = createPaymentSetupHarness();
  const route = h.loadTsModule("src/app/api/shops/[shopId]/payment-settings/route.ts");
  const verifyRoute = h.loadTsModule("src/app/api/payments/verify/route.ts");
  const webhookRoute = h.loadTsModule("src/app/api/webhooks/razorpay/[shopId]/route.ts");
  const razorpayClient = h.loadTsModule("src/lib/razorpay/client.ts");

  // Activate shop WITHOUT webhook secret first
  await route.POST(
    new Request("http://localhost/api/shops/x/payment-settings", {
      method: "POST",
      body: JSON.stringify({
        merchantName: "Campus Print",
        mode: "test",
        keyId: "rzp_test_validkey1234",
        keySecret: "valid_test_secret_12345",
        webhookSecret: null,
      }),
    }),
    { params: Promise.resolve({ shopId: SHOP_ID }) }
  );

  // Test 13: Payment verification succeeds via Key Secret even with no webhook secret configured
  const sigPayload = "order_rzp_test_1|pay_checkout_1";
  const checkoutSig = crypto
    .createHmac("sha256", "valid_test_secret_12345")
    .update(sigPayload)
    .digest("hex");

  const verifyRes = await verifyRoute.POST(
    new Request("http://localhost/api/payments/verify", {
      method: "POST",
      body: JSON.stringify({
        orderId: ORDER_ID,
        razorpayOrderId: "order_rzp_test_1",
        razorpayPaymentId: "pay_checkout_1",
        razorpaySignature: checkoutSig,
      }),
    })
  );
  assert.equal(verifyRes.status, 200);
  assert.equal((await verifyRes.json()).status, "accepted");

  // Test 11: Independently set webhook secret via PATCH without touching Key Secret
  const patchRes = await route.PATCH(
    new Request("http://localhost/api/shops/x/payment-settings", {
      method: "PATCH",
      body: JSON.stringify({ webhookSecret: "whsec_independent_99" }),
    }),
    { params: Promise.resolve({ shopId: SHOP_ID }) }
  );
  assert.equal(patchRes.status, 200);
  assert.equal((await patchRes.json()).webhookConfigured, true);

  // Rotating Key ID/Secret with blank webhookSecret preserves existing webhookSecret
  const rotateRes = await route.POST(
    new Request("http://localhost/api/shops/x/payment-settings", {
      method: "POST",
      body: JSON.stringify({
        merchantName: "Campus Print",
        mode: "test",
        keyId: "rzp_test_rotated12345",
        keySecret: "rotated_secret_1234567",
        webhookSecret: "",
      }),
    }),
    { params: Promise.resolve({ shopId: SHOP_ID }) }
  );
  assert.equal(rotateRes.status, 200);
  const rotatedCreds = await razorpayClient.getShopPaymentCredentials(SHOP_ID);
  assert.equal(rotatedCreds.keySecret, "rotated_secret_1234567");
  assert.equal(rotatedCreds.webhookSecret, "whsec_independent_99");

  // Test 12: Webhook rejects invalid HMAC signature and accepts valid HMAC signature
  const whBody = JSON.stringify({
    event: "payment.captured",
    payload: { payment: { entity: { id: "pay_wh_1", order_id: "order_rzp_test_1", amount: 2500, currency: "INR", status: "captured" } } },
  });
  const badWh = await webhookRoute.POST(
    new Request("http://localhost/api/webhooks/razorpay/x", {
      method: "POST",
      headers: { "x-razorpay-signature": "invalid_sig" },
      body: whBody,
    }),
    { params: Promise.resolve({ shopId: SHOP_ID }) }
  );
  assert.equal(badWh.status, 400);

  const validWhSig = crypto
    .createHmac("sha256", "whsec_independent_99")
    .update(whBody)
    .digest("hex");
  const goodWh = await webhookRoute.POST(
    new Request("http://localhost/api/webhooks/razorpay/x", {
      method: "POST",
      headers: { "x-razorpay-signature": validWhSig },
      body: whBody,
    }),
    { params: Promise.resolve({ shopId: SHOP_ID }) }
  );
  assert.equal(goodWh.status, 200);
});

test("13. Encryption key trimming, configuration error, and decryption mismatch classification", () => {
  const h = createPaymentSetupHarness();
  const enc = h.loadTsModule("src/lib/security/encryption.ts");
  const originalKey = process.env.ENCRYPTION_KEY;

  try {
    // Handles leading/trailing whitespace and quotes safely
    process.env.ENCRYPTION_KEY = `  "${originalKey}"\n`;
    const payload = enc.encryptSecret("rzp_secret_trim_check");
    assert.equal(enc.decryptSecret(payload), "rzp_secret_trim_check");

    // Missing ENCRYPTION_KEY raises EncryptionConfigurationError
    delete process.env.ENCRYPTION_KEY;
    assert.throws(
      () => enc.decryptSecret(payload),
      (err) => err instanceof enc.EncryptionConfigurationError && err.message.includes("ENCRYPTION_KEY is not set")
    );

    // Wrong 64-char hex key raises SecretDecryptionError
    process.env.ENCRYPTION_KEY = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";
    assert.throws(
      () => enc.decryptSecret(payload),
      (err) => err instanceof enc.SecretDecryptionError
    );
  } finally {
    process.env.ENCRYPTION_KEY = originalKey;
  }
});

test("14. PaymentBanner clears immediately when Razorpay credentials become active and re-checks on navigation", () => {
  const bannerSrc = fs.readFileSync(path.join(ROOT, "src/components/shop/PaymentBanner.tsx"), "utf8");
  const formSrc = fs.readFileSync(path.join(ROOT, "src/components/shop/PaymentSetupForm.tsx"), "utf8");

  assert.match(bannerSrc, /usePathname/);
  assert.match(bannerSrc, /cache:\s*"no-store"/);
  assert.match(bannerSrc, /PAYMENT_STATUS_CHANGED_EVENT/);
  assert.match(bannerSrc, /if\s*\(paymentStatus\s*===\s*"active"\)\s*return\s*null;/);
  assert.match(formSrc, /dispatchPaymentStatusChanged\(shopId,\s*"active"\)/);
  assert.match(formSrc, /dispatchPaymentStatusChanged\(shopId,\s*"disabled"\)/);
  assert.match(formSrc, /dispatchPaymentStatusChanged\(shopId,\s*"not_configured"\)/);
});
