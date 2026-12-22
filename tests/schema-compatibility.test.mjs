import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import Module from "node:module";
import ts from "typescript";

const ROOT = process.cwd();
process.env.ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_USER_ID = "99999999-9999-4999-8999-999999999999";
const STUDENT_ID = "22222222-2222-4222-8222-222222222222";
const SHOP_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const DOC_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const ORDER_1_ID = "62412b04-059a-4433-8dd5-2ffb569689e8";
const ORDER_2_ID = "a623b72e-e8a4-4e54-9e76-2a6a6a636327";

const KEY_SECRET = "test_key_secret_12345";
const WEBHOOK_SECRET = "whsec_live_test_12345";

function encryptForTest(plain) {
  const key = Buffer.from(process.env.ENCRYPTION_KEY, "hex");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]).toString("base64");
  const authTag = cipher.getAuthTag().toString("base64");
  return { ciphertext, iv: iv.toString("base64"), authTag };
}

/**
 * Exact live Postgres columns verified against production Supabase schema.
 * Any query selecting a nonexistent column (e.g. orders.order_number or
 * notifications.shop_id) fails immediately with Postgres error 42703.
 */
const LIVE_TABLE_COLUMNS = {
  orders: new Set([
    "id", "shop_id", "student_id", "document_id", "print_options", "amount_paise",
    "status", "pickup_code", "assigned_staff_id", "razorpay_order_id",
    "razorpay_payment_id", "paid_at", "accepted_at", "printing_started_at",
    "ready_at", "completed_at", "cancelled_at", "created_at", "updated_at",
    "refund_status", "refunded_amount_paise", "client_request_id",
  ]),
  notifications: new Set([
    "id", "user_id", "order_id", "type", "title", "body", "data", "read_at", "created_at",
  ]),
  shops: new Set(["id", "owner_id", "name", "slug", "status", "autoprint_enabled"]),
  shop_staff: new Set(["id", "shop_id", "user_id", "role", "active"]),
  profiles: new Set(["id", "role", "full_name", "phone"]),
  documents: new Set(["id", "uploaded_by", "shop_id", "original_filename", "page_count", "status"]),
  shop_payment_settings: new Set([
    "id", "shop_id", "status", "razorpay_key_id", "razorpay_key_secret_enc",
    "razorpay_key_secret_iv", "razorpay_key_secret_tag",
    "razorpay_webhook_secret_enc", "razorpay_webhook_secret_iv", "razorpay_webhook_secret_tag",
    "commission_bps",
  ]),
  order_status_history: new Set(["id", "order_id", "from_status", "to_status", "changed_by", "note", "created_at"]),
  platform_commission_ledger: new Set(["id", "shop_id", "order_id", "order_amount_paise", "commission_bps", "commission_paise"]),
  notification_preferences: new Set([]),
  push_subscriptions: new Set([]),
};

function createStrictSchemaHarness() {
  const encKey = encryptForTest(KEY_SECRET);
  const encWebhook = encryptForTest(WEBHOOK_SECRET);

  const db = {
    profiles: [
      { id: OWNER_ID, role: "owner", full_name: "Shop Owner", phone: "9000000001" },
      { id: STUDENT_ID, role: "student", full_name: "Test Student", phone: "9000000002" },
    ],
    shops: [
      { id: SHOP_ID, owner_id: OWNER_ID, name: "surya", slug: "student-vx5q", status: "active", autoprint_enabled: false },
    ],
    shop_staff: [],
    documents: [
      { id: DOC_ID, uploaded_by: STUDENT_ID, shop_id: SHOP_ID, original_filename: "sample.pdf", page_count: 1, status: "ready" },
    ],
    shop_payment_settings: [
      {
        id: "ps-1",
        shop_id: SHOP_ID,
        status: "active",
        razorpay_key_id: "rzp_test_T1or74uy8rZYVI",
        razorpay_key_secret_enc: encKey.ciphertext,
        razorpay_key_secret_iv: encKey.iv,
        razorpay_key_secret_tag: encKey.authTag,
        razorpay_webhook_secret_enc: encWebhook.ciphertext,
        razorpay_webhook_secret_iv: encWebhook.iv,
        razorpay_webhook_secret_tag: encWebhook.authTag,
        commission_bps: 300,
      },
    ],
    orders: [
      {
        id: ORDER_1_ID,
        shop_id: SHOP_ID,
        student_id: STUDENT_ID,
        document_id: DOC_ID,
        print_options: { color: "bw", sides: "single", copies: 1 },
        amount_paise: 100,
        status: "pending_payment",
        pickup_code: null,
        assigned_staff_id: null,
        razorpay_order_id: "order_TEST_1",
        razorpay_payment_id: null,
        paid_at: null,
        accepted_at: null,
        created_at: new Date().toISOString(),
      },
      {
        id: ORDER_2_ID,
        shop_id: SHOP_ID,
        student_id: STUDENT_ID,
        document_id: DOC_ID,
        print_options: { color: "bw", sides: "single", copies: 2 },
        amount_paise: 200,
        status: "pending_payment",
        pickup_code: null,
        assigned_staff_id: null,
        razorpay_order_id: "order_TEST_2",
        razorpay_payment_id: null,
        paid_at: null,
        accepted_at: null,
        created_at: new Date().toISOString(),
      },
    ],
    order_status_history: [],
    platform_commission_ledger: [],
    notifications: [
      {
        id: "notif-other-user",
        user_id: OTHER_USER_ID,
        order_id: "other-order",
        type: "new_order",
        title: "Other user private alert",
        body: "Should never leak",
        data: { shopId: "other-shop" },
        read_at: null,
        created_at: new Date().toISOString(),
      },
    ],
  };

  let currentActor = { id: STUDENT_ID, userId: STUDENT_ID, role: "student", shopId: null, authType: "supabase" };
  let resolvedShopContext = { userId: OWNER_ID, shopId: SHOP_ID, isOwner: true, staffRole: null };
  let rpcForceError = false;
  let razorpayFetchMap = new Map([
    ["order_TEST_1", { items: [] }],
    ["order_TEST_2", { items: [{ id: "pay_RECON_2", status: "captured", currency: "INR", amount: 200 }] }],
  ]);

  function validateSelectColumns(table, colsStr) {
    if (!colsStr || colsStr.trim() === "*") return null;
    const validCols = LIVE_TABLE_COLUMNS[table];
    if (!validCols) {
      return { code: "PGRST205", message: `Could not find the table 'public.${table}' in the schema cache` };
    }
    const requested = colsStr
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s && !s.includes("(") && !s.includes(":"));
    for (const col of requested) {
      if (!validCols.has(col)) {
        return { code: "42703", message: `column ${table}.${col} does not exist` };
      }
    }
    return null;
  }

  function makeBuilder(table) {
    const ops = [];
    let action = "select";
    let payload = null;
    let selectedCols = "*";
    let headMode = false;
    let countMode = false;
    let limitN = null;

    const matchRows = () => {
      const rows = (db[table] || []).filter((row) =>
        ops.every(([op, col, val]) => {
          if (op === "eq") return row[col] === val;
          if (op === "in") return Array.isArray(val) && val.includes(row[col]);
          if (op === "is") return row[col] === val;
          return true;
        })
      );
      return limitN !== null ? rows.slice(0, limitN) : rows;
    };

    const run = () => {
      if (!LIVE_TABLE_COLUMNS[table]) {
        return { data: null, count: null, error: { code: "PGRST205", message: `Could not find the table 'public.${table}' in the schema cache` } };
      }
      const schemaErr = validateSelectColumns(table, selectedCols);
      if (schemaErr) {
        return { data: null, count: null, error: schemaErr };
      }

      if (action === "insert") {
        const rows = (Array.isArray(payload) ? payload : [payload]).map((r) => ({
          id: r.id || crypto.randomUUID(),
          ...(LIVE_TABLE_COLUMNS[table].has("created_at")
            ? { created_at: r.created_at || new Date().toISOString() }
            : {}),
          ...(table === "notifications" ? { read_at: r.read_at ?? null } : {}),
          ...r,
        }));
        for (const r of rows) {
          for (const k of Object.keys(r)) {
            if (!LIVE_TABLE_COLUMNS[table].has(k)) {
              return { data: null, error: { code: "42703", message: `column ${table}.${k} does not exist` } };
            }
          }
        }
        db[table].push(...rows);
        return { data: rows.map((r) => ({ ...r })), error: null };
      }

      if (action === "update") {
        const matched = matchRows();
        for (const r of matched) Object.assign(r, payload);
        return { data: matched.map((r) => ({ ...r })), error: null };
      }

      const matched = matchRows();
      if (headMode && countMode) {
        return { data: null, count: matched.length, error: null };
      }
      return { data: matched.map((r) => ({ ...r })), count: countMode ? matched.length : undefined, error: null };
    };

    const builder = {
      select(cols, opts) {
        if (cols) selectedCols = cols;
        if (opts?.head) headMode = true;
        if (opts?.count) countMode = true;
        return builder;
      },
      insert(val) { action = "insert"; payload = val; return builder; },
      update(val) { action = "update"; payload = val; return builder; },
      eq(col, val) { ops.push(["eq", col, val]); return builder; },
      in(col, val) { ops.push(["in", col, val]); return builder; },
      is(col, val) { ops.push(["is", col, val]); return builder; },
      order() { return builder; },
      limit(n) { limitN = n; return builder; },
      maybeSingle() {
        const res = run();
        if (res.error) return Promise.resolve({ data: null, error: res.error });
        return Promise.resolve({ data: res.data?.[0] ?? null, error: null });
      },
      single() {
        const res = run();
        if (res.error) return Promise.resolve({ data: null, error: res.error });
        if (!res.data?.length) return Promise.resolve({ data: null, error: { message: "No rows" } });
        return Promise.resolve({ data: res.data[0], error: null });
      },
      then(res, rej) {
        return Promise.resolve(run()).then(res, rej);
      },
    };
    return builder;
  }

  const fakeAdmin = {
    from: (table) => makeBuilder(table),
    rpc: (name, args) => {
      let currentResult;
      if (rpcForceError) {
        currentResult = { data: null, error: { message: "Simulated RPC outage" } };
      } else if (name !== "shop_dashboard_overview") {
        currentResult = {
          data: null,
          error: {
            code: "PGRST202",
            message: `Could not find the function public.${name}(${Object.keys(args || {}).join(", ")}) in the schema cache`,
          },
        };
      } else {
        const accepted = db.orders.filter((o) => o.shop_id === args?.p_shop_id && o.status === "accepted");
        const pending = db.orders.filter((o) => o.shop_id === args?.p_shop_id && o.status === "pending_payment");
        currentResult = {
          data: [
            {
              orders_today: db.orders.length,
              revenue_today_paise: accepted.reduce((s, o) => s + o.amount_paise, 0),
              pending_count: pending.length,
              accepted_count: accepted.length,
              printing_count: 0,
              ready_count: 0,
              completed_today_count: 0,
              cancelled_today_count: 0,
            },
          ],
          error: null,
        };
      }
      return {
        single: async () => currentResult,
        then: (res, rej) => Promise.resolve(currentResult).then(res, rej),
      };
    },
  };

  class MockRazorpay {
    constructor() {
      this.orders = {
        fetchPayments: async (rzpOrderId) => razorpayFetchMap.get(rzpOrderId) || { items: [] },
      };
      this.payments = {
        fetch: async (paymentId) => {
          const ord = db.orders.find((o) => o.razorpay_order_id === "order_TEST_1") || db.orders[0];
          return {
            id: paymentId,
            entity: "payment",
            status: "captured",
            currency: "INR",
            amount: ord?.amount_paise ?? 100,
            order_id: ord?.razorpay_order_id ?? "order_TEST_1",
          };
        },
      };
    }
  }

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
          jsx: ts.JsxEmit.ReactJSX,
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
      "next/navigation": {
        redirect: (target) => {
          const err = new Error(`REDIRECT:${target}`);
          err.redirectTo = target;
          throw err;
        },
      },
      "next/link": ({ children }) => children,
      "lucide-react": new Proxy({}, { get: () => () => null }),
      "@/lib/supabase/admin": { getServiceRoleClient: () => fakeAdmin },
      "@/lib/supabase/server": { getServiceRoleClient: () => fakeAdmin },
      "@/lib/auth/get-authenticated-user": {
        getAuthenticatedUser: async () => currentActor,
      },
      "@/lib/auth/resolve-notification-actor": {
        resolveNotificationActor: async () => currentActor,
      },
      "@/lib/auth/resolve-user-shop": {
        resolveUserShop: async () => resolvedShopContext,
      },
      "@/lib/auth/require-shop-access": {
        requireShopAccess: async () => ({ ok: true, userId: currentActor.id, role: "owner", authType: "supabase" }),
        hasShopPermission: () => true,
        requireShopPermission: async () => ({ ok: true, userId: currentActor.id, role: "owner", authType: "supabase" }),
      },
      "@/lib/security/rate-limit": {
        checkRateLimit: async () => ({ allowed: true }),
        getStrictLimiter: () => null,
      },
      "@/lib/notifications/email": { isSyntheticEmail: () => true, sendEmail: async () => {} },
      "@/lib/notifications/sms": { toE164India: (p) => p, sendSms: async () => {} },
    };

    const originalLoad = Module._load;
    Module._load = function patchedLoad(request, parent, isMain) {
      if (Object.prototype.hasOwnProperty.call(mocks, request)) return mocks[request];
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

  return {
    db,
    setActor: (actor) => {
      currentActor = actor;
    },
    setResolvedShopContext: (ctx) => {
      resolvedShopContext = ctx;
    },
    setRpcForceError: (flag) => {
      rpcForceError = flag;
    },
    loadTsModule,
  };
}

test("Bug 1 Regression: Payment verify + duplicate webhook delivery work against strict live orders schema (no order_number)", async () => {
  const h = createStrictSchemaHarness();
  const verifyRoute = h.loadTsModule("src/app/api/payments/verify/route.ts");
  const webhookRoute = h.loadTsModule("src/app/api/webhooks/razorpay/[shopId]/route.ts");

  const rzpPaymentId = "pay_LIVE_SCHEMA_1";
  const validSig = crypto
    .createHmac("sha256", KEY_SECRET)
    .update(`order_TEST_1|${rzpPaymentId}`)
    .digest("hex");

  // 1. Invalid signature is rejected and never calls markOrderPaid
  const badRes = await verifyRoute.POST(
    new Request("http://localhost/api/payments/verify", {
      method: "POST",
      body: JSON.stringify({
        orderId: ORDER_1_ID,
        razorpayOrderId: "order_TEST_1",
        razorpayPaymentId: rzpPaymentId,
        razorpaySignature: "0".repeat(64),
      }),
    })
  );
  assert.equal(badRes.status, 400);
  assert.equal(h.db.orders[0].status, "pending_payment");

  // 2. Valid HMAC verify marks order paid against strict live schema (no order_number column)
  const okRes = await verifyRoute.POST(
    new Request("http://localhost/api/payments/verify", {
      method: "POST",
      body: JSON.stringify({
        orderId: ORDER_1_ID,
        razorpayOrderId: "order_TEST_1",
        razorpayPaymentId: rzpPaymentId,
        razorpaySignature: validSig,
      }),
    })
  );
  const okJson = await okRes.json();
  assert.equal(okRes.status, 200);
  assert.equal(okJson.status, "accepted");
  assert.equal(okJson.alreadyProcessed, false);

  const updatedOrder = h.db.orders.find((o) => o.id === ORDER_1_ID);
  assert.equal(updatedOrder.status, "accepted");
  assert.equal(updatedOrder.razorpay_payment_id, rzpPaymentId);
  assert.equal(h.db.platform_commission_ledger.length, 1);

  const ownerNotifs = h.db.notifications.filter((n) => n.user_id === OWNER_ID);
  assert.equal(ownerNotifs.length, 1);
  assert.equal(ownerNotifs[0].data.orderNumber, "62412B04");
  assert.equal(ownerNotifs[0].data.shopId, SHOP_ID);

  // 3. Duplicate webhook delivery for the same order stays strictly idempotent (zero duplicate ledger/notifications)
  const webhookPayload = JSON.stringify({
    event: "payment.captured",
    payload: {
      payment: {
        entity: {
          id: rzpPaymentId,
          order_id: "order_TEST_1",
          status: "captured",
          currency: "INR",
          amount: 100,
        },
      },
    },
  });
  const whSig = crypto.createHmac("sha256", WEBHOOK_SECRET).update(webhookPayload).digest("hex");

  const whRes1 = await webhookRoute.POST(
    new Request(`http://localhost/api/webhooks/razorpay/${SHOP_ID}`, {
      method: "POST",
      headers: { "x-razorpay-signature": whSig },
      body: webhookPayload,
    }),
    { params: Promise.resolve({ shopId: SHOP_ID }) }
  );
  const whRes2 = await webhookRoute.POST(
    new Request(`http://localhost/api/webhooks/razorpay/${SHOP_ID}`, {
      method: "POST",
      headers: { "x-razorpay-signature": whSig },
      body: webhookPayload,
    }),
    { params: Promise.resolve({ shopId: SHOP_ID }) }
  );
  assert.equal(whRes1.status, 200);
  assert.equal(whRes2.status, 200);
  assert.equal(h.db.platform_commission_ledger.length, 1);
  assert.equal(h.db.notifications.filter((n) => n.user_id === OWNER_ID).length, 1);
});

test("Bug 1 Regression: Order reconciliation recovers missed payment without orders.order_number and keeps unpaid orders pending", async () => {
  const h = createStrictSchemaHarness();
  const reconcileRoute = h.loadTsModule("src/app/api/orders/[orderId]/reconcile/route.ts");

  // Unpaid order stays pending_payment
  const unpaidRes = await reconcileRoute.POST(new Request("http://localhost"), {
    params: Promise.resolve({ orderId: ORDER_1_ID }),
  });
  const unpaidJson = await unpaidRes.json();
  assert.equal(unpaidRes.status, 200);
  assert.equal(unpaidJson.outcome, "not_paid");
  assert.equal(h.db.orders[0].status, "pending_payment");

  // Captured payment in Razorpay reconciles cleanly against strict live schema
  const paidRes = await reconcileRoute.POST(new Request("http://localhost"), {
    params: Promise.resolve({ orderId: ORDER_2_ID }),
  });
  const paidJson = await paidRes.json();
  assert.equal(paidRes.status, 200);
  assert.equal(paidJson.outcome, "marked_paid");
  assert.equal(paidJson.status, "accepted");
  assert.equal(h.db.orders.find((o) => o.id === ORDER_2_ID).status, "accepted");
});

test("Bug 2 Regression: GET /api/notifications succeeds without notifications.shop_id and isolates user notifications", async () => {
  const h = createStrictSchemaHarness();
  const verifyRoute = h.loadTsModule("src/app/api/payments/verify/route.ts");
  const notificationsRoute = h.loadTsModule("src/app/api/notifications/route.ts");

  // Confirm an order so OWNER_ID receives a live new_order notification
  const sig = crypto.createHmac("sha256", KEY_SECRET).update("order_TEST_1|pay_N_1").digest("hex");
  const verRes = await verifyRoute.POST(
    new Request("http://localhost/api/payments/verify", {
      method: "POST",
      body: JSON.stringify({
        orderId: ORDER_1_ID,
        razorpayOrderId: "order_TEST_1",
        razorpayPaymentId: "pay_N_1",
        razorpaySignature: sig,
      }),
    })
  );
  assert.equal(verRes.status, 200);

  // Switch actor to business owner -> retrieves ONLY their notifications with data.shopId intact
  h.setActor({ id: OWNER_ID, userId: OWNER_ID, role: "owner", shopId: SHOP_ID, authType: "supabase" });
  const notifRes = await notificationsRoute.GET(new Request("http://localhost/api/notifications"));
  assert.equal(notifRes.status, 200);
  const notifJson = await notifRes.json();
  assert.equal(notifJson.notifications.length, 1);
  assert.equal(notifJson.notifications[0].user_id, OWNER_ID);
  assert.equal(notifJson.notifications[0].data.shopId, SHOP_ID);
  assert.equal(notifJson.unreadCount, 1);

  // Ensure another user's notification is NEVER leaked
  assert.equal(notifJson.notifications.some((n) => n.id === "notif-other-user"), false);
});

test("Bug 3 Regression: Business overview page calls shop_dashboard_overview, avoids order_number, checks auth, and handles empty/error safely", async () => {
  const h = createStrictSchemaHarness();
  const verifyRoute = h.loadTsModule("src/app/api/payments/verify/route.ts");
  const overviewMod = h.loadTsModule("src/app/shop/page.tsx");
  const BusinessOverviewPage = overviewMod.default;

  // Confirm one order so active queue & today revenue are non-zero
  const sig = crypto.createHmac("sha256", KEY_SECRET).update("order_TEST_1|pay_OV_1").digest("hex");
  await verifyRoute.POST(
    new Request("http://localhost/api/payments/verify", {
      method: "POST",
      body: JSON.stringify({
        orderId: ORDER_1_ID,
        razorpayOrderId: "order_TEST_1",
        razorpayPaymentId: "pay_OV_1",
        razorpaySignature: sig,
      }),
    })
  );

  // 1. Authorized owner renders overview cleanly against strict live RPC & schema
  h.setResolvedShopContext({ userId: OWNER_ID, shopId: SHOP_ID, isOwner: true, staffRole: null });
  const element = await BusinessOverviewPage();
  assert.ok(element);
  const serialized = JSON.stringify(element);
  assert.ok(serialized.includes("62412B04"));
  assert.ok(serialized.includes("1.00"));

  // 2. Unauthorized staff role (printer_operator) is redirected to /shop/orders
  h.setResolvedShopContext({ userId: "staff-1", shopId: SHOP_ID, isOwner: false, staffRole: "printer_operator" });
  await assert.rejects(() => BusinessOverviewPage(), (err) => err.redirectTo === "/shop/orders");

  // 3. Empty queue & simulated RPC error do not crash the page
  h.setResolvedShopContext({ userId: OWNER_ID, shopId: SHOP_ID, isOwner: true, staffRole: null });
  h.db.orders.length = 0;
  const emptyEl = await BusinessOverviewPage();
  assert.ok(JSON.stringify(emptyEl).includes("No active orders in queue right now."));

  h.setRpcForceError(true);
  const errEl = await BusinessOverviewPage();
  assert.ok(JSON.stringify(errEl).includes("Unable to load some live queue metrics right now."));
});
