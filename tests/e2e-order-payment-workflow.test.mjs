import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Module from "node:module";
import ts from "typescript";

const ROOT = process.cwd();
const TEST_ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function createOrderWorkflowHarness() {
  const SHOP_ID = "11111111-1111-4111-8111-111111111111";
  const STUDENT_ID = "22222222-2222-4222-8222-222222222222";
  const OWNER_ID = "33333333-3333-4333-8333-333333333333";
  const DOC_ID = "44444444-4444-4444-8444-444444444444";

  let activeUserId = STUDENT_ID;
  let razorpayCapturedAmount = 1500;
  let simulateRpc42702 = false;
  let rzpOrderSeq = 0;

  const db = {
    shops: [{ id: SHOP_ID, owner_id: OWNER_ID, status: "active", name: "Campus Print", autoprint_enabled: false }],
    documents: [{ id: DOC_ID, uploaded_by: STUDENT_ID, shop_id: SHOP_ID, status: "ready", original_filename: "notes.pdf", page_count: 5 }],
    profiles: [
      { id: STUDENT_ID, full_name: "Test Student", phone: "9999999999", role: "student" },
      { id: OWNER_ID, full_name: "Shop Owner", phone: "8888888888", role: "owner" },
    ],
    orders: [],
    counters: new Map(),
    order_status_history: [],
    platform_commission_ledger: [],
    print_jobs: [],
    notifications: [],
  };

  const prevEnc = process.env.ENCRYPTION_KEY;
  process.env.ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;

  // Load encryption helper first to encrypt test Razorpay credentials
  function compileTs(relPath, extraMocks = {}) {
    const absPath = path.resolve(ROOT, relPath);
    const cache = {};
    const originalLoad = Module._load;

    function resolveTs(basePath) {
      if (fs.existsSync(basePath) && fs.statSync(basePath).isFile()) return basePath;
      if (fs.existsSync(`${basePath}.ts`)) return `${basePath}.ts`;
      if (fs.existsSync(`${basePath}.tsx`)) return `${basePath}.tsx`;
      return null;
    }

    function compile(filePath) {
      if (cache[filePath]) return cache[filePath].exports;
      const src = fs.readFileSync(filePath, "utf8");
      const { outputText } = ts.transpileModule(src, {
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

    Module._load = function (request, parent, isMain) {
      if (Object.prototype.hasOwnProperty.call(extraMocks, request)) {
        return extraMocks[request];
      }
      if (request.startsWith("@/")) {
        const target = resolveTs(path.resolve(ROOT, "src", request.slice(2)));
        if (target) return compile(target);
      }
      if (request.startsWith(".") && parent?.filename) {
        const target = resolveTs(path.resolve(path.dirname(parent.filename), request));
        if (target) return compile(target);
      }
      return originalLoad.call(this, request, parent, isMain);
    };

    try {
      return compile(absPath);
    } finally {
      Module._load = originalLoad;
    }
  }

  const enc = compileTs("src/lib/security/encryption.ts");
  const KEY_SECRET = "test_shop_key_secret_abc";
  const encryptedCreds = {
    shop_id: SHOP_ID,
    razorpay_key_id: "rzp_test_shop12345",
    razorpay_key_secret_enc: enc.encryptSecret(KEY_SECRET),
    razorpay_webhook_secret_enc: null,
    status: "active",
    mode: "test",
    commission_bps: 1000,
    razorpay_merchant_name: "Campus Print",
  };

  function makeQuery(table) {
    const state = { filters: [], inFilters: [], op: "select", payload: null };

    const applyFilters = (rows) =>
      rows.filter((row) => {
        for (const f of state.filters) {
          if (row[f.col] !== f.val) return false;
        }
        for (const inf of state.inFilters) {
          if (!inf.vals.includes(row[inf.col])) return false;
        }
        return true;
      });

    const exec = async () => {
      const rows = db[table] || [];
      if (state.op === "select") {
        const matched = applyFilters(rows).map((r) => {
          if (table === "orders") {
            return {
              ...r,
              student: db.profiles.find((p) => p.id === r.student_id) || null,
              document: db.documents.find((d) => d.id === r.document_id) || null,
              shop: db.shops.find((s) => s.id === r.shop_id) || null,
            };
          }
          return { ...r };
        });
        if (state.singleMode === "single") {
          return matched[0]
            ? { data: matched[0], error: null }
            : { data: null, error: { code: "PGRST116", message: "Not found" } };
        }
        if (state.singleMode === "maybeSingle") {
          return { data: matched[0] || null, error: null };
        }
        return { data: matched, error: null };
      }

      if (state.op === "insert") {
        const row = { id: crypto.randomUUID(), created_at: new Date().toISOString(), ...state.payload };
        if (table === "print_jobs") {
          const dupActive = db.print_jobs.find(
            (j) => j.order_id === row.order_id && ["queued", "claimed", "printing"].includes(j.status)
          );
          if (dupActive) {
            return { data: null, error: { code: "23505", message: "duplicate active print_job" } };
          }
        }
        rows.push(row);
        if (state.singleMode) {
          return { data: { ...row }, error: null };
        }
        return { data: [{ ...row }], error: null };
      }

      if (state.op === "update") {
        const matched = applyFilters(rows);
        for (const r of matched) {
          Object.assign(r, state.payload);
        }
        if (state.singleMode === "maybeSingle") {
          return { data: matched[0] ? { ...matched[0] } : null, error: null };
        }
        return { data: matched.map((m) => ({ ...m })), error: null };
      }

      return { data: null, error: null };
    };

    const builder = {
      select() {
        if (state.op === "select") return builder;
        return builder;
      },
      insert(payload) {
        state.op = "insert";
        state.payload = payload;
        return builder;
      },
      update(payload) {
        state.op = "update";
        state.payload = payload;
        return builder;
      },
      eq(col, val) {
        state.filters.push({ col, val });
        return builder;
      },
      in(col, vals) {
        state.inFilters.push({ col, vals });
        return builder;
      },
      order() {
        return builder;
      },
      limit() {
        return builder;
      },
      single() {
        state.singleMode = "single";
        return exec();
      },
      maybeSingle() {
        state.singleMode = "maybeSingle";
        return exec();
      },
      then(resolve, reject) {
        return exec().then(resolve, reject);
      },
    };
    return builder;
  }

  const supabaseAdmin = {
    from(table) {
      if (table === "shop_payment_settings") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: encryptedCreds, error: null }),
              single: async () => ({ data: encryptedCreds, error: null }),
            }),
          }),
        };
      }
      return makeQuery(table);
    },
    async rpc(fnName, args) {
      if (fnName !== "confirm_paid_order_with_daily_number") {
        return { data: null, error: { code: "PGRST202", message: "missing rpc" } };
      }
      if (simulateRpc42702) {
        return { data: null, error: { code: "42702", message: 'column reference "shop_id" is ambiguous' } };
      }
      const order = db.orders.find((o) => o.id === args.p_order_id);
      if (!order) {
        return { data: null, error: { code: "P0002", message: "Order not found" } };
      }
      if (order.status !== "pending_payment") {
        return {
          data: [
            {
              changed: false,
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
        };
      }
      const istDate = "2026-12-25";
      const key = `${order.shop_id}:${istDate}`;
      const next = (db.counters.get(key) || 0) + 1;
      db.counters.set(key, next);
      const dailyNum = String(next).padStart(2, "0");

      order.status = "accepted";
      order.razorpay_payment_id = args.p_razorpay_payment_id;
      order.paid_at = args.p_paid_at;
      order.accepted_at = args.p_paid_at;
      order.daily_order_date = istDate;
      order.daily_order_number = dailyNum;

      return {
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
      };
    },
  };

  const mockRazorpayClient = {
    orders: {
      create: async (opts) => ({
        id: `order_rzp_${++rzpOrderSeq}`,
        amount: opts.amount,
        currency: opts.currency,
      }),
      fetchPayments: async () => ({
        items: [{ id: "pay_test_ok_1", status: "captured", amount: razorpayCapturedAmount, currency: "INR" }],
      }),
    },
    payments: {
      fetch: async (paymentId) => {
        const ord = db.orders[0];
        return {
          id: paymentId,
          status: "captured",
          amount: razorpayCapturedAmount,
          currency: "INR",
          order_id: ord?.razorpay_order_id || "order_rzp_1",
        };
      },
    },
  };

  const commonMocks = {
    "@/lib/supabase/admin": { getServiceRoleClient: () => supabaseAdmin },
    "@/lib/supabase/server": { getServiceRoleClient: () => supabaseAdmin },
    "@/lib/auth/get-authenticated-user": {
      getAuthenticatedUser: async () => ({ id: activeUserId }),
    },
    "@/lib/auth/require-shop-access": {
      requireShopPermission: async () => ({
        ok: true,
        userId: OWNER_ID,
        role: "owner",
        shopId: SHOP_ID,
      }),
      hasShopPermission: () => true,
    },
    "@/lib/security/rate-limit": {
      checkRateLimit: async () => ({ allowed: true }),
      getStandardLimiter: () => ({}),
      getStrictLimiter: () => ({}),
    },
    "@/lib/pricing/calculate": {
      calculateOrderPrice: async () => ({ totalAmountPaise: 1500, pageCount: 5 }),
    },
    "@/lib/razorpay/client": {
      getShopRazorpayClient: async () => ({
        client: mockRazorpayClient,
        credentials: {
          keyId: "rzp_test_shop12345",
          keySecret: KEY_SECRET,
          webhookSecret: null,
          commissionBps: 1000,
        },
      }),
      withRazorpayTimeout: async (p) => p,
      isRazorpayTimeoutError: () => false,
      ShopPaymentNotActiveError: class ShopPaymentNotActiveError extends Error {},
    },
    "@/lib/async/after": {
      runAfter: async (fn) => fn(),
    },
    "@/lib/notifications/create": {
      createNotification: async (n) => {
        db.notifications.push(n);
      },
      notifyShopTeam: async (n) => {
        db.notifications.push(n);
      },
    },
  };

  return {
    SHOP_ID,
    STUDENT_ID,
    DOC_ID,
    KEY_SECRET,
    db,
    setRazorpayCapturedAmount: (v) => {
      razorpayCapturedAmount = v;
    },
    setSimulateRpc42702: (v) => {
      simulateRpc42702 = v;
    },
    ordersRoute: compileTs("src/app/api/orders/route.ts", commonMocks),
    verifyRoute: compileTs("src/app/api/payments/verify/route.ts", commonMocks),
    queueRoute: compileTs("src/app/api/shops/[shopId]/orders/queue/route.ts", commonMocks),
    statusRoute: compileTs("src/app/api/orders/[orderId]/status/route.ts", commonMocks),
    orderDetailRoute: compileTs("src/app/api/orders/[orderId]/route.ts", commonMocks),
    cleanup: () => {
      if (prevEnc === undefined) delete process.env.ENCRYPTION_KEY;
      else process.env.ENCRYPTION_KEY = prevEnc;
    },
  };
}

test("Complete student-to-shop workflow: order create -> Razorpay -> verify -> 01 daily number -> shop queue -> single print job -> student tracking", async () => {
  const h = createOrderWorkflowHarness();
  try {
    const clientRequestId = crypto.randomUUID();
    const createReq = new Request("http://localhost/api/orders", {
      method: "POST",
      body: JSON.stringify({
        shopId: h.SHOP_ID,
        documentId: h.DOC_ID,
        clientRequestId,
        printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none" },
      }),
    });
    const createRes = await h.ordersRoute.POST(createReq);
    assert.equal(createRes.status, 200);
    const created = await createRes.json();
    assert.ok(created.orderId);
    assert.ok(created.razorpayOrderId);

    // Duplicate POST /api/orders with same clientRequestId reuses same order without creating a second
    const dupRes = await h.ordersRoute.POST(
      new Request("http://localhost/api/orders", {
        method: "POST",
        body: JSON.stringify({
          shopId: h.SHOP_ID,
          documentId: h.DOC_ID,
          clientRequestId,
          printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none" },
        }),
      })
    );
    assert.equal(dupRes.status, 200);
    const dupBody = await dupRes.json();
    assert.equal(dupBody.orderId, created.orderId);
    assert.equal(h.db.orders.length, 1);

    // Verify payment signature + capture -> RPC confirms order & allocates 01
    const paymentId = "pay_test_e2e_1";
    const sig = crypto
      .createHmac("sha256", h.KEY_SECRET)
      .update(`${created.razorpayOrderId}|${paymentId}`)
      .digest("hex");

    const verifyRes = await h.verifyRoute.POST(
      new Request("http://localhost/api/payments/verify", {
        method: "POST",
        body: JSON.stringify({
          orderId: created.orderId,
          razorpayOrderId: created.razorpayOrderId,
          razorpayPaymentId: paymentId,
          razorpaySignature: sig,
        }),
      })
    );
    assert.equal(verifyRes.status, 200);
    const verifyJson = await verifyRes.json();
    assert.equal(verifyJson.status, "accepted");
    assert.equal(verifyJson.dailyOrderNumber, "01");
    assert.equal(verifyJson.alreadyProcessed, false);

    // Duplicate verify is idempotent and does not increment daily number
    const verifyDupRes = await h.verifyRoute.POST(
      new Request("http://localhost/api/payments/verify", {
        method: "POST",
        body: JSON.stringify({
          orderId: created.orderId,
          razorpayOrderId: created.razorpayOrderId,
          razorpayPaymentId: paymentId,
          razorpaySignature: sig,
        }),
      })
    );
    assert.equal(verifyDupRes.status, 200);
    const verifyDupJson = await verifyDupRes.json();
    assert.equal(verifyDupJson.alreadyProcessed, true);
    assert.equal(verifyDupJson.dailyOrderNumber, "01");

    // Shop queue returns the accepted order
    const queueRes = await h.queueRoute.GET(
      new Request(`http://localhost/api/shops/${h.SHOP_ID}/orders/queue`),
      { params: Promise.resolve({ shopId: h.SHOP_ID }) }
    );
    assert.equal(queueRes.status, 200);
    const queueJson = await queueRes.json();
    assert.equal(queueJson.queue.accepted.length, 1);
    assert.equal(queueJson.queue.accepted[0].id, created.orderId);
    assert.equal(queueJson.queue.accepted[0].daily_order_number, "01");

    // Shop moves order to printing -> creates exactly 1 print_jobs row
    const printRes = await h.statusRoute.PATCH(
      new Request(`http://localhost/api/orders/${created.orderId}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status: "printing" }),
      }),
      { params: Promise.resolve({ orderId: created.orderId }) }
    );
    assert.equal(printRes.status, 200);
    assert.equal(h.db.print_jobs.length, 1);
    assert.equal(h.db.print_jobs[0].status, "queued");

    // Student tracks order
    const trackRes = await h.orderDetailRoute.GET(
      new Request(`http://localhost/api/orders/${created.orderId}`),
      { params: Promise.resolve({ orderId: created.orderId }) }
    );
    assert.equal(trackRes.status, 200);
    const trackJson = await trackRes.json();
    assert.equal(trackJson.order.status, "printing");
    assert.equal(trackJson.order.daily_order_number, "01");
  } finally {
    h.cleanup();
  }
});

test("Failure modes: invalid signature, amount mismatch, and RPC 42702 leave order unconfirmed without phantom success", async () => {
  const h = createOrderWorkflowHarness();
  try {
    const createRes = await h.ordersRoute.POST(
      new Request("http://localhost/api/orders", {
        method: "POST",
        body: JSON.stringify({
          shopId: h.SHOP_ID,
          documentId: h.DOC_ID,
          clientRequestId: crypto.randomUUID(),
          printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none" },
        }),
      })
    );
    const created = await createRes.json();
    const paymentId = "pay_test_fail_1";
    const validSig = crypto
      .createHmac("sha256", h.KEY_SECRET)
      .update(`${created.razorpayOrderId}|${paymentId}`)
      .digest("hex");

    // 1. Invalid signature -> 400
    const badSigRes = await h.verifyRoute.POST(
      new Request("http://localhost/api/payments/verify", {
        method: "POST",
        body: JSON.stringify({
          orderId: created.orderId,
          razorpayOrderId: created.razorpayOrderId,
          razorpayPaymentId: paymentId,
          razorpaySignature: "bad_sig",
        }),
      })
    );
    assert.equal(badSigRes.status, 400);
    assert.equal(h.db.orders[0].status, "pending_payment");

    // 2. Amount mismatch -> 400
    h.setRazorpayCapturedAmount(100);
    const badAmtRes = await h.verifyRoute.POST(
      new Request("http://localhost/api/payments/verify", {
        method: "POST",
        body: JSON.stringify({
          orderId: created.orderId,
          razorpayOrderId: created.razorpayOrderId,
          razorpayPaymentId: paymentId,
          razorpaySignature: validSig,
        }),
      })
    );
    assert.equal(badAmtRes.status, 400);
    assert.equal(h.db.orders[0].status, "pending_payment");

    // 3. Simulated production 42702 RPC error -> 500, never falsely confirms
    h.setRazorpayCapturedAmount(1500);
    h.setSimulateRpc42702(true);
    const rpcFailRes = await h.verifyRoute.POST(
      new Request("http://localhost/api/payments/verify", {
        method: "POST",
        body: JSON.stringify({
          orderId: created.orderId,
          razorpayOrderId: created.razorpayOrderId,
          razorpayPaymentId: paymentId,
          razorpaySignature: validSig,
        }),
      })
    );
    assert.equal(rpcFailRes.status, 500);
    assert.equal(h.db.orders[0].status, "pending_payment");
  } finally {
    h.cleanup();
  }
});

test("PaymentClient hides Pay button during unresolved states and shows Check Payment Status / Retry Confirmation / Go to Order Tracking", () => {
  const paymentSrc = fs.readFileSync(
    path.join(ROOT, "src/components/customer/PaymentClient.tsx"),
    "utf8"
  );

  // Floating bottom bar branches on isUnresolvedPaymentState(paymentState) so Pay button is NOT rendered while unresolved
  assert.match(paymentSrc, /\{isUnresolvedPaymentState\(paymentState\)\s*\?\s*\(/);
  assert.match(paymentSrc, /"Retry Confirmation"/);
  assert.match(paymentSrc, /"Check Payment Status"/);
  assert.match(paymentSrc, /"Go to Order Tracking"/);
  assert.match(paymentSrc, /title:\s*"No Payment Captured"/);
});
