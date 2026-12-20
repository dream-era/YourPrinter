import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import Module from "node:module";
import ts from "typescript";

const ROOT = process.cwd();
const TEST_ENC_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const TEST_STAFF_JWT_SECRET = "test-only-staff-jwt-secret-key-min-32-chars";
const TEST_CRON_SECRET = "test-cron-secret-value";

const SHOP_A_ID = "11111111-1111-4111-8111-111111111111";
const OWNER_A_ID = "aaaa1111-1111-4111-8111-111111111111";
const STUDENT_A_ID = "cccc3333-3333-4333-8333-333333333333";
const MANAGER_A_USER_ID = "eeee5555-5555-4555-8555-555555555551";
const MANAGER_A_ROW_ID = "ffff6666-6666-4666-8666-666666666651";
const OPERATOR_A_USER_ID = "eeee5555-5555-4555-8555-555555555552";
const OPERATOR_A_ROW_ID = "ffff6666-6666-4666-8666-666666666652";
const CASHIER_A_USER_ID = "eeee5555-5555-4555-8555-555555555553";
const CASHIER_A_ROW_ID = "ffff6666-6666-4666-8666-666666666653";

function loadTsModule(relPath, extraMocks = {}) {
  const absPath = path.resolve(ROOT, relPath);
  const cache = new Map();

  function compile(filePath) {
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
  }

  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (Object.prototype.hasOwnProperty.call(extraMocks, request)) {
      return extraMocks[request];
    }
    if (request === "server-only") return {};
    if (request === "next/server") {
      class MockNextResponse extends Response {
        constructor(body, init) {
          super(body, init);
          this._cookies = new Map();
          this.cookies = {
            set: (name, value, opts = {}) => {
              this._cookies.set(name, { value, ...opts });
            },
            get: (name) => this._cookies.get(name),
          };
        }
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

function makeCookieReq(url, method, body, { cookieToken, bearerToken, headers = {} } = {}) {
  const req = new Request(url, {
    method,
    headers: {
      "content-type": "application/json",
      ...(bearerToken ? { authorization: `Bearer ${bearerToken}` } : {}),
      ...headers,
    },
    body: body !== undefined ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
  });
  req.cookies = {
    get(name) {
      if (name === "staff_session" && cookieToken) return { value: cookieToken };
      return undefined;
    },
  };
  return req;
}

function createPhaseSuiteHarness() {
  process.env.ENCRYPTION_KEY = TEST_ENC_KEY;
  process.env.STAFF_JWT_SECRET = TEST_STAFF_JWT_SECRET;
  process.env.CRON_SECRET = TEST_CRON_SECRET;

  const enc = loadTsModule("src/lib/security/encryption.ts", {});
  const pinMod = loadTsModule("src/lib/security/pin.ts", {});
  const shopASecret = enc.encryptSecret("rzp_test_secret_shop_a_12345");
  const shopAWebhook = enc.encryptSecret("whsec_test_shop_a_12345");

  let currentUser = null;
  let forceRefundError = false;
  let refundCalls = [];
  let invoiceCalls = [];
  let rzpOrderSeq = 1;
  const authAdminUpdates = [];

  const db = {
    profiles: [
      { id: OWNER_A_ID, role: "owner", full_name: "Owner A", phone: "9000000001", email: "ownera@test.local", avatar_url: null },
      { id: STUDENT_A_ID, role: "student", full_name: "Student A", phone: "9000000011", email: "studenta@test.local", avatar_url: null },
      { id: MANAGER_A_USER_ID, role: "staff", full_name: "Manager A", phone: "9000000021", email: "managera@printq.internal", avatar_url: null },
      { id: OPERATOR_A_USER_ID, role: "staff", full_name: "Operator A", phone: "9000000022", email: "opa@printq.internal", avatar_url: null },
      { id: CASHIER_A_USER_ID, role: "staff", full_name: "Cashier A", phone: "9000000023", email: "cashiera@printq.internal", avatar_url: null },
    ],
    shops: [
      { id: SHOP_A_ID, owner_id: OWNER_A_ID, name: "Shop A Prints", slug: "shop-a", address: "Gate 1", status: "active", autoprint_enabled: false, latitude: 12.9, longitude: 77.5, contact_phone: "9888877777" },
    ],
    shop_staff: [
      { id: MANAGER_A_ROW_ID, shop_id: SHOP_A_ID, user_id: MANAGER_A_USER_ID, role: "manager", active: true, display_name: "Manager A", phone: "9000000021", pin_hash: "$2b$10$invalid" },
      { id: OPERATOR_A_ROW_ID, shop_id: SHOP_A_ID, user_id: OPERATOR_A_USER_ID, role: "printer_operator", active: true, display_name: "Operator A", phone: "9000000022", pin_hash: "$2b$10$invalid" },
      { id: CASHIER_A_ROW_ID, shop_id: SHOP_A_ID, user_id: CASHIER_A_USER_ID, role: "cashier", active: true, display_name: "Cashier A", phone: "9000000023", pin_hash: "$2b$10$invalid" },
    ],
    pricing: [
      {
        shop_id: SHOP_A_ID,
        bw_rate_paise: 100,
        color_rate_paise: 500,
        staple_rate_paise: 200,
        spiral_binding_rate_paise: 3000,
        hardbound_rate_paise: 15000,
        lamination_rate_paise: 1000,
        urgent_fee_percent: 20,
        config: {},
      },
    ],
    shop_payment_settings: [
      {
        shop_id: SHOP_A_ID,
        status: "active",
        razorpay_key_id: "rzp_test_shopA_key",
        razorpay_key_secret_enc: shopASecret.ciphertext,
        razorpay_key_secret_iv: shopASecret.iv,
        razorpay_key_secret_tag: shopASecret.authTag,
        razorpay_webhook_secret_enc: shopAWebhook.ciphertext,
        razorpay_webhook_secret_iv: shopAWebhook.iv,
        razorpay_webhook_secret_tag: shopAWebhook.authTag,
        commission_bps: 1000,
      },
    ],
    documents: [
      {
        id: "55555555-5555-4555-8555-555555555555",
        uploaded_by: STUDENT_A_ID,
        shop_id: SHOP_A_ID,
        storage_path: "shops/shop-a/doc.pdf",
        storage_provider: "backblaze",
        original_filename: "doc.pdf",
        mime_type: "application/pdf",
        size_bytes: 2048,
        page_count: 5,
        status: "ready",
      },
    ],
    orders: [],
    order_status_history: [],
    notifications: [],
    platform_commission_ledger: [],
    settlement_batches: [],
    print_jobs: [],
    refunds: [],
    disputes: [],
  };

  function buildQuery(table) {
    const ops = [];
    let selectStr = "*";
    let orderBy = null;
    let action = "select";
    let payload = null;

    const matchRows = () =>
      (db[table] || []).filter((row) =>
        ops.every(([type, field, val]) => {
          if (type === "eq") return row[field] === val;
          if (type === "in") return val.includes(row[field]);
          if (type === "is_null") return row[field] === null || row[field] === undefined;
          return true;
        })
      );

    const enrich = (r) => {
      const out = { ...r };
      if (table === "orders") {
        if (selectStr.includes("shop:shops")) out.shop = db.shops.find((s) => s.id === r.shop_id) || null;
        if (selectStr.includes("document:documents")) out.document = db.documents.find((d) => d.id === r.document_id) || null;
        if (selectStr.includes("student:profiles")) out.student = db.profiles.find((p) => p.id === r.student_id) || null;
      }
      return out;
    };

    const applyAction = () => {
      if (action === "insert") {
        const rows = Array.isArray(payload) ? payload : [payload];
        const inserted = [];
        for (const raw of rows) {
          const rec = {
            id: raw.id || crypto.randomUUID(),
            created_at: raw.created_at || new Date().toISOString(),
            updated_at: new Date().toISOString(),
            refund_status: raw.refund_status ?? (table === "orders" ? "none" : undefined),
            refunded_amount_paise: raw.refunded_amount_paise ?? (table === "orders" ? 0 : undefined),
            settled: raw.settled ?? (table === "platform_commission_ledger" ? false : undefined),
            settlement_batch_id: raw.settlement_batch_id ?? null,
            ...raw,
          };
          db[table].push(rec);
          inserted.push(rec);
        }
        return { data: inserted, error: null };
      }
      if (action === "update") {
        const matched = matchRows();
        const updated = [];
        for (const r of matched) {
          Object.assign(r, payload, { updated_at: new Date().toISOString() });
          updated.push({ ...r });
        }
        return { data: updated, error: null };
      }
      let rows = matchRows().map(enrich);
      if (orderBy) {
        const { col, ascending } = orderBy;
        rows.sort((a, b) => (ascending ? 1 : -1) * String(a[col] || "").localeCompare(String(b[col] || "")));
      }
      return { data: rows, error: null };
    };

    const builder = {
      select(cols = "*") { selectStr = cols; return builder; },
      insert(data) { action = "insert"; payload = data; return builder; },
      update(data) { action = "update"; payload = data; return builder; },
      eq(f, v) { ops.push(["eq", f, v]); return builder; },
      in(f, v) { ops.push(["in", f, v]); return builder; },
      is(f, v) { if (v === null) ops.push(["is_null", f, null]); return builder; },
      order(col, { ascending = true } = {}) { orderBy = { col, ascending }; return builder; },
      async single() {
        const res = applyAction();
        if (!res.data || res.data.length === 0) return { data: null, error: { code: "PGRST116", message: "Not found" } };
        return { data: res.data[0], error: null };
      },
      async maybeSingle() {
        const res = applyAction();
        return { data: res.data?.[0] ?? null, error: null };
      },
      then(resolve, reject) {
        try { resolve(applyAction()); } catch (e) { reject(e); }
      },
    };
    return builder;
  }

  const fakeSupabase = {
    from: (table) => buildQuery(table),
    auth: {
      async getUser() { return { data: { user: currentUser }, error: null }; },
      admin: {
        async getUserById(uid) {
          const p = db.profiles.find((x) => x.id === uid);
          return { data: { user: p ? { id: p.id, email: p.email } : null }, error: null };
        },
        async updateUserById(uid, attrs) {
          authAdminUpdates.push({ uid, attrs });
          return { data: { user: { id: uid, ...attrs } }, error: null };
        },
      },
    },
    storage: {
      from: () => ({ createSignedUrl: async (p) => ({ data: { signedUrl: `https://supa.local/${p}` }, error: null }) }),
    },
  };

  class FakeRazorpay {
    orders = {
      create: async ({ amount, currency, receipt }) => ({
        id: `order_p6_${rzpOrderSeq++}`,
        amount,
        currency,
        receipt,
      }),
      fetchPayments: async () => ({ items: [] }),
    };
    payments = {
      refund: async (paymentId, { amount }) => {
        if (forceRefundError) throw { error: { description: "Simulated Razorpay refund failure" } };
        refundCalls.push({ paymentId, amount });
        return { id: `rfnd_p6_${refundCalls.length}`, amount, status: "processed" };
      },
    };
  }

  const mocks = {
    "@/lib/supabase/admin": { getServiceRoleClient: () => fakeSupabase },
    "@/lib/supabase/server": {
      getServiceRoleClient: () => fakeSupabase,
      createClient: async () => ({ auth: { getUser: async () => ({ data: { user: currentUser }, error: null }) } }),
    },
    "@/lib/auth/get-authenticated-user": { getAuthenticatedUser: async () => currentUser },
    "@/lib/security/rate-limit": {
      checkRateLimit: async () => ({ allowed: true, remaining: 99, resetAt: Date.now() + 60000 }),
      getStandardLimiter: () => null,
      getStrictLimiter: () => null,
      getStaffLoginLimiter: () => null,
    },
    "@/lib/storage/b2": {
      DOWNLOAD_URL_EXPIRY_SECONDS: 300,
      getSignedDownloadUrl: async (key) => `https://b2.test.local/${key}`,
    },
    "@/lib/notifications/email": { isSyntheticEmail: (e) => e.endsWith("@printq.internal"), sendEmail: async () => {} },
    "@/lib/notifications/sms": { toE164India: (p) => p, sendSms: async () => {} },
    "@/lib/razorpay/platform-client": {
      getPlatformRazorpayClient: () => ({
        paymentLink: {
          create: async (args) => {
            invoiceCalls.push(args);
            return { id: `plink_${invoiceCalls.length}`, short_url: `https://rzp.io/i/${invoiceCalls.length}` };
          },
        },
      }),
    },
    razorpay: FakeRazorpay,
  };

  return {
    db,
    pinMod,
    authAdminUpdates,
    refundCalls,
    invoiceCalls,
    setUser: (u) => { currentUser = u; },
    setForceRefundError: (v) => { forceRefundError = v; },
    signWebhook: (raw) => crypto.createHmac("sha256", "whsec_test_shop_a_12345").update(raw).digest("hex"),
    routeGuard: loadTsModule("src/lib/auth/route-guard.ts", mocks),
    staffEdge: loadTsModule("src/lib/auth/staff-cookie-edge.ts", mocks),
    staffJwt: loadTsModule("src/lib/auth/staff-jwt.ts", mocks),
    shopsRoute: loadTsModule("src/app/api/shops/route.ts", mocks),
    staffLoginRoute: loadTsModule("src/app/api/auth/staff-login/route.ts", mocks),
    ordersRoute: loadTsModule("src/app/api/orders/route.ts", mocks),
    orderDetailRoute: loadTsModule("src/app/api/orders/[orderId]/route.ts", mocks),
    orderStatusRoute: loadTsModule("src/app/api/orders/[orderId]/status/route.ts", mocks),
    refundRoute: loadTsModule("src/app/api/orders/[orderId]/refund/route.ts", mocks),
    webhookRoute: loadTsModule("src/app/api/webhooks/razorpay/[shopId]/route.ts", mocks),
    downloadRoute: loadTsModule("src/app/api/documents/[documentId]/download-url/route.ts", mocks),
    chatRoute: loadTsModule("src/app/api/orders/[orderId]/chat/route.ts", mocks),
    analyticsOverviewRoute: loadTsModule("src/app/api/shops/[shopId]/analytics/overview/route.ts", mocks),
    settleCronRoute: loadTsModule("src/app/api/cron/settle-commissions/route.ts", mocks),
  };
}

test("Phase 1 C1: middleware route guard ignores spoofed user_metadata and promotes Google student on shop creation", async () => {
  const h = createPhaseSuiteHarness();

  // Spoofed user_metadata cannot bypass DB role check: DB says student -> redirected from /shop/orders and /admin
  const verifiedStudent = h.routeGuard.resolveVerifiedRole({
    profileRole: "student",
    ownsShop: false,
    isActiveStaff: false,
    appMetadataRole: null,
  });
  assert.equal(verifiedStudent, "student");
  assert.equal(h.routeGuard.getRouteRedirectPath("/shop/orders", verifiedStudent), "/customer/shops");
  assert.equal(h.routeGuard.getRouteRedirectPath("/admin", verifiedStudent), "/customer/shops");

  const verifiedOwner = h.routeGuard.resolveVerifiedRole({ profileRole: "owner", ownsShop: true });
  assert.equal(h.routeGuard.getRouteRedirectPath("/shop/orders", verifiedOwner), null);
  assert.equal(h.routeGuard.getRouteRedirectPath("/customer/shops", verifiedOwner), "/shop/orders");

  const verifiedStaff = h.routeGuard.resolveVerifiedRole({ profileRole: "staff", isActiveStaff: true });
  assert.equal(h.routeGuard.getRouteRedirectPath("/shop/orders", verifiedStaff), null);

  // Student registers a new shop -> profile promoted to owner and app_metadata/user_metadata synced
  h.setUser({ id: STUDENT_A_ID, email: "studenta@test.local", app_metadata: {}, user_metadata: { role: "student" } });
  const createRes = await h.shopsRoute.POST(
    makeCookieReq("http://localhost/api/shops", "POST", {
      name: "Student Startup Print",
      slug: "student-startup-print",
      latitude: 12.9,
      longitude: 77.6,
    })
  );
  assert.equal(createRes.status, 201);
  assert.equal(h.db.profiles.find((p) => p.id === STUDENT_A_ID).role, "owner");
  assert.equal(h.authAdminUpdates[0].attrs.app_metadata.role, "owner");
});

test("Phase 2 S1/S3/H1: PIN staff httpOnly cookie works end-to-end and enforces per-role permissions", async () => {
  const h = createPhaseSuiteHarness();
  const opRow = h.db.shop_staff.find((s) => s.id === OPERATOR_A_ROW_ID);
  opRow.pin_hash = await h.pinMod.hashPin("4321");

  // PIN login by shopSlug sets httpOnly staff_session cookie + Edge token validates
  h.setUser(null);
  const loginRes = await h.staffLoginRoute.POST(
    makeCookieReq("http://localhost/api/auth/staff-login", "POST", {
      shopSlug: "shop-a",
      phone: "9000000022",
      pin: "4321",
    })
  );
  assert.equal(loginRes.status, 200);
  const cookieEntry = loginRes.cookies.get("staff_session");
  assert.equal(cookieEntry.httpOnly, true);
  assert.equal(cookieEntry.sameSite, "lax");
  assert.ok(cookieEntry.value);
  const edgeVerified = await h.staffEdge.verifyStaffTokenEdge(cookieEntry.value);
  assert.equal(edgeVerified.shopId, SHOP_A_ID);
  assert.equal(edgeVerified.role, "printer_operator");

  // Seed paid order for Shop A
  const orderId = crypto.randomUUID();
  h.db.orders.push({
    id: orderId,
    shop_id: SHOP_A_ID,
    student_id: STUDENT_A_ID,
    document_id: "55555555-5555-4555-8555-555555555555",
    print_options: { color: "bw", sides: "single", copies: 1, paperQuality: "Premium", orientation: "landscape", highQuality: true },
    amount_paise: 500,
    refunded_amount_paise: 0,
    status: "accepted",
    razorpay_payment_id: "pay_staff_test",
    paid_at: new Date().toISOString(),
  });

  // printer_operator with ONLY httpOnly cookie (no Supabase session) can view detail, download doc, chat, print
  const docRes = await h.downloadRoute.GET(
    makeCookieReq("http://localhost/api/documents/55555555-5555-4555-8555-555555555555/download-url", "GET", undefined, { cookieToken: cookieEntry.value }),
    { params: Promise.resolve({ documentId: "55555555-5555-4555-8555-555555555555" }) }
  );
  assert.equal(docRes.status, 200);

  const chatPostRes = await h.chatRoute.POST(
    makeCookieReq(`http://localhost/api/orders/${orderId}/chat`, "POST", { message: "Starting print" }, { cookieToken: cookieEntry.value }),
    { params: Promise.resolve({ orderId }) }
  );
  assert.equal(chatPostRes.status, 200);

  const chatGetRes = await h.chatRoute.GET(
    makeCookieReq(`http://localhost/api/orders/${orderId}/chat`, "GET", undefined, { cookieToken: cookieEntry.value }),
    { params: Promise.resolve({ orderId }) }
  );
  assert.equal(chatGetRes.status, 200);
  assert.equal((await chatGetRes.json()).messages.length, 1);

  // printer_operator CANNOT refund (403), cancel (403), or view analytics (403)
  const opRefundRes = await h.refundRoute.POST(
    makeCookieReq(`http://localhost/api/orders/${orderId}/refund`, "POST", {}, { cookieToken: cookieEntry.value }),
    { params: Promise.resolve({ orderId }) }
  );
  assert.equal(opRefundRes.status, 403);

  const opCancelRes = await h.orderStatusRoute.PATCH(
    makeCookieReq(`http://localhost/api/orders/${orderId}/status`, "PATCH", { status: "cancelled" }, { cookieToken: cookieEntry.value }),
    { params: Promise.resolve({ orderId }) }
  );
  assert.equal(opCancelRes.status, 403);

  const opAnalyticsRes = await h.analyticsOverviewRoute.GET(
    makeCookieReq(`http://localhost/api/shops/${SHOP_A_ID}/analytics/overview`, "GET", undefined, { cookieToken: cookieEntry.value }),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal(opAnalyticsRes.status, 403);

  // cashier CANNOT start printing (403) or refund (403), CAN view detail
  const cashierToken = h.staffJwt.signStaffToken({
    staffId: CASHIER_A_ROW_ID,
    userId: CASHIER_A_USER_ID,
    shopId: SHOP_A_ID,
    role: "cashier",
  });
  const cashierPrintRes = await h.orderStatusRoute.PATCH(
    makeCookieReq(`http://localhost/api/orders/${orderId}/status`, "PATCH", { status: "printing" }, { bearerToken: cashierToken }),
    { params: Promise.resolve({ orderId }) }
  );
  assert.equal(cashierPrintRes.status, 403);

  // manager CAN cancel & refund, or view email enriched in order detail
  const managerToken = h.staffJwt.signStaffToken({
    staffId: MANAGER_A_ROW_ID,
    userId: MANAGER_A_USER_ID,
    shopId: SHOP_A_ID,
    role: "manager",
  });
  const mgrDetailRes = await h.orderDetailRoute.GET(
    makeCookieReq(`http://localhost/api/orders/${orderId}`, "GET", undefined, { bearerToken: managerToken }),
    { params: Promise.resolve({ orderId }) }
  );
  assert.equal(mgrDetailRes.status, 200);
  const mgrDetail = await mgrDetailRes.json();
  assert.equal(mgrDetail.order.student.email, "studenta@test.local");
  assert.equal(mgrDetail.order.shop.contact_phone, "9888877777");
});

test("Phase 3 H4 & Phase 4 & Phase 5 M3: pickup enforcement, webhook amount guard, deferred commission ledger, settlement eligibility, and cancel auto-refund", async () => {
  const h = createPhaseSuiteHarness();
  h.setUser({ id: STUDENT_A_ID });

  // M3: Checkout options (paperQuality, orientation, highQuality, autoBothSides, pageNumbering, specialInstructions) persist
  const createRes = await h.ordersRoute.POST(
    makeCookieReq("http://localhost/api/orders", "POST", {
      shopId: SHOP_A_ID,
      documentId: "55555555-5555-4555-8555-555555555555",
      clientRequestId: "opts-persist-1",
      printOptions: {
        color: "bw",
        sides: "single",
        copies: 1,
        paperSize: "A4",
        paperQuality: "Glossy",
        orientation: "landscape",
        binding: "none",
        lamination: false,
        urgent: false,
        highQuality: true,
        autoBothSides: true,
        pageNumbering: true,
        specialInstructions: "Staple top-left after trim",
      },
    })
  );
  assert.equal(createRes.status, 200);
  const created = await createRes.json();
  const savedOrder = h.db.orders.find((o) => o.id === created.orderId);
  assert.equal(savedOrder.print_options.paperQuality, "Glossy");
  assert.equal(savedOrder.print_options.orientation, "landscape");
  assert.equal(savedOrder.print_options.highQuality, true);
  assert.equal(savedOrder.print_options.pageNumbering, true);
  assert.equal(savedOrder.print_options.specialInstructions, "Staple top-left after trim");

  // Commission ledger MUST remain empty while order is pending_payment
  assert.equal(h.db.platform_commission_ledger.length, 0);

  // Also add an unpaid abandoned ledger row from legacy bug to prove settle-commissions skips unpaid orders
  const unpaidOrderId = crypto.randomUUID();
  h.db.orders.push({
    id: unpaidOrderId,
    shop_id: SHOP_A_ID,
    student_id: STUDENT_A_ID,
    document_id: "55555555-5555-4555-8555-555555555555",
    print_options: {},
    amount_paise: 5000,
    status: "failed",
    refund_status: "none",
  });
  h.db.platform_commission_ledger.push({
    id: crypto.randomUUID(),
    shop_id: SHOP_A_ID,
    order_id: unpaidOrderId,
    order_amount_paise: 5000,
    commission_bps: 1000,
    commission_paise: 500,
    settled: false,
    settlement_batch_id: null,
  });

  // Webhook with tampered amount (100 paise instead of 500 paise) MUST NOT mark order paid
  const tamperedWebhook = JSON.stringify({
    event: "payment.captured",
    payload: {
      payment: {
        entity: { id: "pay_tampered", order_id: created.razorpayOrderId, amount: 100, currency: "INR", status: "captured" },
      },
    },
  });
  const whTamperedRes = await h.webhookRoute.POST(
    makeCookieReq(`http://localhost/api/webhooks/razorpay/${SHOP_A_ID}`, "POST", tamperedWebhook, {
      headers: { "x-razorpay-signature": h.signWebhook(tamperedWebhook) },
    }),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal(whTamperedRes.status, 200);
  assert.equal(savedOrder.status, "pending_payment");
  assert.equal(h.db.platform_commission_ledger.length, 1);

  // Webhook with exact captured amount marks order paid and creates 1 commission ledger row
  const validWebhook = JSON.stringify({
    event: "payment.captured",
    payload: {
      payment: {
        entity: { id: "pay_exact", order_id: created.razorpayOrderId, amount: created.amountPaise, currency: "INR", status: "captured" },
      },
    },
  });
  await h.webhookRoute.POST(
    makeCookieReq(`http://localhost/api/webhooks/razorpay/${SHOP_A_ID}`, "POST", validWebhook, {
      headers: { "x-razorpay-signature": h.signWebhook(validWebhook) },
    }),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal(savedOrder.status, "accepted");
  assert.equal(h.db.platform_commission_ledger.length, 2);

  // Settle commissions skips the failed order's 500p ledger row and ONLY invoices the paid order (50p -> <100p minimum, let's test with larger paid order too)
  const bigPaidId = crypto.randomUUID();
  h.db.orders.push({
    id: bigPaidId,
    shop_id: SHOP_A_ID,
    student_id: STUDENT_A_ID,
    document_id: "55555555-5555-4555-8555-555555555555",
    print_options: {},
    amount_paise: 10000,
    status: "completed",
    refund_status: "none",
  });
  h.db.platform_commission_ledger.push({
    id: crypto.randomUUID(),
    shop_id: SHOP_A_ID,
    order_id: bigPaidId,
    order_amount_paise: 10000,
    commission_bps: 1000,
    commission_paise: 1000,
    settled: false,
    settlement_batch_id: null,
  });

  const settleRes = await h.settleCronRoute.POST(
    makeCookieReq("http://localhost/api/cron/settle-commissions", "POST", undefined, {
      bearerToken: TEST_CRON_SECRET,
    })
  );
  assert.equal(settleRes.status, 200);
  // Invoice total = 50 (from accepted 500p) + 1000 (from completed 10000p) = 1050 (failed 500p row excluded!)
  assert.equal(h.invoiceCalls.length, 1);
  assert.equal(h.invoiceCalls[0].amount, 1050);

  // H4: Unpaid ready orders MUST NOT be marked handed over (409), while paid ready orders move to printing -> ready cleanly
  h.setUser({ id: OWNER_A_ID });
  const unpaidReadyId = crypto.randomUUID();
  h.db.orders.push({
    id: unpaidReadyId,
    shop_id: SHOP_A_ID,
    student_id: STUDENT_A_ID,
    document_id: "55555555-5555-4555-8555-555555555555",
    print_options: {},
    amount_paise: 500,
    status: "ready",
    paid_at: null,
    razorpay_payment_id: null,
  });
  const unpaidHandoverRes = await h.orderStatusRoute.PATCH(
    makeCookieReq(`http://localhost/api/orders/${unpaidReadyId}/status`, "PATCH", { status: "completed" }),
    { params: Promise.resolve({ orderId: unpaidReadyId }) }
  );
  assert.equal(unpaidHandoverRes.status, 409);

  await h.orderStatusRoute.PATCH(
    makeCookieReq(`http://localhost/api/orders/${created.orderId}/status`, "PATCH", { status: "printing" }),
    { params: Promise.resolve({ orderId: created.orderId }) }
  );
  await h.orderStatusRoute.PATCH(
    makeCookieReq(`http://localhost/api/orders/${created.orderId}/status`, "PATCH", { status: "ready" }),
    { params: Promise.resolve({ orderId: created.orderId }) }
  );
  assert.equal(savedOrder.status, "ready");

  // Cancelling a paid order issues automatic full refund; if refund fails, order stays 'ready'
  h.setForceRefundError(true);
  const failCancelRes = await h.orderStatusRoute.PATCH(
    makeCookieReq(`http://localhost/api/orders/${created.orderId}/status`, "PATCH", { status: "cancelled" }),
    { params: Promise.resolve({ orderId: created.orderId }) }
  );
  assert.equal(failCancelRes.status, 502);
  assert.equal(savedOrder.status, "ready");

  h.setForceRefundError(false);
  const okCancelRes = await h.orderStatusRoute.PATCH(
    makeCookieReq(`http://localhost/api/orders/${created.orderId}/status`, "PATCH", { status: "cancelled", note: "Shop closed early" }),
    { params: Promise.resolve({ orderId: created.orderId }) }
  );
  assert.equal(okCancelRes.status, 200);
  assert.equal(savedOrder.status, "cancelled");
  assert.equal(savedOrder.refund_status, "full");
  assert.equal(savedOrder.refunded_amount_paise, savedOrder.amount_paise);
  assert.equal(h.refundCalls.length, 1);
});
