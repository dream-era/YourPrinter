import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import Module from "node:module";
import ts from "typescript";
import AdmZip from "adm-zip";
import { PDFDocument } from "pdf-lib";

const ROOT = process.cwd();
const STUDENT_1_ID = "11111111-1111-4111-8111-111111111111";
const STUDENT_2_ID = "22222222-2222-4222-8222-222222222222";
const OWNER_ID = "33333333-3333-4333-8333-333333333333";
const SHOP_A_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const KEY_SECRET = "rzp_test_secret_shop_a_12345";

process.env.ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

async function makePdfBuffer(pages) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage();
  return Buffer.from(await doc.save());
}

function makeDocxBuffer(wordsCount) {
  const zip = new AdmZip();
  const words = Array.from({ length: wordsCount }, (_, i) => `word${i}`).join(" ");
  zip.addFile(
    "word/document.xml",
    Buffer.from(
      `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${words}</w:t></w:r></w:p></w:body></w:document>`
    )
  );
  return zip.toBuffer();
}

function makePptxBuffer(slideCount) {
  const zip = new AdmZip();
  zip.addFile("ppt/presentation.xml", Buffer.from("<p:presentation/>"));
  for (let i = 1; i <= slideCount; i++) {
    zip.addFile(`ppt/slides/slide${i}.xml`, Buffer.from("<p:sld/>"));
  }
  return zip.toBuffer();
}

function createP0Harness() {
  const encMod = (() => {
    const abs = path.resolve(ROOT, "src/lib/security/encryption.ts");
    const m = new Module(abs);
    const { outputText } = ts.transpileModule(fs.readFileSync(abs, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    });
    m._compile(outputText, abs);
    return m.exports;
  })();

  const encSecret = encMod.encryptSecret(KEY_SECRET);

  const db = {
    profiles: [
      { id: STUDENT_1_ID, role: "student", full_name: "Student One", phone: "9876543210", avatar_url: null },
      { id: STUDENT_2_ID, role: "student", full_name: "Student Two", phone: null, avatar_url: null },
      { id: OWNER_ID, role: "owner", full_name: "Owner One", phone: "9999988888", avatar_url: null },
    ],
    shops: [{ id: SHOP_A_ID, owner_id: OWNER_ID, name: "Campus Shop", status: "active", autoprint_enabled: false }],
    shop_staff: [],
    shop_payment_settings: [
      {
        shop_id: SHOP_A_ID,
        status: "active",
        mode: "test",
        razorpay_key_id: "rzp_test_shopA_1234",
        razorpay_key_secret_enc: encSecret.ciphertext,
        razorpay_key_secret_iv: encSecret.iv,
        razorpay_key_secret_tag: encSecret.authTag,
        razorpay_webhook_secret_enc: null,
        razorpay_webhook_secret_iv: null,
        razorpay_webhook_secret_tag: null,
        commission_bps: 1000,
      },
    ],
    pricing: [],
    documents: [],
    orders: [],
    refunds: [],
    disputes: [],
    order_status_history: [],
    platform_commission_ledger: [],
    notifications: [],
    print_jobs: [],
  };

  const b2Objects = new Map();
  let currentUser = { id: STUDENT_1_ID, email: "student1@test.local", app_metadata: {}, user_metadata: {} };
  let headerBytesOverride = undefined;
  let razorpayFetchPaymentOverride = null;
  let razorpayRefundCalls = 0;
  let razorpayRefundDelayMs = 0;
  let razorpayRefundThrow = null;
  let simulateMissingReserveRpc = true;
  let forceOrdersUpdateError = false;
  let profileSelectSawInvalidColumn = null;

  function makeBuilder(table) {
    const ops = [];
    let action = "select";
    let payload = null;
    let selectedCols = "*";

    const matchRows = () =>
      (db[table] || []).filter((r) =>
        ops.every(([op, col, val]) => {
          if (op === "eq") return r[col] === val;
          if (op === "in") return Array.isArray(val) && val.includes(r[col]);
          if (op === "neq") return r[col] !== val;
          return true;
        })
      );

    const run = () => {
      if (table === "profiles" && typeof selectedCols === "string") {
        const forbiddenCols = ["college_name", "student_id_number", "college", "email"];
        for (const c of forbiddenCols) {
          if (selectedCols.includes(c)) {
            profileSelectSawInvalidColumn = c;
            return { data: null, error: { code: "42703", message: `column profiles.${c} does not exist` } };
          }
        }
      }
      if (action === "insert") {
        const rows = (Array.isArray(payload) ? payload : [payload]).map((r) => ({
          id: r.id || crypto.randomUUID(),
          created_at: new Date().toISOString(),
          refund_status: table === "orders" ? "none" : undefined,
          refunded_amount_paise: table === "orders" ? 0 : undefined,
          ...r,
        }));
        if (table === "refunds") {
          for (const r of rows) {
            if (
              r.status === "processing" &&
              db.refunds.some((x) => x.order_id === r.order_id && x.status === "processing")
            ) {
              return {
                data: null,
                error: { code: "23505", message: "duplicate key value violates unique constraint uq_refunds_one_processing_per_order" },
              };
            }
          }
        }
        db[table].push(...rows);
        return { data: rows.map((r) => ({ ...r })), error: null };
      }
      if (action === "update") {
        if (table === "orders" && forceOrdersUpdateError) {
          return { data: null, error: { message: "Simulated orders update DB failure" } };
        }
        const matched = matchRows();
        for (const r of matched) Object.assign(r, payload);
        return { data: matched.map((r) => ({ ...r })), error: null };
      }
      if (action === "delete") {
        const matched = new Set(matchRows());
        db[table] = (db[table] || []).filter((r) => !matched.has(r));
        return { data: [], error: null };
      }
      return { data: matchRows().map((r) => ({ ...r })), error: null };
    };

    const builder = {
      select(cols = "*") {
        if (typeof cols === "string" && action === "select") selectedCols = cols;
        return builder;
      },
      insert(v) { action = "insert"; payload = v; return builder; },
      update(v) { action = "update"; payload = v; return builder; },
      delete() { action = "delete"; return builder; },
      eq(c, v) { ops.push(["eq", c, v]); return builder; },
      neq(c, v) { ops.push(["neq", c, v]); return builder; },
      in(c, v) { ops.push(["in", c, v]); return builder; },
      limit() { return builder; },
      maybeSingle() {
        const r = run();
        if (r.error) return Promise.resolve({ data: null, error: r.error });
        return Promise.resolve({ data: r.data?.[0] ?? null, error: null });
      },
      single() {
        const r = run();
        if (r.error) return Promise.resolve({ data: null, error: r.error });
        if (!r.data?.length) return Promise.resolve({ data: null, error: { code: "PGRST116", message: "No rows" } });
        return Promise.resolve({ data: r.data[0], error: null });
      },
      then(res, rej) {
        return Promise.resolve(run()).then(res, rej);
      },
    };
    return builder;
  }

  const fakeAdmin = {
    from: (t) => makeBuilder(t),
    rpc: async (name) => {
      if (name === "reserve_order_refund" && simulateMissingReserveRpc) {
        return { data: null, error: { code: "PGRST202", message: "Missing RPC" } };
      }
      return { data: null, error: { code: "PGRST202", message: "Unknown RPC" } };
    },
    auth: {
      admin: {
        getUserById: async (uid) => ({ data: { user: { id: uid, email: `${uid}@test.local` } }, error: null }),
      },
    },
  };

  class MockRazorpay {
    constructor() {
      this.orders = {
        create: async ({ amount }) => ({ id: `order_rzp_${crypto.randomUUID().slice(0, 8)}`, amount, currency: "INR" }),
      };
      this.payments = {
        fetch: async (paymentId) => {
          if (razorpayFetchPaymentOverride) {
            return razorpayFetchPaymentOverride(paymentId);
          }
          return {
            id: paymentId,
            entity: "payment",
            status: "captured",
            currency: "INR",
            amount: 500,
            order_id: "order_rzp_1",
          };
        },
        refund: async (_paymentId, { amount }) => {
          razorpayRefundCalls += 1;
          if (razorpayRefundDelayMs > 0) {
            await new Promise((r) => setTimeout(r, razorpayRefundDelayMs));
          }
          if (razorpayRefundThrow) {
            throw razorpayRefundThrow;
          }
          return { id: `rfnd_${razorpayRefundCalls}`, amount, status: "processed" };
        },
      };
    }
  }

  function loadTsModule(relPath, extraMocks = {}) {
    const absPath = path.resolve(ROOT, relPath);
    const cache = new Map();
    const compile = (filePath) => {
      if (cache.has(filePath)) return cache.get(filePath).exports;
      const mod = new Module(filePath);
      mod.filename = filePath;
      mod.paths = Module._nodeModulePaths(path.dirname(filePath));
      cache.set(filePath, mod);
      const { outputText } = ts.transpileModule(fs.readFileSync(filePath, "utf8"), {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          esModuleInterop: true,
          jsx: ts.JsxEmit.ReactJSX,
        },
      });
      mod._compile(outputText, filePath);
      return mod.exports;
    };

    const mocks = {
      "server-only": {},
      "next/server": {
        NextResponse: Object.assign(
          class MockResp extends Response {
            static json(body, init) {
              return Response.json(body, init);
            }
            static redirect(url, status = 307) {
              return new Response(null, { status, headers: { location: String(url) } });
            }
          },
          {}
        ),
      },
      "next/navigation": {
        redirect: (target) => {
          const e = new Error(`REDIRECT:${target}`);
          e.redirectTo = target;
          throw e;
        },
      },
      razorpay: MockRazorpay,
      "@/lib/supabase/admin": { getServiceRoleClient: () => fakeAdmin },
      "@/lib/supabase/server": {
        getServiceRoleClient: () => fakeAdmin,
        createClient: async () => ({
          ...fakeAdmin,
          auth: {
            getUser: async () => ({ data: { user: currentUser }, error: null }),
          },
        }),
      },
      "@/lib/auth/get-authenticated-user": { getAuthenticatedUser: async () => currentUser },
      "@/lib/security/rate-limit": {
        checkRateLimit: async () => ({ allowed: true }),
        getStandardLimiter: () => null,
        getStrictLimiter: () => null,
      },
      "@/lib/notifications/create": {
        createNotification: async () => {},
        notifyShopTeam: async () => {},
      },
      "@/lib/storage/b2": {
        DOWNLOAD_URL_EXPIRY_SECONDS: 300,
        buildObjectKey: (shopId, docId, name) => `shops/${shopId}/docs/${docId}/${name}`,
        getSignedUploadUrl: async (key) => `https://b2.test/${key}`,
        getSignedDownloadUrl: async (key) => `https://b2.test/download/${key}`,
        exists: async (key) => b2Objects.has(key),
        headFile: async (key) => (b2Objects.has(key) ? { ContentLength: b2Objects.get(key).length } : null),
        readFileHeaderBytes: async (key, n = 16) => {
          if (headerBytesOverride !== undefined) return headerBytesOverride;
          const b = b2Objects.get(key);
          return b ? new Uint8Array(b.subarray(0, n)) : null;
        },
        readFileBuffer: async (key) => {
          const b = b2Objects.get(key);
          if (!b) throw new Error("Missing object");
          return b;
        },
        deleteFile: async (key) => {
          b2Objects.delete(key);
        },
      },
      ...extraMocks,
    };

    const orig = Module._load;
    Module._load = function (request, parent, isMain) {
      if (Object.prototype.hasOwnProperty.call(mocks, request)) return mocks[request];
      if (request.startsWith("@/")) {
        const target = path.resolve(ROOT, "src", request.slice(2));
        if (fs.existsSync(`${target}.ts`)) return compile(`${target}.ts`);
        if (fs.existsSync(`${target}.tsx`)) return compile(`${target}.tsx`);
        if (fs.existsSync(path.join(target, "index.ts"))) return compile(path.join(target, "index.ts"));
      }
      if ((request.startsWith("./") || request.startsWith("../")) && parent?.filename) {
        const target = path.resolve(path.dirname(parent.filename), request);
        if (fs.existsSync(`${target}.ts`)) return compile(`${target}.ts`);
        if (fs.existsSync(`${target}.tsx`)) return compile(`${target}.tsx`);
      }
      return orig.call(this, request, parent, isMain);
    };

    try {
      return compile(absPath);
    } finally {
      Module._load = orig;
    }
  }

  return {
    db,
    b2Objects,
    setUser: (u) => { currentUser = u; },
    setHeaderBytesOverride: (v) => { headerBytesOverride = v; },
    setRazorpayFetchPaymentOverride: (fn) => { razorpayFetchPaymentOverride = fn; },
    setRazorpayRefundDelayMs: (ms) => { razorpayRefundDelayMs = ms; },
    setRazorpayRefundThrow: (err) => { razorpayRefundThrow = err; },
    setForceOrdersUpdateError: (v) => { forceOrdersUpdateError = v; },
    getRazorpayRefundCalls: () => razorpayRefundCalls,
    getProfileSelectInvalidColumn: () => profileSelectSawInvalidColumn,
    signPayment: (rzpOrderId, rzpPaymentId) =>
      crypto.createHmac("sha256", KEY_SECRET).update(`${rzpOrderId}|${rzpPaymentId}`).digest("hex"),
    loadTsModule,
  };
}

test("P0.1 & P0.2: Tampered client pageCount is ignored; server extracts PDF/DOCX/PPTX page counts, fails closed on null header, and rejects corrupt files", async () => {
  const h = createP0Harness();
  const uploadUrlRoute = h.loadTsModule("src/app/api/documents/upload-url/route.ts");
  const processRoute = h.loadTsModule("src/app/api/documents/[documentId]/process/route.ts");
  const calcRoute = h.loadTsModule("src/app/api/pricing/calculate/route.ts");

  h.db.pricing.push({ shop_id: SHOP_A_ID, bw_rate_paise: 100, color_rate_paise: 500, staple_rate_paise: 0, spiral_binding_rate_paise: 3000, hardbound_rate_paise: 15000, lamination_rate_paise: 1000, urgent_fee_percent: 0 });

  // 1) Client uploads a real 5-page PDF while maliciously claiming pageCount: 1
  const pdf5 = await makePdfBuffer(5);
  const upRes = await uploadUrlRoute.POST(
    new Request("http://localhost/api/documents/upload-url", {
      method: "POST",
      body: JSON.stringify({
        fileName: "thesis.pdf",
        fileType: "application/pdf",
        fileSize: pdf5.length,
        shopId: SHOP_A_ID,
        pageCount: 1, // tampered!
      }),
    })
  );
  assert.equal(upRes.status, 200);
  const { documentId, path: storagePath } = await upRes.json();

  // page_count must remain null until verified on /process
  assert.equal(h.db.documents.find((d) => d.id === documentId).page_count, null);

  // Pricing must reject unverified document before /process completes
  const preProcessPrice = await calcRoute.POST(
    new Request("http://localhost/api/pricing/calculate", {
      method: "POST",
      body: JSON.stringify({
        shopId: SHOP_A_ID,
        documentId,
        printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none", lamination: false },
      }),
    })
  );
  assert.equal(preProcessPrice.status, 400);

  // B2 header read returning null must FAIL CLOSED with 503 (never mark ready)
  h.b2Objects.set(storagePath, pdf5);
  h.setHeaderBytesOverride(null);
  const nullHdrRes = await processRoute.POST(
    new Request(`http://localhost/api/documents/${documentId}/process`, { method: "POST" }),
    { params: Promise.resolve({ documentId }) }
  );
  assert.equal(nullHdrRes.status, 503);
  assert.equal(h.db.documents.find((d) => d.id === documentId).status, "processing");

  // Restore real header check -> extracts 5 pages accurately and bills 500p (5 * ₹1.00)
  h.setHeaderBytesOverride(undefined);
  const okProc = await processRoute.POST(
    new Request(`http://localhost/api/documents/${documentId}/process`, { method: "POST" }),
    { params: Promise.resolve({ documentId }) }
  );
  assert.equal(okProc.status, 200);
  const okProcJson = await okProc.json();
  assert.equal(okProcJson.document.page_count, 5);
  assert.equal(okProcJson.pageCountIsEstimate, false);

  const priceRes = await calcRoute.POST(
    new Request("http://localhost/api/pricing/calculate", {
      method: "POST",
      body: JSON.stringify({
        shopId: SHOP_A_ID,
        documentId,
        printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none", lamination: false },
      }),
    })
  );
  assert.equal(priceRes.status, 200);
  assert.equal((await priceRes.json()).totalAmountPaise, 500);

  // 2) Multi-page DOCX (~1200 words -> 3 estimated pages) & PPTX (6 slides)
  const docxBuf = makeDocxBuffer(1200);
  const docxUp = await (
    await uploadUrlRoute.POST(
      new Request("http://localhost/api/documents/upload-url", {
        method: "POST",
        body: JSON.stringify({
          fileName: "essay.docx",
          fileType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          fileSize: docxBuf.length,
          shopId: SHOP_A_ID,
        }),
      })
    )
  ).json();
  h.b2Objects.set(docxUp.path, docxBuf);
  const docxProc = await (
    await processRoute.POST(
      new Request(`http://localhost/api/documents/${docxUp.documentId}/process`, { method: "POST" }),
      { params: Promise.resolve({ documentId: docxUp.documentId }) }
    )
  ).json();
  assert.equal(docxProc.document.page_count, 3);
  assert.equal(docxProc.pageCountIsEstimate, true);

  const pptxBuf = makePptxBuffer(6);
  const pptxUp = await (
    await uploadUrlRoute.POST(
      new Request("http://localhost/api/documents/upload-url", {
        method: "POST",
        body: JSON.stringify({
          fileName: "deck.pptx",
          fileType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
          fileSize: pptxBuf.length,
          shopId: SHOP_A_ID,
        }),
      })
    )
  ).json();
  h.b2Objects.set(pptxUp.path, pptxBuf);
  const pptxProc = await (
    await processRoute.POST(
      new Request(`http://localhost/api/documents/${pptxUp.documentId}/process`, { method: "POST" }),
      { params: Promise.resolve({ documentId: pptxUp.documentId }) }
    )
  ).json();
  assert.equal(pptxProc.document.page_count, 6);

  // 3) Corrupted PDF -> rejected 422 and deleted from B2
  const corruptPdf = Buffer.from("%PDF-1.7\ncorrupted garbage bytes without xref or trailer");
  const badUp = await (
    await uploadUrlRoute.POST(
      new Request("http://localhost/api/documents/upload-url", {
        method: "POST",
        body: JSON.stringify({
          fileName: "broken.pdf",
          fileType: "application/pdf",
          fileSize: corruptPdf.length,
          shopId: SHOP_A_ID,
        }),
      })
    )
  ).json();
  h.b2Objects.set(badUp.path, corruptPdf);
  const badProcRes = await processRoute.POST(
    new Request(`http://localhost/api/documents/${badUp.documentId}/process`, { method: "POST" }),
    { params: Promise.resolve({ documentId: badUp.documentId }) }
  );
  assert.equal(badProcRes.status, 422);
  assert.equal(h.b2Objects.has(badUp.path), false);
  assert.equal(h.db.documents.find((d) => d.id === badUp.documentId).status, "failed");
});

test("P0.3: Unauthorized document download, pricing IDOR, and storage RLS migration checks", async () => {
  const h = createP0Harness();
  const docId = crypto.randomUUID();
  h.db.documents.push({
    id: docId,
    uploaded_by: STUDENT_1_ID,
    shop_id: SHOP_A_ID,
    storage_path: `shops/${SHOP_A_ID}/docs/${docId}/secret.pdf`,
    storage_provider: "backblaze",
    original_filename: "secret.pdf",
    mime_type: "application/pdf",
    page_count: 10,
    status: "ready",
  });
  h.db.pricing.push({ shop_id: SHOP_A_ID, bw_rate_paise: 100, color_rate_paise: 500 });

  const downloadRoute = h.loadTsModule("src/app/api/documents/[documentId]/download-url/route.ts", {
    "@/lib/auth/require-shop-access": {
      requireShopPermission: async () => ({ ok: false, status: 403, error: "Forbidden" }),
    },
  });
  const calcRoute = h.loadTsModule("src/app/api/pricing/calculate/route.ts", {
    "@/lib/auth/require-shop-access": {
      requireShopPermission: async () => ({ ok: false, status: 403, error: "Forbidden" }),
    },
  });

  h.setUser({ id: STUDENT_2_ID });
  const dlRes = await downloadRoute.GET(
    new Request(`http://localhost/api/documents/${docId}/download-url`),
    { params: Promise.resolve({ documentId: docId }) }
  );
  assert.equal(dlRes.status, 404);

  const idorCalcRes = await calcRoute.POST(
    new Request("http://localhost/api/pricing/calculate", {
      method: "POST",
      body: JSON.stringify({
        shopId: SHOP_A_ID,
        documentId: docId,
        printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none", lamination: false },
      }),
    })
  );
  assert.equal(idorCalcRes.status, 403);

  const sql0035 = fs.readFileSync(
    path.join(ROOT, "supabase/migrations/0035_p0_security_and_refund_locks.sql"),
    "utf8"
  );
  assert.match(sql0035, /drop policy if exists "Shop staff can read order attachments"/i);
  assert.match(sql0035, /to authenticated/i);
});

test("P0.4 & P0.5: Profile SSR avoids nonexistent columns and Role Escalation is blocked across API, OAuth callback, and SQL", async () => {
  const h = createP0Harness();
  let renderedProps = null;

  const ProfilePageMod = h.loadTsModule("src/app/customer/profile/page.tsx", {
    "@/components/customer/ProfileClient": {
      default: (props) => {
        renderedProps = props;
        return null;
      },
    },
  });

  h.setUser({ id: STUDENT_1_ID, email: "student1@test.local" });
  const el = await ProfilePageMod.default();
  const resolvedProps = renderedProps || el?.props;
  assert.equal(h.getProfileSelectInvalidColumn(), null);
  assert.equal(resolvedProps.initialUser.fullName, "Student One");
  assert.equal(resolvedProps.initialUser.phone, "9876543210");
  assert.equal(resolvedProps.initialUser.role, "student");

  const profileRoute = h.loadTsModule("src/app/api/profile/route.ts");
  // Self-assigning role=owner on POST /api/profile without owning a shop is rejected 403
  h.setUser({ id: "44444444-4444-4444-8444-444444444444" });
  const escalatePost = await profileRoute.POST(
    new Request("http://localhost/api/profile", {
      method: "POST",
      body: JSON.stringify({ fullName: "Attacker", role: "owner" }),
    })
  );
  assert.equal(escalatePost.status, 403);

  // PATCH /api/profile ignores role in payload
  h.setUser({ id: STUDENT_1_ID });
  const patchRes = await profileRoute.PATCH(
    new Request("http://localhost/api/profile", {
      method: "PATCH",
      body: JSON.stringify({ fullName: "Student Updated", role: "admin" }),
    })
  );
  assert.equal(patchRes.status, 200);
  assert.equal(h.db.profiles.find((p) => p.id === STUDENT_1_ID).role, "student");

  // OAuth callback rejects forged auth_role=staff/admin cookie & ignores untrusted user_metadata.role
  h.setUser({
    id: "55555555-5555-4555-8555-555555555555",
    email: "forged@test.local",
    app_metadata: {},
    user_metadata: { role: "owner", full_name: "Forged" },
  });
  const callbackMod = h.loadTsModule("src/app/auth/callback/route.ts", {
    "next/headers": {
      cookies: async () => ({
        get: (k) => (k === "auth_role" ? { value: "staff" } : undefined),
      }),
    },
    "@/lib/supabase/server": {
      createClient: async () => ({
        auth: {
          exchangeCodeForSession: async () => ({
            data: {
              user: {
                id: "55555555-5555-4555-8555-555555555555",
                email: "forged@test.local",
                app_metadata: {},
                user_metadata: { role: "owner", full_name: "Forged" },
              },
            },
            error: null,
          }),
          signOut: async () => ({ error: null }),
        },
        from: () => ({
          select: () => ({ eq: () => ({ single: async () => ({ data: null, error: { code: "PGRST116" } }) }) }),
        }),
      }),
    },
  });
  const cbRes = await callbackMod.GET(new Request("https://your-printer5.vercel.app/auth/callback?code=c1"));
  assert.match(cbRes.headers.get("location"), /error=missing_login_role/);

  const sql0035 = fs.readFileSync(
    path.join(ROOT, "supabase/migrations/0035_p0_security_and_refund_locks.sql"),
    "utf8"
  );
  assert.match(sql0035, /prevent_profile_role_self_escalation/);
  assert.match(sql0035, /role is not distinct from/);
});

test("P0.6, P0.7 & P0.8: Payment verify enforces captured status, exact amount/currency, and prevents conflicting replay", async () => {
  const h = createP0Harness();
  const orderId = crypto.randomUUID();
  h.db.orders.push({
    id: orderId,
    shop_id: SHOP_A_ID,
    student_id: STUDENT_1_ID,
    document_id: crypto.randomUUID(),
    status: "pending_payment",
    amount_paise: 1500,
    razorpay_order_id: "order_rzp_live_1",
    razorpay_payment_id: null,
    print_options: { copies: 1 },
  });

  const verifyRoute = h.loadTsModule("src/app/api/payments/verify/route.ts", {
    "@/lib/async/after": { runAfter: async () => {} },
  });
  const sig = h.signPayment("order_rzp_live_1", "pay_1");

  // Uncaptured ('authorized') payment MUST fail 402 and NEVER mark order accepted
  h.setRazorpayFetchPaymentOverride(async (id) => ({
    id,
    status: "authorized",
    currency: "INR",
    amount: 1500,
    order_id: "order_rzp_live_1",
  }));
  const authRes = await verifyRoute.POST(
    new Request("http://localhost/api/payments/verify", {
      method: "POST",
      body: JSON.stringify({ orderId, razorpayOrderId: "order_rzp_live_1", razorpayPaymentId: "pay_1", razorpaySignature: sig }),
    })
  );
  assert.equal(authRes.status, 402);
  assert.equal(h.db.orders[0].status, "pending_payment");

  // Underpaid captured payment MUST fail 400
  h.setRazorpayFetchPaymentOverride(async (id) => ({
    id,
    status: "captured",
    currency: "INR",
    amount: 100,
    order_id: "order_rzp_live_1",
  }));
  const amtRes = await verifyRoute.POST(
    new Request("http://localhost/api/payments/verify", {
      method: "POST",
      body: JSON.stringify({ orderId, razorpayOrderId: "order_rzp_live_1", razorpayPaymentId: "pay_1", razorpaySignature: sig }),
    })
  );
  assert.equal(amtRes.status, 400);
  assert.equal(h.db.orders[0].status, "pending_payment");

  // Non-INR currency MUST fail 400
  h.setRazorpayFetchPaymentOverride(async (id) => ({
    id,
    status: "captured",
    currency: "USD",
    amount: 1500,
    order_id: "order_rzp_live_1",
  }));
  const currRes = await verifyRoute.POST(
    new Request("http://localhost/api/payments/verify", {
      method: "POST",
      body: JSON.stringify({ orderId, razorpayOrderId: "order_rzp_live_1", razorpayPaymentId: "pay_1", razorpaySignature: sig }),
    })
  );
  assert.equal(currRes.status, 400);

  // Captured + exact INR 1500 succeeds once
  h.setRazorpayFetchPaymentOverride(async (id) => ({
    id,
    status: "captured",
    currency: "INR",
    amount: 1500,
    order_id: "order_rzp_live_1",
  }));
  const okRes = await verifyRoute.POST(
    new Request("http://localhost/api/payments/verify", {
      method: "POST",
      body: JSON.stringify({ orderId, razorpayOrderId: "order_rzp_live_1", razorpayPaymentId: "pay_1", razorpaySignature: sig }),
    })
  );
  assert.equal(okRes.status, 200);
  assert.equal(h.db.orders[0].status, "accepted");
  assert.equal(h.db.platform_commission_ledger.length, 1);

  // Duplicate verify with SAME paymentId returns idempotent alreadyProcessed=true
  const dupSame = await verifyRoute.POST(
    new Request("http://localhost/api/payments/verify", {
      method: "POST",
      body: JSON.stringify({ orderId, razorpayOrderId: "order_rzp_live_1", razorpayPaymentId: "pay_1", razorpaySignature: sig }),
    })
  );
  assert.equal(dupSame.status, 200);
  assert.equal((await dupSame.json()).alreadyProcessed, true);

  // Duplicate verify with DIFFERENT paymentId rejects 409
  const diffSig = h.signPayment("order_rzp_live_1", "pay_other");
  const dupDiff = await verifyRoute.POST(
    new Request("http://localhost/api/payments/verify", {
      method: "POST",
      body: JSON.stringify({ orderId, razorpayOrderId: "order_rzp_live_1", razorpayPaymentId: "pay_other", razorpaySignature: diffSig }),
    })
  );
  assert.equal(dupDiff.status, 409);

  // Disabled shop payment settings returns 422 cleanly (not 500)
  h.db.orders[0].status = "pending_payment";
  h.db.shop_payment_settings[0].status = "failed";
  const disabledShopRes = await verifyRoute.POST(
    new Request("http://localhost/api/payments/verify", {
      method: "POST",
      body: JSON.stringify({ orderId, razorpayOrderId: "order_rzp_live_1", razorpayPaymentId: "pay_1", razorpaySignature: sig }),
    })
  );
  assert.equal(disabledShopRes.status, 422);
});

test("P0.9: Concurrent refund requests cannot double-refund and DB update failures are never swallowed", async () => {
  const h = createP0Harness();
  const orderId = crypto.randomUUID();
  h.db.orders.push({
    id: orderId,
    shop_id: SHOP_A_ID,
    student_id: STUDENT_1_ID,
    status: "accepted",
    amount_paise: 1000,
    refunded_amount_paise: 0,
    refund_status: "none",
    razorpay_payment_id: "pay_refund_race_1",
  });

  const refundRoute = h.loadTsModule("src/app/api/orders/[orderId]/refund/route.ts", {
    "@/lib/auth/require-shop-access": {
      requireShopPermission: async () => ({ ok: true, userId: OWNER_ID, role: "owner", authType: "supabase" }),
    },
  });

  h.setRazorpayRefundDelayMs(30);
  const [res1, res2] = await Promise.all([
    refundRoute.POST(
      new Request(`http://localhost/api/orders/${orderId}/refund`, {
        method: "POST",
        body: JSON.stringify({ amountPaise: 600, reason: "Partial 1" }),
      }),
      { params: Promise.resolve({ orderId }) }
    ),
    refundRoute.POST(
      new Request(`http://localhost/api/orders/${orderId}/refund`, {
        method: "POST",
        body: JSON.stringify({ amountPaise: 600, reason: "Partial 2 exceeding remaining" }),
      }),
      { params: Promise.resolve({ orderId }) }
    ),
  ]);

  const statuses = [res1.status, res2.status].sort();
  assert.deepEqual(statuses, [200, 400]); // 1st succeeds (600p refunded -> 400p remains), 2nd serialized & rejected 400
  assert.equal(h.getRazorpayRefundCalls(), 1);
  assert.equal(h.db.orders[0].refunded_amount_paise, 600);

  // Remaining 400p can still be partially/completely refunded once
  h.setRazorpayRefundDelayMs(0);
  const res3 = await refundRoute.POST(
    new Request(`http://localhost/api/orders/${orderId}/refund`, {
      method: "POST",
      body: JSON.stringify({ amountPaise: 400, reason: "Final remaining" }),
    }),
    { params: Promise.resolve({ orderId }) }
  );
  assert.equal(res3.status, 200);
  assert.equal(h.db.orders[0].refunded_amount_paise, 1000);
  assert.equal(h.db.orders[0].refund_status, "full");

  // DB failure after refund is reported cleanly as 500 instead of silent 200
  const orderErrId = crypto.randomUUID();
  h.db.orders.push({
    id: orderErrId,
    shop_id: SHOP_A_ID,
    student_id: STUDENT_1_ID,
    status: "accepted",
    amount_paise: 500,
    refunded_amount_paise: 0,
    refund_status: "none",
    razorpay_payment_id: "pay_db_err",
  });
  h.setForceOrdersUpdateError(true);
  const dbFailRes = await refundRoute.POST(
    new Request(`http://localhost/api/orders/${orderErrId}/refund`, {
      method: "POST",
      body: JSON.stringify({ fullRefund: true, reason: "Order DB failure probe" }),
    }),
    { params: Promise.resolve({ orderId: orderErrId }) }
  );
  assert.equal(dbFailRes.status, 500);
});

test("P0.10 & P0.11: Pricing rejects invalid paperSize ('letter'), disabled services, disabled urgent requests, minOrder, and maxPages", async () => {
  const h = createP0Harness();
  const docId = crypto.randomUUID();
  h.db.documents.push({
    id: docId,
    uploaded_by: STUDENT_1_ID,
    shop_id: SHOP_A_ID,
    page_count: 15,
    status: "ready",
  });
  h.db.pricing.push({
    shop_id: SHOP_A_ID,
    bw_rate_paise: 100,
    color_rate_paise: 500,
    staple_rate_paise: 0,
    spiral_binding_rate_paise: 0,
    hardbound_rate_paise: 0,
    lamination_rate_paise: 0,
    urgent_fee_percent: 0,
    config: {
      rules: {
        minOrder: "25.00",
        maxFile: "50",
        maxPages: "10",
        acceptColor: false,
        acceptBinding: false,
        acceptLam: false,
      },
      services: {
        standard: { bw: true, color: false, singleSide: true, doubleSide: false, a4: true, a3: false, standardQuality: true, highQuality: false, portrait: true, landscape: false },
        binding: {
          spiral: { enabled: false, plasticEnabled: false, plasticPrice: "30.00", metalEnabled: false, metalPrice: "50.00" },
          soft: { enabled: false, types: [], price: "30.00" },
          hard: { enabled: false, types: [], price: "150.00" },
        },
        additional: {
          lamination: { enabled: false, a4Enabled: false, a4Price: "10.00", a3Enabled: false, a3Price: "20.00" },
          passportPhoto: { enabled: false, dimensions: ["35 × 45 mm"], glossyEnabled: false, matteEnabled: false, packages: [{ label: "4 Photos", count: 4, price: "30.00" }] },
          transparentCover: { enabled: false, price: "5.00" },
          pageNumbering: { enabled: false, pricingMode: "per_document", price: "0.00" },
        },
        extras: {
          urgent: { enabled: false, mode: "percent", percent: "20", fixedPrice: "20.00" },
          highQuality: { enabled: false, price: "0.00" },
        },
      },
    },
  });

  const { calculateOrderPrice } = h.loadTsModule("src/lib/pricing/calculate.ts");
  const { printOptionsSchema } = h.loadTsModule("src/lib/validations/payment.ts");
  const calcRoute = h.loadTsModule("src/app/api/pricing/calculate/route.ts");

  // Unsupported paperSize ("letter") rejected both by Zod schema & calculateOrderPrice
  assert.equal(
    printOptionsSchema.safeParse({ color: "bw", sides: "single", copies: 1, paperSize: "letter" }).success,
    false
  );
  const letterApi = await calcRoute.POST(
    new Request("http://localhost/api/pricing/calculate", {
      method: "POST",
      body: JSON.stringify({ shopId: SHOP_A_ID, documentId: docId, printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "letter" } }),
    })
  );
  assert.equal(letterApi.status, 400);

  // maxPages (10) exceeded by 15-page doc
  await assert.rejects(
    () => calculateOrderPrice(SHOP_A_ID, docId, { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none", lamination: false }),
    /exceeds this shop's maximum of 10 pages/
  );

  // Page range 1-5 (5 pages) passes maxPages=10, fails minOrder ₹25.00 (5*₹1 = ₹5)
  await assert.rejects(
    () =>
      calculateOrderPrice(SHOP_A_ID, docId, {
        color: "bw",
        sides: "single",
        copies: 1,
        paperSize: "A4",
        pageRangeText: "1-5",
        binding: "none",
        lamination: false,
      }),
    /Minimum order amount for this shop is ₹25\.00/
  );

  // Disabled urgent, A3, spiral, lamination rejected
  await assert.rejects(
    () => calculateOrderPrice(SHOP_A_ID, docId, { color: "bw", sides: "single", copies: 5, paperSize: "A4", pageRangeText: "1-5", urgent: true, binding: "none", lamination: false }),
    /Urgent printing is not enabled/
  );
  await assert.rejects(
    () => calculateOrderPrice(SHOP_A_ID, docId, { color: "bw", sides: "single", copies: 5, paperSize: "A3", pageRangeText: "1-5", binding: "none", lamination: false }),
    /A3 paper size is not supported/
  );
  await assert.rejects(
    () => calculateOrderPrice(SHOP_A_ID, docId, { color: "bw", sides: "single", copies: 5, paperSize: "A4", pageRangeText: "1-5", binding: "spiral", lamination: false }),
    /Spiral binding is not offered/
  );
  await assert.rejects(
    () => calculateOrderPrice(SHOP_A_ID, docId, { color: "bw", sides: "single", copies: 5, paperSize: "A4", pageRangeText: "1-5", binding: "none", lamination: true }),
    /Lamination is not offered/
  );

  // Valid range meeting minOrder (5 pages * 5 copies = ₹25.00) succeeds
  const valid = await calculateOrderPrice(SHOP_A_ID, docId, {
    color: "bw",
    sides: "single",
    copies: 5,
    paperSize: "A4",
    pageRangeText: "1-5",
    binding: "none",
    lamination: false,
  });
  assert.equal(valid.totalAmountPaise, 2500);
});
