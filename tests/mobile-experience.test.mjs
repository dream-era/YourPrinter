import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Module from "node:module";
import ts from "typescript";

const ROOT = process.cwd();
const USER_A = "aaaa1111-1111-4111-8111-111111111111";
const USER_OWNER = "bbbb2222-2222-4222-8222-222222222222";
const SHOP_OPEN = "11111111-1111-4111-8111-111111111111";
const SHOP_247 = "22222222-2222-4222-8222-222222222222";
const SHOP_CLOSED = "33333333-3333-4333-8333-333333333333";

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
      if (fs.existsSync(`${target}.tsx`)) return compile(`${target}.tsx`);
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

test("phone auth helper: validates E.164 with India +91 default and translates provider errors", () => {
  const { normalizePhoneToE164, mapPhoneAuthError, DEFAULT_COUNTRY_CODE } = loadTsModule(
    "src/lib/auth/phone.ts"
  );
  assert.equal(DEFAULT_COUNTRY_CODE, "+91");

  const r1 = normalizePhoneToE164("9876543210");
  assert.equal(r1.ok, true);
  assert.equal(r1.e164, "+919876543210");

  const r2 = normalizePhoneToE164("098765-43210", "+91");
  assert.equal(r2.ok, true);
  assert.equal(r2.e164, "+919876543210");

  const rUs = normalizePhoneToE164("4155551212", "+1");
  assert.equal(rUs.ok, true);
  assert.equal(rUs.e164, "+14155551212");

  const badIn = normalizePhoneToE164("1234567890", "+91");
  assert.equal(badIn.ok, false);

  const disabledErr = mapPhoneAuthError("Unsupported phone provider");
  assert.equal(disabledErr.providerDisabled, true);
  assert.match(disabledErr.message, /SMS provider not configured/i);

  const badOtp = mapPhoneAuthError("Token has expired or is invalid");
  assert.equal(badOtp.providerDisabled, false);
  assert.match(badOtp.message, /expired/i);
});

test("POST /api/auth/phone-profile: idempotent profile creation & no role downgrade", async () => {
  const profiles = [
    {
      id: USER_OWNER,
      role: "owner",
      full_name: "Owner Shop",
      phone: "+919999988888",
      avatar_url: null,
    },
  ];
  let currentUser = null;

  const mod = loadTsModule("src/app/api/auth/phone-profile/route.ts", {
    "@/lib/auth/get-authenticated-user": {
      getAuthenticatedUser: async () => currentUser,
    },
    "@/lib/supabase/admin": {
      getServiceRoleClient: () => ({
        from: () => {
          let action = "select";
          let payload = null;
          let eqId = null;
          const chain = {
            select: () => chain,
            insert: (row) => {
              action = "insert";
              payload = row;
              return chain;
            },
            update: (row) => {
              action = "update";
              payload = row;
              return chain;
            },
            eq: (_col, val) => {
              eqId = val;
              return chain;
            },
            maybeSingle: async () => ({
              data: profiles.find((p) => p.id === eqId) ?? null,
              error: null,
            }),
            single: async () => {
              if (action === "insert") {
                profiles.push({ avatar_url: null, ...payload });
                return { data: profiles[profiles.length - 1], error: null };
              }
              if (action === "update") {
                const idx = profiles.findIndex((p) => p.id === eqId);
                profiles[idx] = { ...profiles[idx], ...payload };
                return { data: profiles[idx], error: null };
              }
              return { data: null, error: null };
            },
          };
          return chain;
        },
      }),
    },
  });

  // Unauthenticated rejected
  const unauth = await mod.POST(new Request("http://localhost/api/auth/phone-profile", { method: "POST" }));
  assert.equal(unauth.status, 401);

  // First time student OTP signup creates single student row
  currentUser = { id: USER_A, user_metadata: { phone: "+919876543210" } };
  const createRes = await mod.POST(
    new Request("http://localhost/api/auth/phone-profile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fullName: "Arun Student", phone: "+919876543210", role: "student" }),
    })
  );
  assert.equal(createRes.status, 201);
  const createdJson = await createRes.json();
  assert.equal(createdJson.profile.role, "student");
  assert.equal(profiles.filter((p) => p.id === USER_A).length, 1);

  // Repeat call does not duplicate profile
  const dupRes = await mod.POST(
    new Request("http://localhost/api/auth/phone-profile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fullName: "Arun Student", phone: "+919876543210", role: "student" }),
    })
  );
  assert.equal(dupRes.status, 200);
  assert.equal(profiles.filter((p) => p.id === USER_A).length, 1);

  // Owner logging in via phone as "student" never downgrades existing owner role
  currentUser = { id: USER_OWNER, user_metadata: {} };
  const ownerRes = await mod.POST(
    new Request("http://localhost/api/auth/phone-profile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fullName: "Owner", phone: "+919999988888", role: "student" }),
    })
  );
  assert.equal(ownerRes.status, 200);
  const ownerJson = await ownerRes.json();
  assert.equal(ownerJson.profile.role, "owner");
});

test("Shops discovery API & hours: browse-all without GPS, real hours filters, search, and nav links", async () => {
  const { evaluateBusinessHours } = loadTsModule("src/lib/shops/hours.ts");

  // No business_hours -> null isOpenNow and never fakes hours
  const unset = evaluateBusinessHours(null);
  assert.equal(unset.isOpenNow, null);
  assert.equal(unset.is247, false);
  assert.equal(unset.hoursLabel, "Hours not listed");

  // 24/7 across all 7 days
  const allDays = {};
  for (const d of ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"]) {
    allDays[d] = { open: "00:00", close: "23:59" };
  }
  const alwaysOpen = evaluateBusinessHours(allDays, new Date("2026-12-22T10:00:00+05:30"));
  assert.equal(alwaysOpen.is247, true);
  assert.equal(alwaysOpen.isOpenNow, true);

  // Closed at 22:00 IST when hours are 09:00-18:00
  const daytimeOnly = { tuesday: { open: "09:00", close: "18:00" } };
  const nightCheck = evaluateBusinessHours(daytimeOnly, new Date("2026-12-22T22:00:00+05:30"));
  assert.equal(nightCheck.isOpenNow, false);

  const shopsTable = [
    {
      id: SHOP_OPEN,
      name: "Campus Hub",
      slug: "campus-hub",
      address: "Kalapatti, Coimbatore",
      logo_url: null,
      latitude: 11.09,
      longitude: 77.02,
      business_hours: allDays,
      status: "active",
      crowd_level: "low",
    },
    {
      id: SHOP_247,
      name: "Night Owl Print",
      slug: "night-owl",
      address: "PSG Area, Coimbatore",
      logo_url: null,
      latitude: 11.02,
      longitude: 77.0,
      business_hours: allDays,
      status: "active",
      crowd_level: "high",
    },
    {
      id: SHOP_CLOSED,
      name: "Closed Corner",
      slug: "closed-corner",
      address: "Chennai Anna Nagar",
      logo_url: null,
      latitude: 13.08,
      longitude: 80.28,
      business_hours: { monday: { open: "09:00", close: "09:01" } },
      status: "active",
      crowd_level: "low",
    },
  ];
  const paymentRows = [
    { shop_id: SHOP_OPEN, status: "active", razorpay_key_id: "rzp_test_1" },
    { shop_id: SHOP_247, status: "active", razorpay_key_id: "rzp_test_2" },
    { shop_id: SHOP_CLOSED, status: "active", razorpay_key_id: "rzp_test_3" },
  ];
  const pricingRows = [
    { shop_id: SHOP_OPEN, bw_rate_paise: 150, color_rate_paise: 500, config: {} },
    { shop_id: SHOP_247, bw_rate_paise: 200, color_rate_paise: 600, config: {} },
    { shop_id: SHOP_CLOSED, bw_rate_paise: 100, color_rate_paise: 400, config: {} },
  ];

  const nearbyMod = loadTsModule("src/app/api/shops/nearby/route.ts", {
    "@/lib/supabase/admin": {
      getServiceRoleClient: () => ({
        from: (table) => {
          const rows =
            table === "shop_payment_settings"
              ? paymentRows
              : table === "pricing"
                ? pricingRows
                : shopsTable;
          const result = { data: rows, error: null };
          const chain = {
            select: () => chain,
            eq: () => chain,
            in: () => Promise.resolve(result),
            limit: () => Promise.resolve(result),
            then: (res, rej) => Promise.resolve(result).then(res, rej),
          };
          return chain;
        },
      }),
    },
  });

  // 1. Omitted lat/lng returns all active eligible shops (powers Shops bottom nav tab!)
  const allRes = await nearbyMod.GET(new Request("http://localhost/api/shops/nearby"));
  assert.equal(allRes.status, 200);
  const allJson = await allRes.json();
  assert.equal(allJson.shops.length, 3);
  assert.equal(allJson.total, 3);
  assert.equal(allJson.shops[0].starting_price_paise, 150);
  assert.ok(allJson.shops[0].services.includes("B&W"));

  // 2. Search by city/area matches Chennai shop
  const searchRes = await nearbyMod.GET(new Request("http://localhost/api/shops/nearby?q=Chennai"));
  const searchJson = await searchRes.json();
  assert.equal(searchJson.shops.length, 1);
  assert.equal(searchJson.shops[0].id, SHOP_CLOSED);

  // 3. Quiet filter excludes high-crowd Night Owl shop
  const quietRes = await nearbyMod.GET(new Request("http://localhost/api/shops/nearby?filter=Quiet"));
  const quietJson = await quietRes.json();
  assert.equal(quietJson.shops.some((s) => s.id === SHOP_247), false);

  // 4. Layout & Map structural guards
  const layoutSrc = fs.readFileSync(path.resolve(ROOT, "src/app/customer/layout.tsx"), "utf8");
  assert.match(layoutSrc, /href:\s*"\/customer\/discover"/);
  const mapSrc = fs.readFileSync(path.resolve(ROOT, "src/components/customer/ShopMapCanvas.tsx"), "utf8");
  assert.match(mapSrc, /ResizeObserver/);
  assert.match(mapSrc, /\.resize\(\)/);
  assert.match(mapSrc, /onError/);
});

test("Profile avatar upload pipeline: magic bytes, size limit, user isolation, and removal persistence", async () => {
  const {
    buildAvatarObjectKey,
    detectImageMimeFromMagicBytes,
    MAX_AVATAR_SIZE_BYTES,
  } = loadTsModule("src/lib/storage/avatar.ts");
  const { normalizeProfile } = loadTsModule("src/lib/profile/normalize.ts");

  assert.equal(buildAvatarObjectKey(USER_A), `avatars/${USER_A}/avatar`);
  assert.equal(
    detectImageMimeFromMagicBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])),
    "image/jpeg"
  );
  assert.equal(
    detectImageMimeFromMagicBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])),
    "image/png"
  );
  assert.equal(
    detectImageMimeFromMagicBytes(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0, 0, 0, 0])), // %PDF
    null
  );

  let activeUser = null;
  const deletedKeys = [];
  const savedKeys = [];
  const profilesDb = { [USER_A]: { id: USER_A, role: "student", full_name: "Student A", phone: null, avatar_url: null } };
  let mockedB2Size = 1024;
  let mockedB2Bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);

  const storageMock = {
    getSignedUploadUrl: async (key, mime) => {
      savedKeys.push({ key, mime });
      return `https://s3.mock.b2/${key}`;
    },
    headFile: async () => ({ ContentLength: mockedB2Size }),
    readFileHeaderBytes: async () => mockedB2Bytes,
    deleteFile: async (key) => {
      deletedKeys.push(key);
    },
    getSignedDownloadUrl: async (key) => `https://s3.mock.b2/${key}`,
  };
  const adminMock = {
    getServiceRoleClient: () => ({
      from: () => {
        let updateVal = null;
        let eqId = null;
        const chain = {
          update: (val) => {
            updateVal = val;
            return chain;
          },
          eq: (_c, v) => {
            eqId = v;
            return chain;
          },
          select: () => chain,
          single: async () => {
            profilesDb[eqId] = { ...profilesDb[eqId], ...updateVal };
            return { data: profilesDb[eqId], error: null };
          },
        };
        return chain;
      },
    }),
  };

  const uploadUrlMod = loadTsModule("src/app/api/profile/avatar/upload-url/route.ts", {
    "@/lib/auth/get-authenticated-user": { getAuthenticatedUser: async () => activeUser },
    "@/lib/storage/b2": storageMock,
  });

  // Unauthenticated blocked
  const unauthInit = await uploadUrlMod.POST(
    new Request("http://localhost/api/profile/avatar/upload-url", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mimeType: "image/jpeg", sizeBytes: 1024 }),
    })
  );
  assert.equal(unauthInit.status, 401);

  activeUser = { id: USER_A };
  // Oversized > 5MB rejected
  const bigInit = await uploadUrlMod.POST(
    new Request("http://localhost/api/profile/avatar/upload-url", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mimeType: "image/jpeg", sizeBytes: MAX_AVATAR_SIZE_BYTES + 1 }),
    })
  );
  assert.equal(bigInit.status, 400);

  // SVG rejected
  const svgInit = await uploadUrlMod.POST(
    new Request("http://localhost/api/profile/avatar/upload-url", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mimeType: "image/svg+xml", sizeBytes: 500 }),
    })
  );
  assert.equal(svgInit.status, 400);

  // Valid WEBP accepted & uses single user-scoped key
  const okInit = await uploadUrlMod.POST(
    new Request("http://localhost/api/profile/avatar/upload-url", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mimeType: "image/webp", sizeBytes: 2048 }),
    })
  );
  assert.equal(okInit.status, 200);
  assert.equal(savedKeys[0].key, `avatars/${USER_A}/avatar`);

  // Fake PNG header on complete deletes file from B2 and returns 400
  const completeMod = loadTsModule("src/app/api/profile/avatar/complete/route.ts", {
    "@/lib/auth/get-authenticated-user": { getAuthenticatedUser: async () => activeUser },
    "@/lib/storage/b2": storageMock,
    "@/lib/supabase/admin": adminMock,
  });
  mockedB2Bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0, 0, 0, 0, 0, 0, 0, 0]);
  const badMagicRes = await completeMod.POST(
    new Request("http://localhost/api/profile/avatar/complete", { method: "POST" })
  );
  assert.equal(badMagicRes.status, 400);
  assert.equal(deletedKeys.includes(`avatars/${USER_A}/avatar`), true);

  // Valid JPEG magic bytes saves avatar_url cleanly
  mockedB2Bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const okCompleteRes = await completeMod.POST(
    new Request("http://localhost/api/profile/avatar/complete", { method: "POST" })
  );
  assert.equal(okCompleteRes.status, 200);
  const okCompleteJson = await okCompleteRes.json();
  assert.match(okCompleteJson.avatarUrl, new RegExp(`^/api/profile/avatar\\?uid=${USER_A}&v=`));

  // DELETE clears DB + B2, and normalizeProfile does not resurrect old OAuth avatar
  const avatarRouteMod = loadTsModule("src/app/api/profile/avatar/route.ts", {
    "@/lib/auth/get-authenticated-user": { getAuthenticatedUser: async () => activeUser },
    "@/lib/storage/b2": storageMock,
    "@/lib/supabase/admin": adminMock,
  });
  const delRes = await avatarRouteMod.DELETE(
    new Request("http://localhost/api/profile/avatar", { method: "DELETE" })
  );
  assert.equal(delRes.status, 200);
  const delJson = await delRes.json();
  assert.equal(delJson.profile.avatar_url, null);

  const normalizedAfterDelete = normalizeProfile(delJson.profile, {
    user_metadata: { avatar_url: "https://lh3.googleusercontent.com/old-google-pic" },
  });
  assert.equal(normalizedAfterDelete.avatarUrl, "");
});
