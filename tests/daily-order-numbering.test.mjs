import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import Module from "node:module";
import ts from "typescript";

const ROOT = process.cwd();

const SHOP_A_ID = "11111111-1111-4111-8111-111111111111";
const SHOP_B_ID = "22222222-2222-4222-8222-222222222222";
const OWNER_A_ID = "aaaa1111-1111-4111-8111-111111111111";
const STUDENT_A_ID = "cccc3333-3333-4333-8333-333333333333";
const STAFF_CASHIER_USER_ID = "eeee5555-5555-4555-8555-555555555555";
const STAFF_CASHIER_ROW_ID = "ffff6666-6666-4666-8666-666666666666";

const TEST_ENC_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const TEST_STAFF_JWT_SECRET = "test-only-staff-jwt-secret-key-min-32-chars";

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
      if (fs.existsSync(path.join(target, "index.ts"))) return compile(path.join(target, "index.ts"));
    }
    if ((request.startsWith("./") || request.startsWith("../")) && parent?.filename) {
      const target = path.resolve(path.dirname(parent.filename), request);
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

function createDailyNumberHarness() {
  process.env.ENCRYPTION_KEY = TEST_ENC_KEY;
  process.env.STAFF_JWT_SECRET = TEST_STAFF_JWT_SECRET;

  const encryptionMod = loadTsModule("src/lib/security/encryption.ts", {});
  const orderNumberMod = loadTsModule("src/lib/orders/order-number.ts", {});
  const shopASecret = encryptionMod.encryptSecret("rzp_test_secret_shop_a_12345");
  const shopAWebhook = encryptionMod.encryptSecret("whsec_test_shop_a_12345");
  const shopBSecret = encryptionMod.encryptSecret("rzp_test_secret_shop_b_67890");
  const shopBWebhook = encryptionMod.encryptSecret("whsec_test_shop_b_67890");

  let currentUser = { id: STUDENT_A_ID };
  let simulateMissingRpc = false;
  let simulateRpcFailure = null;
  let simulateMissingDailyColumn = false;
  let simulateOtherColumn42703 = false;
  let fakeNowIso = "2026-12-19T10:00:00.000Z";

  const db = {
    profiles: [
      { id: OWNER_A_ID, role: "owner", full_name: "Surya Owner", phone: "9000000001" },
      { id: STUDENT_A_ID, role: "student", full_name: "Aarav Student", phone: "9000000011" },
      { id: STAFF_CASHIER_USER_ID, role: "staff", full_name: "Counter Staff", phone: "9000000021" },
    ],
    shops: [
      { id: SHOP_A_ID, owner_id: OWNER_A_ID, name: "Surya Print Shop", address: "Main Block", contact_phone: "9888877777", status: "active", autoprint_enabled: false },
      { id: SHOP_B_ID, owner_id: OWNER_A_ID, name: "North Wing Prints", address: "Gate 2", contact_phone: "9777766666", status: "active", autoprint_enabled: false },
    ],
    shop_payment_settings: [
      {
        shop_id: SHOP_A_ID,
        razorpay_key_id: "rzp_test_shopA_123",
        razorpay_key_secret_enc: shopASecret.ciphertext,
        razorpay_key_secret_iv: shopASecret.iv,
        razorpay_key_secret_tag: shopASecret.authTag,
        razorpay_webhook_secret_enc: shopAWebhook.ciphertext,
        razorpay_webhook_secret_iv: shopAWebhook.iv,
        razorpay_webhook_secret_tag: shopAWebhook.authTag,
        status: "active",
        mode: "test",
        commission_bps: 1000,
      },
      {
        shop_id: SHOP_B_ID,
        razorpay_key_id: "rzp_test_shopB_456",
        razorpay_key_secret_enc: shopBSecret.ciphertext,
        razorpay_key_secret_iv: shopBSecret.iv,
        razorpay_key_secret_tag: shopBSecret.authTag,
        razorpay_webhook_secret_enc: shopBWebhook.ciphertext,
        razorpay_webhook_secret_iv: shopBWebhook.iv,
        razorpay_webhook_secret_tag: shopBWebhook.authTag,
        status: "active",
        mode: "test",
        commission_bps: 1000,
      },
    ],
    shop_staff: [
      { id: STAFF_CASHIER_ROW_ID, shop_id: SHOP_A_ID, user_id: STAFF_CASHIER_USER_ID, role: "cashier", phone: "9000000021", active: true },
    ],
    documents: [
      { id: "55555555-5555-4555-8555-555555555555", student_id: STUDENT_A_ID, shop_id: SHOP_A_ID, original_filename: "Assignment.pdf", page_count: 5, mime_type: "application/pdf", size_bytes: 120000 },
    ],
    orders: [],
    shop_daily_order_counters: new Map(), // `${shop_id}::${order_date}` -> last_number
    order_status_history: [],
    platform_commission_ledger: [],
    notifications: [],
    print_jobs: [],
  };

  function runRpc(name, args) {
    if (name !== "confirm_paid_order_with_daily_number") {
      return Promise.resolve({ data: null, error: { code: "PGRST202", message: "Unknown RPC" } });
    }
    if (simulateMissingRpc) {
      return Promise.resolve({
        data: null,
        error: { code: "PGRST202", message: "Could not find the function public.confirm_paid_order_with_daily_number" },
      });
    }
    if (simulateRpcFailure) {
      return Promise.resolve({
        data: null,
        error: simulateRpcFailure,
      });
    }

    const order = db.orders.find((o) => o.id === args.p_order_id);
    if (!order) {
      return Promise.resolve({ data: null, error: { code: "P0002", message: "Order not found" } });
    }

    if (order.status !== "pending_payment") {
      return Promise.resolve({
        data: [
          {
            changed: false,
            status: order.status,
            daily_order_date: order.daily_order_date ?? null,
            daily_order_number: order.daily_order_number ?? null,
            shop_id: order.shop_id,
            student_id: order.student_id,
            document_id: order.document_id,
            amount_paise: order.amount_paise,
            print_options: order.print_options,
          },
        ],
        error: null,
      });
    }

    const istDate = orderNumberMod.getIstDateString(fakeNowIso);
    const counterKey = `${order.shop_id}::${istDate}`;
    const nextSeq = (db.shop_daily_order_counters.get(counterKey) ?? 0) + 1;
    db.shop_daily_order_counters.set(counterKey, nextSeq);
    const dailyNum = orderNumberMod.formatDailyOrderNumber(nextSeq);

    order.status = "accepted";
    order.razorpay_payment_id = args.p_razorpay_payment_id;
    order.paid_at = fakeNowIso;
    order.accepted_at = fakeNowIso;
    order.daily_order_date = istDate;
    order.daily_order_number = dailyNum;

    return Promise.resolve({
      data: [
        {
          changed: true,
          status: order.status,
          daily_order_date: order.daily_order_date,
          daily_order_number: order.daily_order_number,
          shop_id: order.shop_id,
          student_id: order.student_id,
          document_id: order.document_id,
          amount_paise: order.amount_paise,
          print_options: order.print_options,
        },
      ],
      error: null,
    });
  }

  function makeAdminClient() {
    return {
      auth: {
        getUser: async () => ({ data: { user: currentUser }, error: null }),
        admin: {
          getUserById: async (uid) => ({ data: { user: { id: uid, email: "student@test.local" } }, error: null }),
        },
      },
      rpc: (name, args) => runRpc(name, args),
      from(table) {
        const filters = [];
        let pendingInsert = null;
        let pendingUpdate = null;
        let selectCols = "*";
        let expectCount = false;

        const applyRowMatch = (row) =>
          filters.every(([op, col, val]) => {
            if (op === "eq") return row[col] === val;
            if (op === "not") return row[col] !== val;
            if (op === "in") return Array.isArray(val) && val.includes(row[col]);
            if (op === "ilike") {
              const needle = String(val).replace(/%/g, "").toLowerCase();
              return String(row[col] || "").toLowerCase().includes(needle);
            }
            if (op === "or") {
              const parts = String(val).split(",");
              return parts.some((expr) => {
                const m = expr.match(/^([^.]+)\.eq\.(.+)$/);
                if (!m) return false;
                const [, c, v] = m;
                if (c === "daily_order_number" && simulateMissingDailyColumn) {
                  throw Object.assign(new Error("column orders.daily_order_number does not exist"), { code: "42703" });
                }
                return String(row[c] ?? "") === v;
              });
            }
            return true;
          });

        const enrichOrder = (row) => ({
          ...row,
          student: db.profiles.find((p) => p.id === row.student_id) || null,
          document: db.documents.find((d) => d.id === row.document_id) || null,
          shop: db.shops.find((s) => s.id === row.shop_id) || null,
        });

        const execute = () => {
          const rows = db[table] || [];
          if (pendingInsert) {
            const toInsert = Array.isArray(pendingInsert) ? pendingInsert : [pendingInsert];
            const inserted = toInsert.map((r) => ({ id: r.id || crypto.randomUUID(), created_at: fakeNowIso, ...r }));
            rows.push(...inserted);
            return { data: inserted[0], error: null };
          }
          if (pendingUpdate) {
            const matched = rows.filter((r) => {
              try {
                return applyRowMatch(r);
              } catch {
                return false;
              }
            });
            for (const r of matched) Object.assign(r, pendingUpdate);
            return { data: matched.map((r) => (table === "orders" ? enrichOrder(r) : r)), error: null };
          }

          if (table === "orders" && simulateOtherColumn42703) {
            return { data: null, count: 0, error: { code: "42703", message: "column orders.some_other_col does not exist" } };
          }
          if (table === "orders" && simulateMissingDailyColumn && filters.some(([op, , val]) => op === "or" && String(val).includes("daily_order_number"))) {
            return { data: null, count: 0, error: { code: "42703", message: "column orders.daily_order_number does not exist" } };
          }

          let matched = rows.filter((r) => applyRowMatch(r));
          if (table === "orders") matched = matched.map(enrichOrder);
          return { data: matched, count: expectCount ? matched.length : undefined, error: null };
        };

        const chain = {
          select(cols = "*", opts) {
            selectCols = cols;
            if (opts?.count) expectCount = true;
            return chain;
          },
          insert(payload) {
            pendingInsert = payload;
            return chain;
          },
          update(payload) {
            pendingUpdate = payload;
            return chain;
          },
          eq(c, v) {
            filters.push(["eq", c, v]);
            return chain;
          },
          not(c, _op, v) {
            filters.push(["not", c, v]);
            return chain;
          },
          in(c, v) {
            filters.push(["in", c, v]);
            return chain;
          },
          ilike(c, v) {
            filters.push(["ilike", c, v]);
            return chain;
          },
          or(expr) {
            filters.push(["or", null, expr]);
            return chain;
          },
          order() {
            return chain;
          },
          range() {
            return chain;
          },
          limit() {
            return chain;
          },
          single() {
            const res = execute();
            if (res.error) return Promise.resolve({ data: null, error: res.error });
            const row = Array.isArray(res.data) ? res.data[0] : res.data;
            return Promise.resolve(row ? { data: row, error: null } : { data: null, error: { message: "Not found" } });
          },
          maybeSingle() {
            const res = execute();
            if (res.error) return Promise.resolve({ data: null, error: res.error });
            const row = Array.isArray(res.data) ? res.data[0] ?? null : res.data ?? null;
            return Promise.resolve({ data: row, error: null });
          },
          then(resolve, reject) {
            return Promise.resolve(execute()).then(resolve, reject);
          },
        };
        return chain;
      },
    };
  }

  const adminClient = makeAdminClient();
  class MockRazorpay {
    constructor() {
      this.payments = {
        fetch: async (paymentId) => {
          const ord =
            db.orders.find((o) => o.razorpay_payment_id === paymentId) ||
            db.orders.find((o) => o.status === "pending_payment") ||
            db.orders[0];
          return {
            id: paymentId,
            entity: "payment",
            status: "captured",
            currency: "INR",
            amount: ord?.amount_paise ?? 100,
            order_id: ord?.razorpay_order_id ?? "order_test",
          };
        },
      };
    }
  }
  const mocks = {
    razorpay: MockRazorpay,
    "@/lib/supabase/server": {
      createClient: async () => adminClient,
      getServiceRoleClient: () => adminClient,
    },
    "@/lib/supabase/admin": {
      getServiceRoleClient: () => adminClient,
    },
    "@/lib/security/rate-limit": {
      checkRateLimit: async () => ({ allowed: true }),
      getStrictLimiter: () => null,
      getStandardLimiter: () => null,
    },
    "@/lib/notifications/push": {
      sendPushToShopTeam: async () => ({ sent: 0, removed: 0 }),
      sendPushNotificationToUser: async () => ({ sent: 0, removed: 0 }),
    },
  };

  return {
    db,
    orderNumberMod,
    receiptMod: loadTsModule("src/lib/receipt/generate-receipt-pdf.ts", mocks),
    markPaidMod: loadTsModule("src/lib/orders/mark-paid.ts", mocks),
    verifyRoute: loadTsModule("src/app/api/payments/verify/route.ts", mocks),
    webhookRoute: loadTsModule("src/app/api/webhooks/razorpay/[shopId]/route.ts", mocks),
    statusRoute: loadTsModule("src/app/api/orders/[orderId]/status/route.ts", mocks),
    shopOrdersRoute: loadTsModule("src/app/api/shops/[shopId]/orders/route.ts", mocks),
    staffJwt: loadTsModule("src/lib/auth/staff-jwt.ts", mocks),
    setUser: (u) => { currentUser = u; },
    setFakeNow: (iso) => { fakeNowIso = iso; },
    setSimulateMissingRpc: (val) => { simulateMissingRpc = val; },
    setSimulateRpcFailure: (err) => { simulateRpcFailure = err; },
    setSimulateMissingDailyColumn: (val) => { simulateMissingDailyColumn = val; },
    setSimulateOtherColumn42703: (val) => { simulateOtherColumn42703 = val; },
    signPayment: (rzpOrderId, rzpPaymentId, secret = "rzp_test_secret_shop_a_12345") =>
      crypto.createHmac("sha256", secret).update(`${rzpOrderId}|${rzpPaymentId}`).digest("hex"),
    signWebhook: (rawBody, secret = "whsec_test_shop_a_12345") =>
      crypto.createHmac("sha256", secret).update(rawBody).digest("hex"),
    seedOrder: ({ id = crypto.randomUUID(), shopId = SHOP_A_ID, status = "pending_payment", amountPaise = 100, rzpOrderId = `order_${Math.random().toString(36).slice(2, 10)}` } = {}) => {
      const row = {
        id,
        shop_id: shopId,
        student_id: STUDENT_A_ID,
        document_id: "55555555-5555-4555-8555-555555555555",
        print_options: { color: "bw", sides: "single", copies: 1, paper_size: "a4", binding: "none" },
        amount_paise: amountPaise,
        status,
        razorpay_order_id: rzpOrderId,
        razorpay_payment_id: null,
        paid_at: null,
        daily_order_date: null,
        daily_order_number: null,
      };
      db.orders.push(row);
      return row;
    },
  };
}

function makeReq(url, method, body, headers = {}) {
  return new Request(url, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body !== undefined ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
  });
}

test("Daily order number formatting & Asia/Kolkata midnight boundary reset", () => {
  const { orderNumberMod } = createDailyNumberHarness();
  assert.equal(orderNumberMod.formatDailyOrderNumber(1), "01");
  assert.equal(orderNumberMod.formatDailyOrderNumber(9), "09");
  assert.equal(orderNumberMod.formatDailyOrderNumber(10), "10");
  assert.equal(orderNumberMod.formatDailyOrderNumber(105), "105");
  assert.equal(orderNumberMod.normalizeOrderSearchQuery(" #01 "), "01");

  // 23:59:59 IST on Dec 19 = 18:29:59Z
  assert.equal(orderNumberMod.getIstDateString("2026-12-19T18:29:59.000Z"), "2026-12-19");
  // 00:00:01 IST on Dec 20 = 18:30:01Z
  assert.equal(orderNumberMod.getIstDateString("2026-12-19T18:30:01.000Z"), "2026-12-20");

  // Legacy historical orders without daily_order_number still display safely
  assert.equal(
    orderNumberMod.getDisplayOrderNumber({ id: "abcdef12-3456-7890-abcd-ef1234567890", daily_order_number: null }),
    "ABCDEF12"
  );
  assert.equal(
    orderNumberMod.getDisplayOrderNumber({ id: "abcdef12-3456-7890-abcd-ef1234567890", daily_order_number: "01" }),
    "01"
  );
});

test("Per-shop daily sequential numbering (01, 02, reset on next IST day, independent per shop, failed/duplicate safety)", async () => {
  const h = createDailyNumberHarness();

  // 1. Failed / unpaid order MUST NOT consume any daily order number
  const failedOrder = h.seedOrder({ shopId: SHOP_A_ID, status: "failed" });
  const failedRes = await h.markPaidMod.markOrderPaid({
    orderId: failedOrder.id,
    razorpayPaymentId: "pay_should_not_apply",
  });
  assert.equal(failedRes.changed, false);
  assert.equal(h.db.shop_daily_order_counters.size, 0);

  // 2. First verified order for Shop A on Dec 19 gets "01"
  h.setFakeNow("2026-12-19T06:00:00.000Z"); // 11:30 AM IST
  const o1 = h.seedOrder({ shopId: SHOP_A_ID });
  const verify1Res = await h.verifyRoute.POST(
    makeReq("http://localhost/api/payments/verify", "POST", {
      orderId: o1.id,
      razorpayOrderId: o1.razorpay_order_id,
      razorpayPaymentId: "pay_shopA_1",
      razorpaySignature: h.signPayment(o1.razorpay_order_id, "pay_shopA_1"),
    })
  );
  assert.equal(verify1Res.status, 200);
  const v1Json = await verify1Res.json();
  assert.equal(v1Json.status, "accepted");
  assert.equal(v1Json.dailyOrderNumber, "01");
  assert.equal(o1.daily_order_date, "2026-12-19");

  // 3. Duplicate verify & duplicate webhook NEVER increment counter or re-notify
  const dupVerifyRes = await h.verifyRoute.POST(
    makeReq("http://localhost/api/payments/verify", "POST", {
      orderId: o1.id,
      razorpayOrderId: o1.razorpay_order_id,
      razorpayPaymentId: "pay_shopA_1",
      razorpaySignature: h.signPayment(o1.razorpay_order_id, "pay_shopA_1"),
    })
  );
  const dupVJson = await dupVerifyRes.json();
  assert.equal(dupVJson.alreadyProcessed, true);
  assert.equal(dupVJson.dailyOrderNumber, "01");

  const whPayload = JSON.stringify({
    event: "payment.captured",
    payload: {
      payment: {
        entity: { id: "pay_shopA_1", order_id: o1.razorpay_order_id, amount: o1.amount_paise, currency: "INR", status: "captured" },
      },
    },
  });
  const dupWhRes = await h.webhookRoute.POST(
    makeReq(`http://localhost/api/webhooks/razorpay/${SHOP_A_ID}`, "POST", whPayload, {
      "x-razorpay-signature": h.signWebhook(whPayload),
    }),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal(dupWhRes.status, 200);
  assert.equal(h.db.platform_commission_ledger.length, 1);
  assert.equal(h.db.shop_daily_order_counters.get(`${SHOP_A_ID}::2026-12-19`), 1);

  // 4. Second order at Shop A same day gets "02"
  const o2 = h.seedOrder({ shopId: SHOP_A_ID });
  const r2 = await h.markPaidMod.markOrderPaid({ orderId: o2.id, razorpayPaymentId: "pay_shopA_2" });
  assert.equal(r2.dailyOrderNumber, "02");

  // 5. Shop B on SAME day independently starts at "01"
  const oB1 = h.seedOrder({ shopId: SHOP_B_ID });
  const rB1 = await h.markPaidMod.markOrderPaid({ orderId: oB1.id, razorpayPaymentId: "pay_shopB_1" });
  assert.equal(rB1.dailyOrderNumber, "01");

  // 6. Next Asia/Kolkata day (Dec 20) resets Shop A back to "01"
  h.setFakeNow("2026-12-19T18:35:00.000Z"); // 00:05 AM IST on Dec 20
  const oNextDay = h.seedOrder({ shopId: SHOP_A_ID });
  const rNext = await h.markPaidMod.markOrderPaid({ orderId: oNextDay.id, razorpayPaymentId: "pay_shopA_dec20" });
  assert.equal(rNext.dailyOrderNumber, "01");
  assert.equal(oNextDay.daily_order_date, "2026-12-20");
});

test("Concurrency: Promise.all simultaneous payments for the same shop never get colliding daily numbers", async () => {
  const h = createDailyNumberHarness();
  const orders = Array.from({ length: 5 }, () => h.seedOrder({ shopId: SHOP_A_ID }));

  const results = await Promise.all(
    orders.map((ord, idx) =>
      h.markPaidMod.markOrderPaid({
        orderId: ord.id,
        razorpayPaymentId: `pay_conc_${idx}`,
      })
    )
  );

  const assignedNumbers = results.map((r) => r.dailyOrderNumber).sort();
  assert.deepEqual(assignedNumbers, ["01", "02", "03", "04", "05"]);
});

test("Backwards compatibility: pre-0031 missing RPC fallback still confirms paid order safely, while unrelated DB errors are NEVER swallowed", async () => {
  const h = createDailyNumberHarness();
  h.setSimulateMissingRpc(true);

  const oLegacy = h.seedOrder({ shopId: SHOP_A_ID });
  const res = await h.markPaidMod.markOrderPaid({
    orderId: oLegacy.id,
    razorpayPaymentId: "pay_fallback_1",
  });

  assert.equal(res.changed, true);
  assert.equal(res.status, "accepted");
  assert.equal(oLegacy.status, "accepted");

  // Unrelated RPC error mentioning function name (e.g. permission denied 42501 or constraint failure) MUST throw, never fall back silently
  h.setSimulateMissingRpc(false);
  h.setSimulateRpcFailure({ code: "42501", message: "permission denied for function confirm_paid_order_with_daily_number" });
  const oErr = h.seedOrder({ shopId: SHOP_A_ID });
  await assert.rejects(
    () => h.markPaidMod.markOrderPaid({ orderId: oErr.id, razorpayPaymentId: "pay_err_1" }),
    /permission denied/
  );
  assert.equal(oErr.status, "pending_payment");

  // Unrelated 42703 column error in orders search MUST return 500 instead of masking error
  h.setUser({ id: OWNER_A_ID });
  h.setSimulateOtherColumn42703(true);
  const badColRes = await h.shopOrdersRoute.GET(
    makeReq(`http://localhost/api/shops/${SHOP_A_ID}/orders?search=01`, "GET"),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal(badColRes.status, 500);
});

test("Student Payment Receipt PDF generation & Counter Handover without PIN/QR", async () => {
  const h = createDailyNumberHarness();
  const ord = h.seedOrder({ shopId: SHOP_A_ID, amountPaise: 2500 });
  const paidRes = await h.markPaidMod.markOrderPaid({
    orderId: ord.id,
    razorpayPaymentId: "pay_receipt_01",
  });
  assert.equal(paidRes.dailyOrderNumber, "01");

  // 1. Build receipt data and generate real PDF bytes using pdf-lib
  const receiptData = h.receiptMod.buildReceiptDataFromOrder({
    ...ord,
    shop: h.db.shops[0],
    document: h.db.documents[0],
  });
  assert.equal(receiptData.dailyOrderNumber, "01");
  assert.equal(receiptData.paymentStatus, "PAID");
  const pdfBytes = await h.receiptMod.buildReceiptPdfBytes(receiptData);
  assert.ok(pdfBytes instanceof Uint8Array);
  assert.ok(pdfBytes.length > 500);
  const header = Buffer.from(pdfBytes.slice(0, 5)).toString("ascii");
  assert.equal(header, "%PDF-");

  // 2. Business search by daily order number (#01 and 01) + fallback on missing column 42703
  h.setUser({ id: OWNER_A_ID });
  const searchRes = await h.shopOrdersRoute.GET(
    makeReq(`http://localhost/api/shops/${SHOP_A_ID}/orders?search=${encodeURIComponent("#01")}`, "GET"),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal(searchRes.status, 200);
  const searchJson = await searchRes.json();
  assert.equal(searchJson.orders.length, 1);
  assert.equal(searchJson.orders[0].daily_order_number, "01");

  h.setSimulateMissingDailyColumn(true);
  const fallbackSearchRes = await h.shopOrdersRoute.GET(
    makeReq(`http://localhost/api/shops/${SHOP_A_ID}/orders?search=01`, "GET"),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal(fallbackSearchRes.status, 200);
  h.setSimulateMissingDailyColumn(false);

  // 3. Handover: student cannot complete (403); non-ready cannot complete (409); ready & paid CAN complete by cashier without PIN/QR
  h.setUser({ id: STUDENT_A_ID });
  const studentPatch = await h.statusRoute.PATCH(
    makeReq(`http://localhost/api/orders/${ord.id}/status`, "PATCH", { status: "completed" }),
    { params: Promise.resolve({ orderId: ord.id }) }
  );
  assert.equal(studentPatch.status, 403);

  h.setUser({ id: OWNER_A_ID });
  const earlyComplete = await h.statusRoute.PATCH(
    makeReq(`http://localhost/api/orders/${ord.id}/status`, "PATCH", { status: "completed" }),
    { params: Promise.resolve({ orderId: ord.id }) }
  );
  assert.equal(earlyComplete.status, 409);

  await h.statusRoute.PATCH(
    makeReq(`http://localhost/api/orders/${ord.id}/status`, "PATCH", { status: "printing" }),
    { params: Promise.resolve({ orderId: ord.id }) }
  );
  await h.statusRoute.PATCH(
    makeReq(`http://localhost/api/orders/${ord.id}/status`, "PATCH", { status: "ready" }),
    { params: Promise.resolve({ orderId: ord.id }) }
  );

  // Cashier using staff JWT marks handed over cleanly (200)
  h.setUser(null);
  const cashierJwt = h.staffJwt.signStaffToken({
    staffId: STAFF_CASHIER_ROW_ID,
    userId: STAFF_CASHIER_USER_ID,
    shopId: SHOP_A_ID,
    role: "cashier",
  });
  const handoverRes = await h.statusRoute.PATCH(
    makeReq(`http://localhost/api/orders/${ord.id}/status`, "PATCH", { status: "completed" }, {
      authorization: `Bearer ${cashierJwt}`,
    }),
    { params: Promise.resolve({ orderId: ord.id }) }
  );
  assert.equal(handoverRes.status, 200);
  assert.equal(ord.status, "completed");
  const historyNote = h.db.order_status_history[h.db.order_status_history.length - 1];
  assert.equal(historyNote.to_status, "completed");
  assert.equal(historyNote.note, "Handed over at counter");

  // Unpaid ready order rejected at counter handover (409)
  const unpaidReady = h.seedOrder({ shopId: SHOP_A_ID, status: "ready" });
  const unpaidRes = await h.statusRoute.PATCH(
    makeReq(`http://localhost/api/orders/${unpaidReady.id}/status`, "PATCH", { status: "completed" }, {
      authorization: `Bearer ${cashierJwt}`,
    }),
    { params: Promise.resolve({ orderId: unpaidReady.id }) }
  );
  assert.equal(unpaidRes.status, 409);
});
