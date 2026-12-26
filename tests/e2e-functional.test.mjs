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
const SHOP_INACTIVE_ID = "33333333-3333-4333-8333-333333333333";
const SHOP_NO_PAY_ID = "44444444-4444-4444-8444-444444444444";

const OWNER_A_ID = "aaaa1111-1111-4111-8111-111111111111";
const OWNER_B_ID = "bbbb2222-2222-4222-8222-222222222222";
const STUDENT_A_ID = "cccc3333-3333-4333-8333-333333333333";
const STUDENT_B_ID = "dddd4444-4444-4444-8444-444444444444";
const STAFF_A_USER_ID = "eeee5555-5555-4555-8555-555555555555";
const STAFF_A_ROW_ID = "ffff6666-6666-4666-8666-666666666666";
const STAFF_B_USER_ID = "99997777-7777-4777-8777-777777777777";
const STAFF_B_ROW_ID = "88888888-8888-4888-8888-888888888888";

const TEST_ENC_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const TEST_STAFF_JWT_SECRET = "test-only-staff-jwt-secret-key-min-32-chars";

function createE2EHarness() {
  process.env.ENCRYPTION_KEY = TEST_ENC_KEY;
  process.env.STAFF_JWT_SECRET = TEST_STAFF_JWT_SECRET;

  const encryptionMod = loadTsModule("src/lib/security/encryption.ts", {});
  const shopASecret = encryptionMod.encryptSecret("rzp_test_secret_shop_a_12345");
  const shopAWebhook = encryptionMod.encryptSecret("whsec_test_shop_a_12345");
  const shopBSecret = encryptionMod.encryptSecret("rzp_test_secret_shop_b_67890");
  const shopBWebhook = encryptionMod.encryptSecret("whsec_test_shop_b_67890");

  let currentUser = null;
  let b2Files = new Map();
  let rzpOrderCounter = 1;
  let rzpRefundCounter = 1;
  let forceRazorpayCreateFailure = false;
  let mockRazorpayOrderPayments = new Map();

  const db = {
    profiles: [
      { id: OWNER_A_ID, role: "owner", full_name: "Owner A", phone: "9000000001", email: "ownera@test.local", avatar_url: null },
      { id: OWNER_B_ID, role: "owner", full_name: "Owner B", phone: "9000000002", email: "ownerb@test.local", avatar_url: null },
      { id: STUDENT_A_ID, role: "student", full_name: "Student A", phone: "9000000011", email: "studenta@test.local", avatar_url: null },
      { id: STUDENT_B_ID, role: "student", full_name: "Student B", phone: "9000000012", email: "studentb@test.local", avatar_url: null },
      { id: STAFF_A_USER_ID, role: "staff", full_name: "Staff A", phone: "9000000021", email: "staffa@printq.internal", avatar_url: null },
      { id: STAFF_B_USER_ID, role: "staff", full_name: "Staff B", phone: "9000000022", email: "staffb@printq.internal", avatar_url: null },
    ],
    shops: [
      { id: SHOP_A_ID, owner_id: OWNER_A_ID, name: "Shop A Prints", slug: "shop-a", address: "Gate 1", status: "active", autoprint_enabled: false, latitude: 12.9, longitude: 77.5 },
      { id: SHOP_B_ID, owner_id: OWNER_B_ID, name: "Shop B Prints", slug: "shop-b", address: "Gate 2", status: "active", autoprint_enabled: false, latitude: 12.9, longitude: 77.6 },
      { id: SHOP_INACTIVE_ID, owner_id: OWNER_A_ID, name: "Pending Shop", slug: "pending-shop", address: "Gate 3", status: "pending", autoprint_enabled: false, latitude: 12.9, longitude: 77.7 },
      { id: SHOP_NO_PAY_ID, owner_id: OWNER_A_ID, name: "NoPay Shop", slug: "nopay-shop", address: "Gate 4", status: "active", autoprint_enabled: false, latitude: 12.9, longitude: 77.8 },
    ],
    shop_staff: [
      { id: STAFF_A_ROW_ID, shop_id: SHOP_A_ID, user_id: STAFF_A_USER_ID, role: "manager", active: true, display_name: "Staff A", phone: "9000000021" },
      { id: STAFF_B_ROW_ID, shop_id: SHOP_B_ID, user_id: STAFF_B_USER_ID, role: "printer_operator", active: true, display_name: "Staff B", phone: "9000000022" },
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
      {
        shop_id: SHOP_B_ID,
        bw_rate_paise: 200,
        color_rate_paise: 1000,
        staple_rate_paise: 0,
        spiral_binding_rate_paise: 4000,
        hardbound_rate_paise: 20000,
        lamination_rate_paise: 2000,
        urgent_fee_percent: 10,
        config: {},
      },
      {
        shop_id: SHOP_NO_PAY_ID,
        bw_rate_paise: 100,
        color_rate_paise: 500,
        staple_rate_paise: 0,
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
      {
        shop_id: SHOP_B_ID,
        status: "active",
        razorpay_key_id: "rzp_test_shopB_key",
        razorpay_key_secret_enc: shopBSecret.ciphertext,
        razorpay_key_secret_iv: shopBSecret.iv,
        razorpay_key_secret_tag: shopBSecret.authTag,
        razorpay_webhook_secret_enc: shopBWebhook.ciphertext,
        razorpay_webhook_secret_iv: shopBWebhook.iv,
        razorpay_webhook_secret_tag: shopBWebhook.authTag,
        commission_bps: 1000,
      },
      {
        shop_id: SHOP_NO_PAY_ID,
        status: "failed",
        razorpay_key_id: "rzp_test_bad",
        razorpay_key_secret_enc: shopASecret.ciphertext,
        razorpay_key_secret_iv: shopASecret.iv,
        razorpay_key_secret_tag: shopASecret.authTag,
        razorpay_webhook_secret_enc: null,
        razorpay_webhook_secret_iv: null,
        razorpay_webhook_secret_tag: null,
        commission_bps: 1000,
      },
    ],
    documents: [],
    orders: [],
    order_status_history: [],
    notifications: [],
    platform_commission_ledger: [],
    print_jobs: [],
    refunds: [],
    disputes: [],
  };

  function enrichOrderRelations(row, selectStr = "") {
    const out = { ...row };
    if (selectStr.includes("shop:shops")) {
      out.shop = db.shops.find((s) => s.id === row.shop_id) || null;
    }
    if (selectStr.includes("document:documents")) {
      out.document = db.documents.find((d) => d.id === row.document_id) || null;
    }
    if (selectStr.includes("student:profiles")) {
      out.student = db.profiles.find((p) => p.id === row.student_id) || null;
    }
    return out;
  }

  function buildQuery(table) {
    const ops = [];
    let selectStr = "*";
    let wantCount = false;
    let orderBy = null;
    let rangeBounds = null;
    let action = "select";
    let payload = null;

    const matchRows = () =>
      (db[table] || []).filter((row) =>
        ops.every(([type, field, val]) => {
          if (type === "eq") return row[field] === val;
          if (type === "in") return val.includes(row[field]);
          if (type === "not_null") return row[field] !== null && row[field] !== undefined;
          if (type === "ilike") {
            const needle = String(val).replace(/%/g, "").toLowerCase();
            return String(row[field] || "").toLowerCase().includes(needle);
          }
          return true;
        })
      );

    const applyAction = () => {
      if (action === "insert") {
        const rowsToInsert = Array.isArray(payload) ? payload : [payload];
        const inserted = [];
        for (const raw of rowsToInsert) {
          if (
            table === "orders" &&
            raw.client_request_id &&
            db.orders.some(
              (o) =>
                o.student_id === raw.student_id &&
                o.client_request_id === raw.client_request_id
            )
          ) {
            return { data: null, error: { code: "23505", message: "duplicate key uq_orders_student_client_request" } };
          }
          const rec = {
            id: raw.id || crypto.randomUUID(),
            created_at: raw.created_at || new Date().toISOString(),
            updated_at: new Date().toISOString(),
            refund_status: raw.refund_status ?? (table === "orders" ? "none" : undefined),
            refunded_amount_paise: raw.refunded_amount_paise ?? (table === "orders" ? 0 : undefined),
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
        for (const row of matched) {
          Object.assign(row, payload, { updated_at: new Date().toISOString() });
          updated.push({ ...row });
        }
        return { data: updated, error: null };
      }

      if (action === "delete") {
        const matchedSet = new Set(matchRows());
        db[table] = db[table].filter((r) => !matchedSet.has(r));
        return { data: [], error: null };
      }

      let rows = matchRows().map((r) => enrichOrderRelations(r, selectStr));
      if (orderBy) {
        const { col, ascending } = orderBy;
        rows.sort((a, b) => {
          const cmp = String(a[col] || "").localeCompare(String(b[col] || ""));
          return ascending ? cmp : -cmp;
        });
      }
      const total = rows.length;
      if (rangeBounds) {
        rows = rows.slice(rangeBounds[0], rangeBounds[1] + 1);
      }
      return { data: rows, count: wantCount ? total : null, error: null };
    };

    const builder = {
      select(cols = "*", opts = {}) {
        selectStr = cols;
        if (opts?.count === "exact") wantCount = true;
        return builder;
      },
      insert(data) {
        action = "insert";
        payload = data;
        return builder;
      },
      update(data) {
        action = "update";
        payload = data;
        return builder;
      },
      delete() {
        action = "delete";
        return builder;
      },
      eq(field, val) {
        ops.push(["eq", field, val]);
        return builder;
      },
      in(field, vals) {
        ops.push(["in", field, vals]);
        return builder;
      },
      not(field, op) {
        if (op === "is") ops.push(["not_null", field, null]);
        return builder;
      },
      ilike(field, val) {
        ops.push(["ilike", field, val]);
        return builder;
      },
      order(col, { ascending = true } = {}) {
        orderBy = { col, ascending };
        return builder;
      },
      limit(count) {
        rangeBounds = [0, Math.max(0, count - 1)];
        return builder;
      },
      range(from, to) {
        rangeBounds = [from, to];
        return builder;
      },
      async single() {
        const res = applyAction();
        if (res.error) return { data: null, error: res.error };
        if (!res.data || res.data.length === 0) {
          return { data: null, error: { code: "PGRST116", message: "Not found" } };
        }
        return { data: res.data[0], error: null };
      },
      async maybeSingle() {
        const res = applyAction();
        if (res.error) return { data: null, error: res.error };
        return { data: res.data?.[0] ?? null, error: null };
      },
      then(resolve, reject) {
        try {
          resolve(applyAction());
        } catch (err) {
          reject(err);
        }
      },
    };
    return builder;
  }

  const fakeSupabase = {
    from(table) {
      return buildQuery(table);
    },
    auth: {
      async getUser() {
        return { data: { user: currentUser }, error: null };
      },
      admin: {
        async getUserById(uid) {
          const p = db.profiles.find((x) => x.id === uid);
          return { data: { user: p ? { id: p.id, email: p.email } : null }, error: null };
        },
      },
    },
    storage: {
      from() {
        return {
          async createSignedUrl(storagePath) {
            return { data: { signedUrl: `https://supabase.local/signed/${storagePath}` }, error: null };
          },
        };
      },
    },
  };

  class FakeRazorpay {
    constructor({ key_id, key_secret }) {
      this.key_id = key_id;
      this.key_secret = key_secret;
      this.orders = {
        create: async ({ amount, currency, receipt }) => {
          if (forceRazorpayCreateFailure) {
            throw { error: { description: "Simulated Razorpay order creation outage" } };
          }
          const rzpOrderId = `order_test_${rzpOrderCounter++}`;
          return { id: rzpOrderId, amount, currency, receipt, status: "created" };
        },
        fetchPayments: async (razorpayOrderId) => {
          return { items: mockRazorpayOrderPayments.get(razorpayOrderId) || [] };
        },
      };
      this.payments = {
        fetch: async (paymentId) => {
          const ord =
            db.orders.find((o) => o.razorpay_payment_id === paymentId) ||
            [...db.orders].reverse().find((o) => o.razorpay_order_id);
          return {
            id: paymentId,
            entity: "payment",
            status: "captured",
            currency: "INR",
            amount: ord?.amount_paise ?? 100,
            order_id: ord?.razorpay_order_id,
          };
        },
        refund: async (_paymentId, { amount }) => ({
          id: `rfnd_test_${rzpRefundCounter++}`,
          amount,
          status: "processed",
        }),
      };
    }
  }

  const mocks = {
    "@/lib/supabase/admin": { getServiceRoleClient: () => fakeSupabase },
    "@/lib/supabase/server": {
      getServiceRoleClient: () => fakeSupabase,
      createClient: async () => ({
        auth: {
          getUser: async () => ({ data: { user: currentUser }, error: null }),
        },
      }),
    },
    "@/lib/auth/get-authenticated-user": {
      getAuthenticatedUser: async () => currentUser,
    },
    "@/lib/security/rate-limit": {
      checkRateLimit: async () => ({ allowed: true, remaining: 99, resetAt: Date.now() + 60000 }),
      getStandardLimiter: () => null,
      getStrictLimiter: () => null,
      getStaffLoginLimiter: () => null,
    },
    "@/lib/storage/b2": {
      DOWNLOAD_URL_EXPIRY_SECONDS: 300,
      buildObjectKey: (shopId, docId, fileName) => `shops/${shopId}/${docId}/${fileName}`,
      getSignedUploadUrl: async (key) => `https://b2.test.local/upload/${key}`,
      getSignedDownloadUrl: async (key) => `https://b2.test.local/download/${key}`,
      exists: async (key) => b2Files.has(key),
      headFile: async (key) => (b2Files.has(key) ? { ContentLength: b2Files.get(key).length } : null),
      readFileHeaderBytes: async (key, count = 16) => {
        const buf = b2Files.get(key);
        return buf ? new Uint8Array(buf.subarray(0, count)) : null;
      },
      readFileBuffer: async (key) => {
        const buf = b2Files.get(key);
        if (!buf) throw new Error("Missing object in mock B2");
        return buf;
      },
      deleteFile: async (key) => {
        b2Files.delete(key);
      },
    },
    "@/lib/notifications/email": {
      isSyntheticEmail: (email) => email.endsWith("@printq.internal"),
      sendEmail: async () => {},
    },
    "@/lib/notifications/sms": {
      toE164India: (p) => `+91${p}`,
      sendSms: async () => {},
    },
    razorpay: FakeRazorpay,
  };

  function loadTsModule(relPath, extraMocks = mocks) {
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
        return {
          NextResponse: {
            json(body, init) {
              return Response.json(body, init);
            },
          },
        };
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

  return {
    db,
    b2Files,
    mockRazorpayOrderPayments,
    setUser(user) {
      currentUser = user;
    },
    setForceRazorpayFailure(flag) {
      forceRazorpayCreateFailure = flag;
    },
    signRazorpayPayment(razorpayOrderId, razorpayPaymentId, keySecret = "rzp_test_secret_shop_a_12345") {
      return crypto
        .createHmac("sha256", keySecret)
        .update(`${razorpayOrderId}|${razorpayPaymentId}`)
        .digest("hex");
    },
    signRazorpayWebhook(rawBody, webhookSecret = "whsec_test_shop_a_12345") {
      return crypto
        .createHmac("sha256", webhookSecret)
        .update(rawBody)
        .digest("hex");
    },
    signStaffJwt(payload) {
      const { signStaffToken } = loadTsModule("src/lib/auth/staff-jwt.ts");
      return signStaffToken(payload);
    },
    routes: {
      uploadUrl: loadTsModule("src/app/api/documents/upload-url/route.ts"),
      processDoc: loadTsModule("src/app/api/documents/[documentId]/process/route.ts"),
      downloadDoc: loadTsModule("src/app/api/documents/[documentId]/download-url/route.ts"),
      calcPrice: loadTsModule("src/app/api/pricing/calculate/route.ts"),
      orders: loadTsModule("src/app/api/orders/route.ts"),
      verifyPayment: loadTsModule("src/app/api/payments/verify/route.ts"),
      webhookShop: loadTsModule("src/app/api/webhooks/razorpay/[shopId]/route.ts"),
      reconcile: loadTsModule("src/app/api/orders/[orderId]/reconcile/route.ts"),
      queue: loadTsModule("src/app/api/shops/[shopId]/orders/queue/route.ts"),
      shopOrders: loadTsModule("src/app/api/shops/[shopId]/orders/route.ts"),
      orderDetail: loadTsModule("src/app/api/orders/[orderId]/route.ts"),
      orderStatus: loadTsModule("src/app/api/orders/[orderId]/status/route.ts"),
      refund: loadTsModule("src/app/api/orders/[orderId]/refund/route.ts"),
      dispute: loadTsModule("src/app/api/orders/[orderId]/dispute/route.ts"),
    },
  };
}

function makeJsonReq(url, method, body, headers = {}) {
  return new Request(url, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

test("Phase 1-5 E2E happy path: upload -> server price -> order -> payment verify -> Shop A queue -> status lifecycle -> counter handover -> student tracking", async () => {
  const h = createE2EHarness();

  // 1. Unauthenticated order blocked
  const unauthRes = await h.routes.orders.POST(makeJsonReq("http://localhost/api/orders", "POST", {}));
  assert.equal(unauthRes.status, 401);

  // 2. Student A uploads PDF to Shop A
  h.setUser({ id: STUDENT_A_ID });
  const upRes = await h.routes.uploadUrl.POST(
    makeJsonReq("http://localhost/api/documents/upload-url", "POST", {
      fileName: "thesis.pdf",
      fileType: "application/pdf",
      fileSize: 1024 * 200,
      shopId: SHOP_A_ID,
      pageCount: 10,
    })
  );
  assert.equal(upRes.status, 200);
  const upJson = await upRes.json();
  assert.ok(upJson.documentId);

  // Before file lands in B2, /process returns 409 retryUpload
  const missingProcessRes = await h.routes.processDoc.POST(
    makeJsonReq(`http://localhost/api/documents/${upJson.documentId}/process`, "POST"),
    { params: Promise.resolve({ documentId: upJson.documentId }) }
  );
  assert.equal(missingProcessRes.status, 409);

  // File lands in B2 (real 10-page PDF buffer) -> /process extracts 10 pages & marks ready
  const { PDFDocument } = await import("pdf-lib");
  const pdfDoc = await PDFDocument.create();
  for (let i = 0; i < 10; i++) pdfDoc.addPage();
  h.b2Files.set(upJson.path, Buffer.from(await pdfDoc.save()));
  const procRes = await h.routes.processDoc.POST(
    makeJsonReq(`http://localhost/api/documents/${upJson.documentId}/process`, "POST"),
    { params: Promise.resolve({ documentId: upJson.documentId }) }
  );
  assert.equal(procRes.status, 200);
  const procJson = await procRes.json();
  assert.equal(procJson.document.status, "ready");

  // 3. Server price calculation (even if client tries sending price/total, ignored by schema)
  const printOptions = {
    color: "color",
    sides: "double",
    copies: 2,
    paperSize: "A4",
    binding: "spiral",
    lamination: true,
    urgent: true,
  };
  const priceRes = await h.routes.calcPrice.POST(
    makeJsonReq("http://localhost/api/pricing/calculate", "POST", {
      shopId: SHOP_A_ID,
      documentId: upJson.documentId,
      printOptions,
    })
  );
  assert.equal(priceRes.status, 200);
  const priceJson = await priceRes.json();
  // 10 pages double = 5 sheets * 2 copies * 500p = 5000p
  // spiral = 3000p * 2 = 6000p; lamination = 1000p * 10 * 2 = 20000p
  // priority/urgent fee removed => subtotal 31000p + 2% platform fee (620p) = 31620p
  assert.equal(priceJson.totalAmountPaise, 31620);

  // 4. Student A creates order (client sends bogus amountPaise = 1; server computes 31000)
  const clientRequestId = "req-idempotent-1";
  const createOrderRes = await h.routes.orders.POST(
    makeJsonReq("http://localhost/api/orders", "POST", {
      shopId: SHOP_A_ID,
      documentId: upJson.documentId,
      clientRequestId,
      amountPaise: 1,
      printOptions,
    })
  );
  assert.equal(createOrderRes.status, 200);
  const orderJson = await createOrderRes.json();
  assert.equal(orderJson.amountPaise, 31620);
  assert.equal(orderJson.razorpayKeyId, "rzp_test_shopA_key");

  // Order starts in pending_payment and is NOT in Shop A's active queue yet
  const storedOrder = h.db.orders.find((o) => o.id === orderJson.orderId);
  assert.equal(storedOrder.status, "pending_payment");
  assert.equal(storedOrder.shop_id, SHOP_A_ID);
  assert.equal(storedOrder.student_id, STUDENT_A_ID);

  h.setUser({ id: OWNER_A_ID });
  const prePayQueueRes = await h.routes.queue.GET(
    makeJsonReq(`http://localhost/api/shops/${SHOP_A_ID}/orders/queue`, "GET"),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  const prePayQueue = await prePayQueueRes.json();
  assert.equal(prePayQueue.queue.accepted.length, 0);

  // 5. Payment verification succeeds -> moves pending_payment -> accepted & notifies Shop A
  h.setUser({ id: STUDENT_A_ID });
  const payId = "pay_test_shopA_001";
  const sig = h.signRazorpayPayment(orderJson.razorpayOrderId, payId);
  const verifyRes = await h.routes.verifyPayment.POST(
    makeJsonReq("http://localhost/api/payments/verify", "POST", {
      orderId: orderJson.orderId,
      razorpayOrderId: orderJson.razorpayOrderId,
      razorpayPaymentId: payId,
      razorpaySignature: sig,
    })
  );
  assert.equal(verifyRes.status, 200);
  const verifyJson = await verifyRes.json();
  assert.equal(verifyJson.status, "accepted");
  assert.equal(verifyJson.alreadyProcessed, false);

  // Notifications sent to Owner A and Staff A (never Owner B)
  assert.ok(h.db.notifications.some((n) => n.user_id === OWNER_A_ID && n.order_id === orderJson.orderId));
  assert.ok(h.db.notifications.some((n) => n.user_id === STAFF_A_USER_ID && n.order_id === orderJson.orderId));
  assert.equal(h.db.notifications.some((n) => n.user_id === OWNER_B_ID), false);

  // 6. Owner A retrieves order in Shop A queue, sees details, and gets signed document download URL
  h.setUser({ id: OWNER_A_ID });
  const queueARes = await h.routes.queue.GET(
    makeJsonReq(`http://localhost/api/shops/${SHOP_A_ID}/orders/queue`, "GET"),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  const queueA = await queueARes.json();
  assert.equal(queueA.queue.accepted.length, 1);
  assert.equal(queueA.queue.accepted[0].id, orderJson.orderId);

  const detailRes = await h.routes.orderDetail.GET(
    makeJsonReq(`http://localhost/api/orders/${orderJson.orderId}`, "GET"),
    { params: Promise.resolve({ orderId: orderJson.orderId }) }
  );
  assert.equal(detailRes.status, 200);
  const detailJson = await detailRes.json();
  assert.equal(detailJson.order.student.full_name, "Student A");
  assert.equal(detailJson.order.document.original_filename, "thesis.pdf");

  const dlRes = await h.routes.downloadDoc.GET(
    makeJsonReq(`http://localhost/api/documents/${upJson.documentId}/download-url`, "GET"),
    { params: Promise.resolve({ documentId: upJson.documentId }) }
  );
  assert.equal(dlRes.status, 200);
  const dlJson = await dlRes.json();
  assert.match(dlJson.url, /^https:\/\/b2\.test\.local\/download\//);

  // Shop B must NOT see Shop A's order anywhere
  h.setUser({ id: OWNER_B_ID });
  const queueBRes = await h.routes.queue.GET(
    makeJsonReq(`http://localhost/api/shops/${SHOP_B_ID}/orders/queue`, "GET"),
    { params: Promise.resolve({ shopId: SHOP_B_ID }) }
  );
  const queueB = await queueBRes.json();
  assert.equal(queueB.queue.accepted.length, 0);

  const crossShopQueueRes = await h.routes.queue.GET(
    makeJsonReq(`http://localhost/api/shops/${SHOP_A_ID}/orders/queue`, "GET"),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal(crossShopQueueRes.status, 403);

  const crossShopOrderDetail = await h.routes.orderDetail.GET(
    makeJsonReq(`http://localhost/api/orders/${orderJson.orderId}`, "GET"),
    { params: Promise.resolve({ orderId: orderJson.orderId }) }
  );
  assert.equal(crossShopOrderDetail.status, 403);

  // 7. Invalid status transition accepted -> ready rejected with 409
  h.setUser({ id: OWNER_A_ID });
  const invalidJumpRes = await h.routes.orderStatus.PATCH(
    makeJsonReq(`http://localhost/api/orders/${orderJson.orderId}/status`, "PATCH", { status: "ready" }),
    { params: Promise.resolve({ orderId: orderJson.orderId }) }
  );
  assert.equal(invalidJumpRes.status, 409);

  // 8. Valid transitions: accepted -> printing -> ready
  const printingRes = await h.routes.orderStatus.PATCH(
    makeJsonReq(`http://localhost/api/orders/${orderJson.orderId}/status`, "PATCH", { status: "printing" }),
    { params: Promise.resolve({ orderId: orderJson.orderId }) }
  );
  assert.equal(printingRes.status, 200);

  const readyRes = await h.routes.orderStatus.PATCH(
    makeJsonReq(`http://localhost/api/orders/${orderJson.orderId}/status`, "PATCH", { status: "ready" }),
    { params: Promise.resolve({ orderId: orderJson.orderId }) }
  );
  assert.equal(readyRes.status, 200);
  const readyJson = await readyRes.json();
  assert.equal(readyJson.order.status, "ready");

  // Shop completes paid ready order via counter handover (no PIN or QR required)
  const handoverRes = await h.routes.orderStatus.PATCH(
    makeJsonReq(`http://localhost/api/orders/${orderJson.orderId}/status`, "PATCH", { status: "completed" }),
    { params: Promise.resolve({ orderId: orderJson.orderId }) }
  );
  assert.equal(handoverRes.status, 200);
  const handoverJson = await handoverRes.json();
  assert.equal(handoverJson.order.status, "completed");

  // Student A sees final completed status
  h.setUser({ id: STUDENT_A_ID });
  const studentViewRes = await h.routes.orderDetail.GET(
    makeJsonReq(`http://localhost/api/orders/${orderJson.orderId}`, "GET"),
    { params: Promise.resolve({ orderId: orderJson.orderId }) }
  );
  assert.equal(studentViewRes.status, 200);
  assert.equal((await studentViewRes.json()).order.status, "completed");
});

test("Phase 2 & 7: invalid signatures, duplicate webhooks, closed-tab reconcile, and double-click idempotency", async () => {
  const h = createE2EHarness();
  h.setUser({ id: STUDENT_A_ID });

  // Seed ready document for Shop A
  const docId = crypto.randomUUID();
  h.db.documents.push({
    id: docId,
    uploaded_by: STUDENT_A_ID,
    shop_id: SHOP_A_ID,
    storage_path: `shops/${SHOP_A_ID}/${docId}/notes.pdf`,
    storage_provider: "backblaze",
    original_filename: "notes.pdf",
    mime_type: "application/pdf",
    size_bytes: 1024,
    page_count: 4,
    status: "ready",
  });

  // Sequential retry with same clientRequestId returns the exact same order and Razorpay order
  const body = {
    shopId: SHOP_A_ID,
    documentId: docId,
    clientRequestId: "double-click-uuid-1",
    printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none", lamination: false, urgent: false },
  };
  const r1 = await h.routes.orders.POST(makeJsonReq("http://localhost/api/orders", "POST", body));
  const r2 = await h.routes.orders.POST(makeJsonReq("http://localhost/api/orders", "POST", body));
  const j1 = await r1.json();
  const j2 = await r2.json();
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.equal(j1.orderId, j2.orderId);
  assert.equal(j1.razorpayOrderId, j2.razorpayOrderId);
  assert.equal(h.db.orders.length, 1);

  // Invalid signature rejected with 400 and order stays pending_payment
  const badVerifyRes = await h.routes.verifyPayment.POST(
    makeJsonReq("http://localhost/api/payments/verify", "POST", {
      orderId: j1.orderId,
      razorpayOrderId: j1.razorpayOrderId,
      razorpayPaymentId: "pay_fake",
      razorpaySignature: "0".repeat(64),
    })
  );
  assert.equal(badVerifyRes.status, 400);
  assert.equal(h.db.orders[0].status, "pending_payment");

  // Duplicate Razorpay webhook for payment.captured marks order paid ONCE with zero duplicate notifications
  const rawWebhook = JSON.stringify({
    event: "payment.captured",
    payload: { payment: { entity: { id: "pay_wh_001", order_id: j1.razorpayOrderId, amount: 408 } } },
  });
  const whSig = h.signRazorpayWebhook(rawWebhook);

  const wh1 = await h.routes.webhookShop.POST(
    new Request(`http://localhost/api/webhooks/razorpay/${SHOP_A_ID}`, {
      method: "POST",
      headers: { "x-razorpay-signature": whSig },
      body: rawWebhook,
    }),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  const wh2 = await h.routes.webhookShop.POST(
    new Request(`http://localhost/api/webhooks/razorpay/${SHOP_A_ID}`, {
      method: "POST",
      headers: { "x-razorpay-signature": whSig },
      body: rawWebhook,
    }),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal(wh1.status, 200);
  assert.equal(wh2.status, 200);
  assert.equal(h.db.orders[0].status, "accepted");
  assert.equal(h.db.order_status_history.filter((x) => x.order_id === j1.orderId).length, 1);
  assert.equal(h.db.notifications.filter((n) => n.order_id === j1.orderId && n.user_id === OWNER_A_ID).length, 1);

  // Closed-tab scenario: create second order, capture on Razorpay without calling /verify, recover via /reconcile
  const order2Res = await h.routes.orders.POST(
    makeJsonReq("http://localhost/api/orders", "POST", {
      ...body,
      clientRequestId: "closed-tab-uuid-2",
    })
  );
  const order2 = await order2Res.json();
  h.mockRazorpayOrderPayments.set(order2.razorpayOrderId, [
    { id: "pay_captured_offline", status: "captured", amount: order2.amountPaise },
  ]);

  const recRes = await h.routes.reconcile.POST(
    makeJsonReq(`http://localhost/api/orders/${order2.orderId}/reconcile`, "POST"),
    { params: Promise.resolve({ orderId: order2.orderId }) }
  );
  const recJson = await recRes.json();
  assert.equal(recRes.status, 200);
  assert.equal(recJson.outcome, "marked_paid");
  assert.equal(recJson.status, "accepted");
});

test("Phase 1, 2, 3, 5, 7: isolation, inactive shop/payment blocks, failed payments, refunds, and disputes", async () => {
  const h = createE2EHarness();
  h.setUser({ id: STUDENT_A_ID });

  const docAId = crypto.randomUUID();
  h.db.documents.push({
    id: docAId,
    uploaded_by: STUDENT_A_ID,
    shop_id: SHOP_A_ID,
    storage_path: `shops/${SHOP_A_ID}/${docAId}/a.pdf`,
    storage_provider: "backblaze",
    original_filename: "a.pdf",
    mime_type: "application/pdf",
    size_bytes: 512,
    page_count: 2,
    status: "ready",
  });

  // MIME spoofing rejected
  const spoofRes = await h.routes.uploadUrl.POST(
    makeJsonReq("http://localhost/api/documents/upload-url", "POST", {
      fileName: "malware.exe",
      fileType: "application/pdf",
      fileSize: 512,
      shopId: SHOP_A_ID,
      pageCount: 1,
    })
  );
  assert.equal(spoofRes.status, 415);

  // Inactive shop blocked (422)
  const inactiveRes = await h.routes.orders.POST(
    makeJsonReq("http://localhost/api/orders", "POST", {
      shopId: SHOP_INACTIVE_ID,
      documentId: docAId,
      printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none", lamination: false, urgent: false },
    })
  );
  assert.equal(inactiveRes.status, 422);

  // Shop without active payments blocked (422)
  const noPayDocId = crypto.randomUUID();
  h.db.documents.push({
    id: noPayDocId,
    uploaded_by: STUDENT_A_ID,
    shop_id: SHOP_NO_PAY_ID,
    storage_path: `shops/${SHOP_NO_PAY_ID}/${noPayDocId}/n.pdf`,
    storage_provider: "backblaze",
    original_filename: "n.pdf",
    mime_type: "application/pdf",
    size_bytes: 512,
    page_count: 2,
    status: "ready",
  });
  const noPayRes = await h.routes.orders.POST(
    makeJsonReq("http://localhost/api/orders", "POST", {
      shopId: SHOP_NO_PAY_ID,
      documentId: noPayDocId,
      printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none", lamination: false, urgent: false },
    })
  );
  assert.equal(noPayRes.status, 422);

  // Student A cannot assign Shop A's document to Shop B
  const crossDocShopRes = await h.routes.orders.POST(
    makeJsonReq("http://localhost/api/orders", "POST", {
      shopId: SHOP_B_ID,
      documentId: docAId,
      printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none", lamination: false, urgent: false },
    })
  );
  assert.equal(crossDocShopRes.status, 400);

  // Create order at Shop A, simulate payment.failed webhook -> stays out of active queue
  const failedOrderRes = await h.routes.orders.POST(
    makeJsonReq("http://localhost/api/orders", "POST", {
      shopId: SHOP_A_ID,
      documentId: docAId,
      printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none", lamination: false, urgent: false },
    })
  );
  const failedOrder = await failedOrderRes.json();
  const failBody = JSON.stringify({
    event: "payment.failed",
    payload: { payment: { entity: { id: "pay_fail_1", order_id: failedOrder.razorpayOrderId } } },
  });
  const failWh = await h.routes.webhookShop.POST(
    new Request(`http://localhost/api/webhooks/razorpay/${SHOP_A_ID}`, {
      method: "POST",
      headers: { "x-razorpay-signature": h.signRazorpayWebhook(failBody) },
      body: failBody,
    }),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal(failWh.status, 200);
  assert.equal(h.db.orders.find((o) => o.id === failedOrder.orderId).status, "failed");

  // Student B cannot access Student A's order or reconcile it
  h.setUser({ id: STUDENT_B_ID });
  const stuBDetail = await h.routes.orderDetail.GET(
    makeJsonReq(`http://localhost/api/orders/${failedOrder.orderId}`, "GET"),
    { params: Promise.resolve({ orderId: failedOrder.orderId }) }
  );
  assert.equal(stuBDetail.status, 403);

  const stuBReconcile = await h.routes.reconcile.POST(
    makeJsonReq(`http://localhost/api/orders/${failedOrder.orderId}/reconcile`, "POST"),
    { params: Promise.resolve({ orderId: failedOrder.orderId }) }
  );
  assert.equal(stuBReconcile.status, 403);

  // Staff A (via PIN JWT) can access Shop A queue but NOT Shop B queue
  h.setUser(null);
  const staffAToken = h.signStaffJwt({
    staffId: STAFF_A_ROW_ID,
    userId: STAFF_A_USER_ID,
    shopId: SHOP_A_ID,
    role: "manager",
  });
  const staffAQueue = await h.routes.queue.GET(
    makeJsonReq(`http://localhost/api/shops/${SHOP_A_ID}/orders/queue`, "GET", undefined, {
      authorization: `Bearer ${staffAToken}`,
    }),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal(staffAQueue.status, 200);

  const staffACrossQueue = await h.routes.queue.GET(
    makeJsonReq(`http://localhost/api/shops/${SHOP_B_ID}/orders/queue`, "GET", undefined, {
      authorization: `Bearer ${staffAToken}`,
    }),
    { params: Promise.resolve({ shopId: SHOP_B_ID }) }
  );
  assert.equal(staffACrossQueue.status, 403);

  // Full refund cancels paid accepted order and blocks double refund
  h.setUser({ id: STUDENT_A_ID });
  const paidOrderRes = await h.routes.orders.POST(
    makeJsonReq("http://localhost/api/orders", "POST", {
      shopId: SHOP_A_ID,
      documentId: docAId,
      printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none", lamination: false, urgent: false },
    })
  );
  const paidOrder = await paidOrderRes.json();
  await h.routes.verifyPayment.POST(
    makeJsonReq("http://localhost/api/payments/verify", "POST", {
      orderId: paidOrder.orderId,
      razorpayOrderId: paidOrder.razorpayOrderId,
      razorpayPaymentId: "pay_to_refund",
      razorpaySignature: h.signRazorpayPayment(paidOrder.razorpayOrderId, "pay_to_refund"),
    })
  );

  // Dispute blocked before 'ready'
  const earlyDispute = await h.routes.dispute.POST(
    makeJsonReq(`http://localhost/api/orders/${paidOrder.orderId}/dispute`, "POST", {
      reason: "Pages look misaligned on preview check",
    }),
    { params: Promise.resolve({ orderId: paidOrder.orderId }) }
  );
  assert.equal(earlyDispute.status, 400);

  // Owner issues full refund -> cancels order and records refund
  h.setUser({ id: OWNER_A_ID });
  const refRes = await h.routes.refund.POST(
    makeJsonReq(`http://localhost/api/orders/${paidOrder.orderId}/refund`, "POST", { reason: "Printer jammed" }),
    { params: Promise.resolve({ orderId: paidOrder.orderId }) }
  );
  assert.equal(refRes.status, 200);
  const refJson = await refRes.json();
  assert.equal(refJson.refundStatus, "full");
  assert.equal(h.db.orders.find((o) => o.id === paidOrder.orderId).status, "cancelled");

  const dupRefRes = await h.routes.refund.POST(
    makeJsonReq(`http://localhost/api/orders/${paidOrder.orderId}/refund`, "POST", { reason: "Again" }),
    { params: Promise.resolve({ orderId: paidOrder.orderId }) }
  );
  assert.equal(dupRefRes.status, 409);

  // Authorize-only payment returns authorized_not_captured without marking paid
  h.setUser({ id: STUDENT_A_ID });
  const authOnlyRes = await h.routes.orders.POST(
    makeJsonReq("http://localhost/api/orders", "POST", {
      shopId: SHOP_A_ID,
      documentId: docAId,
      clientRequestId: "auth-only-req",
      printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none", lamination: false, urgent: false },
    })
  );
  const authOnlyOrder = await authOnlyRes.json();
  h.mockRazorpayOrderPayments.set(authOnlyOrder.razorpayOrderId, [
    { id: "pay_auth_only", status: "authorized", amount: authOnlyOrder.amountPaise },
  ]);
  const authRecRes = await h.routes.reconcile.POST(
    makeJsonReq(`http://localhost/api/orders/${authOnlyOrder.orderId}/reconcile`, "POST"),
    { params: Promise.resolve({ orderId: authOnlyOrder.orderId }) }
  );
  const authRecJson = await authRecRes.json();
  assert.equal(authRecJson.outcome, "authorized_not_captured");
  assert.equal(h.db.orders.find((o) => o.id === authOnlyOrder.orderId).status, "pending_payment");

  // Razorpay order creation outage rolls internal order back to failed (502)
  h.setForceRazorpayFailure(true);
  const outageRes = await h.routes.orders.POST(
    makeJsonReq("http://localhost/api/orders", "POST", {
      shopId: SHOP_A_ID,
      documentId: docAId,
      clientRequestId: "outage-req",
      printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none", lamination: false, urgent: false },
    })
  );
  assert.equal(outageRes.status, 502);
  const outageOrder = h.db.orders.find((o) => o.client_request_id === "outage-req");
  assert.equal(outageOrder.status, "failed");
});

test("Phase 7 defect probe: concurrent double-submit race before razorpay_order_id is persisted returns 500 on 2nd request", async () => {
  const h = createE2EHarness();
  h.setUser({ id: STUDENT_A_ID });

  const docId = crypto.randomUUID();
  h.db.documents.push({
    id: docId,
    uploaded_by: STUDENT_A_ID,
    shop_id: SHOP_A_ID,
    storage_path: `shops/${SHOP_A_ID}/${docId}/race.pdf`,
    storage_provider: "backblaze",
    original_filename: "race.pdf",
    mime_type: "application/pdf",
    size_bytes: 1024,
    page_count: 2,
    status: "ready",
  });

  const concurrentBody = {
    shopId: SHOP_A_ID,
    documentId: docId,
    clientRequestId: "concurrent-race-uuid-1",
    printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none", lamination: false, urgent: false },
  };
  const [cr1, cr2] = await Promise.all([
    h.routes.orders.POST(makeJsonReq("http://localhost/api/orders", "POST", concurrentBody)),
    h.routes.orders.POST(makeJsonReq("http://localhost/api/orders", "POST", concurrentBody)),
  ]);
  assert.equal(cr1.status, 200);
  assert.equal(cr2.status, 200);
});

test("Phase 3 & 5 defect probe: PIN-authenticated staff JWT cannot fetch document download URL", async () => {
  const h = createE2EHarness();
  const docId = crypto.randomUUID();
  h.db.documents.push({
    id: docId,
    uploaded_by: STUDENT_A_ID,
    shop_id: SHOP_A_ID,
    storage_path: `shops/${SHOP_A_ID}/${docId}/staff-doc.pdf`,
    storage_provider: "backblaze",
    original_filename: "staff-doc.pdf",
    mime_type: "application/pdf",
    size_bytes: 512,
    page_count: 1,
    status: "ready",
  });
  h.db.orders.push({
    id: crypto.randomUUID(),
    shop_id: SHOP_A_ID,
    student_id: STUDENT_A_ID,
    document_id: docId,
    status: "accepted",
    amount_paise: 204,
    paid_at: new Date().toISOString(),
  });

  const staffAToken = h.signStaffJwt({
    staffId: STAFF_A_ROW_ID,
    userId: STAFF_A_USER_ID,
    shopId: SHOP_A_ID,
    role: "manager",
  });

  h.setUser(null);
  const res = await h.routes.downloadDoc.GET(
    makeJsonReq(`http://localhost/api/documents/${docId}/download-url`, "GET", undefined, {
      authorization: `Bearer ${staffAToken}`,
    }),
    { params: Promise.resolve({ documentId: docId }) }
  );
  assert.equal(res.status, 200);
});
