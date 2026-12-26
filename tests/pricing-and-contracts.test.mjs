import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Module from "node:module";
import ts from "typescript";

const ROOT = process.cwd();
const SHOP_A_ID = "11111111-1111-4111-8111-111111111111";
const DOC_A_ID = "22222222-2222-4222-8222-222222222222";

function loadTsModule(relPath, mocks = {}) {
  const absPath = path.resolve(ROOT, relPath);
  const cache = new Map();

  function compileAndRun(filePath) {
    if (cache.has(filePath)) return cache.get(filePath).exports;
    const mod = new Module(filePath);
    mod.filename = filePath;
    mod.paths = Module._nodeModulePaths(path.dirname(filePath));
    cache.set(filePath, mod);

    const source = fs.readFileSync(filePath, "utf8");
    const { outputText } = ts.transpileModule(source, {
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
    if (Object.prototype.hasOwnProperty.call(mocks, request)) {
      return mocks[request];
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
      const targetNoExt = path.resolve(ROOT, "src", request.slice(2));
      const tsFile = `${targetNoExt}.ts`;
      if (fs.existsSync(tsFile)) {
        return compileAndRun(tsFile);
      }
      const indexTs = path.join(targetNoExt, "index.ts");
      if (fs.existsSync(indexTs)) {
        return compileAndRun(indexTs);
      }
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    return compileAndRun(absPath);
  } finally {
    Module._load = originalLoad;
  }
}

function createPricingFixture() {
  const pricingValidation = loadTsModule("src/lib/validations/pricing.ts");
  let accessResult = { ok: false, status: 401, error: "Not authenticated" };
  let ownerResult = { ok: false, status: 401, error: "Missing or invalid auth session" };

  let storedPricing = {
    shop_id: SHOP_A_ID,
    color_rate_paise: 500,
    bw_rate_paise: 100,
    staple_rate_paise: 200,
    spiral_binding_rate_paise: 3000,
    hardbound_rate_paise: 15000,
    lamination_rate_paise: 1000,
    urgent_fee_percent: 20,
    config: {
      ...pricingValidation.DEFAULT_PRICING_CONFIG,
      extra: { ...pricingValidation.DEFAULT_PRICING_CONFIG.extra, stapling: "2.00" },
      urgent: { enabled: true, charge: "20", note: "Staff-only urgent margin note" },
      unexpectedSecret: "should-be-stripped",
    },
  };

  const fakeSupabase = {
    from(table) {
      assert.equal(table, "pricing");
      let upsertPayload = null;
      return {
        select() {
          return this;
        },
        eq() {
          return this;
        },
        upsert(payload) {
          upsertPayload = payload;
          storedPricing = { ...storedPricing, ...payload };
          return this;
        },
        async maybeSingle() {
          return { data: storedPricing, error: null };
        },
        async single() {
          return { data: upsertPayload ? storedPricing : storedPricing, error: null };
        },
      };
    },
  };

  const route = loadTsModule("src/app/api/shops/[shopId]/pricing/route.ts", {
    "@/lib/supabase/admin": {
      getServiceRoleClient: () => fakeSupabase,
    },
    "@/lib/auth/require-shop-access": {
      requireShopAccess: async () => accessResult,
    },
    "@/lib/auth/require-shop-owner": {
      requireShopOwner: async () => ownerResult,
    },
  });

  return {
    route,
    pricingValidation,
    setAccess(next) {
      accessResult = next;
    },
    setOwner(next) {
      ownerResult = next;
    },
    setStoredPricing(next) {
      storedPricing = next;
    },
    getStoredPricing() {
      return storedPricing;
    },
  };
}

test("GET /api/shops/[shopId]/pricing strips urgent.note and unknown keys for public callers", async () => {
  const fx = createPricingFixture();
  const req = new Request(`http://localhost/api/shops/${SHOP_A_ID}/pricing`);
  const res = await fx.route.GET(req, { params: Promise.resolve({ shopId: SHOP_A_ID }) });
  const json = await res.json();

  assert.equal(res.status, 200);
  assert.equal(json.pricing.bw_rate_paise, 100);
  assert.equal(json.pricing.config.urgent.enabled, true);
  assert.equal(json.pricing.config.urgent.charge, "20");
  assert.equal("note" in json.pricing.config.urgent, false);
  assert.equal("unexpectedSecret" in json.pricing.config, false);
});

test("GET /api/shops/[shopId]/pricing returns full config including urgent.note for authorized owner/staff", async () => {
  const fx = createPricingFixture();
  fx.setAccess({ ok: true, userId: "staff-1", role: "manager" });

  const req = new Request(`http://localhost/api/shops/${SHOP_A_ID}/pricing`);
  const res = await fx.route.GET(req, { params: Promise.resolve({ shopId: SHOP_A_ID }) });
  const json = await res.json();

  assert.equal(res.status, 200);
  assert.equal(json.pricing.config.urgent.note, "Staff-only urgent margin note");
});

test("PUT /api/shops/[shopId]/pricing rejects unauthenticated, non-owner, and unvalidated config", async () => {
  const fx = createPricingFixture();

  // Unauthenticated
  const unauthReq = new Request(`http://localhost/api/shops/${SHOP_A_ID}/pricing`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ bwRatePaise: 150 }),
  });
  const unauthRes = await fx.route.PUT(unauthReq, { params: Promise.resolve({ shopId: SHOP_A_ID }) });
  assert.equal(unauthRes.status, 401);

  // Staff / other user (403)
  fx.setOwner({ ok: false, status: 403, error: "You do not own this shop" });
  const staffRes = await fx.route.PUT(unauthReq, { params: Promise.resolve({ shopId: SHOP_A_ID }) });
  assert.equal(staffRes.status, 403);

  // Authorized owner with arbitrary unvalidated keys in config -> 400
  fx.setOwner({ ok: true, userId: "owner-1" });
  const badConfig = {
    ...fx.pricingValidation.DEFAULT_PRICING_CONFIG,
    arbitraryKey: "injected",
  };
  const badReq = new Request(`http://localhost/api/shops/${SHOP_A_ID}/pricing`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ config: badConfig }),
  });
  const badRes = await fx.route.PUT(badReq, { params: Promise.resolve({ shopId: SHOP_A_ID }) });
  assert.equal(badRes.status, 400);
});

test("PUT /api/shops/[shopId]/pricing syncs stapling and sets urgent_fee_percent=0 when disabled", async () => {
  const fx = createPricingFixture();
  fx.setOwner({ ok: true, userId: "owner-1" });

  const updatedConfig = structuredClone(fx.pricingValidation.DEFAULT_PRICING_CONFIG);
  updatedConfig.extra.stapling = "5.50";
  updatedConfig.urgent = { enabled: false, charge: "25", note: "Paused on weekends" };

  const req = new Request(`http://localhost/api/shops/${SHOP_A_ID}/pricing`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      ...fx.pricingValidation.mapConfigToScalarColumns(updatedConfig),
      config: updatedConfig,
    }),
  });

  const res = await fx.route.PUT(req, { params: Promise.resolve({ shopId: SHOP_A_ID }) });
  const json = await res.json();

  assert.equal(res.status, 200);
  assert.equal(json.pricing.staple_rate_paise, 550);
  assert.equal(json.pricing.urgent_fee_percent, 0);
  assert.equal(json.pricing.config.urgent.enabled, false);
});

test("hydratePricingConfig reflects DB scalar columns when pricing.config is empty", () => {
  const { hydratePricingConfig } = loadTsModule("src/lib/validations/pricing.ts");
  const hydrated = hydratePricingConfig({
    bw_rate_paise: 150,
    color_rate_paise: 700,
    staple_rate_paise: 300,
    spiral_binding_rate_paise: 2500,
    hardbound_rate_paise: 12000,
    lamination_rate_paise: 1500,
    urgent_fee_percent: 25,
    config: {},
  });

  assert.equal(hydrated.print.bw.a4_single, "1.50");
  assert.equal(hydrated.print.color.a4_single, "7.00");
  assert.equal(hydrated.extra.stapling, "3.00");
  assert.equal(hydrated.binding.spiral, "25.00");
  assert.equal(hydrated.binding.hard, "120.00");
  assert.equal(hydrated.lamination.a4, "15.00");
  assert.equal(hydrated.urgent.enabled, true);
  assert.equal(hydrated.urgent.charge, "25");
});

test("calculateOrderPrice matches mapped shop config rates including stapling and excludes removed urgent fee", async () => {
  const { DEFAULT_PRICING_CONFIG, mapConfigToScalarColumns } = loadTsModule(
    "src/lib/validations/pricing.ts"
  );

  const customConfig = structuredClone(DEFAULT_PRICING_CONFIG);
  customConfig.print.bw.a4_single = "2.00";
  customConfig.extra.stapling = "5.00";
  customConfig.urgent = { enabled: true, charge: "25", note: "" };

  const scalars = mapConfigToScalarColumns(customConfig);
  const pricingRow = {
    bw_rate_paise: scalars.bwRatePaise,
    color_rate_paise: scalars.colorRatePaise,
    staple_rate_paise: scalars.stapleRatePaise,
    spiral_binding_rate_paise: scalars.spiralBindingRatePaise,
    hardbound_rate_paise: scalars.hardboundRatePaise,
    lamination_rate_paise: scalars.laminationRatePaise,
    urgent_fee_percent: scalars.urgentFeePercent,
  };

  const { calculateOrderPrice } = loadTsModule("src/lib/pricing/calculate.ts", {
    "@/lib/supabase/admin": {
      getServiceRoleClient: () => ({
        from(table) {
          return {
            select() { return this; },
            eq() { return this; },
            async single() {
              if (table === "documents") {
                return { data: { page_count: 10, shop_id: SHOP_A_ID }, error: null };
              }
              return { data: pricingRow, error: null };
            },
          };
        },
      }),
    },
  });

  const result = await calculateOrderPrice(SHOP_A_ID, DOC_A_ID, {
    color: "bw",
    sides: "single",
    copies: 2,
    paperSize: "A4",
    binding: "staple",
    lamination: false,
    urgent: true,
  });

  // 10 pages * 2 copies * ₹2.00 (200p) = 4000p; staple = 500p * 2 = 1000p; subtotal = 5000p + 2% platform fee (100p) = 5100p
  assert.equal(result.baseAmountPaise, 4000);
  assert.equal(result.bindingAmountPaise, 1000);
  assert.equal(result.urgentFeeAmountPaise, 0);
  assert.equal(result.subtotalPaise, 5000);
  assert.equal(result.platformFeePaise, 100);
  assert.equal(result.totalAmountPaise, 5100);
});

test("GET /api/shops/[shopId] returns SettingsClient fields alongside public shop details", async () => {
  const shopRow = {
    id: SHOP_A_ID,
    name: "Campus Print Hub",
    slug: "campus-print-hub",
    description: "Fast campus printing",
    address: "Main Gate",
    contact_email: "owner@campusprint.in",
    contact_phone: "9876543210",
    latitude: 12.97,
    longitude: 77.59,
    logo_url: "https://example.com/logo.png",
    business_hours: { monday: { open: "09:00", close: "21:00" } },
    status: "active",
    created_at: "2026-01-01T00:00:00.000Z",
    crowd_threshold_medium: 3,
    crowd_threshold_high: 8,
  };

  const shopRoute = loadTsModule("src/app/api/shops/[shopId]/route.ts", {
    "@/lib/supabase/admin": {
      getServiceRoleClient: () => ({
        from(table) {
          const builder = {
            select() { return builder; },
            eq() { return builder; },
            in() { return builder; },
            gte: async () => ({ count: 1 }),
            async single() {
              if (table === "shops") return { data: shopRow, error: null };
              if (table === "shop_payment_settings") return { data: { status: "active" }, error: null };
              if (table === "pricing") {
                return {
                  data: {
                    bw_rate_paise: 100,
                    color_rate_paise: 500,
                    spiral_binding_rate_paise: 3000,
                    hardbound_rate_paise: 15000,
                    lamination_rate_paise: 1000,
                  },
                  error: null,
                };
              }
              return { data: null, error: null };
            },
          };
          return builder;
        },
      }),
    },
    "@/lib/auth/require-shop-owner": {
      requireShopOwner: async () => ({ ok: true, userId: "owner-1" }),
    },
  });

  const req = new Request(`http://localhost/api/shops/${SHOP_A_ID}`);
  const res = await shopRoute.GET(req, { params: Promise.resolve({ shopId: SHOP_A_ID }) });
  const json = await res.json();

  assert.equal(res.status, 200);
  assert.equal(json.contact_email, "owner@campusprint.in");
  assert.equal(json.contact_phone, "9876543210");
  assert.equal(json.logo_url, "https://example.com/logo.png");
  assert.deepEqual(json.business_hours, { monday: { open: "09:00", close: "21:00" } });
  assert.equal(json.phone, "9876543210");
  assert.deepEqual(json.coverImages, ["https://example.com/logo.png"]);
  assert.equal(json.paymentReady, true);
});

test("normalizeProfile maps snake_case database profile fields to camelCase cleanly", () => {
  const { normalizeProfile } = loadTsModule("src/lib/profile/normalize.ts");
  const normalized = normalizeProfile(
    {
      id: "user-1",
      role: "student",
      full_name: "Aarav Sharma",
      phone: "9988776655",
      avatar_url: "https://example.com/avatar.jpg",
      email: null,
    },
    {
      id: "user-1",
      email: "aarav@college.edu",
      user_metadata: { full_name: "Fallback Name", avatar_url: "https://example.com/fb.jpg" },
    }
  );

  assert.equal(normalized.fullName, "Aarav Sharma");
  assert.equal(normalized.avatarUrl, "https://example.com/avatar.jpg");
  assert.equal(normalized.phone, "9988776655");
  assert.equal(normalized.email, "aarav@college.edu");
});
