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

const STUDENT_A_ID = "11111111-1111-4111-8111-111111111111";
const STUDENT_B_ID = "22222222-2222-4222-8222-222222222222";
const OWNER_A_ID = "33333333-3333-4333-8333-333333333333";
const OWNER_B_ID = "44444444-4444-4444-8444-444444444444";
const STAFF_OP_USER_ID = "55555555-5555-4555-8555-555555555551";
const STAFF_OP_ROW_ID = "66666666-6666-4666-8666-666666666661";
const STAFF_CASHIER_USER_ID = "55555555-5555-4555-8555-555555555552";
const STAFF_CASHIER_ROW_ID = "66666666-6666-4666-8666-666666666662";
const SHOP_A_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SHOP_B_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const DOC_A_ID = "d0ca0000-0000-4000-8000-000000000001";

const PERMISSION_MATRIX = {
  owner: ["orders:view", "orders:notes"],
  manager: ["orders:view", "orders:notes"],
  printer_operator: ["orders:view", "orders:notes"],
  cashier: ["orders:view"],
};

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

function createOrderTrackingHarness() {
  const encKey = encryptSecretForTest("shopA_secret_12345");
  const statuses = ["pending_payment", "failed", "accepted", "printing", "ready", "completed", "cancelled"];
  const ordersByStatus = {};

  const db = {
    profiles: [
      { id: STUDENT_A_ID, role: "student", full_name: "Student A", phone: "9000000001", avatar_url: null },
      // Intentionally omit STUDENT_B_ID profile row to prove missing profile never causes 404 Order Not Found
    ],
    shops: [
      {
        id: SHOP_A_ID,
        owner_id: OWNER_A_ID,
        name: "Surya Print",
        address: "Main Road",
        contact_phone: "9876543210",
        latitude: 11.01,
        longitude: 76.95,
        logo_url: null,
        status: "active",
      },
      {
        id: SHOP_B_ID,
        owner_id: OWNER_B_ID,
        name: "Shop B Print",
        address: "Side Street",
        contact_phone: "9876543211",
        latitude: 11.02,
        longitude: 76.96,
        logo_url: null,
        status: "active",
      },
    ],
    shop_staff: [
      {
        id: STAFF_OP_ROW_ID,
        shop_id: SHOP_A_ID,
        user_id: STAFF_OP_USER_ID,
        role: "printer_operator",
        active: true,
      },
      {
        id: STAFF_CASHIER_ROW_ID,
        shop_id: SHOP_A_ID,
        user_id: STAFF_CASHIER_USER_ID,
        role: "cashier",
        active: true,
      },
    ],
    pricing: [
      {
        id: "pr-a",
        shop_id: SHOP_A_ID,
        bw_rate_paise: 100,
        color_rate_paise: 500,
        staple_rate_paise: 0,
        spiral_binding_rate_paise: 3000,
        hardbound_rate_paise: 8000,
        lamination_rate_paise: 2000,
        urgent_fee_percent: 0,
        config: {},
      },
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
    documents: [
      {
        id: DOC_A_ID,
        shop_id: SHOP_A_ID,
        uploaded_by: STUDENT_A_ID,
        original_filename: "notes.pdf",
        page_count: 10,
        mime_type: "application/pdf",
        size_bytes: 2048,
        status: "ready",
      },
    ],
    orders: [],
  };

  for (const st of statuses) {
    const id = crypto.randomUUID();
    ordersByStatus[st] = id;
    db.orders.push({
      id,
      shop_id: SHOP_A_ID,
      student_id: STUDENT_A_ID,
      document_id: DOC_A_ID,
      status: st,
      amount_paise: 1000,
      razorpay_order_id: `order_rzp_${st}`,
      razorpay_payment_id: st === "accepted" || st === "printing" || st === "ready" || st === "completed" ? `pay_${st}` : null,
      paid_at: st === "accepted" || st === "printing" || st === "ready" || st === "completed" ? new Date().toISOString() : null,
      daily_order_number: st === "accepted" || st === "printing" || st === "ready" || st === "completed" ? "01" : null,
      daily_order_date: st === "accepted" || st === "printing" || st === "ready" || st === "completed" ? "2026-12-24" : null,
      shop_notes: "Internal ink calibration note",
      customer_notes: "Leave at counter",
      client_request_id: `req-${st}-secret`,
      assigned_staff_id: STAFF_OP_USER_ID,
      print_options: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none" },
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
  }

  const orderMissingProfileId = crypto.randomUUID();
  db.orders.push({
    id: orderMissingProfileId,
    shop_id: SHOP_A_ID,
    student_id: STUDENT_B_ID,
    document_id: DOC_A_ID,
    status: "pending_payment",
    amount_paise: 1000,
    razorpay_order_id: "order_missing_prof",
    print_options: { color: "bw", sides: "single", copies: 1 },
    created_at: new Date().toISOString(),
  });

  let activeUserId = STUDENT_A_ID;
  let activeStaffPayload = null;
  let simulatePre0031Schema = false;
  let serviceRoleCalls = 0;
  const razorpayCreates = [];

  class MockRazorpay {
    constructor({ key_id, key_secret }) {
      this.keyId = key_id;
      this.keySecret = key_secret;
      this.orders = {
        create: async (payload) => {
          const rzpOrderId = `order_mock_${razorpayCreates.length + 1}`;
          razorpayCreates.push({ payload, rzpOrderId });
          return { id: rzpOrderId, amount: payload.amount, currency: payload.currency };
        },
      };
    }
  }

  function makeBuilder(table) {
    const ops = [];
    let action = "select";
    let payload = null;
    let selectedCols = "*";

    const matchRows = () =>
      (db[table] || []).filter((row) =>
        ops.every(([op, col, val]) => (op === "eq" ? row[col] === val : true))
      );

    const run = () => {
      // Simulate failure if brittle PostgREST FK join hint `orders_student_id_fkey` is used
      if (table === "orders" && action === "select" && selectedCols.includes("!orders_student_id_fkey")) {
        return { data: null, error: { code: "PGRST200", message: "Could not find relationship orders_student_id_fkey" } };
      }

      if (
        table === "orders" &&
        action === "select" &&
        simulatePre0031Schema &&
        selectedCols.includes("daily_order_number")
      ) {
        return { data: null, error: { code: "42703", message: "column orders.daily_order_number does not exist" } };
      }

      if (action === "insert") {
        const rows = (Array.isArray(payload) ? payload : [payload]).map((r) => ({
          id: r.id || crypto.randomUUID(),
          created_at: r.created_at || new Date().toISOString(),
          ...r,
        }));
        db[table].push(...rows);
        return { data: rows, error: null };
      }

      if (action === "update") {
        const matched = matchRows();
        for (const r of matched) Object.assign(r, payload);
        return { data: matched.map((r) => ({ ...r })), error: null };
      }

      return { data: matchRows().map((r) => ({ ...r })), error: null };
    };

    const builder = {
      select(cols = "*") {
        selectedCols = cols;
        return builder;
      },
      insert(val) { action = "insert"; payload = val; return builder; },
      update(val) { action = "update"; payload = val; return builder; },
      eq(col, val) { ops.push(["eq", col, val]); return builder; },
      in() { return builder; },
      is() { return builder; },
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
    auth: {
      admin: {
        getUserById: async (uid) => ({
          data: {
            user: uid === STUDENT_A_ID ? { id: STUDENT_A_ID, email: "studenta@test.local" } : null,
          },
        }),
      },
    },
  };

  function resolveMockShopPermission(shopId, permission) {
    if (activeUserId) {
      const shop = db.shops.find((s) => s.id === shopId);
      if (shop?.owner_id === activeUserId) {
        return { ok: true, userId: activeUserId, role: "owner", authType: "supabase" };
      }
      const staff = db.shop_staff.find(
        (s) => s.shop_id === shopId && s.user_id === activeUserId && s.active
      );
      if (staff) {
        if (!PERMISSION_MATRIX[staff.role]?.includes(permission)) {
          return { ok: false, status: 403, error: `Role '${staff.role}' is not permitted` };
        }
        return { ok: true, userId: activeUserId, role: staff.role, authType: "supabase" };
      }
      return { ok: false, status: 403, error: "You do not have access to this shop" };
    }
    if (activeStaffPayload) {
      if (activeStaffPayload.shopId !== shopId) {
        return { ok: false, status: 403, error: "This session is for a different shop" };
      }
      const staff = db.shop_staff.find(
        (s) => s.id === activeStaffPayload.staffId && s.shop_id === shopId && s.active
      );
      if (!staff) return { ok: false, status: 401, error: "Staff session no longer valid" };
      if (!PERMISSION_MATRIX[staff.role]?.includes(permission)) {
        return { ok: false, status: 403, error: `Role '${staff.role}' is not permitted` };
      }
      return { ok: true, userId: staff.user_id, role: staff.role, authType: "staff_pin" };
    }
    return { ok: false, status: 401, error: "Invalid or expired session" };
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
          return fakeAdmin;
        },
      },
      "@/lib/supabase/server": { getServiceRoleClient: () => fakeAdmin },
      "@/lib/auth/get-authenticated-user": {
        getAuthenticatedUser: async () => (activeUserId ? { id: activeUserId } : null),
      },
      "@/lib/auth/require-shop-access": {
        requireShopPermission: async (_req, shopId, permission) =>
          resolveMockShopPermission(shopId, permission),
      },
      "@/lib/auth/staff-jwt": {
        extractStaffTokenFromRequest: () => (activeStaffPayload ? "mock-staff-jwt" : null),
        verifyStaffToken: (tok) => (tok === "mock-staff-jwt" ? activeStaffPayload : null),
      },
      "@/lib/auth/membership-cache": {
        getCachedShopMembership: async () => null,
        setCachedShopMembership: async () => {},
        getCachedStaffActive: async () => null,
        setCachedStaffActive: async () => {},
      },
      "@/lib/security/rate-limit": {
        checkRateLimit: async () => ({ allowed: true, remaining: 10, resetAt: Date.now() + 60000 }),
        getStandardLimiter: () => null,
        getStrictLimiter: () => null,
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
    ordersByStatus,
    orderMissingProfileId,
    razorpayCreates,
    getServiceRoleCalls: () => serviceRoleCalls,
    resetServiceRoleCalls: () => {
      serviceRoleCalls = 0;
    },
    setActiveUserId: (id) => {
      activeUserId = id;
    },
    setActiveStaffPayload: (payload) => {
      activeStaffPayload = payload;
    },
    setSimulatePre0031Schema: (flag) => {
      simulatePre0031Schema = flag;
    },
    loadTsModule,
  };
}

test("Issue 1: GSM completely removed from student options, review, payment, pricing & receipts for new orders (legacy preserved)", () => {
  const filesWithoutGsm = [
    "src/components/customer/OptionsClient.tsx",
    "src/components/customer/ReviewClient.tsx",
    "src/components/customer/PaymentClient.tsx",
    "src/components/shop/PricingClient.tsx",
  ];

  for (const rel of filesWithoutGsm) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.equal(/\bGSM\b/i.test(src), false, `Unexpected GSM label remaining in ${rel}`);
  }

  // PaymentClient has zero GSM display and preserves historical fallback only when flow.paperThickness exists
  const paramsSrc = fs.readFileSync(path.join(ROOT, "src/lib/orders/print-options-params.ts"), "utf8");
  const validationSrc = fs.readFileSync(path.join(ROOT, "src/lib/validations/payment.ts"), "utf8");
  assert.equal(paramsSrc.includes('|| "80 GSM"'), false);
  assert.equal(paramsSrc.includes(': "80 GSM"'), false);
  assert.equal(validationSrc.includes('.default("80 GSM")'), false);
});

test("Issue 2: Order tracking API loads student orders across all statuses without brittle FK hints, enforces ownership, and rejects bad UUIDs", async () => {
  const h = createOrderTrackingHarness();
  const orderDetailRoute = h.loadTsModule("src/app/api/orders/[orderId]/route.ts");

  // Every valid status for owning student loads 200 cleanly (pending_payment, failed, accepted, printing, ready, completed, cancelled)
  h.setActiveUserId(STUDENT_A_ID);
  for (const [status, id] of Object.entries(h.ordersByStatus)) {
    const res = await orderDetailRoute.GET(
      new Request(`http://localhost/api/orders/${id}`),
      { params: Promise.resolve({ orderId: id }) }
    );
    assert.equal(res.status, 200, `Expected 200 for order status ${status}`);
    const body = await res.json();
    assert.equal(body.order.id, id);
    assert.equal(body.order.status, status);
    assert.equal(body.order.shop.name, "Surya Print");
    assert.equal(body.order.document.original_filename, "notes.pdf");
  }

  // Order whose student has no profiles row still returns 200 (never 404 from PostgREST FK join mismatch)
  h.setActiveUserId(STUDENT_B_ID);
  const missingProfRes = await orderDetailRoute.GET(
    new Request(`http://localhost/api/orders/${h.orderMissingProfileId}`),
    { params: Promise.resolve({ orderId: h.orderMissingProfileId }) }
  );
  assert.equal(missingProfRes.status, 200);
  const missingProfBody = await missingProfRes.json();
  assert.equal(missingProfBody.order.id, h.orderMissingProfileId);

  // Student B cannot access Student A's order (403)
  const crossStudentRes = await orderDetailRoute.GET(
    new Request(`http://localhost/api/orders/${h.ordersByStatus.accepted}`),
    { params: Promise.resolve({ orderId: h.ordersByStatus.accepted }) }
  );
  assert.equal(crossStudentRes.status, 403);

  // Malformed or Razorpay order ID passed to UUID route returns 400 (not ambiguous 404)
  const badIdRes = await orderDetailRoute.GET(
    new Request("http://localhost/api/orders/order_rzp_12345"),
    { params: Promise.resolve({ orderId: "order_rzp_12345" }) }
  );
  assert.equal(badIdRes.status, 400);

  // Nonexistent valid UUID returns 404
  const missingRes = await orderDetailRoute.GET(
    new Request("http://localhost/api/orders/ffffffff-ffff-4fff-8fff-ffffffffffff"),
    { params: Promise.resolve({ orderId: "ffffffff-ffff-4fff-8fff-ffffffffffff" }) }
  );
  assert.equal(missingRes.status, 404);

  // OrderTrackingClient provides safe navigation options when error / not found occurs
  const trackingUi = fs.readFileSync(path.join(ROOT, "src/components/customer/OrderTrackingClient.tsx"), "utf8");
  assert.match(trackingUi, /My Orders/);
  assert.match(trackingUi, /Dashboard/);
});

test("Issue 3: Payment Cancelled uses non-blocking dismissible 4.5s banner, preserves back navigation, and retries same order without duplicates", async () => {
  const paymentUi = fs.readFileSync(path.join(ROOT, "src/components/customer/PaymentClient.tsx"), "utf8");

  // Back navigation from previous fix preserved
  assert.match(paymentUi, /aria-label="Back to review"/);
  assert.match(paymentUi, /router\.replace\(`\/customer\/review\?\$\{params\.toString\(\)\}`\)/);

  // Compact transient notice with manual dismiss & 4.5s auto-dismiss; no toast.error("Payment Cancelled") overlapping header
  assert.equal(paymentUi.includes('toast.error("Payment Cancelled")'), false);
  assert.match(paymentUi, /setTimeout\(\(\)\s*=>\s*\{\s*setPaymentNotice\(null\);\s*\},\s*4500\)/);
  assert.match(paymentUi, /aria-label="Dismiss payment notification"/);
  assert.match(paymentUi, /title:\s*"Payment Cancelled"/);
  assert.equal(paymentUi.includes("localStorage.setItem"), false);

  // Retrying checkout after cancellation with same clientRequestId reuses existing pending_payment order cleanly
  const h = createOrderTrackingHarness();
  h.setActiveUserId(STUDENT_A_ID);
  const ordersRoute = h.loadTsModule("src/app/api/orders/route.ts");
  const reqId = crypto.randomUUID();

  const firstAttempt = await ordersRoute.POST(
    new Request("http://localhost/api/orders", {
      method: "POST",
      body: JSON.stringify({
        shopId: SHOP_A_ID,
        documentId: DOC_A_ID,
        clientRequestId: reqId,
        printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none" },
      }),
    })
  );
  assert.equal(firstAttempt.status, 200);
  const firstJson = await firstAttempt.json();

  // Simulated student cancels Razorpay modal and clicks Pay again -> same clientRequestId reuses order
  const retryAttempt = await ordersRoute.POST(
    new Request("http://localhost/api/orders", {
      method: "POST",
      body: JSON.stringify({
        shopId: SHOP_A_ID,
        documentId: DOC_A_ID,
        clientRequestId: reqId,
        printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none" },
      }),
    })
  );
  assert.equal(retryAttempt.status, 200);
  const retryJson = await retryAttempt.json();

  assert.equal(retryJson.orderId, firstJson.orderId);
  assert.equal(retryJson.razorpayOrderId, firstJson.razorpayOrderId);
  assert.equal(h.razorpayCreates.length, 1);
});


test("Security Audit Fix 1 & 2: PATCH enforces UUID -> Auth -> Order lookup -> Shop permission, and GET projects role-safe fields", async () => {
  const h = createOrderTrackingHarness();
  const orderDetailRoute = h.loadTsModule("src/app/api/orders/[orderId]/route.ts");
  const targetOrderId = h.ordersByStatus.accepted;

  // 1. Invalid UUID on PATCH returns 400 with zero service-role lookups
  h.setActiveUserId(null);
  h.setActiveStaffPayload(null);
  h.resetServiceRoleCalls();
  const badUuidPatch = await orderDetailRoute.PATCH(
    new Request("http://localhost/api/orders/not-a-uuid", {
      method: "PATCH",
      body: JSON.stringify({ shopNotes: "test" }),
    }),
    { params: Promise.resolve({ orderId: "not-a-uuid" }) }
  );
  assert.equal(badUuidPatch.status, 400);
  assert.equal(h.getServiceRoleCalls(), 0);

  // 2. Unauthenticated PATCH returns 401 before any service-role order lookup
  h.resetServiceRoleCalls();
  const unauthPatch = await orderDetailRoute.PATCH(
    new Request(`http://localhost/api/orders/${targetOrderId}`, {
      method: "PATCH",
      body: JSON.stringify({ shopNotes: "unauth note" }),
    }),
    { params: Promise.resolve({ orderId: targetOrderId }) }
  );
  assert.equal(unauthPatch.status, 401);
  assert.equal(h.getServiceRoleCalls(), 0);

  // 3. Unauthorized student (Student B & Student A) cannot PATCH shop notes -> 403
  h.setActiveUserId(STUDENT_B_ID);
  const studentBPatch = await orderDetailRoute.PATCH(
    new Request(`http://localhost/api/orders/${targetOrderId}`, {
      method: "PATCH",
      body: JSON.stringify({ shopNotes: "tamper" }),
    }),
    { params: Promise.resolve({ orderId: targetOrderId }) }
  );
  assert.equal(studentBPatch.status, 403);

  h.setActiveUserId(STUDENT_A_ID);
  const studentAPatch = await orderDetailRoute.PATCH(
    new Request(`http://localhost/api/orders/${targetOrderId}`, {
      method: "PATCH",
      body: JSON.stringify({ shopNotes: "student self edit" }),
    }),
    { params: Promise.resolve({ orderId: targetOrderId }) }
  );
  assert.equal(studentAPatch.status, 403);

  // 4. Another shop (Shop B owner) cannot PATCH Shop A's order -> 403
  h.setActiveUserId(OWNER_B_ID);
  const crossShopPatch = await orderDetailRoute.PATCH(
    new Request(`http://localhost/api/orders/${targetOrderId}`, {
      method: "PATCH",
      body: JSON.stringify({ shopNotes: "cross-shop note" }),
    }),
    { params: Promise.resolve({ orderId: targetOrderId }) }
  );
  assert.equal(crossShopPatch.status, 403);

  // 5. Authorized Shop A owner can update shop_notes -> 200
  h.setActiveUserId(OWNER_A_ID);
  const ownerPatch = await orderDetailRoute.PATCH(
    new Request(`http://localhost/api/orders/${targetOrderId}`, {
      method: "PATCH",
      body: JSON.stringify({ shopNotes: "Use 100gsm tray 2" }),
    }),
    { params: Promise.resolve({ orderId: targetOrderId }) }
  );
  assert.equal(ownerPatch.status, 200);
  const ownerPatchJson = await ownerPatch.json();
  assert.equal(ownerPatchJson.order.shop_notes, "Use 100gsm tray 2");

  // 6. Staff permissions remain accurate: PIN printer_operator allowed (200), PIN cashier denied (403), cross-shop PIN denied (403)
  h.setActiveUserId(null);
  h.setActiveStaffPayload({
    staffId: STAFF_OP_ROW_ID,
    userId: STAFF_OP_USER_ID,
    shopId: SHOP_A_ID,
    role: "printer_operator",
  });
  const opPatch = await orderDetailRoute.PATCH(
    new Request(`http://localhost/api/orders/${targetOrderId}`, {
      method: "PATCH",
      body: JSON.stringify({ shopNotes: "Printed double-check OK" }),
    }),
    { params: Promise.resolve({ orderId: targetOrderId }) }
  );
  assert.equal(opPatch.status, 200);

  h.setActiveStaffPayload({
    staffId: STAFF_CASHIER_ROW_ID,
    userId: STAFF_CASHIER_USER_ID,
    shopId: SHOP_A_ID,
    role: "cashier",
  });
  const cashierPatch = await orderDetailRoute.PATCH(
    new Request(`http://localhost/api/orders/${targetOrderId}`, {
      method: "PATCH",
      body: JSON.stringify({ shopNotes: "Cashier cannot write notes" }),
    }),
    { params: Promise.resolve({ orderId: targetOrderId }) }
  );
  assert.equal(cashierPatch.status, 403);

  h.setActiveStaffPayload({
    staffId: STAFF_OP_ROW_ID,
    userId: STAFF_OP_USER_ID,
    shopId: SHOP_B_ID,
    role: "printer_operator",
  });
  const otherShopPinPatch = await orderDetailRoute.PATCH(
    new Request(`http://localhost/api/orders/${targetOrderId}`, {
      method: "PATCH",
      body: JSON.stringify({ shopNotes: "Wrong shop PIN" }),
    }),
    { params: Promise.resolve({ orderId: targetOrderId }) }
  );
  assert.equal(otherShopPinPatch.status, 403);

  // 7. Student GET excludes shop_notes, client_request_id, assigned_staff_id, student_id & preserves tracking/receipt fields
  h.setActiveStaffPayload(null);
  h.setActiveUserId(STUDENT_A_ID);
  const studentGet = await orderDetailRoute.GET(
    new Request(`http://localhost/api/orders/${targetOrderId}`),
    { params: Promise.resolve({ orderId: targetOrderId }) }
  );
  assert.equal(studentGet.status, 200);
  const studentGetJson = await studentGet.json();
  assert.equal("shop_notes" in studentGetJson.order, false);
  assert.equal("client_request_id" in studentGetJson.order, false);
  assert.equal("assigned_staff_id" in studentGetJson.order, false);
  assert.equal("student_id" in studentGetJson.order, false);
  assert.equal("student" in studentGetJson.order, false);
  assert.equal(studentGetJson.order.daily_order_number, "01");
  assert.equal(studentGetJson.order.razorpay_order_id, "order_rzp_accepted");
  assert.equal(studentGetJson.order.razorpay_payment_id, "pay_accepted");
  assert.equal(studentGetJson.order.shop.name, "Surya Print");
  assert.equal(studentGetJson.order.document.original_filename, "notes.pdf");

  // 8. Shop GET retains required operational fields (shop_notes, student details, assigned_staff_id) and hides client_request_id
  h.setActiveUserId(OWNER_A_ID);
  const shopGet = await orderDetailRoute.GET(
    new Request(`http://localhost/api/orders/${targetOrderId}`),
    { params: Promise.resolve({ orderId: targetOrderId }) }
  );
  assert.equal(shopGet.status, 200);
  const shopGetJson = await shopGet.json();
  assert.equal(shopGetJson.order.shop_notes, "Printed double-check OK");
  assert.equal(shopGetJson.order.assigned_staff_id, STAFF_OP_USER_ID);
  assert.equal(shopGetJson.order.student_id, STUDENT_A_ID);
  assert.equal(shopGetJson.order.student.email, "studenta@test.local");
  assert.equal(shopGetJson.order.student.full_name, "Student A");
  assert.equal(shopGetJson.order.document.original_filename, "notes.pdf");
  assert.equal("client_request_id" in shopGetJson.order, false);
});

test("Security Audit Fix 3: Historical order schema fallback (42703) & UI null/filename compatibility", async () => {
  const h = createOrderTrackingHarness();
  const orderDetailRoute = h.loadTsModule("src/app/api/orders/[orderId]/route.ts");

  // 9a. Simulate pre-0031 schema where orders.daily_order_number triggers 42703 -> falls back cleanly to core columns
  h.setSimulatePre0031Schema(true);
  h.setActiveUserId(STUDENT_A_ID);
  const legacyGet = await orderDetailRoute.GET(
    new Request(`http://localhost/api/orders/${h.ordersByStatus.completed}`),
    { params: Promise.resolve({ orderId: h.ordersByStatus.completed }) }
  );
  assert.equal(legacyGet.status, 200);
  const legacyJson = await legacyGet.json();
  assert.equal(legacyJson.order.id, h.ordersByStatus.completed);
  assert.equal(legacyJson.order.status, "completed");

  // 9b. Ready-order view in OrderTrackingClient uses optional chaining for order.shop
  const trackingUi = fs.readFileSync(path.join(ROOT, "src/components/customer/OrderTrackingClient.tsx"), "utf8");
  assert.equal(trackingUi.includes("order.shop.logo_url ?"), false);
  assert.equal(trackingUi.includes("{order.shop.name}"), false);
  assert.equal(trackingUi.includes("{order.shop.address}"), false);
  assert.match(trackingUi, /order\.shop\?\.logo_url \?/);
  assert.match(trackingUi, /order\.shop\?\.name \|\| "Print Shop"/);
  assert.match(trackingUi, /order\.shop\?\.address \|\| "Print shop"/);

  // 9c. OrdersListClient handles original_filename, fileName, and missing document metadata safely
  const ordersListUi = fs.readFileSync(path.join(ROOT, "src/components/customer/OrdersListClient.tsx"), "utf8");
  assert.match(ordersListUi, /order\.document\?\.original_filename \|\| order\.document\?\.fileName \|\| ""/);
  assert.match(ordersListUi, /getFileIcon\(getOrderFileName\(order\) \|\| "Document"\)/);
});
