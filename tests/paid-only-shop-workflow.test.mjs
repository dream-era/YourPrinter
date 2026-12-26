import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Module from "node:module";
import ts from "typescript";

const ROOT = process.cwd();

function loadTsModule(relPath, extraMocks = {}) {
  const absPath = path.resolve(ROOT, relPath);
  const cache = {};
  const originalLoad = Module._load;

  function resolveTsFile(basePath) {
    if (fs.existsSync(basePath) && fs.statSync(basePath).isFile()) return basePath;
    if (fs.existsSync(`${basePath}.ts`)) return `${basePath}.ts`;
    if (fs.existsSync(`${basePath}.tsx`)) return `${basePath}.tsx`;
    if (fs.existsSync(path.join(basePath, "index.ts"))) return path.join(basePath, "index.ts");
    return null;
  }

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

  Module._load = function (request, parent, isMain) {
    if (Object.prototype.hasOwnProperty.call(extraMocks, request)) {
      return extraMocks[request];
    }
    if (request === "next/server") {
      class MockNextResponse extends Response {
        static json(body, init = {}) {
          return new MockNextResponse(JSON.stringify(body), {
            ...init,
            headers: { "content-type": "application/json", ...(init.headers || {}) },
          });
        }
      }
      return { NextResponse: MockNextResponse };
    }
    if (request.startsWith("@/")) {
      const target = resolveTsFile(path.resolve(ROOT, "src", request.slice(2)));
      if (target) return compile(target);
    }
    if (request.startsWith(".") && parent?.filename && !parent.filename.includes("node_modules")) {
      const target = resolveTsFile(path.resolve(path.dirname(parent.filename), request));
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

const SHOP_A = "11111111-1111-4111-8111-111111111111";
const SHOP_B = "22222222-2222-4222-8222-222222222222";
const OWNER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const STUDENT_1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function createOrdersQueryMock(orders) {
  return {
    from(table) {
      const filters = [];
      const b = {
        select() {
          return b;
        },
        eq(col, val) {
          filters.push({ op: "eq", col, val });
          return b;
        },
        not(col, op, val) {
          filters.push({ op: "neq", col, val, innerOp: op });
          return b;
        },
        in(col, val) {
          filters.push({ op: "in", col, val });
          return b;
        },
        gte(col, val) {
          filters.push({ op: "gte", col, val });
          return b;
        },
        or() {
          return b;
        },
        order() {
          return b;
        },
        limit() {
          return Promise.resolve({ data: applyFilters(), error: null });
        },
        range(from, to) {
          const rows = applyFilters();
          return Promise.resolve({
            data: rows.slice(from, to + 1),
            count: rows.length,
            error: null,
          });
        },
        maybeSingle() {
          const rows = applyFilters();
          return Promise.resolve({ data: rows[0] ?? null, error: null });
        },
        single() {
          const rows = applyFilters();
          return Promise.resolve({ data: rows[0] ?? null, error: null });
        },
      };

      function applyFilters() {
        const source = table === "orders" ? orders : [];
        return source.filter((row) =>
          filters.every((f) => {
            if (f.op === "eq") return row[f.col] === f.val;
            if (f.op === "neq") return row[f.col] !== f.val;
            if (f.op === "in") return f.val.includes(row[f.col]);
            if (f.op === "gte") return row[f.col] >= f.val;
            return true;
          })
        );
      }

      return b;
    },
  };
}

test("1-7: Shop orders, queue, and order-detail APIs hide all unpaid/failed/expired/uncertain orders and isolate shops", async () => {
  const sampleOrders = [
    { id: "00000000-0000-4000-8000-000000000001", shop_id: SHOP_A, student_id: STUDENT_1, status: "pending_payment", paid_at: null, created_at: "2026-12-26T10:00:00Z" },
    { id: "00000000-0000-4000-8000-000000000002", shop_id: SHOP_A, student_id: STUDENT_1, status: "failed", paid_at: null, created_at: "2026-12-26T10:01:00Z" },
    { id: "00000000-0000-4000-8000-000000000003", shop_id: SHOP_A, student_id: STUDENT_1, status: "payment_failed", paid_at: null, created_at: "2026-12-26T10:02:00Z" },
    { id: "00000000-0000-4000-8000-000000000004", shop_id: SHOP_A, student_id: STUDENT_1, status: "expired", paid_at: null, created_at: "2026-12-26T10:03:00Z" },
    { id: "00000000-0000-4000-8000-000000000005", shop_id: SHOP_A, student_id: STUDENT_1, status: "payment_outcome_unknown", paid_at: null, created_at: "2026-12-26T10:04:00Z" },
    { id: "00000000-0000-4000-8000-000000000006", shop_id: SHOP_A, student_id: STUDENT_1, status: "cancelled", paid_at: null, created_at: "2026-12-26T10:05:00Z" },
    { id: "00000000-0000-4000-8000-000000000007", shop_id: SHOP_A, student_id: STUDENT_1, status: "accepted", paid_at: "2026-12-26T10:06:00Z", daily_order_number: "01", created_at: "2026-12-26T10:06:00Z" },
    { id: "00000000-0000-4000-8000-000000000008", shop_id: SHOP_B, student_id: STUDENT_1, status: "accepted", paid_at: "2026-12-26T10:07:00Z", daily_order_number: "01", created_at: "2026-12-26T10:07:00Z" },
  ];

  const ordersRoute = loadTsModule("src/app/api/shops/[shopId]/orders/route.ts", {
    "@/lib/supabase/admin": { getServiceRoleClient: () => createOrdersQueryMock(sampleOrders) },
    "@/lib/auth/require-shop-access": {
      requireShopPermission: async (_req, shopId) =>
        shopId === SHOP_A
          ? { ok: true, userId: OWNER_A, shopId: SHOP_A }
          : { ok: false, error: "Forbidden", status: 403 },
    },
  });

  // 1-6: Default all, paid, and explicit unpaid filters only show paid Shop A order (#07)
  for (const filter of ["all", "paid"]) {
    const res = await ordersRoute.GET(new Request(`http://localhost/api/shops/${SHOP_A}/orders?filter=${filter}`), {
      params: Promise.resolve({ shopId: SHOP_A }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(
      body.orders.map((o) => o.id),
      ["00000000-0000-4000-8000-000000000007"]
    );
  }

  for (const hiddenFilter of ["pending_payment", "unpaid", "failed", "payment_failed", "expired", "payment_outcome_unknown"]) {
    const res = await ordersRoute.GET(new Request(`http://localhost/api/shops/${SHOP_A}/orders?filter=${hiddenFilter}`), {
      params: Promise.resolve({ shopId: SHOP_A }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.orders.length, 0, `filter=${hiddenFilter} must return 0 orders`);
  }

  // 7: Other shop cannot access Shop A's orders (403)
  const crossShopRes = await ordersRoute.GET(new Request(`http://localhost/api/shops/${SHOP_B}/orders`), {
    params: Promise.resolve({ shopId: SHOP_B }),
  });
  assert.equal(crossShopRes.status, 403);

  // Queue route only returns accepted/printing/ready for Shop A
  const queueRoute = loadTsModule("src/app/api/shops/[shopId]/orders/queue/route.ts", {
    "@/lib/supabase/admin": { getServiceRoleClient: () => createOrdersQueryMock(sampleOrders) },
    "@/lib/auth/require-shop-access": {
      requireShopPermission: async () => ({ ok: true, userId: OWNER_A, shopId: SHOP_A }),
    },
  });
  const queueRes = await queueRoute.GET(new Request(`http://localhost/api/shops/${SHOP_A}/orders/queue`), {
    params: Promise.resolve({ shopId: SHOP_A }),
  });
  assert.equal(queueRes.status, 200);
  const queueBody = await queueRes.json();
  assert.deepEqual(
    queueBody.queue.accepted.map((o) => o.id),
    ["00000000-0000-4000-8000-000000000007"]
  );

  // Direct GET /api/orders/[orderId] hides pending_payment from shop owner (404), while returning paid order (200)
  const detailRoute = loadTsModule("src/app/api/orders/[orderId]/route.ts", {
    "@/lib/supabase/admin": { getServiceRoleClient: () => createOrdersQueryMock(sampleOrders) },
    "@/lib/auth/get-authenticated-user": { getAuthenticatedUser: async () => ({ id: OWNER_A }) },
    "@/lib/auth/staff-jwt": { extractStaffTokenFromRequest: () => null, verifyStaffToken: () => null },
    "@/lib/auth/membership-cache": {
      getCachedShopMembership: async () => ({ allowed: true, role: "owner" }),
      getCachedStaffActive: async () => null,
      setCachedShopMembership: async () => {},
      setCachedStaffActive: async () => {},
    },
    "@/lib/auth/require-shop-access": { requireShopPermission: async () => ({ ok: true }) },
  });

  const hiddenDetailRes = await detailRoute.GET(
    new Request("http://localhost/api/orders/00000000-0000-4000-8000-000000000001"),
    { params: Promise.resolve({ orderId: "00000000-0000-4000-8000-000000000001" }) }
  );
  assert.equal(hiddenDetailRes.status, 404);

  const visibleDetailRes = await detailRoute.GET(
    new Request("http://localhost/api/orders/00000000-0000-4000-8000-000000000007"),
    { params: Promise.resolve({ orderId: "00000000-0000-4000-8000-000000000007" }) }
  );
  assert.equal(visibleDetailRes.status, 200);
});

test("8: Student cannot mark an order as paid directly via status API (403)", async () => {
  const statusRoute = loadTsModule("src/app/api/orders/[orderId]/status/route.ts", {
    "@/lib/supabase/admin": {
      getServiceRoleClient: () =>
        createOrdersQueryMock([
          { id: "00000000-0000-4000-8000-000000000001", shop_id: SHOP_A, student_id: STUDENT_1, status: "pending_payment" },
        ]),
    },
    "@/lib/auth/get-authenticated-user": { getAuthenticatedUser: async () => ({ id: STUDENT_1 }) },
    "@/lib/auth/staff-jwt": { extractStaffTokenFromRequest: () => null, verifyStaffToken: () => null },
    "@/lib/auth/require-shop-access": {
      hasShopPermission: () => false,
      requireShopPermission: async () => ({ ok: false, error: "Forbidden", status: 403 }),
    },
  });

  // Trying status: "printing" as student -> 403
  const res = await statusRoute.PATCH(
    new Request("http://localhost/api/orders/00000000-0000-4000-8000-000000000001/status", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "printing" }),
    }),
    { params: Promise.resolve({ orderId: "00000000-0000-4000-8000-000000000001" }) }
  );
  assert.equal(res.status, 403);
});

test("9-10 & 14: Duplicate payment verification & race conditions produce 1 acceptance and 1 shop notification", async () => {
  const orderId = "00000000-0000-4000-8000-000000000009";
  const secret = "rzp_test_secret_123";
  const rzpOrderId = "order_rzp_009";
  const rzpPaymentId = "pay_rzp_009";
  const sig = crypto.createHmac("sha256", secret).update(`${rzpOrderId}|${rzpPaymentId}`).digest("hex");

  let dbStatus = "pending_payment";
  let dbPaymentId = null;
  let notifyCalls = 0;

  const verifyRoute = loadTsModule("src/app/api/payments/verify/route.ts", {
    "@/lib/auth/get-authenticated-user": { getAuthenticatedUser: async () => ({ id: STUDENT_1 }) },
    "@/lib/security/rate-limit": {
      getStrictLimiter: () => null,
      checkRateLimit: async () => ({ allowed: true, resetAt: Date.now() + 60000 }),
    },
    "@/lib/razorpay/client": {
      getShopRazorpayClient: async () => ({
        credentials: { keySecret: secret },
        client: {
          payments: {
            fetch: async () => ({
              id: rzpPaymentId,
              order_id: rzpOrderId,
              status: "captured",
              amount: 1500,
              currency: "INR",
            }),
          },
        },
      }),
      isRazorpayTimeoutError: () => false,
      ShopPaymentNotActiveError: class extends Error {},
      withRazorpayTimeout: async (p) => p,
    },
    "@/lib/orders/mark-paid": {
      markOrderPaid: async () => {
        if (dbStatus !== "pending_payment") {
          return { changed: false, status: dbStatus, dailyOrderNumber: "01" };
        }
        dbStatus = "accepted";
        dbPaymentId = rzpPaymentId;
        notifyCalls += 1;
        return { changed: true, status: "accepted", dailyOrderNumber: "01" };
      },
    },
    "@/lib/supabase/admin": {
      getServiceRoleClient: () => ({
        from() {
          const b = {
            select: () => b,
            eq: () => b,
            single: async () => ({
              data: {
                id: orderId,
                shop_id: SHOP_A,
                student_id: STUDENT_1,
                status: dbStatus,
                amount_paise: 1500,
                razorpay_order_id: rzpOrderId,
                razorpay_payment_id: dbPaymentId,
                document_id: "doc-1",
                daily_order_number: dbStatus === "accepted" ? "01" : null,
              },
              error: null,
            }),
          };
          return b;
        },
      }),
    },
  });

  const makeReq = () =>
    new Request("http://localhost/api/payments/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        orderId,
        razorpayOrderId: rzpOrderId,
        razorpayPaymentId: rzpPaymentId,
        razorpaySignature: sig,
      }),
    });

  const [r1, r2] = await Promise.all([verifyRoute.POST(makeReq()), verifyRoute.POST(makeReq())]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.equal(notifyCalls, 1, "Shop notification must be sent at most once across concurrent verifications");
});

test("11-12: Unpaid orders cannot create print jobs or enter agent queue; paid orders can", async () => {
  let orderStatus = "pending_payment";
  const insertedJobs = [];

  const supabaseMock = {
    from(table) {
      if (table === "orders") {
        const b = {
          select: () => b,
          eq: () => b,
          maybeSingle: async () => ({ data: { status: orderStatus, shop_id: SHOP_A }, error: null }),
        };
        return b;
      }
      const b = {
        select: () => b,
        eq: () => b,
        in: () => b,
        limit: () => b,
        maybeSingle: async () => ({ data: null, error: null }),
        insert: async (row) => {
          insertedJobs.push(row);
          return { error: null };
        },
      };
      return b;
    },
  };

  const printJobsMod = loadTsModule("src/lib/orders/print-jobs.ts");
  const unpaidRes = await printJobsMod.ensureActivePrintJob(supabaseMock, {
    orderId: "ord-unpaid",
    shopId: SHOP_A,
    documentId: "doc-1",
  });
  assert.equal(unpaidRes.created, false);
  assert.match(unpaidRes.error || "", /paid and accepted/i);
  assert.equal(insertedJobs.length, 0);

  orderStatus = "accepted";
  const paidRes = await printJobsMod.ensureActivePrintJob(supabaseMock, {
    orderId: "ord-paid",
    shopId: SHOP_A,
    documentId: "doc-1",
  });
  assert.equal(paidRes.created, true);
  assert.equal(insertedJobs.length, 1);

  // Agent pending endpoint also filters out any non-printable order rows
  const agentRoute = loadTsModule("src/app/api/agent/print-jobs/pending/route.ts", {
    "@/lib/auth/require-agent": { requireAgent: async () => ({ ok: true, shopId: SHOP_A }) },
    "@/lib/supabase/admin": {
      getServiceRoleClient: () => ({
        from() {
          const b = {
            select: () => b,
            eq: () => b,
            order: async () => ({
              data: [
                { id: "job-1", order_id: "ord-unpaid", order: { status: "pending_payment", paid_at: null } },
                { id: "job-2", order_id: "ord-paid", order: { status: "printing", paid_at: "2026-12-26T10:00:00Z" } },
              ],
              error: null,
            }),
          };
          return b;
        },
      }),
    },
  });
  const agentRes = await agentRoute.GET(new Request("http://localhost/api/agent/print-jobs/pending"));
  assert.equal(agentRes.status, 200);
  const agentBody = await agentRes.json();
  assert.deepEqual(agentBody.jobs.map((j) => j.id), ["job-2"]);
});

test("13: Payment confirmation timeout is reconciled safely without hiding genuinely paid orders", async () => {
  let markPaidCalled = false;
  const reconcileMod = loadTsModule("src/lib/orders/reconcile.ts", {
    "@/lib/supabase/server": {
      getServiceRoleClient: () => ({
        from() {
          const b = {
            select: () => b,
            eq: () => b,
            single: async () => ({
              data: {
                id: "ord-timeout-1",
                shop_id: SHOP_A,
                status: "pending_payment",
                amount_paise: 2000,
                razorpay_order_id: "rzp_ord_t1",
                created_at: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
              },
              error: null,
            }),
          };
          return b;
        },
      }),
    },
    "@/lib/razorpay/client": {
      getShopRazorpayClient: async () => ({
        credentials: { commissionBps: 0 },
        client: {
          orders: {
            fetchPayments: async () => ({
              items: [{ id: "pay_t1", status: "captured", amount: 2000, currency: "INR" }],
            }),
          },
        },
      }),
      isRazorpayTimeoutError: () => false,
      ShopPaymentNotActiveError: class extends Error {},
      withRazorpayTimeout: async (p) => p,
    },
    "@/lib/orders/mark-paid": {
      markOrderPaid: async () => {
        markPaidCalled = true;
        return { changed: true, status: "accepted", dailyOrderNumber: "02" };
      },
    },
  });

  const result = await reconcileMod.reconcileOrderPayment("ord-timeout-1");
  assert.equal(result.outcome, "marked_paid");
  assert.equal(markPaidCalled, true);
});
