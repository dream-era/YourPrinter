import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Module from "node:module";
import ts from "typescript";

const ROOT = process.cwd();
const SHOP_A_ID = "11111111-1111-4111-8111-111111111111";
const SHOP_B_ID = "22222222-2222-4222-8222-222222222222";
const OWNER_A_ID = "aaaa1111-1111-4111-8111-111111111111";
const OWNER_B_ID = "bbbb2222-2222-4222-8222-222222222222";
const STUDENT_A_ID = "cccc3333-3333-4333-8333-333333333333";
const STUDENT_B_ID = "dddd4444-4444-4444-8444-444444444444";
const DOC_A_ID = "33333333-3333-4333-8333-333333333333";
const DOC_B_ID = "33333333-3333-4333-8333-333333333334";
const DOC_LEGACY_ID = "33333333-3333-4333-8333-333333333335";
const PHOTO_A_ID = "44444444-4444-4444-8444-444444444444";
const PHOTO_OTHER_USER_ID = "55555555-5555-4555-8555-555555555555";
const PHOTO_OTHER_SHOP_ID = "66666666-6666-4666-8666-666666666666";

const TEST_ENC_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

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
      fileName: filePath,
    });
    mod._compile(outputText, filePath);
    return mod.exports;
  }

  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (Object.prototype.hasOwnProperty.call(extraMocks, request)) {
      return extraMocks[request];
    }
    if (request === "server-only") return {};
    if (request === "next/server") {
      return {
        NextResponse: {
          json(body, init = {}) {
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

function createServicesHarness() {
  process.env.ENCRYPTION_KEY = TEST_ENC_KEY;
  const encryption = loadTsModule("src/lib/security/encryption.ts", {});
  const encSecret = encryption.encryptSecret("rzp_test_secret_shopA_123456");
  const pricingValidation = loadTsModule("src/lib/validations/pricing.ts", {});

  let currentUser = { id: STUDENT_A_ID };
  let ownerResult = { ok: false, status: 403, error: "Only shop owner allowed" };
  let accessResult = { ok: true, shopId: SHOP_A_ID, userId: OWNER_A_ID, isOwner: true, staffId: null, role: "owner" };
  let lastCreatedRazorpayOrder = null;

  const customServicesA = pricingValidation.buildDefaultShopServicesConfig(
    pricingValidation.DEFAULT_PRICING_CONFIG
  );
  customServicesA.standard.a3 = true;
  customServicesA.binding.spiral = {
    enabled: true,
    plasticEnabled: true,
    plasticPrice: "35.00",
    metalEnabled: true,
    metalPrice: "50.00",
  };
  customServicesA.binding.soft = {
    enabled: true,
    types: ["Perfect Glue", "Tape Bind"],
    price: "25.00",
  };
  customServicesA.binding.hard = {
    enabled: true,
    types: ["Rexine Cover", "Thesis Hardcover"],
    price: "140.00",
  };
  customServicesA.additional.lamination = {
    enabled: true,
    a4Enabled: true,
    a4Price: "15.00",
    a3Enabled: true,
    a3Price: "30.00",
  };
  customServicesA.additional.passportPhoto = {
    enabled: true,
    dimensions: ["35 × 45 mm", "2 × 2 inch"],
    glossyEnabled: true,
    matteEnabled: true,
    packages: [
      { label: "4 Photos", count: 4, price: "30.00" },
      { label: "8 Photos", count: 8, price: "50.00" },
      { label: "16 Photos", count: 16, price: "80.00" },
      { label: "32 Photos", count: 32, price: "140.00" },
    ],
  };
  customServicesA.additional.transparentCover = {
    enabled: true,
    price: "20.00",
  };
  customServicesA.additional.pageNumbering = {
    enabled: true,
    pricingMode: "per_document",
    price: "15.00",
  };
  customServicesA.extras.urgent = {
    enabled: true,
    mode: "fixed",
    percent: "20",
    fixedPrice: "30.00",
  };
  customServicesA.extras.highQuality = {
    enabled: true,
    price: "25.00",
  };

  const restrictedServicesB = pricingValidation.buildDefaultShopServicesConfig(
    pricingValidation.DEFAULT_PRICING_CONFIG
  );
  restrictedServicesB.standard.a3 = false;
  restrictedServicesB.standard.color = false;
  restrictedServicesB.standard.doubleSide = false;
  restrictedServicesB.standard.highQuality = false;
  restrictedServicesB.standard.landscape = false;
  restrictedServicesB.binding.spiral.enabled = false;
  restrictedServicesB.binding.soft.enabled = false;
  restrictedServicesB.binding.hard.enabled = false;
  restrictedServicesB.additional.lamination.enabled = false;
  restrictedServicesB.additional.passportPhoto.enabled = false;
  restrictedServicesB.additional.transparentCover.enabled = false;
  restrictedServicesB.additional.pageNumbering.enabled = false;
  restrictedServicesB.extras.urgent.enabled = false;
  restrictedServicesB.extras.highQuality.enabled = false;

  const db = {
    profiles: [
      { id: OWNER_A_ID, role: "owner", full_name: "Owner A", phone: "9000000001" },
      { id: OWNER_B_ID, role: "owner", full_name: "Owner B", phone: "9000000002" },
      { id: STUDENT_A_ID, role: "student", full_name: "Student A", phone: "9000000011" },
      { id: STUDENT_B_ID, role: "student", full_name: "Student B", phone: "9000000012" },
    ],
    shops: [
      { id: SHOP_A_ID, owner_id: OWNER_A_ID, name: "Shop A Prints", address: "Gate 1", status: "active", autoprint_enabled: false },
      { id: SHOP_B_ID, owner_id: OWNER_B_ID, name: "Shop B Basic", address: "Gate 2", status: "active", autoprint_enabled: false },
    ],
    pricing: [
      {
        shop_id: SHOP_A_ID,
        bw_rate_paise: 200,
        color_rate_paise: 800,
        staple_rate_paise: 200,
        spiral_binding_rate_paise: 3500,
        hardbound_rate_paise: 14000,
        lamination_rate_paise: 1500,
        urgent_fee_percent: 20,
        config: {
          ...pricingValidation.DEFAULT_PRICING_CONFIG,
          print: {
            ...pricingValidation.DEFAULT_PRICING_CONFIG.print,
            bw: {
              ...pricingValidation.DEFAULT_PRICING_CONFIG.print.bw,
              a4_single: "2.00",
              a4_double: "1.50",
              a3_single: "4.00",
              a3_double: "3.00",
            },
            color: {
              ...pricingValidation.DEFAULT_PRICING_CONFIG.print.color,
              a4_single: "8.00",
              a4_double: "7.00",
              a3_single: "16.00",
              a3_double: "14.00",
            },
          },
          urgent: { enabled: true, charge: "30", note: "INTERNAL ONLY MARGIN NOTE" },
          services: customServicesA,
        },
      },
      {
        shop_id: SHOP_B_ID,
        bw_rate_paise: 150,
        color_rate_paise: 600,
        staple_rate_paise: 0,
        spiral_binding_rate_paise: 3000,
        hardbound_rate_paise: 15000,
        lamination_rate_paise: 1000,
        urgent_fee_percent: 0,
        config: {
          ...pricingValidation.DEFAULT_PRICING_CONFIG,
          urgent: { enabled: false, charge: "0", note: "SECRET SHOP B NOTE" },
          services: restrictedServicesB,
        },
      },
    ],
    shop_payment_settings: [
      {
        shop_id: SHOP_A_ID,
        status: "active",
        mode: "test",
        razorpay_key_id: "rzp_test_shopA_pub",
        razorpay_key_secret_enc: encSecret.ciphertext,
        razorpay_key_secret_iv: encSecret.iv,
        razorpay_key_secret_tag: encSecret.authTag,
      },
    ],
    documents: [
      {
        id: DOC_A_ID,
        shop_id: SHOP_A_ID,
        uploaded_by: STUDENT_A_ID,
        status: "ready",
        page_count: 10,
        original_filename: "thesis.pdf",
      },
      {
        id: DOC_B_ID,
        shop_id: SHOP_B_ID,
        uploaded_by: STUDENT_A_ID,
        status: "ready",
        page_count: 4,
        original_filename: "basic.pdf",
      },
      {
        id: DOC_LEGACY_ID,
        shop_id: "99999999-9999-4999-8999-999999999999",
        uploaded_by: STUDENT_A_ID,
        status: "ready",
        page_count: 5,
        original_filename: "legacy.pdf",
      },
      {
        id: PHOTO_A_ID,
        shop_id: SHOP_A_ID,
        uploaded_by: STUDENT_A_ID,
        status: "ready",
        page_count: 1,
        mime_type: "image/jpeg",
        original_filename: "face.jpg",
      },
      {
        id: PHOTO_OTHER_USER_ID,
        shop_id: SHOP_A_ID,
        uploaded_by: STUDENT_B_ID,
        status: "ready",
        page_count: 1,
        mime_type: "image/png",
        original_filename: "other.jpg",
      },
      {
        id: PHOTO_OTHER_SHOP_ID,
        shop_id: SHOP_B_ID,
        uploaded_by: STUDENT_A_ID,
        status: "ready",
        page_count: 1,
        mime_type: "image/jpeg",
        original_filename: "shopb.jpg",
      },
    ],
    orders: [],
    shop_pricing_internal: [
      { shop_id: SHOP_A_ID, urgent_note: "Private urgent note" },
    ],
  };

  function makeQuery(table) {
    const state = {
      filters: [],
      action: "select",
      payload: null,
      orderField: null,
      orderAsc: true,
      limitCount: null,
    };

    const run = () => {
      let rows = db[table] ? [...db[table]] : [];
      for (const f of state.filters) {
        if (f.type === "eq") rows = rows.filter((r) => r[f.col] === f.val);
        if (f.type === "neq") rows = rows.filter((r) => r[f.col] !== f.val);
        if (f.type === "in") rows = rows.filter((r) => f.vals.includes(r[f.col]));
        if (f.type === "gte") rows = rows.filter((r) => String(r[f.col] ?? "") >= String(f.val));
      }

      if (state.action === "insert") {
        const items = Array.isArray(state.payload) ? state.payload : [state.payload];
        const inserted = items.map((item) => {
          const rec = { id: item.id || crypto.randomUUID(), created_at: new Date().toISOString(), ...item };
          db[table].push(rec);
          return rec;
        });
        return { data: inserted, error: null };
      }

      if (state.action === "upsert") {
        const item = state.payload;
        const idx = db[table].findIndex((r) => r.shop_id === item.shop_id);
        if (idx >= 0) {
          db[table][idx] = { ...db[table][idx], ...item };
          return { data: [db[table][idx]], error: null };
        }
        db[table].push(item);
        return { data: [item], error: null };
      }

      if (state.action === "update") {
        for (const r of rows) {
          Object.assign(r, state.payload);
        }
        return { data: rows, error: null };
      }

      if (state.orderField) {
        rows.sort((a, b) =>
          state.orderAsc
            ? String(a[state.orderField]).localeCompare(String(b[state.orderField]))
            : String(b[state.orderField]).localeCompare(String(a[state.orderField]))
        );
      }
      if (state.limitCount !== null) rows = rows.slice(0, state.limitCount);
      return { data: rows, error: null, count: rows.length };
    };

    const q = {
      select() {
        return q;
      },
      insert(payload) {
        state.action = "insert";
        state.payload = payload;
        return q;
      },
      upsert(payload) {
        state.action = "upsert";
        state.payload = payload;
        return q;
      },
      update(payload) {
        state.action = "update";
        state.payload = payload;
        return q;
      },
      eq(col, val) {
        state.filters.push({ type: "eq", col, val });
        return q;
      },
      neq(col, val) {
        state.filters.push({ type: "neq", col, val });
        return q;
      },
      in(col, vals) {
        state.filters.push({ type: "in", col, vals });
        return q;
      },
      gte(col, val) {
        state.filters.push({ type: "gte", col, val });
        return q;
      },
      order(col, opts) {
        state.orderField = col;
        state.orderAsc = opts?.ascending !== false;
        return q;
      },
      limit(n) {
        state.limitCount = n;
        return q;
      },
      single() {
        const res = run();
        if (!res.data || res.data.length === 0) {
          return { data: null, error: { message: "Not found" } };
        }
        return { data: res.data[0], error: null };
      },
      maybeSingle() {
        const res = run();
        return { data: res.data?.[0] ?? null, error: null };
      },
      then(resolve, reject) {
        try {
          resolve(run());
        } catch (err) {
          reject(err);
        }
      },
    };
    return q;
  }

  const fakeSupabase = {
    from(table) {
      return makeQuery(table);
    },
    auth: {
      async getUser() {
        return { data: { user: currentUser }, error: null };
      },
    },
  };

  class FakeRazorpay {
    constructor({ key_id }) {
      this.key_id = key_id;
      this.orders = {
        create: async ({ amount, currency, receipt }) => {
          lastCreatedRazorpayOrder = {
            id: `rzp_ord_${db.orders.length + 1}`,
            amount,
            currency,
            receipt,
          };
          return lastCreatedRazorpayOrder;
        },
      };
    }
  }

  const mocks = {
    "@/lib/supabase/admin": { getServiceRoleClient: () => fakeSupabase },
    "@/lib/supabase/server": {
      getServiceRoleClient: () => fakeSupabase,
      createClient: async () => fakeSupabase,
    },
    "@/lib/auth/get-authenticated-user": {
      getAuthenticatedUser: async () => currentUser,
    },
    "@/lib/auth/require-shop-access": {
      requireShopAccess: async () => accessResult,
      requireShopOwner: async () => ownerResult,
    },
    "@/lib/security/rate-limit": {
      checkRateLimit: async () => ({ allowed: true, remaining: 99, resetAt: Date.now() + 60000 }),
      getStandardLimiter: () => null,
      getStrictLimiter: () => null,
    },
    razorpay: FakeRazorpay,
  };

  return {
    db,
    pricingValidation,
    load: (relPath) => loadTsModule(relPath, mocks),
    setUser: (u) => {
      currentUser = u;
    },
    setOwnerResult: (r) => {
      ownerResult = r;
    },
    setAccessResult: (r) => {
      accessResult = r;
    },
    getLastRazorpayOrder: () => lastCreatedRazorpayOrder,
  };
}

test("1. parsePageRangeExpression parses overlapping multi-ranges accurately", () => {
  const { load } = createServicesHarness();
  const paymentVal = load("src/lib/validations/payment.ts");

  const parsed = paymentVal.parsePageRangeExpression("1-5, 3, 1-3, 7-10", 12);
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.totalPages, 9); // {1,2,3,4,5,7,8,9,10}

  const invalid = paymentVal.parsePageRangeExpression("1-15", 10);
  assert.ok(invalid.error);
});

test("2. Legacy shops without config.services preserve full compatibility", async () => {
  const { db, load, pricingValidation } = createServicesHarness();
  const calc = load("src/lib/pricing/calculate.ts");

  db.pricing.push({
    shop_id: "99999999-9999-4999-8999-999999999999",
    bw_rate_paise: 100,
    color_rate_paise: 500,
    staple_rate_paise: 0,
    spiral_binding_rate_paise: 3000,
    hardbound_rate_paise: 15000,
    lamination_rate_paise: 1000,
    urgent_fee_percent: 20,
    config: { ...pricingValidation.DEFAULT_PRICING_CONFIG },
  });

  const hydrated = pricingValidation.hydrateShopServices(db.pricing[2]);
  assert.equal(hydrated.standard.a4, true);
  assert.equal(hydrated.binding.spiral.enabled, true);

  const res = await calc.calculateOrderPrice(
    "99999999-9999-4999-8999-999999999999",
    DOC_LEGACY_ID,
    {
      color: "bw",
      sides: "single",
      copies: 2,
      paperSize: "A4",
      paperQuality: "Standard",
      orientation: "portrait",
      binding: "spiral",
      lamination: false,
      urgent: true,
      highQuality: false,
      autoBothSides: false,
      pageNumbering: false,
    }
  );
  // 5*2*100 = 1000; spiral (per copy) = 2*3000 = 6000; subtotal = 7000 + 2% (140) = 7140
  assert.equal(res.urgentFeeAmountPaise, 0);
  assert.equal(res.totalAmountPaise, 7140);
});

test("3. Restricted Shop B rejects disabled paper sizes, color mode, bindings, and add-ons", async () => {
  const { load } = createServicesHarness();
  const calc = load("src/lib/pricing/calculate.ts");

  const baseOpts = {
    color: "bw",
    sides: "single",
    copies: 1,
    paperSize: "A4",
    paperQuality: "Standard",
    orientation: "portrait",
    binding: "none",
    lamination: false,
    urgent: false,
    highQuality: false,
    autoBothSides: false,
    pageNumbering: false,
  };

  await assert.rejects(
    () => calc.calculateOrderPrice(SHOP_B_ID, DOC_B_ID, { ...baseOpts, paperSize: "A3" }),
    /A3 paper size is not supported/
  );
  await assert.rejects(
    () => calc.calculateOrderPrice(SHOP_B_ID, DOC_B_ID, { ...baseOpts, color: "color" }),
    /Color printing is not enabled/
  );
  await assert.rejects(
    () => calc.calculateOrderPrice(SHOP_B_ID, DOC_B_ID, { ...baseOpts, sides: "double" }),
    /Double-sided printing is not enabled/
  );
  await assert.rejects(
    () => calc.calculateOrderPrice(SHOP_B_ID, DOC_B_ID, { ...baseOpts, binding: "spiral" }),
    /Spiral binding is not offered by this shop/
  );
  await assert.rejects(
    () => calc.calculateOrderPrice(SHOP_B_ID, DOC_B_ID, { ...baseOpts, lamination: true }),
    /Lamination is not offered by this shop/
  );
});

test("4. Spiral Plastic vs Metal and quantity multiplication produce exact totals", async () => {
  const { load } = createServicesHarness();
  const calc = load("src/lib/pricing/calculate.ts");

  const plasticRes = await calc.calculateOrderPrice(
    SHOP_A_ID,
    DOC_A_ID,
    {
      color: "bw",
      sides: "single",
      copies: 1,
      paperSize: "A4",
      paperQuality: "Standard",
      orientation: "portrait",
      binding: "spiral",
      bindingSubtype: "Plastic",
      bindingQuantity: 2,
      lamination: false,
      urgent: false,
      highQuality: false,
      autoBothSides: false,
      pageNumbering: false,
    }
  );
  // 10 * ₹2 = ₹20 (2000) + 2 * ₹35 (7000) = 9000 subtotal + 2% (180) = 9180 paise
  assert.equal(plasticRes.baseAmountPaise, 2000);
  assert.equal(plasticRes.bindingAmountPaise, 7000);
  assert.equal(plasticRes.totalAmountPaise, 9180);

  const metalRes = await calc.calculateOrderPrice(
    SHOP_A_ID,
    DOC_A_ID,
    {
      color: "bw",
      sides: "single",
      copies: 1,
      paperSize: "A4",
      paperQuality: "Standard",
      orientation: "portrait",
      binding: "spiral",
      bindingSubtype: "Metal",
      bindingQuantity: 2,
      lamination: false,
      urgent: false,
      highQuality: false,
      autoBothSides: false,
      pageNumbering: false,
    }
  );
  assert.equal(metalRes.bindingAmountPaise, 10000);
  assert.equal(metalRes.totalAmountPaise, 12240);
});

test("5. Soft & Hard binding subtypes validate against shop config and price correctly", async () => {
  const { db, load } = createServicesHarness();
  const calc = load("src/lib/pricing/calculate.ts");

  await assert.rejects(
    () =>
      calc.calculateOrderPrice(
        SHOP_A_ID,
        DOC_A_ID,
        {
          color: "bw",
          sides: "single",
          copies: 1,
          paperSize: "A4",
          paperQuality: "Standard",
          orientation: "portrait",
          binding: "soft",
          bindingSubtype: "Unsupported Type",
          lamination: false,
          urgent: false,
          highQuality: false,
          autoBothSides: false,
          pageNumbering: false,
        }
      ),
    /Selected soft binding option .* is not offered/
  );

  const docA5 = DOC_A_ID;
  db.documents[0].page_count = 5;
  const hardRes = await calc.calculateOrderPrice(
    SHOP_A_ID,
    docA5,
    {
      color: "bw",
      sides: "single",
      copies: 1,
      paperSize: "A4",
      paperQuality: "Standard",
      orientation: "portrait",
      binding: "hard",
      bindingSubtype: "Thesis Hardcover",
      bindingQuantity: 2,
      lamination: false,
      urgent: false,
      highQuality: false,
      autoBothSides: false,
      pageNumbering: false,
    }
  );
  // 5*200 = 1000; hard 2*14000 = 28000; subtotal = 29000 + 2% (580) = 29580
  assert.equal(hardRes.bindingAmountPaise, 28000);
  assert.equal(hardRes.totalAmountPaise, 29580);
});

test("6. Lamination A4/A3, Transparent Cover, Page Numbering (per_doc & per_page), Passport Photo, Urgent & High Quality math", async () => {
  const { db, load } = createServicesHarness();
  const calc = load("src/lib/pricing/calculate.ts");

  const res = await calc.calculateOrderPrice(
    SHOP_A_ID,
    DOC_A_ID,
    {
      color: "color",
      sides: "double",
      copies: 1,
      paperSize: "A3",
      paperQuality: "High",
      orientation: "landscape",
      pageRangeText: "1-4",
      binding: "none",
      lamination: true,
      laminationSize: "A3",
      laminationQuantity: 3,
      transparentCover: true,
      transparentCoverQuantity: 2,
      pageNumbering: true,
      passportPhoto: true,
      passportPhotoPackageIndex: 2,
      passportPhotoQuantity: 2,
      urgent: true,
      highQuality: true,
      autoBothSides: false,
    }
  );

  // Color A3 Double (1-4 => 4 pages => 2 sheets * ₹14 = 2800)
  assert.equal(res.pageCount, 4);
  assert.equal(res.effectivePages, 2);
  assert.equal(res.baseAmountPaise, 2800);
  // Lamination A3 x3 @ ₹30 = 9000
  assert.equal(res.laminationAmountPaise, 9000);
  // Passport Photo pack[2] (16 Photos = ₹80) x2 = 16000
  assert.equal(res.passportPhotoAmountPaise, 16000);
  // Transparent Cover ₹20 x2 = 4000
  assert.equal(res.transparentCoverAmountPaise, 4000);
  // Page Numbering per_document = 1500
  assert.equal(res.pageNumberingAmountPaise, 1500);
  // High Quality surcharge = 2500 (urgent fee removed => 0)
  assert.equal(res.highQualityAmountPaise, 2500);
  assert.equal(res.urgentFeeAmountPaise, 0);
  assert.equal(res.subtotalPaise, 2800 + 9000 + 16000 + 4000 + 1500 + 2500);
  assert.equal(res.totalAmountPaise, 36516);
  assert.ok(res.lineItems.length >= 6);

  // Test per_page Page Numbering mode
  db.pricing[0].config.services.additional.pageNumbering = {
    enabled: true,
    pricingMode: "per_page",
    price: "3.00",
  };
  db.documents[0].page_count = 5;
  const perPageRes = await calc.calculateOrderPrice(
    SHOP_A_ID,
    DOC_A_ID,
    {
      color: "bw",
      sides: "single",
      copies: 2,
      paperSize: "A4",
      paperQuality: "Standard",
      orientation: "portrait",
      binding: "none",
      lamination: false,
      urgent: false,
      highQuality: false,
      autoBothSides: false,
      pageNumbering: true,
    }
  );
  // 5 pages * 2 copies * ₹3 = ₹30 = 3000 paise
  assert.equal(perPageRes.pageNumberingAmountPaise, 3000);
});

test("7. POST /api/orders validates Passport Photo ownership & saves priceSnapshot matching Razorpay total", async () => {
  const { db, load, getLastRazorpayOrder } = createServicesHarness();
  const ordersRoute = load("src/app/api/orders/route.ts");

  const makeReq = (printOptions) =>
    new Request("http://localhost:3000/api/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        shopId: SHOP_A_ID,
        documentId: DOC_A_ID,
        clientRequestId: crypto.randomUUID(),
        printOptions,
      }),
    });

  // Missing photo document ID -> 400
  const missingPhotoRes = await ordersRoute.POST(
    makeReq({
      color: "bw",
      sides: "single",
      copies: 1,
      paperSize: "A4",
      passportPhoto: true,
      passportPhotoPackageIndex: 0,
      passportPhotoQuantity: 1,
    })
  );
  const missingPhotoBody = await missingPhotoRes.clone().json().catch(() => ({}));
  assert.equal(missingPhotoRes.status, 400, JSON.stringify(missingPhotoBody));

  // Photo belonging to another student -> 403
  const otherUserRes = await ordersRoute.POST(
    makeReq({
      color: "bw",
      sides: "single",
      copies: 1,
      paperSize: "A4",
      passportPhoto: true,
      passportPhotoDocumentId: PHOTO_OTHER_USER_ID,
      passportPhotoPackageIndex: 0,
      passportPhotoQuantity: 1,
    })
  );
  assert.equal(otherUserRes.status, 403);

  // Photo uploaded to a different shop -> 403
  const otherShopRes = await ordersRoute.POST(
    makeReq({
      color: "bw",
      sides: "single",
      copies: 1,
      paperSize: "A4",
      passportPhoto: true,
      passportPhotoDocumentId: PHOTO_OTHER_SHOP_ID,
      passportPhotoPackageIndex: 0,
      passportPhotoQuantity: 1,
    })
  );
  assert.equal(otherShopRes.status, 403);

  // Valid order with Passport Photo + Lamination + Spiral Metal Binding
  const validRes = await ordersRoute.POST(
    makeReq({
      color: "bw",
      sides: "single",
      copies: 1,
      paperSize: "A4",
      paperQuality: "Standard",
      orientation: "portrait",
      binding: "spiral",
      bindingSubtype: "Metal",
      bindingQuantity: 1,
      lamination: true,
      laminationSize: "A4",
      laminationQuantity: 2,
      passportPhoto: true,
      passportPhotoSize: "35 × 45 mm",
      passportPhotoFinish: "Glossy",
      passportPhotoDocumentId: PHOTO_A_ID,
      passportPhotoFileName: "face.jpg",
      passportPhotoPackageIndex: 1,
      passportPhotoPackageLabel: "8 Photos",
      passportPhotoQuantity: 1,
      urgent: false,
      highQuality: false,
      autoBothSides: false,
      pageNumbering: false,
    })
  );
  assert.equal(validRes.status, 200);
  const body = await validRes.json();
  // Base 10*200 = 2000 + Spiral Metal 5000 + Lam A4*2 3000 + Photo (8 Photos) 5000 = 15000 subtotal + 2% (300) = 15300 paise
  assert.equal(body.amountPaise, 15300);
  assert.equal(getLastRazorpayOrder().amount, 15300);

  const savedOrder = db.orders.find((o) => o.id === body.orderId);
  assert.ok(savedOrder);
  assert.equal(savedOrder.amount_paise, 15300);
  assert.equal(savedOrder.print_options.passportPhotoDocumentId, PHOTO_A_ID);
  assert.ok(Array.isArray(savedOrder.print_options.priceSnapshot.lineItems));
  assert.equal(savedOrder.print_options.priceSnapshot.totalAmountPaise, 15300);
});

test("8. Payment receipt data & PDF generation render itemized additional services cleanly", async () => {
  const { db, load } = createServicesHarness();
  const ordersRoute = load("src/app/api/orders/route.ts");
  const receiptMod = load("src/lib/receipt/generate-receipt-pdf.ts");

  const orderRes = await ordersRoute.POST(
    new Request("http://localhost:3000/api/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        shopId: SHOP_A_ID,
        documentId: DOC_A_ID,
        clientRequestId: crypto.randomUUID(),
        printOptions: {
          color: "bw",
          sides: "single",
          copies: 1,
          paperSize: "A4",
          binding: "soft",
          bindingSubtype: "Perfect Glue",
          bindingQuantity: 1,
          transparentCover: true,
          transparentCoverQuantity: 2,
          pageNumbering: true,
        },
      }),
    })
  );
  const orderJson = await orderRes.json();
  assert.equal(orderRes.status, 200, JSON.stringify(orderJson));
  const orderRow = db.orders.find((o) => o.id === orderJson.orderId);
  orderRow.paid_at = "2026-12-20T09:00:00.000Z";
  orderRow.daily_order_number = "07";
  orderRow.status = "accepted";
  orderRow.document = db.documents[0];
  orderRow.shop = db.shops[0];

  const receipt = receiptMod.buildReceiptDataFromOrder(orderRow, "UPI (Google Pay)");
  assert.equal(receipt.dailyOrderNumber, "07");
  assert.ok(receipt.printingOptionsSummary.includes("Soft Binding (Perfect Glue)"));
  assert.ok(receipt.printingOptionsSummary.includes("Transparent Cover x2"));
  assert.ok(receipt.printingOptionsSummary.includes("Page Numbering"));
  assert.ok(Array.isArray(receipt.lineItems) && receipt.lineItems.length >= 4);
  assert.equal(receipt.grandTotalPaise, orderJson.amountPaise);

  const pdfBytes = await receiptMod.buildReceiptPdfBytes(receipt);
  const header = Buffer.from(pdfBytes.slice(0, 5)).toString("ascii");
  assert.equal(header, "%PDF-");
  assert.ok(pdfBytes.length > 500);
});

test("9. Shop pricing GET/PUT enforces owner permissions, returns hydrated services, and strips internal urgent notes", async () => {
  const { load, setOwnerResult } = createServicesHarness();
  const shopPricingRoute = load("src/app/api/shops/[shopId]/pricing/route.ts");
  const shopDetailRoute = load("src/app/api/shops/[shopId]/route.ts");

  const getRes = await shopPricingRoute.GET(
    new Request(`http://localhost:3000/api/shops/${SHOP_A_ID}/pricing`),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal(getRes.status, 200);
  const getJson = await getRes.json();
  assert.equal(getJson.pricing.services.additional.passportPhoto.enabled, true);

  // Non-owner blocked on PUT
  setOwnerResult({ ok: false, status: 403, error: "Forbidden" });
  const putForbidden = await shopPricingRoute.PUT(
    new Request(`http://localhost:3000/api/shops/${SHOP_A_ID}/pricing`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bwRatePaise: 300 }),
    }),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal(putForbidden.status, 403);

  // Public shop details endpoint exposes serviceConfig and NEVER urgent.note or secrets
  const publicShopRes = await shopDetailRoute.GET(
    new Request(`http://localhost:3000/api/shops/${SHOP_A_ID}`),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal(publicShopRes.status, 200);
  const publicJson = await publicShopRes.json();
  assert.equal(publicJson.serviceConfig.standard.a3, true, JSON.stringify(publicJson));
  assert.equal(publicJson.pricing?.config?.urgent?.note, undefined);
  assert.equal(JSON.stringify(publicJson).includes("INTERNAL ONLY MARGIN NOTE"), false);
});

test("10. Passport Photo defaults on legacy shops, dimension/finish validation, non-image rejection & passport-only mode", async () => {
  const { db, load, pricingValidation } = createServicesHarness();
  const calc = load("src/lib/pricing/calculate.ts");
  const ordersRoute = load("src/app/api/orders/route.ts");

  // Legacy shop without config.services gets Passport Photo enabled by default when photo.passport > 0
  const legacyServices = pricingValidation.hydrateShopServices({
    bw_rate_paise: 100,
    color_rate_paise: 500,
    lamination_rate_paise: 1000,
    config: {},
  });
  assert.equal(legacyServices.additional.passportPhoto.enabled, true);
  assert.ok(legacyServices.additional.passportPhoto.dimensions.includes("35 × 45 mm"));
  assert.equal(legacyServices.additional.passportPhoto.glossyEnabled, true);
  assert.equal(legacyServices.additional.passportPhoto.matteEnabled, true);
  assert.deepEqual(
    legacyServices.additional.passportPhoto.packages.map((p) => p.count),
    [4, 8, 16, 32]
  );

  // Reject unsupported dimension & finish
  await assert.rejects(
    () =>
      calc.calculateOrderPrice(SHOP_A_ID, DOC_A_ID, {
        color: "bw",
        sides: "single",
        copies: 1,
        paperSize: "A4",
        passportPhoto: true,
        passportPhotoSize: "50 × 70 mm",
        passportPhotoFinish: "Glossy",
        passportPhotoPackageIndex: 1,
        passportPhotoQuantity: 1,
      }),
    /Photo size .* is not offered/
  );

  db.pricing[0].config.services.additional.passportPhoto.matteEnabled = false;
  await assert.rejects(
    () =>
      calc.calculateOrderPrice(SHOP_A_ID, DOC_A_ID, {
        color: "bw",
        sides: "single",
        copies: 1,
        paperSize: "A4",
        passportPhoto: true,
        passportPhotoSize: "35 × 45 mm",
        passportPhotoFinish: "Matte",
        passportPhotoPackageIndex: 1,
        passportPhotoQuantity: 1,
      }),
    /Matte paper finish is not offered/
  );

  // Non-image document rejected when submitted as passportPhotoDocumentId
  db.documents[0].mime_type = "application/pdf";
  const pdfAsPhotoRes = await ordersRoute.POST(
    new Request("http://localhost:3000/api/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        shopId: SHOP_A_ID,
        documentId: DOC_A_ID,
        clientRequestId: crypto.randomUUID(),
        printOptions: {
          color: "bw",
          sides: "single",
          copies: 1,
          paperSize: "A4",
          passportPhoto: true,
          passportPhotoSize: "35 × 45 mm",
          passportPhotoFinish: "Glossy",
          passportPhotoDocumentId: DOC_A_ID,
          passportPhotoPackageIndex: 1,
          passportPhotoQuantity: 1,
        },
      }),
    })
  );
  assert.equal(pdfAsPhotoRes.status, 400);

  // Passport Photo ONLY order charges only the photo package (no A4 document charge)
  const photoOnlyRes = await ordersRoute.POST(
    new Request("http://localhost:3000/api/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        shopId: SHOP_A_ID,
        documentId: PHOTO_A_ID,
        clientRequestId: crypto.randomUUID(),
        printOptions: {
          color: "color",
          sides: "single",
          copies: 1,
          paperSize: "A4",
          passportPhoto: true,
          passportPhotoOnly: true,
          passportPhotoSize: "35 × 45 mm",
          passportPhotoFinish: "Glossy",
          passportPhotoDocumentId: PHOTO_A_ID,
          passportPhotoFileName: "face.jpg",
          passportPhotoPackageIndex: 3, // 32 Photos = ₹140
          passportPhotoPackageLabel: "32 Photos",
          passportPhotoQuantity: 1,
        },
      }),
    })
  );
  const photoOnlyJson = await photoOnlyRes.json();
  assert.equal(photoOnlyRes.status, 200, JSON.stringify(photoOnlyJson));
  assert.equal(photoOnlyJson.amountPaise, 14280);
  const saved = db.orders.find((o) => o.id === photoOnlyJson.orderId);
  assert.equal(saved.print_options.priceSnapshot.baseAmountPaise, 0);
  assert.equal(saved.print_options.priceSnapshot.passportPhotoAmountPaise, 14000);
  assert.equal(saved.print_options.passportPhotoOnly, true);
});

test("11. Spiral binding sheet colours, paper thickness (GSM) validation, pricing, persistence & receipt", async () => {
  const { db, load } = createServicesHarness();
  const ordersRoute = load("src/app/api/orders/route.ts");
  const receiptMod = load("src/lib/receipt/generate-receipt-pdf.ts");
  const paymentVal = load("src/lib/validations/payment.ts");

  assert.deepEqual([...paymentVal.SPIRAL_COLORS], [
    "Black",
    "White",
    "Blue",
    "Red",
    "Green",
    "Transparent",
  ]);
  assert.deepEqual([...paymentVal.PAPER_THICKNESS_OPTIONS], [
    "70 GSM",
    "75 GSM",
    "80 GSM",
    "100 GSM",
  ]);

  // Configure 100 GSM surcharge (+₹1.00 per sheet) in Shop A
  db.pricing[0].config.paper = {
    ...db.pricing[0].config.paper,
    g70: "0.00",
    g75: "0.00",
    g80: "0.00",
    g100: "1.00",
    g120: "0.00",
    glossy: "0.00",
  };

  // Invalid spiral color & invalid paper thickness rejected with 400
  const badColorRes = await ordersRoute.POST(
    new Request("http://localhost:3000/api/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        shopId: SHOP_A_ID,
        documentId: DOC_A_ID,
        clientRequestId: crypto.randomUUID(),
        printOptions: {
          color: "bw",
          sides: "single",
          copies: 1,
          paperSize: "A4",
          paperThickness: "80 GSM",
          binding: "spiral",
          spiralBinding: true,
          spiralColor: "NeonPink",
        },
      }),
    })
  );
  assert.equal(badColorRes.status, 400);

  const badGsmRes = await ordersRoute.POST(
    new Request("http://localhost:3000/api/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        shopId: SHOP_A_ID,
        documentId: DOC_A_ID,
        clientRequestId: crypto.randomUUID(),
        printOptions: {
          color: "bw",
          sides: "single",
          copies: 1,
          paperSize: "A4",
          paperThickness: "300 GSM",
          binding: "none",
        },
      }),
    })
  );
  assert.equal(badGsmRes.status, 400);

  // Valid order with Spiral Binding Transparent color + 100 GSM paper thickness
  db.documents[0].page_count = 10;
  const okRes = await ordersRoute.POST(
    new Request("http://localhost:3000/api/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        shopId: SHOP_A_ID,
        documentId: DOC_A_ID,
        clientRequestId: crypto.randomUUID(),
        printOptions: {
          color: "bw",
          sides: "single",
          copies: 1,
          paperSize: "A4",
          paperThickness: "100 GSM",
          binding: "spiral",
          spiralBinding: true,
          spiralColor: "Transparent",
          bindingSubtype: "Plastic",
          bindingQuantity: 1,
          urgent: true, // Ignored: urgent fee removed
        },
      }),
    })
  );
  assert.equal(okRes.status, 200);
  const okJson = await okRes.json();
  // Base: 10 * 200 = 2000; Spiral Plastic: 3500; subtotal = 5500 + 2% (110) = 5610 paise
  assert.equal(okJson.amountPaise, 5610);

  const savedOrder = db.orders.find((o) => o.id === okJson.orderId);
  assert.equal(savedOrder.print_options.spiralBinding, true);
  assert.equal(savedOrder.print_options.spiralColor, "Transparent");
  assert.equal(savedOrder.print_options.paperThickness, "100 GSM");
  assert.equal(savedOrder.print_options.priceSnapshot.paperThicknessAmountPaise, 0);
  assert.equal(savedOrder.print_options.priceSnapshot.urgentFeeAmountPaise, 0);

  savedOrder.status = "accepted";
  savedOrder.paid_at = "2026-12-21T12:00:00.000Z";
  savedOrder.daily_order_number = "12";
  savedOrder.document = db.documents[0];
  savedOrder.shop = db.shops[0];

  const receipt = receiptMod.buildReceiptDataFromOrder(savedOrder);
  assert.ok(receipt.printingOptionsSummary.includes("100 GSM"));
  assert.ok(receipt.printingOptionsSummary.includes("Spiral Binding (Transparent)"));
  assert.equal(receipt.printingOptionsSummary.includes("Urgent"), false);

  // New orders without GSM option omit paperThickness completely and do not default to 80 GSM
  const cleanRes = await ordersRoute.POST(
    new Request("http://localhost:3000/api/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        shopId: SHOP_A_ID,
        documentId: DOC_A_ID,
        clientRequestId: crypto.randomUUID(),
        printOptions: {
          color: "bw",
          sides: "single",
          copies: 1,
          paperSize: "A4",
          binding: "none",
        },
      }),
    })
  );
  assert.equal(cleanRes.status, 200);
  const cleanJson = await cleanRes.json();
  const cleanOrder = db.orders.find((o) => o.id === cleanJson.orderId);
  assert.equal(cleanOrder.print_options.paperThickness, undefined);
  assert.equal(cleanOrder.print_options.priceSnapshot.lineItems[0].detail.includes("GSM"), false);

  cleanOrder.status = "accepted";
  cleanOrder.paid_at = "2026-12-23T12:00:00.000Z";
  cleanOrder.daily_order_number = "13";
  cleanOrder.document = db.documents[0];
  cleanOrder.shop = db.shops[0];
  const cleanReceipt = receiptMod.buildReceiptDataFromOrder(cleanOrder);
  assert.equal(cleanReceipt.printingOptionsSummary.includes("GSM"), false);

  // UI check: Paper Thickness (GSM) removed from student options, review, payment & pricing UI; Paytm inline icon used
  const optionsSrc = fs.readFileSync(path.join(ROOT, "src/components/customer/OptionsClient.tsx"), "utf8");
  const reviewSrc = fs.readFileSync(path.join(ROOT, "src/components/customer/ReviewClient.tsx"), "utf8");
  const paymentSrc = fs.readFileSync(path.join(ROOT, "src/components/customer/PaymentClient.tsx"), "utf8");
  const pricingUiSrc = fs.readFileSync(path.join(ROOT, "src/components/shop/PricingClient.tsx"), "utf8");
  assert.equal(optionsSrc.includes("Paper Thickness (GSM)"), false);
  assert.equal(reviewSrc.includes("Paper Thickness:"), false);
  assert.equal(paymentSrc.includes("Paper Thickness"), false);
  assert.equal(pricingUiSrc.includes("Paper Quality (GSM)"), false);
  assert.equal(paymentSrc.includes("upload.wikimedia.org"), false);
});
