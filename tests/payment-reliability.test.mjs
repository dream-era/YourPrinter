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
const OWNER_B_ID = "bbbb2222-2222-4222-8222-222222222222";
const STUDENT_A_ID = "cccc3333-3333-4333-8333-333333333333";
const DOC_A_ID = "dddd4444-4444-4444-8444-444444444444";
const DOC_B_ID = "eeee5555-5555-4555-8555-555555555555";

const TEST_ENC_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const SHOP_A_SECRET = "rzp_test_secret_shop_a_987654321";
const SHOP_A_WEBHOOK = "whsec_test_shop_a_987654321";
const SHOP_B_SECRET = "rzp_test_secret_shop_b_123456789";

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
    if (Object.prototype.hasOwnProperty.call(extraMocks, request)) {
      return extraMocks[request];
    }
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
      return { NextResponse: MockNextResponse, after: (fn) => fn() };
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

function makeJsonReq(url, method, body, headers = {}) {
  return new Request(url, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
}

function createReliabilityHarness() {
  process.env.ENCRYPTION_KEY = TEST_ENC_KEY;

  const encryptionMod = loadTsModule("src/lib/security/encryption.ts", {});
  const shopASecret = encryptionMod.encryptSecret(SHOP_A_SECRET);
  const shopAWebhook = encryptionMod.encryptSecret(SHOP_A_WEBHOOK);
  const shopBSecret = encryptionMod.encryptSecret(SHOP_B_SECRET);

  let currentUser = { id: STUDENT_A_ID };
  let confirmRpcDelayMs = 0;
  let confirmRpcCalls = 0;
  let forceConfirmRpcError = null;
  let simulateMissingDailyRpc = false;

  let razorpayFetchPaymentCalls = 0;
  let razorpayOrdersCreateCalls = 0;
  let razorpayCreateBehavior = async ({ receipt }) => ({ id: `order_rzp_${receipt.slice(0, 8)}`, receipt });
  let razorpayOrdersAllBehavior = async () => ({ items: [] });
  let razorpayFetchPaymentBehavior = async (paymentId, keyId) => ({
    id: paymentId,
    status: "captured",
    currency: "INR",
    amount: 400,
    order_id: null,
    _keyIdUsed: keyId,
  });
  let razorpayFetchOrderPaymentsBehavior = async () => ({ items: [] });

  const db = {
    profiles: [
      { id: OWNER_A_ID, role: "owner", full_name: "Shop A Owner", phone: "9000000001" },
      { id: OWNER_B_ID, role: "owner", full_name: "Shop B Owner", phone: "9000000002" },
      { id: STUDENT_A_ID, role: "student", full_name: "Test Student", phone: "9000000011" },
    ],
    shops: [
      { id: SHOP_A_ID, owner_id: OWNER_A_ID, name: "Shop Alpha", status: "active", autoprint_enabled: false },
      { id: SHOP_B_ID, owner_id: OWNER_B_ID, name: "Shop Beta", status: "active", autoprint_enabled: false },
    ],
    shop_payment_settings: [
      {
        shop_id: SHOP_A_ID,
        razorpay_key_id: "rzp_test_shopA_key",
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
        razorpay_key_id: "rzp_test_shopB_key",
        razorpay_key_secret_enc: shopBSecret.ciphertext,
        razorpay_key_secret_iv: shopBSecret.iv,
        razorpay_key_secret_tag: shopBSecret.authTag,
        razorpay_webhook_secret_enc: null,
        razorpay_webhook_secret_iv: null,
        razorpay_webhook_secret_tag: null,
        status: "active",
        mode: "test",
        commission_bps: 500,
      },
    ],
    pricing: [
      {
        shop_id: SHOP_A_ID,
        bw_rate_paise: 100,
        color_rate_paise: 500,
        staple_rate_paise: 0,
        spiral_binding_rate_paise: 0,
        hardbound_rate_paise: 0,
        lamination_rate_paise: 0,
        urgent_fee_percent: 0,
        config: null,
      },
      {
        shop_id: SHOP_B_ID,
        bw_rate_paise: 200,
        color_rate_paise: 600,
        staple_rate_paise: 0,
        spiral_binding_rate_paise: 0,
        hardbound_rate_paise: 0,
        lamination_rate_paise: 0,
        urgent_fee_percent: 0,
        config: null,
      },
    ],
    documents: [
      {
        id: DOC_A_ID,
        uploaded_by: STUDENT_A_ID,
        shop_id: SHOP_A_ID,
        original_filename: "notes-a.pdf",
        page_count: 4,
        status: "ready",
      },
      {
        id: DOC_B_ID,
        uploaded_by: STUDENT_A_ID,
        shop_id: SHOP_B_ID,
        original_filename: "notes-b.pdf",
        page_count: 4,
        status: "ready",
      },
    ],
    orders: [],
    shop_daily_order_counters: new Map(),
    order_status_history: [],
    platform_commission_ledger: [],
    notifications: [],
    razorpay_webhook_events: [],
    shop_agents: [],
  };

  function matchRows(rows, filters) {
    return rows.filter((row) =>
      filters.every((f) => {
        if (f.type === "eq") return row[f.col] === f.val;
        if (f.type === "in") return Array.isArray(f.val) && f.val.includes(row[f.col]);
        if (f.type === "gte") return row[f.col] >= f.val;
        return true;
      })
    );
  }

  function createQueryBuilder(table) {
    const filters = [];
    let pendingAction = null;
    let payloadData = null;

    const builder = {
      select() {
        if (!pendingAction) pendingAction = "select";
        return builder;
      },
      insert(rows) {
        pendingAction = "insert";
        payloadData = Array.isArray(rows) ? rows : [rows];
        return builder;
      },
      update(patch) {
        pendingAction = "update";
        payloadData = patch;
        return builder;
      },
      upsert(rows) {
        pendingAction = "upsert";
        payloadData = Array.isArray(rows) ? rows : [rows];
        return builder;
      },
      eq(col, val) {
        filters.push({ type: "eq", col, val });
        return builder;
      },
      in(col, val) {
        filters.push({ type: "in", col, val });
        return builder;
      },
      gte(col, val) {
        filters.push({ type: "gte", col, val });
        return builder;
      },
      order() {
        return builder;
      },
      limit() {
        return builder;
      },
      async maybeSingle() {
        const res = await exec();
        if (res.error) return res;
        return { data: Array.isArray(res.data) ? (res.data[0] ?? null) : res.data, error: null };
      },
      async single() {
        const res = await exec();
        if (res.error) return res;
        const row = Array.isArray(res.data) ? res.data[0] : res.data;
        if (!row) return { data: null, error: { code: "PGRST116", message: "Row not found" } };
        return { data: row, error: null };
      },
      then(onFulfilled, onRejected) {
        return exec().then(onFulfilled, onRejected);
      },
    };

    async function exec() {
      const rows = db[table];
      if (!rows) return { data: [], error: null };

      if (pendingAction === "insert") {
        if (table === "orders") {
          for (const item of payloadData) {
            if (
              item.client_request_id &&
              rows.some(
                (r) =>
                  r.student_id === item.student_id &&
                  r.client_request_id === item.client_request_id
              )
            ) {
              return { data: null, error: { code: "23505", message: "duplicate client_request_id" } };
            }
          }
        }
        if (table === "razorpay_webhook_events") {
          for (const item of payloadData) {
            if (rows.some((r) => r.shop_id === item.shop_id && r.event_id === item.event_id)) {
              return { data: null, error: { code: "23505", message: "duplicate webhook event" } };
            }
          }
        }
        if (table === "platform_commission_ledger") {
          for (const item of payloadData) {
            if (rows.some((r) => r.order_id === item.order_id)) {
              return { data: null, error: { code: "23505", message: "duplicate commission ledger" } };
            }
          }
        }

        const inserted = payloadData.map((r) => ({
          id: r.id ?? crypto.randomUUID(),
          created_at: r.created_at ?? new Date().toISOString(),
          ...r,
        }));
        rows.push(...inserted);
        return { data: inserted.map((r) => ({ ...r })), error: null };
      }

      if (pendingAction === "update") {
        const matched = matchRows(rows, filters);
        for (const row of matched) {
          Object.assign(row, payloadData);
        }
        return { data: matched.map((r) => ({ ...r })), error: null };
      }

      if (pendingAction === "upsert") {
        const inserted = payloadData.map((r) => {
          rows.push(r);
          return r;
        });
        return { data: inserted, error: null };
      }

      return { data: matchRows(rows, filters).map((r) => ({ ...r })), error: null };
    }

    return builder;
  }

  let lockChain = Promise.resolve();
  function withDbRowLock(fn) {
    const next = lockChain.then(fn, fn);
    lockChain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  const supabaseClient = {
    from(table) {
      return createQueryBuilder(table);
    },
    async rpc(fnName, args) {
      if (fnName === "confirm_paid_order_with_daily_number") {
        confirmRpcCalls += 1;
        if (confirmRpcDelayMs > 0) {
          await new Promise((r) => setTimeout(r, confirmRpcDelayMs));
        }
        if (simulateMissingDailyRpc) {
          return {
            data: null,
            error: { code: "PGRST202", message: "Could not find the function public.confirm_paid_order_with_daily_number" },
          };
        }
        if (forceConfirmRpcError) {
          return { data: null, error: forceConfirmRpcError };
        }
        return withDbRowLock(async () => {
          const order = db.orders.find((o) => o.id === args.p_order_id);
          if (!order) return { data: [], error: null };
          if (order.status !== "pending_payment") {
            return {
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
            };
          }
          const istDate = new Date(args.p_paid_at || Date.now()).toLocaleDateString("en-CA", {
            timeZone: "Asia/Kolkata",
          });
          const key = `${order.shop_id}::${istDate}`;
          const nextNum = (db.shop_daily_order_counters.get(key) ?? 0) + 1;
          db.shop_daily_order_counters.set(key, nextNum);
          const formatted = String(nextNum).padStart(2, "0");

          order.status = "accepted";
          order.razorpay_payment_id = args.p_razorpay_payment_id;
          order.paid_at = args.p_paid_at;
          order.accepted_at = args.p_paid_at;
          order.daily_order_date = istDate;
          order.daily_order_number = formatted;

          return {
            data: [
              {
                changed: true,
                status: order.status,
                daily_order_date: istDate,
                daily_order_number: formatted,
                shop_id: order.shop_id,
                student_id: order.student_id,
                document_id: order.document_id,
                amount_paise: order.amount_paise,
                print_options: order.print_options,
              },
            ],
            error: null,
          };
        });
      }
      if (fnName === "claim_razorpay_webhook_event") {
        const existing = db.razorpay_webhook_events.find(
          (e) => e.shop_id === args.p_shop_id && e.event_id === args.p_event_id
        );
        if (!existing) {
          const row = {
            id: crypto.randomUUID(),
            shop_id: args.p_shop_id,
            event_id: args.p_event_id,
            event_type: args.p_event_type,
            status: "processing",
            attempts: 1,
            locked_at: new Date().toISOString(),
            processed_at: null,
            last_error: null,
          };
          db.razorpay_webhook_events.push(row);
          return { data: [{ claimed: true, current_status: "processing", attempts: 1 }], error: null };
        }
        return {
          data: [{ claimed: false, current_status: existing.status, attempts: existing.attempts }],
          error: null,
        };
      }
      return { data: null, error: null };
    },
  };

  class MockRazorpay {
    constructor(opts) {
      this.keyId = opts.key_id;
      this.orders = {
        create: async (params) => {
          razorpayOrdersCreateCalls += 1;
          return razorpayCreateBehavior(params, opts.key_id);
        },
        all: async (params) => razorpayOrdersAllBehavior(params, opts.key_id),
        fetchPayments: async (rzpOrderId) => razorpayFetchOrderPaymentsBehavior(rzpOrderId, opts.key_id),
      };
      this.payments = {
        fetch: async (paymentId) => {
          razorpayFetchPaymentCalls += 1;
          return razorpayFetchPaymentBehavior(paymentId, opts.key_id);
        },
      };
    }
  }

  const mocks = {
    razorpay: MockRazorpay,
    "@/lib/supabase/admin": { getServiceRoleClient: () => supabaseClient },
    "@/lib/supabase/server": { getServiceRoleClient: () => supabaseClient },
    "@/lib/auth/get-authenticated-user": {
      getAuthenticatedUser: async () => currentUser,
    },
    "@/lib/auth/staff-jwt": {
      extractStaffTokenFromRequest: () => null,
      verifyStaffToken: () => null,
    },
    "@/lib/auth/require-shop-access": {
      requireShopAccess: async () => ({ ok: true, shopId: SHOP_A_ID }),
    },
    "@/lib/security/rate-limit": {
      getStandardLimiter: () => null,
      getStrictLimiter: () => null,
      checkRateLimit: async () => ({ allowed: true }),
    },
    "@/lib/utils/after": {
      runAfter: (fn) => Promise.resolve(fn()),
    },
    "@/lib/notifications/push": {
      sendPushToUser: async () => {},
      sendSmsIfEnabled: async () => {},
      sendEmailIfEnabled: async () => {},
    },
  };

  return {
    db,
    mocks,
    setUser: (u) => {
      currentUser = u;
    },
    setConfirmRpcDelayMs: (ms) => {
      confirmRpcDelayMs = ms;
    },
    setForceConfirmRpcError: (err) => {
      forceConfirmRpcError = err;
    },
    setSimulateMissingDailyRpc: (flag) => {
      simulateMissingDailyRpc = flag;
    },
    setRazorpayCreateBehavior: (fn) => {
      razorpayCreateBehavior = fn;
    },
    setRazorpayOrdersAllBehavior: (fn) => {
      razorpayOrdersAllBehavior = fn;
    },
    setRazorpayFetchPaymentBehavior: (fn) => {
      razorpayFetchPaymentBehavior = fn;
    },
    setRazorpayFetchOrderPaymentsBehavior: (fn) => {
      razorpayFetchOrderPaymentsBehavior = fn;
    },
    getMetrics: () => ({
      confirmRpcCalls,
      razorpayFetchPaymentCalls,
      razorpayOrdersCreateCalls,
    }),
    signPayment: (rzpOrderId, paymentId, secret = SHOP_A_SECRET) =>
      crypto.createHmac("sha256", secret).update(`${rzpOrderId}|${paymentId}`).digest("hex"),
    signWebhook: (rawBody, secret = SHOP_A_WEBHOOK) =>
      crypto.createHmac("sha256", secret).update(rawBody).digest("hex"),
    loadTsModule: (relPath) => loadTsModule(relPath, mocks),
  };
}

test("Concurrent payment confirmation across verify/reconcile/markOrderPaid yields single transition & no duplicate ledger/notifications", async () => {
  const h = createReliabilityHarness();
  const markPaidMod = h.loadTsModule("src/lib/orders/mark-paid.ts");

  const orderId = crypto.randomUUID();
  h.db.orders.push({
    id: orderId,
    shop_id: SHOP_A_ID,
    student_id: STUDENT_A_ID,
    document_id: DOC_A_ID,
    status: "pending_payment",
    amount_paise: 400,
    razorpay_order_id: "order_rzp_conc_1",
    razorpay_payment_id: null,
    print_options: { color: "bw", sides: "single", copies: 1 },
  });

  // 15 concurrent callers racing markOrderPaid with slow DB RPC
  h.setConfirmRpcDelayMs(20);
  const results = await Promise.all(
    Array.from({ length: 15 }, () =>
      markPaidMod.markOrderPaid({
        orderId,
        razorpayPaymentId: "pay_conc_1",
        commissionBps: 1000,
      })
    )
  );

  const winners = results.filter((r) => r.changed === true);
  assert.equal(winners.length, 1);
  assert.equal(winners[0].dailyOrderNumber, "01");
  for (const loser of results.filter((r) => !r.changed)) {
    assert.equal(loser.status, "accepted");
    assert.equal(loser.dailyOrderNumber, "01");
  }
  assert.equal(h.db.shop_daily_order_counters.get(`${SHOP_A_ID}::${winners[0].dailyOrderDate}`), 1);
  assert.equal(h.db.order_status_history.filter((x) => x.order_id === orderId).length, 1);
  assert.equal(h.db.platform_commission_ledger.filter((x) => x.order_id === orderId).length, 1);
  assert.equal(
    h.db.notifications.filter((n) => n.order_id === orderId && n.user_id === OWNER_A_ID).length,
    1
  );
});

test("Webhook-first and verify-first both preserve daily number, and already-confirmed verify skips markOrderPaid & Razorpay fetch", async () => {
  const h = createReliabilityHarness();
  const verifyRoute = h.loadTsModule("src/app/api/payments/verify/route.ts");
  const webhookRoute = h.loadTsModule("src/app/api/webhooks/razorpay/[shopId]/route.ts");

  // Case A: Webhook arrives first -> verify arrives second
  const order1Id = crypto.randomUUID();
  h.db.orders.push({
    id: order1Id,
    shop_id: SHOP_A_ID,
    student_id: STUDENT_A_ID,
    document_id: DOC_A_ID,
    status: "pending_payment",
    amount_paise: 400,
    razorpay_order_id: "order_wh_first",
    razorpay_payment_id: null,
    print_options: { color: "bw", sides: "single", copies: 1 },
  });

  const whPayload = JSON.stringify({
    event: "payment.captured",
    payload: {
      payment: {
        entity: { id: "pay_wh_first", order_id: "order_wh_first", amount: 400, currency: "INR", status: "captured" },
      },
    },
  });
  const whRes = await webhookRoute.POST(
    makeJsonReq(`http://localhost/api/webhooks/razorpay/${SHOP_A_ID}`, "POST", whPayload, {
      "x-razorpay-signature": h.signWebhook(whPayload),
      "x-razorpay-event-id": "evt_wh_first_1",
    }),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal(whRes.status, 200);
  const rpcCountAfterWh = h.getMetrics().confirmRpcCalls;

  const verifyAfterWh = await verifyRoute.POST(
    makeJsonReq("http://localhost/api/payments/verify", "POST", {
      orderId: order1Id,
      razorpayOrderId: "order_wh_first",
      razorpayPaymentId: "pay_wh_first",
      razorpaySignature: h.signPayment("order_wh_first", "pay_wh_first"),
    })
  );
  assert.equal(verifyAfterWh.status, 200);
  const vJson = await verifyAfterWh.json();
  assert.equal(vJson.alreadyProcessed, true);
  assert.equal(vJson.status, "accepted");
  assert.equal(vJson.dailyOrderNumber, "01");
  assert.equal(h.getMetrics().confirmRpcCalls, rpcCountAfterWh, "Already-confirmed verify must not re-run RPC");
  assert.equal(h.getMetrics().razorpayFetchPaymentCalls, 0, "Already-confirmed verify must not hit Razorpay fetch");

  // Case B: Verify arrives first -> webhook arrives second
  const order2Id = crypto.randomUUID();
  h.db.orders.push({
    id: order2Id,
    shop_id: SHOP_A_ID,
    student_id: STUDENT_A_ID,
    document_id: DOC_A_ID,
    status: "pending_payment",
    amount_paise: 400,
    razorpay_order_id: "order_verify_first",
    razorpay_payment_id: null,
    print_options: { color: "bw", sides: "single", copies: 1 },
  });
  h.setRazorpayFetchPaymentBehavior(async (paymentId) => ({
    id: paymentId,
    status: "captured",
    currency: "INR",
    amount: 400,
    order_id: "order_verify_first",
  }));

  const vFirstRes = await verifyRoute.POST(
    makeJsonReq("http://localhost/api/payments/verify", "POST", {
      orderId: order2Id,
      razorpayOrderId: "order_verify_first",
      razorpayPaymentId: "pay_verify_first",
      razorpaySignature: h.signPayment("order_verify_first", "pay_verify_first"),
    })
  );
  assert.equal(vFirstRes.status, 200);
  const vFirstJson = await vFirstRes.json();
  assert.equal(vFirstJson.alreadyProcessed, false);
  assert.equal(vFirstJson.dailyOrderNumber, "02");

  const whPayload2 = JSON.stringify({
    event: "payment.captured",
    payload: {
      payment: {
        entity: { id: "pay_verify_first", order_id: "order_verify_first", amount: 400, currency: "INR", status: "captured" },
      },
    },
  });
  const whAfterVerify = await webhookRoute.POST(
    makeJsonReq(`http://localhost/api/webhooks/razorpay/${SHOP_A_ID}`, "POST", whPayload2, {
      "x-razorpay-signature": h.signWebhook(whPayload2),
      "x-razorpay-event-id": "evt_wh_second_2",
    }),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal(whAfterVerify.status, 200);
  assert.equal(h.db.platform_commission_ledger.filter((l) => l.order_id === order2Id).length, 1);
  assert.equal(h.db.orders.find((o) => o.id === order2Id).daily_order_number, "02");
});

test("Razorpay timeouts are treated as uncertain: verify returns 504, reconcile returns 504 without failing order, orders.create recovers or stays pending_payment", async () => {
  const h = createReliabilityHarness();
  const clientMod = h.loadTsModule("src/lib/razorpay/client.ts");
  const verifyRoute = h.loadTsModule("src/app/api/payments/verify/route.ts");
  const reconcileRoute = h.loadTsModule("src/app/api/orders/[orderId]/reconcile/route.ts");
  const ordersRoute = h.loadTsModule("src/app/api/orders/route.ts");

  // 1. withRazorpayTimeout rejects with RazorpayTimeoutError when exceeded
  await assert.rejects(
    clientMod.withRazorpayTimeout(new Promise((resolve) => setTimeout(resolve, 120)), "test.op", 20),
    (err) => err instanceof clientMod.RazorpayTimeoutError && clientMod.isRazorpayTimeoutError(err)
  );

  // 2. Verify route timeout -> HTTP 504 with retryable & uncertain flags, order remains pending_payment
  const orderId = crypto.randomUUID();
  h.db.orders.push({
    id: orderId,
    shop_id: SHOP_A_ID,
    student_id: STUDENT_A_ID,
    document_id: DOC_A_ID,
    status: "pending_payment",
    amount_paise: 400,
    razorpay_order_id: "order_timeout_1",
    razorpay_payment_id: null,
  });

  h.setRazorpayFetchPaymentBehavior(async () => {
    throw new clientMod.RazorpayTimeoutError("payments.fetch", 8000);
  });
  const verifyTimeoutRes = await verifyRoute.POST(
    makeJsonReq("http://localhost/api/payments/verify", "POST", {
      orderId,
      razorpayOrderId: "order_timeout_1",
      razorpayPaymentId: "pay_timeout_1",
      razorpaySignature: h.signPayment("order_timeout_1", "pay_timeout_1"),
    })
  );
  assert.equal(verifyTimeoutRes.status, 504);
  const verifyTimeoutJson = await verifyTimeoutRes.json();
  assert.equal(verifyTimeoutJson.retryable, true);
  assert.equal(verifyTimeoutJson.uncertain, true);
  assert.equal(h.db.orders[0].status, "pending_payment");

  // 3. Reconcile route timeout -> HTTP 504 (errorKind: timeout), order remains pending_payment
  h.setRazorpayFetchOrderPaymentsBehavior(async () => {
    const err = new Error("Request timed out");
    err.code = "ETIMEDOUT";
    throw err;
  });
  const recTimeoutRes = await reconcileRoute.POST(
    makeJsonReq(`http://localhost/api/orders/${orderId}/reconcile`, "POST"),
    { params: Promise.resolve({ orderId }) }
  );
  assert.equal(recTimeoutRes.status, 504);
  const recTimeoutJson = await recTimeoutRes.json();
  assert.equal(recTimeoutJson.outcome, "error");
  assert.equal(recTimeoutJson.errorKind, "timeout");
  assert.equal(h.db.orders[0].status, "pending_payment");

  // 4. orders.create timeout WITHOUT upstream match -> leaves pending_payment & returns 504 uncertain:true
  const reqIdUnresolved = crypto.randomUUID();
  h.setRazorpayCreateBehavior(async () => {
    const err = new Error("connect ETIMEDOUT");
    err.code = "ETIMEDOUT";
    throw err;
  });
  h.setRazorpayOrdersAllBehavior(async () => ({ items: [] }));
  const orderTimeoutRes = await ordersRoute.POST(
    makeJsonReq("http://localhost/api/orders", "POST", {
      shopId: SHOP_A_ID,
      documentId: DOC_A_ID,
      clientRequestId: reqIdUnresolved,
      printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none", lamination: false },
    })
  );
  assert.equal(orderTimeoutRes.status, 504);
  const orderTimeoutJson = await orderTimeoutRes.json();
  assert.equal(orderTimeoutJson.uncertain, true);
  assert.equal(orderTimeoutJson.retryable, true);
  const pendingRow = h.db.orders.find((o) => o.id === orderTimeoutJson.orderId);
  assert.equal(pendingRow.status, "pending_payment", "Timed-out orders.create must NOT mark order failed");

  // 5. orders.create timeout WITH upstream match on receipt -> recovers razorpay_order_id & returns 200!
  const reqIdRecovered = crypto.randomUUID();
  let capturedReceipt = null;
  h.setRazorpayCreateBehavior(async ({ receipt }) => {
    capturedReceipt = receipt;
    throw new clientMod.RazorpayTimeoutError("orders.create", 8000);
  });
  h.setRazorpayOrdersAllBehavior(async () => ({
    items: [{ id: "order_rzp_recovered_timeout", receipt: capturedReceipt }],
  }));
  const recoveredRes = await ordersRoute.POST(
    makeJsonReq("http://localhost/api/orders", "POST", {
      shopId: SHOP_A_ID,
      documentId: DOC_A_ID,
      clientRequestId: reqIdRecovered,
      printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none", lamination: false },
    })
  );
  assert.equal(recoveredRes.status, 200);
  const recoveredJson = await recoveredRes.json();
  assert.equal(recoveredJson.razorpayOrderId, "order_rzp_recovered_timeout");
});

test("Duplicate order submission, already-paid retry block, delayed DB error on reconcile, and per-shop key isolation", async () => {
  const h = createReliabilityHarness();
  const ordersRoute = h.loadTsModule("src/app/api/orders/route.ts");
  const verifyRoute = h.loadTsModule("src/app/api/payments/verify/route.ts");
  const reconcileRoute = h.loadTsModule("src/app/api/orders/[orderId]/reconcile/route.ts");

  const dupClientReqId = crypto.randomUUID();
  let slowCreateCount = 0;
  h.setRazorpayCreateBehavior(async ({ receipt }, keyId) => {
    slowCreateCount += 1;
    await new Promise((r) => setTimeout(r, 40));
    return { id: `order_rzp_${receipt.slice(0, 8)}`, _keyId: keyId };
  });

  // Concurrent duplicate submission with the same clientRequestId -> 1 DB order, 1 Razorpay order
  const [res1, res2] = await Promise.all([
    ordersRoute.POST(
      makeJsonReq("http://localhost/api/orders", "POST", {
        shopId: SHOP_A_ID,
        documentId: DOC_A_ID,
        clientRequestId: dupClientReqId,
        printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none", lamination: false },
      })
    ),
    ordersRoute.POST(
      makeJsonReq("http://localhost/api/orders", "POST", {
        shopId: SHOP_A_ID,
        documentId: DOC_A_ID,
        clientRequestId: dupClientReqId,
        printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none", lamination: false },
      })
    ),
  ]);
  assert.equal(res1.status, 200);
  assert.equal(res2.status, 200);
  const j1 = await res1.json();
  const j2 = await res2.json();
  assert.equal(j1.orderId, j2.orderId);
  assert.equal(j1.razorpayOrderId, j2.razorpayOrderId);
  assert.equal(j1.razorpayKeyId, "rzp_test_shopA_key");
  assert.equal(slowCreateCount, 1);

  // Confirm payment, then retry POST /api/orders with same clientRequestId -> 409 alreadyPaid: true (blocks double charge)
  h.setRazorpayFetchPaymentBehavior(async (pid) => ({
    id: pid,
    status: "captured",
    currency: "INR",
    amount: 400,
    order_id: j1.razorpayOrderId,
  }));
  const verifyRes = await verifyRoute.POST(
    makeJsonReq("http://localhost/api/payments/verify", "POST", {
      orderId: j1.orderId,
      razorpayOrderId: j1.razorpayOrderId,
      razorpayPaymentId: "pay_dup_block_1",
      razorpaySignature: h.signPayment(j1.razorpayOrderId, "pay_dup_block_1"),
    })
  );
  assert.equal(verifyRes.status, 200);

  const retryPaidOrderRes = await ordersRoute.POST(
    makeJsonReq("http://localhost/api/orders", "POST", {
      shopId: SHOP_A_ID,
      documentId: DOC_A_ID,
      clientRequestId: dupClientReqId,
      printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none", lamination: false },
    })
  );
  assert.equal(retryPaidOrderRes.status, 409);
  const retryPaidJson = await retryPaidOrderRes.json();
  assert.equal(retryPaidJson.alreadyPaid, true);
  assert.equal(retryPaidJson.dailyOrderNumber, "01");

  // Failed attempt whose payment WAS actually captured at Razorpay is detected cleanly without new checkout
  const failedCapturedId = crypto.randomUUID();
  const failedCapturedReqId = crypto.randomUUID();
  h.db.orders.push({
    id: failedCapturedId,
    shop_id: SHOP_A_ID,
    student_id: STUDENT_A_ID,
    document_id: DOC_A_ID,
    client_request_id: failedCapturedReqId,
    status: "failed",
    amount_paise: 400,
    razorpay_order_id: "order_failed_yet_captured",
    razorpay_payment_id: null,
  });
  h.setRazorpayFetchOrderPaymentsBehavior(async (rzpId) => ({
    items:
      rzpId === "order_failed_yet_captured"
        ? [{ id: "pay_late_cap", status: "captured", currency: "INR", amount: 400 }]
        : [],
  }));
  const failedRetryRes = await ordersRoute.POST(
    makeJsonReq("http://localhost/api/orders", "POST", {
      shopId: SHOP_A_ID,
      documentId: DOC_A_ID,
      clientRequestId: failedCapturedReqId,
      printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none", lamination: false },
    })
  );
  assert.equal(failedRetryRes.status, 409);
  assert.equal((await failedRetryRes.json()).paymentAlreadyCaptured, true);

  // Captured payment where DB confirmation temporarily fails returns HTTP 500 on /reconcile, then succeeds on retry!
  const delayedOrderId = crypto.randomUUID();
  h.db.orders.push({
    id: delayedOrderId,
    shop_id: SHOP_B_ID,
    student_id: STUDENT_A_ID,
    document_id: DOC_B_ID,
    status: "pending_payment",
    amount_paise: 800,
    razorpay_order_id: "order_delayed_db_1",
    razorpay_payment_id: null,
    print_options: { color: "bw", sides: "single", copies: 1 },
  });
  let keyUsedByShopB = null;
  h.setRazorpayFetchOrderPaymentsBehavior(async (_rzpId, keyId) => {
    keyUsedByShopB = keyId;
    return {
      items: [{ id: "pay_delayed_db_1", status: "captured", currency: "INR", amount: 800 }],
    };
  });
  h.setForceConfirmRpcError({ code: "57014", message: "transient statement timeout" });
  const dbErrReconcileRes = await reconcileRoute.POST(
    makeJsonReq(`http://localhost/api/orders/${delayedOrderId}/reconcile`, "POST"),
    { params: Promise.resolve({ orderId: delayedOrderId }) }
  );
  assert.equal(dbErrReconcileRes.status, 500);
  const dbErrJson = await dbErrReconcileRes.json();
  assert.equal(dbErrJson.outcome, "error");
  assert.equal(dbErrJson.errorKind, "database");
  assert.equal(keyUsedByShopB, "rzp_test_shopB_key", "Shop B must use Shop B credentials");

  // Retry succeeds & applies Shop B commission_bps (500 bps -> 40 paise on 800 paise)
  h.setForceConfirmRpcError(null);
  const retryRecRes = await reconcileRoute.POST(
    makeJsonReq(`http://localhost/api/orders/${delayedOrderId}/reconcile`, "POST"),
    { params: Promise.resolve({ orderId: delayedOrderId }) }
  );
  assert.equal(retryRecRes.status, 200);
  const retryRecJson = await retryRecRes.json();
  assert.equal(retryRecJson.outcome, "marked_paid");
  assert.equal(retryRecJson.dailyOrderNumber, "01");
  const ledgerB = h.db.platform_commission_ledger.find((l) => l.order_id === delayedOrderId);
  assert.equal(ledgerB.commission_bps, 500);
  assert.equal(ledgerB.commission_paise, 40);
});

test("Concurrent HTTP verify + reconcile + webhook race on the same order produces single daily number and zero duplicates", async () => {
  const h = createReliabilityHarness();
  const verifyRoute = h.loadTsModule("src/app/api/payments/verify/route.ts");
  const reconcileRoute = h.loadTsModule("src/app/api/orders/[orderId]/reconcile/route.ts");
  const webhookRoute = h.loadTsModule("src/app/api/webhooks/razorpay/[shopId]/route.ts");

  const raceOrderId = crypto.randomUUID();
  const raceRzpOrderId = "order_race_http_1";
  const racePaymentId = "pay_race_http_1";
  h.db.orders.push({
    id: raceOrderId,
    shop_id: SHOP_A_ID,
    student_id: STUDENT_A_ID,
    document_id: DOC_A_ID,
    status: "pending_payment",
    amount_paise: 400,
    razorpay_order_id: raceRzpOrderId,
    razorpay_payment_id: null,
    print_options: { color: "bw", sides: "single", copies: 1 },
  });

  h.setConfirmRpcDelayMs(25);
  h.setRazorpayFetchPaymentBehavior(async (pid) => ({
    id: pid,
    status: "captured",
    currency: "INR",
    amount: 400,
    order_id: raceRzpOrderId,
  }));
  h.setRazorpayFetchOrderPaymentsBehavior(async () => ({
    items: [{ id: racePaymentId, status: "captured", currency: "INR", amount: 400 }],
  }));

  const verifySig = h.signPayment(raceRzpOrderId, racePaymentId);
  const whPayload = JSON.stringify({
    event: "payment.captured",
    payload: {
      payment: {
        entity: { id: racePaymentId, order_id: raceRzpOrderId, amount: 400, currency: "INR", status: "captured" },
      },
    },
  });

  const verifyCalls = Array.from({ length: 10 }, () =>
    verifyRoute
      .POST(
        makeJsonReq("http://localhost/api/payments/verify", "POST", {
          orderId: raceOrderId,
          razorpayOrderId: raceRzpOrderId,
          razorpayPaymentId: racePaymentId,
          razorpaySignature: verifySig,
        })
      )
      .then(async (res) => ({ kind: "verify", status: res.status, body: await res.json() }))
  );

  const reconcileCall = reconcileRoute
    .POST(makeJsonReq(`http://localhost/api/orders/${raceOrderId}/reconcile`, "POST"), {
      params: Promise.resolve({ orderId: raceOrderId }),
    })
    .then(async (res) => ({ kind: "reconcile", status: res.status, body: await res.json() }));

  const webhookCall = webhookRoute
    .POST(
      makeJsonReq(`http://localhost/api/webhooks/razorpay/${SHOP_A_ID}`, "POST", whPayload, {
        "x-razorpay-signature": h.signWebhook(whPayload),
        "x-razorpay-event-id": "evt_race_http_1",
      }),
      { params: Promise.resolve({ shopId: SHOP_A_ID }) }
    )
    .then(async (res) => ({ kind: "webhook", status: res.status, body: await res.json() }));

  const allResponses = await Promise.all([...verifyCalls, reconcileCall, webhookCall]);

  for (const r of allResponses) {
    assert.equal(r.status, 200, `${r.kind} unexpected HTTP status ${r.status}`);
  }

  const verifyBodies = allResponses.filter((r) => r.kind === "verify").map((r) => r.body);
  const freshVerifyWinners = verifyBodies.filter((b) => b.alreadyProcessed === false);
  const recBody = allResponses.find((r) => r.kind === "reconcile").body;
  const freshWinners = freshVerifyWinners.length + (recBody.outcome === "marked_paid" ? 1 : 0);
  // Note: webhook or one verify/reconcile may win; total transitions in DB must be strictly 1.
  assert.ok(freshWinners <= 1, "At most one HTTP verify/reconcile response can report fresh transition");
  for (const b of verifyBodies) {
    assert.equal(b.status, "accepted");
    assert.equal(b.dailyOrderNumber, "01");
  }

  assert.equal(h.db.orders.find((o) => o.id === raceOrderId).status, "accepted");
  assert.equal(h.db.orders.find((o) => o.id === raceOrderId).daily_order_number, "01");
  assert.equal(h.db.order_status_history.filter((x) => x.order_id === raceOrderId).length, 1);
  assert.equal(h.db.platform_commission_ledger.filter((x) => x.order_id === raceOrderId).length, 1);
  assert.equal(
    h.db.notifications.filter((n) => n.order_id === raceOrderId && n.user_id === OWNER_A_ID).length,
    1
  );
});
