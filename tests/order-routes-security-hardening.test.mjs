import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import Module from "node:module";
import ts from "typescript";

const ROOT = process.cwd();
const ENC_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.ENCRYPTION_KEY = ENC_KEY;
process.env.STAFF_JWT_SECRET = process.env.STAFF_JWT_SECRET || "test-staff-jwt-secret-32bytes-minimum";

const STUDENT_A_ID = "11111111-1111-4111-8111-111111111111";
const STUDENT_B_ID = "22222222-2222-4222-8222-222222222222";
const OWNER_A_ID = "33333333-3333-4333-8333-333333333333";
const OWNER_B_ID = "44444444-4444-4444-8444-444444444444";
const MANAGER_A_USER_ID = "55555555-5555-4555-8555-555555555551";
const MANAGER_A_ROW_ID = "66666666-6666-4666-8666-666666666661";
const OPERATOR_A_USER_ID = "55555555-5555-4555-8555-555555555552";
const OPERATOR_A_ROW_ID = "66666666-6666-4666-8666-666666666662";
const CASHIER_A_USER_ID = "55555555-5555-4555-8555-555555555553";
const CASHIER_A_ROW_ID = "66666666-6666-4666-8666-666666666663";
const SHOP_B_OP_USER_ID = "55555555-5555-4555-8555-555555555554";
const SHOP_B_OP_ROW_ID = "66666666-6666-4666-8666-666666666664";
const SHOP_A_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SHOP_B_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const DOC_A_ID = "d0ca0000-0000-4000-8000-000000000001";

function encryptSecretForTest(plaintext) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", Buffer.from(ENC_KEY, "hex"), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return {
    ciphertext: ciphertext.toString("base64"),
    iv: iv.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"),
  };
}

function createOrderRoutesSecurityHarness() {
  const encKey = encryptSecretForTest("rzp_test_secret_shop_a_12345");
  const db = {
    shops: [
      { id: SHOP_A_ID, owner_id: OWNER_A_ID, name: "Shop A", status: "active" },
      { id: SHOP_B_ID, owner_id: OWNER_B_ID, name: "Shop B", status: "active" },
    ],
    shop_staff: [
      { id: MANAGER_A_ROW_ID, shop_id: SHOP_A_ID, user_id: MANAGER_A_USER_ID, role: "manager", active: true },
      { id: OPERATOR_A_ROW_ID, shop_id: SHOP_A_ID, user_id: OPERATOR_A_USER_ID, role: "printer_operator", active: true },
      { id: CASHIER_A_ROW_ID, shop_id: SHOP_A_ID, user_id: CASHIER_A_USER_ID, role: "cashier", active: true },
      { id: SHOP_B_OP_ROW_ID, shop_id: SHOP_B_ID, user_id: SHOP_B_OP_USER_ID, role: "printer_operator", active: true },
    ],
    shop_payment_settings: [
      {
        shop_id: SHOP_A_ID,
        status: "active",
        razorpay_key_id: "rzp_test_shopAkey01",
        razorpay_key_secret_enc: encKey.ciphertext,
        razorpay_key_secret_iv: encKey.iv,
        razorpay_key_secret_tag: encKey.authTag,
        commission_bps: 1000,
      },
    ],
    orders: [],
    refunds: [],
    disputes: [],
    order_status_history: [],
    print_jobs: [],
    notifications: [],
  };

  let currentUser = null;
  let serviceRoleCalls = 0;
  let forceDbErrorOnTable = null;
  let forceOrdersUpdateSensitiveError = false;
  let forceRazorpayGatewayError = false;
  let razorpayRefundCalls = 0;
  let razorpayRefundDelayMs = 0;
  let razorpayPaymentsForOrder = [];

  class MockRazorpay {
    constructor() {
      this.payments = {
        refund: async (_paymentId, opts) => {
          razorpayRefundCalls += 1;
          if (forceRazorpayGatewayError) {
            throw { error: { description: "Razorpay gateway temporarily down" } };
          }
          if (razorpayRefundDelayMs > 0) {
            await new Promise((r) => setTimeout(r, razorpayRefundDelayMs));
          }
          return { id: `rfnd_mock_${razorpayRefundCalls}`, amount: opts?.amount ?? 1000, status: "processed" };
        },
      };
      this.orders = {
        fetchPayments: async () => ({ items: razorpayPaymentsForOrder }),
      };
    }
  }

  function makeBuilder(table) {
    const filters = [];
    let action = "select";
    let payload = null;
    let selectedCols = "*";

    const matchRows = () =>
      (db[table] || []).filter((row) =>
        filters.every(([op, col, val]) => (op === "eq" ? row[col] === val : true))
      );

    const projectRow = (row) => {
      if (!selectedCols || selectedCols.trim() === "*") return { ...row };
      const cols = selectedCols
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean);
      const out = {};
      for (const col of cols) {
        if (row[col] !== undefined) out[col] = row[col];
      }
      return out;
    };

    const run = () => {
      if (forceDbErrorOnTable && forceDbErrorOnTable === table) {
        return { data: null, error: { code: "XX000", message: "Simulated database outage" } };
      }
      if (action === "insert") {
        const rows = (Array.isArray(payload) ? payload : [payload]).map((r) => ({
          id: r.id || crypto.randomUUID(),
          created_at: r.created_at || new Date().toISOString(),
          ...r,
        }));
        db[table].push(...rows);
        return { data: rows.map(projectRow), error: null };
      }
      if (action === "update") {
        if (table === "orders" && forceOrdersUpdateSensitiveError) {
          return {
            data: null,
            error: {
              code: "XX000",
              message: "FATAL: internal pg_host=10.0.0.5 constraint orders_internal_secret",
            },
          };
        }
        const matched = matchRows();
        for (const r of matched) Object.assign(r, payload);
        return { data: matched.map(projectRow), error: null };
      }
      return { data: matchRows().map(projectRow), error: null };
    };

    const builder = {
      select(cols = "*") { selectedCols = cols; return builder; },
      insert(val) { action = "insert"; payload = val; return builder; },
      update(val) { action = "update"; payload = val; return builder; },
      eq(col, val) { filters.push(["eq", col, val]); return builder; },
      neq() { return builder; },
      in() { return builder; },
      order() { return builder; },
      limit() { return builder; },
      maybeSingle() {
        const res = run();
        return Promise.resolve({ data: res.data?.[0] ?? null, error: res.error });
      },
      single() {
        const res = run();
        if (res.error) return Promise.resolve({ data: null, error: res.error });
        if (!res.data?.length) return Promise.resolve({ data: null, error: { code: "PGRST116", message: "No rows" } });
        return Promise.resolve({ data: res.data[0], error: null });
      },
      then(resolve, reject) {
        return Promise.resolve(run()).then(resolve, reject);
      },
    };
    return builder;
  }

  const fakeSupabase = {
    from: (t) => makeBuilder(t),
    rpc: async () => ({ data: null, error: { code: "PGRST202", message: "Could not find function" } }),
    auth: {
      getUser: async () => ({ data: { user: currentUser }, error: null }),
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
      "next/server": {
        NextResponse: {
          json: (body, init) => Response.json(body, init),
        },
      },
      razorpay: MockRazorpay,
      "@/lib/supabase/admin": {
        getServiceRoleClient: () => {
          serviceRoleCalls += 1;
          return fakeSupabase;
        },
      },
      "@/lib/supabase/server": {
        getServiceRoleClient: () => {
          serviceRoleCalls += 1;
          return fakeSupabase;
        },
        createClient: async () => ({
          ...fakeSupabase,
          auth: { getUser: async () => ({ data: { user: currentUser }, error: null }) },
        }),
      },
      "@/lib/auth/get-authenticated-user": {
        getAuthenticatedUser: async () => currentUser,
      },
      "@/lib/auth/membership-cache": {
        getCachedShopMembership: async () => null,
        setCachedShopMembership: async () => {},
        getCachedStaffActive: async () => null,
        setCachedStaffActive: async () => {},
      },
      "@/lib/notifications/create": {
        createNotification: async (n) => { db.notifications.push(n); },
        notifyShopTeam: async () => {},
      },
      "@/lib/async/after": {
        runAfter: async (fn) => { await fn(); },
      },
    };

    const origLoad = Module._load;
    Module._load = function (request, parent, isMain) {
      if (Object.prototype.hasOwnProperty.call(mocks, request)) return mocks[request];
      if (request.startsWith("@/")) {
        const target = path.resolve(ROOT, "src", request.slice(2));
        if (fs.existsSync(`${target}.ts`)) return compile(`${target}.ts`);
        if (fs.existsSync(path.join(target, "index.ts"))) return compile(path.join(target, "index.ts"));
      }
      if ((request.startsWith("./") || request.startsWith("../")) && parent?.filename) {
        const target = path.resolve(path.dirname(parent.filename), request);
        if (fs.existsSync(`${target}.ts`)) return compile(`${target}.ts`);
      }
      return origLoad.call(this, request, parent, isMain);
    };

    try {
      return compile(absPath);
    } finally {
      Module._load = origLoad;
    }
  }

  return {
    db,
    setUser: (u) => { currentUser = u; },
    getServiceRoleCalls: () => serviceRoleCalls,
    resetServiceRoleCalls: () => { serviceRoleCalls = 0; },
    setForceDbErrorOnTable: (t) => { forceDbErrorOnTable = t; },
    setForceOrdersUpdateSensitiveError: (v) => { forceOrdersUpdateSensitiveError = v; },
    setForceRazorpayGatewayError: (v) => { forceRazorpayGatewayError = v; },
    getRazorpayRefundCalls: () => razorpayRefundCalls,
    setRazorpayRefundDelayMs: (ms) => { razorpayRefundDelayMs = ms; },
    setRazorpayPayments: (items) => { razorpayPaymentsForOrder = items; },
    staffJwt: loadTsModule("src/lib/auth/staff-jwt.ts"),
    statusRoute: loadTsModule("src/app/api/orders/[orderId]/status/route.ts"),
    reconcileRoute: loadTsModule("src/app/api/orders/[orderId]/reconcile/route.ts"),
    refundRoute: loadTsModule("src/app/api/orders/[orderId]/refund/route.ts"),
    disputeRoute: loadTsModule("src/app/api/orders/[orderId]/dispute/route.ts"),
  };
}

test("Order API Security Hardening: UUID checks (400), pre-service-role Auth (401), 403/404/500 & cross-shop isolation", async () => {
  const h = createOrderRoutesSecurityHarness();
  const validOrderId = crypto.randomUUID();
  const missingOrderId = crypto.randomUUID();

  h.db.orders.push({
    id: validOrderId,
    shop_id: SHOP_A_ID,
    student_id: STUDENT_A_ID,
    document_id: DOC_A_ID,
    status: "accepted",
    amount_paise: 1000,
    refunded_amount_paise: 0,
    refund_status: "none",
    razorpay_order_id: "order_rzp_sec_1",
    razorpay_payment_id: "pay_sec_1",
    paid_at: new Date().toISOString(),
    client_request_id: "secret-req-id-never-expose",
  });

  // 1. Invalid UUID returns 400 across ALL 4 routes with ZERO service-role calls
  h.setUser({ id: OWNER_A_ID });
  h.resetServiceRoleCalls();
  assert.equal(
    (await h.statusRoute.PATCH(new Request("http://localhost/api/orders/bad-id/status", { method: "PATCH", body: JSON.stringify({ status: "printing" }) }), { params: Promise.resolve({ orderId: "bad-id" }) })).status,
    400
  );
  assert.equal(
    (await h.reconcileRoute.POST(new Request("http://localhost/api/orders/bad-id/reconcile", { method: "POST" }), { params: Promise.resolve({ orderId: "bad-id" }) })).status,
    400
  );
  assert.equal(
    (await h.refundRoute.POST(new Request("http://localhost/api/orders/bad-id/refund", { method: "POST", body: JSON.stringify({ fullRefund: true }) }), { params: Promise.resolve({ orderId: "bad-id" }) })).status,
    400
  );
  assert.equal(
    (await h.disputeRoute.POST(new Request("http://localhost/api/orders/bad-id/dispute", { method: "POST", body: JSON.stringify({ reason: "Valid length dispute text" }) }), { params: Promise.resolve({ orderId: "bad-id" }) })).status,
    400
  );
  assert.equal(h.getServiceRoleCalls(), 0);

  // 2. Unauthenticated requests return 401 BEFORE any service-role DB lookup across ALL 4 routes
  h.setUser(null);
  h.resetServiceRoleCalls();
  assert.equal(
    (await h.statusRoute.PATCH(new Request(`http://localhost/api/orders/${missingOrderId}/status`, { method: "PATCH", body: JSON.stringify({ status: "printing" }) }), { params: Promise.resolve({ orderId: missingOrderId }) })).status,
    401
  );
  assert.equal(
    (await h.reconcileRoute.POST(new Request(`http://localhost/api/orders/${missingOrderId}/reconcile`, { method: "POST" }), { params: Promise.resolve({ orderId: missingOrderId }) })).status,
    401
  );
  assert.equal(
    (await h.refundRoute.POST(new Request(`http://localhost/api/orders/${missingOrderId}/refund`, { method: "POST", body: JSON.stringify({ fullRefund: true }) }), { params: Promise.resolve({ orderId: missingOrderId }) })).status,
    401
  );
  assert.equal(
    (await h.disputeRoute.POST(new Request(`http://localhost/api/orders/${missingOrderId}/dispute`, { method: "POST", body: JSON.stringify({ reason: "Valid length dispute text" }) }), { params: Promise.resolve({ orderId: missingOrderId }) })).status,
    401
  );
  assert.equal(h.getServiceRoleCalls(), 0);

  // 3. Unauthorized user receives 403 (Student B on reconcile/dispute; Student A on status/refund)
  h.setUser({ id: STUDENT_B_ID });
  assert.equal(
    (await h.reconcileRoute.POST(new Request(`http://localhost/api/orders/${validOrderId}/reconcile`, { method: "POST" }), { params: Promise.resolve({ orderId: validOrderId }) })).status,
    403
  );
  assert.equal(
    (await h.disputeRoute.POST(new Request(`http://localhost/api/orders/${validOrderId}/dispute`, { method: "POST", body: JSON.stringify({ reason: "Not my order dispute text" }) }), { params: Promise.resolve({ orderId: validOrderId }) })).status,
    403
  );

  h.setUser({ id: STUDENT_A_ID });
  assert.equal(
    (await h.statusRoute.PATCH(new Request(`http://localhost/api/orders/${validOrderId}/status`, { method: "PATCH", body: JSON.stringify({ status: "printing" }) }), { params: Promise.resolve({ orderId: validOrderId }) })).status,
    403
  );
  assert.equal(
    (await h.refundRoute.POST(new Request(`http://localhost/api/orders/${validOrderId}/refund`, { method: "POST", body: JSON.stringify({ fullRefund: true, reason: "Student self refund" }) }), { params: Promise.resolve({ orderId: validOrderId }) })).status,
    403
  );

  // 4. Cross-shop owner & cross-shop PIN staff are rejected with 403 (including reconcile!)
  h.setUser({ id: OWNER_B_ID });
  assert.equal(
    (await h.statusRoute.PATCH(new Request(`http://localhost/api/orders/${validOrderId}/status`, { method: "PATCH", body: JSON.stringify({ status: "printing" }) }), { params: Promise.resolve({ orderId: validOrderId }) })).status,
    403
  );
  assert.equal(
    (await h.reconcileRoute.POST(new Request(`http://localhost/api/orders/${validOrderId}/reconcile`, { method: "POST" }), { params: Promise.resolve({ orderId: validOrderId }) })).status,
    403
  );
  assert.equal(
    (await h.refundRoute.POST(new Request(`http://localhost/api/orders/${validOrderId}/refund`, { method: "POST", body: JSON.stringify({ fullRefund: true, reason: "Cross shop refund" }) }), { params: Promise.resolve({ orderId: validOrderId }) })).status,
    403
  );

  h.setUser(null);
  const shopBPinToken = h.staffJwt.signStaffToken({
    staffId: SHOP_B_OP_ROW_ID,
    userId: SHOP_B_OP_USER_ID,
    shopId: SHOP_B_ID,
    role: "printer_operator",
  });
  assert.equal(
    (await h.reconcileRoute.POST(new Request(`http://localhost/api/orders/${validOrderId}/reconcile`, { method: "POST", headers: { authorization: `Bearer ${shopBPinToken}` } }), { params: Promise.resolve({ orderId: validOrderId }) })).status,
    403
  );
  assert.equal(
    (await h.statusRoute.PATCH(new Request(`http://localhost/api/orders/${validOrderId}/status`, { method: "PATCH", headers: { authorization: `Bearer ${shopBPinToken}` }, body: JSON.stringify({ status: "printing" }) }), { params: Promise.resolve({ orderId: validOrderId }) })).status,
    403
  );

  // 5. Missing records return 404 when authenticated
  h.setUser({ id: OWNER_A_ID });
  assert.equal(
    (await h.statusRoute.PATCH(new Request(`http://localhost/api/orders/${missingOrderId}/status`, { method: "PATCH", body: JSON.stringify({ status: "printing" }) }), { params: Promise.resolve({ orderId: missingOrderId }) })).status,
    404
  );
  assert.equal(
    (await h.reconcileRoute.POST(new Request(`http://localhost/api/orders/${missingOrderId}/reconcile`, { method: "POST" }), { params: Promise.resolve({ orderId: missingOrderId }) })).status,
    404
  );
  assert.equal(
    (await h.refundRoute.POST(new Request(`http://localhost/api/orders/${missingOrderId}/refund`, { method: "POST", body: JSON.stringify({ fullRefund: true }) }), { params: Promise.resolve({ orderId: missingOrderId }) })).status,
    404
  );
  assert.equal(
    (await h.disputeRoute.POST(new Request(`http://localhost/api/orders/${missingOrderId}/dispute`, { method: "POST", body: JSON.stringify({ reason: "Missing order dispute test" }) }), { params: Promise.resolve({ orderId: missingOrderId }) })).status,
    404
  );

  // 6. Database failures return 500 cleanly (never ambiguous 404)
  h.setForceDbErrorOnTable("orders");
  assert.equal(
    (await h.statusRoute.PATCH(new Request(`http://localhost/api/orders/${validOrderId}/status`, { method: "PATCH", body: JSON.stringify({ status: "printing" }) }), { params: Promise.resolve({ orderId: validOrderId }) })).status,
    500
  );
  assert.equal(
    (await h.reconcileRoute.POST(new Request(`http://localhost/api/orders/${validOrderId}/reconcile`, { method: "POST" }), { params: Promise.resolve({ orderId: validOrderId }) })).status,
    500
  );
  assert.equal(
    (await h.refundRoute.POST(new Request(`http://localhost/api/orders/${validOrderId}/refund`, { method: "POST", body: JSON.stringify({ fullRefund: true }) }), { params: Promise.resolve({ orderId: validOrderId }) })).status,
    500
  );
  assert.equal(
    (await h.disputeRoute.POST(new Request(`http://localhost/api/orders/${validOrderId}/dispute`, { method: "POST", body: JSON.stringify({ reason: "DB failure dispute test" }) }), { params: Promise.resolve({ orderId: validOrderId }) })).status,
    500
  );
  h.setForceDbErrorOnTable(null);
});

test("Refund Critical Validation, Concurrency Locking & PIN Staff Permissions", async () => {
  const h = createOrderRoutesSecurityHarness();
  const orderId = crypto.randomUUID();
  const orderId2 = crypto.randomUUID();

  h.db.orders.push(
    {
      id: orderId,
      shop_id: SHOP_A_ID,
      student_id: STUDENT_A_ID,
      document_id: DOC_A_ID,
      status: "accepted",
      amount_paise: 1000,
      refunded_amount_paise: 0,
      refund_status: "none",
      razorpay_payment_id: "pay_crit_1",
      paid_at: new Date().toISOString(),
      client_request_id: "secret-req-id-2",
    },
    {
      id: orderId2,
      shop_id: SHOP_A_ID,
      student_id: STUDENT_A_ID,
      document_id: DOC_A_ID,
      status: "ready",
      amount_paise: 800,
      refunded_amount_paise: 0,
      refund_status: "none",
      razorpay_payment_id: "pay_crit_2",
      paid_at: new Date().toISOString(),
      client_request_id: "secret-req-id-3",
    }
  );

  // 1. Malformed JSON & empty/invalid refund payloads return 400 and NEVER call Razorpay
  h.setUser({ id: OWNER_A_ID });
  for (const rawBody of ["", "   ", "{bad json", "[]", "null", JSON.stringify({}), JSON.stringify({ fullRefund: false, reason: "Cancel" }), JSON.stringify({ amountPaise: -10 }), JSON.stringify({ amountPaise: 500, fullRefund: true })]) {
    const res = await h.refundRoute.POST(
      new Request(`http://localhost/api/orders/${orderId}/refund`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: rawBody,
      }),
      { params: Promise.resolve({ orderId }) }
    );
    assert.equal(res.status, 400, `Expected 400 for refund payload: ${rawBody}`);
  }
  assert.equal(h.getRazorpayRefundCalls(), 0);

  // 2. Existing refund locking prevents double-refund under concurrent requests
  h.setRazorpayRefundDelayMs(25);
  const [r1, r2] = await Promise.all([
    h.refundRoute.POST(
      new Request(`http://localhost/api/orders/${orderId}/refund`, {
        method: "POST",
        body: JSON.stringify({ amountPaise: 600, reason: "Concurrent partial 1" }),
      }),
      { params: Promise.resolve({ orderId }) }
    ),
    h.refundRoute.POST(
      new Request(`http://localhost/api/orders/${orderId}/refund`, {
        method: "POST",
        body: JSON.stringify({ amountPaise: 600, reason: "Concurrent partial 2" }),
      }),
      { params: Promise.resolve({ orderId }) }
    ),
  ]);
  h.setRazorpayRefundDelayMs(0);
  assert.deepEqual([r1.status, r2.status].sort(), [200, 400]);
  assert.equal(h.getRazorpayRefundCalls(), 1);

  // 3. Valid PIN staff permissions on status, reconcile & refund
  h.setUser(null);
  const operatorJwt = h.staffJwt.signStaffToken({
    staffId: OPERATOR_A_ROW_ID,
    userId: OPERATOR_A_USER_ID,
    shopId: SHOP_A_ID,
    role: "printer_operator",
  });
  const cashierJwt = h.staffJwt.signStaffToken({
    staffId: CASHIER_A_ROW_ID,
    userId: CASHIER_A_USER_ID,
    shopId: SHOP_A_ID,
    role: "cashier",
  });
  const managerJwt = h.staffJwt.signStaffToken({
    staffId: MANAGER_A_ROW_ID,
    userId: MANAGER_A_USER_ID,
    shopId: SHOP_A_ID,
    role: "manager",
  });

  // printer_operator cannot refund (403)
  assert.equal(
    (await h.refundRoute.POST(
      new Request(`http://localhost/api/orders/${orderId2}/refund`, {
        method: "POST",
        headers: { authorization: `Bearer ${operatorJwt}` },
        body: JSON.stringify({ fullRefund: true, reason: "Operator attempt" }),
      }),
      { params: Promise.resolve({ orderId: orderId2 }) }
    )).status,
    403
  );

  // cashier cannot mark printing (403), CAN reconcile (200)
  assert.equal(
    (await h.statusRoute.PATCH(
      new Request(`http://localhost/api/orders/${orderId2}/status`, {
        method: "PATCH",
        headers: { authorization: `Bearer ${cashierJwt}` },
        body: JSON.stringify({ status: "printing" }),
      }),
      { params: Promise.resolve({ orderId: orderId2 }) }
    )).status,
    403
  );
  assert.equal(
    (await h.reconcileRoute.POST(
      new Request(`http://localhost/api/orders/${orderId2}/reconcile`, {
        method: "POST",
        headers: { authorization: `Bearer ${cashierJwt}` },
      }),
      { params: Promise.resolve({ orderId: orderId2 }) }
    )).status,
    200
  );

  // manager CAN issue a valid full refund through the authorized flow (200), cancelling the order
  const managerFullRefund = await h.refundRoute.POST(
    new Request(`http://localhost/api/orders/${orderId2}/refund`, {
      method: "POST",
      headers: { authorization: `Bearer ${managerJwt}` },
      body: JSON.stringify({ fullRefund: true, reason: "Manager approved full refund" }),
    }),
    { params: Promise.resolve({ orderId: orderId2 }) }
  );
  assert.equal(managerFullRefund.status, 200);
  const fullRefundJson = await managerFullRefund.json();
  assert.equal(fullRefundJson.refundStatus, "full");
  assert.equal(fullRefundJson.amountRefundedPaise, 800);

  // status response excludes client_request_id
  const pendingOrder = crypto.randomUUID();
  h.db.orders.push({
    id: pendingOrder,
    shop_id: SHOP_A_ID,
    student_id: STUDENT_A_ID,
    document_id: DOC_A_ID,
    status: "accepted",
    amount_paise: 500,
    refunded_amount_paise: 0,
    razorpay_payment_id: "pay_stat_1",
    paid_at: new Date().toISOString(),
    client_request_id: "must-stay-private",
  });
  const printStart = await h.statusRoute.PATCH(
    new Request(`http://localhost/api/orders/${pendingOrder}/status`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${operatorJwt}` },
      body: JSON.stringify({ status: "printing" }),
    }),
    { params: Promise.resolve({ orderId: pendingOrder }) }
  );
  assert.equal(printStart.status, 200);
  const printStartJson = await printStart.json();
  assert.equal(printStartJson.order.status, "printing");
  assert.equal("client_request_id" in printStartJson.order, false);
});


test("Status cancellation refund error handling: sanitizes 500 unexpected errors and preserves 502 gateway responses", async () => {
  const h = createOrderRoutesSecurityHarness();
  const orderErrId = crypto.randomUUID();
  const orderGatewayId = crypto.randomUUID();

  h.db.orders.push(
    {
      id: orderErrId,
      shop_id: SHOP_A_ID,
      student_id: STUDENT_A_ID,
      document_id: DOC_A_ID,
      status: "accepted",
      amount_paise: 1000,
      refunded_amount_paise: 0,
      refund_status: "none",
      razorpay_payment_id: "pay_cancel_500",
      paid_at: new Date().toISOString(),
    },
    {
      id: orderGatewayId,
      shop_id: SHOP_A_ID,
      student_id: STUDENT_A_ID,
      document_id: DOC_A_ID,
      status: "accepted",
      amount_paise: 1000,
      refunded_amount_paise: 0,
      refund_status: "none",
      razorpay_payment_id: "pay_cancel_502",
      paid_at: new Date().toISOString(),
    }
  );

  h.setUser({ id: OWNER_A_ID });

  // 1. Unexpected internal DB exception message must NOT leak in HTTP 500 response
  h.setForceOrdersUpdateSensitiveError(true);
  const res500 = await h.statusRoute.PATCH(
    new Request(`http://localhost/api/orders/${orderErrId}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status: "cancelled", note: "Out of stock" }),
    }),
    { params: Promise.resolve({ orderId: orderErrId }) }
  );
  h.setForceOrdersUpdateSensitiveError(false);

  assert.equal(res500.status, 500);
  const body500 = await res500.json();
  assert.equal(body500.error, "Cannot cancel paid order because refund failed");
  assert.equal(JSON.stringify(body500).includes("pg_host"), false);
  assert.equal(JSON.stringify(body500).includes("orders_internal_secret"), false);
  assert.equal(JSON.stringify(body500).includes("FATAL"), false);

  // 2. Existing RefundGatewayError retains HTTP 502 with gateway error detail
  h.setForceRazorpayGatewayError(true);
  const res502 = await h.statusRoute.PATCH(
    new Request(`http://localhost/api/orders/${orderGatewayId}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status: "cancelled", note: "Gateway test" }),
    }),
    { params: Promise.resolve({ orderId: orderGatewayId }) }
  );
  h.setForceRazorpayGatewayError(false);

  assert.equal(res502.status, 502);
  const body502 = await res502.json();
  assert.equal(
    body502.error,
    "Cannot cancel paid order because refund failed: Razorpay gateway temporarily down"
  );
});
