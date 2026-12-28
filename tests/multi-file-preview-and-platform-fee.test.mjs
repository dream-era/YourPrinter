import test from "node:test";
import assert from "node:assert/strict";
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

const SHOP_ID = "11111111-1111-4111-8111-111111111111";
const STUDENT_ID = "22222222-2222-4222-8222-222222222222";
const DOC_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const DOC_2 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
const DOC_3 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3";

test("Multi-document pricing & 2% Platform Fee: 10pg@2 + 15pg@2 + 5pg@4 = ₹70 + ₹1.40 fee = ₹71.40 (7140 paise)", async () => {
  const docs = {
    [DOC_1]: { id: DOC_1, original_filename: "notes1.pdf", page_count: 10, shop_id: SHOP_ID, status: "ready" },
    [DOC_2]: { id: DOC_2, original_filename: "notes2.pdf", page_count: 15, shop_id: SHOP_ID, status: "ready" },
    [DOC_3]: { id: DOC_3, original_filename: "slides.pdf", page_count: 5, shop_id: SHOP_ID, status: "ready" },
  };

  const supabaseMock = {
    from(table) {
      let eqFilters = {};
      let inFilter = null;
      const b = {
        select: () => b,
        eq: (c, v) => {
          eqFilters[c] = v;
          return b;
        },
        in: (_c, vals) => {
          inFilter = vals;
          return b;
        },
        single: async () => {
          if (table === "documents") {
            return { data: docs[eqFilters.id] ?? null, error: null };
          }
          if (table === "pricing") {
            return {
              data: {
                bw_rate_paise: 200,
                color_rate_paise: 400,
                staple_rate_paise: 0,
                spiral_binding_rate_paise: 0,
                hardbound_rate_paise: 0,
                lamination_rate_paise: 0,
                urgent_fee_percent: 0,
                config: null,
              },
              error: null,
            };
          }
          return { data: null, error: null };
        },
        then: (resolve) => {
          if (table === "documents" && inFilter) {
            resolve({ data: inFilter.map((id) => docs[id]).filter(Boolean), error: null });
          } else {
            resolve({ data: [], error: null });
          }
        },
      };
      return b;
    },
  };

  const calcMod = loadTsModule("src/lib/pricing/calculate.ts", {
    "@/lib/supabase/admin": { getServiceRoleClient: () => supabaseMock },
  });

  // 2% helper rounding check
  assert.equal(calcMod.calculatePlatformFeePaise(7000), 140);
  assert.equal(calcMod.calculatePlatformFeePaise(1025), 21); // 20.5 -> 21

  const multi = await calcMod.calculateMultiDocumentOrderPrice(SHOP_ID, [
    { documentId: DOC_1, printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none", lamination: false } },
    { documentId: DOC_2, printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none", lamination: false } },
    { documentId: DOC_3, printOptions: { color: "color", sides: "single", copies: 1, paperSize: "A4", binding: "none", lamination: false } },
  ]);

  assert.equal(multi.totalPages, 30);
  assert.equal(multi.items.length, 3);
  assert.equal(multi.items[0].subtotalPaise, 2000);
  assert.equal(multi.items[1].subtotalPaise, 3000);
  assert.equal(multi.items[2].subtotalPaise, 2000);
  assert.equal(multi.subtotalPaise, 7000);
  assert.equal(multi.platformFeePercentage, 2);
  assert.equal(multi.platformFeePaise, 140);
  assert.equal(multi.totalAmountPaise, 7140);
  assert.equal(
    multi.lineItems.filter((li) => li.key === "platform_fee").length,
    1,
    "Platform fee must be applied once to the combined subtotal"
  );
});

test("POST /api/orders creates multi-document order with exact backend-calculated amount (7140 paise) in Razorpay", async () => {
  const docs = {
    [DOC_1]: { id: DOC_1, original_filename: "a.pdf", page_count: 10, uploaded_by: STUDENT_ID, shop_id: SHOP_ID, status: "ready" },
    [DOC_2]: { id: DOC_2, original_filename: "b.pdf", page_count: 15, uploaded_by: STUDENT_ID, shop_id: SHOP_ID, status: "ready" },
    [DOC_3]: { id: DOC_3, original_filename: "c.pdf", page_count: 5, uploaded_by: STUDENT_ID, shop_id: SHOP_ID, status: "ready" },
  };
  let razorpayCreatedAmount = null;
  let insertedOrder = null;
  const insertedOrderDocs = [];

  const supabaseMock = {
    from(table) {
      let eqFilters = {};
      let inFilter = null;
      const b = {
        select: () => b,
        eq: (c, v) => {
          eqFilters[c] = v;
          return b;
        },
        in: (_c, vals) => {
          inFilter = vals;
          return b;
        },
        insert: (payload) => {
          if (table === "orders") insertedOrder = payload;
          if (table === "order_documents" && Array.isArray(payload)) {
            insertedOrderDocs.push(...payload);
          }
          return {
            select: () => ({
              single: async () => ({ data: { id: "33333333-3333-4333-8333-333333333333" }, error: null }),
            }),
          };
        },
        update: () => b,
        single: async () => {
          if (table === "shops") return { data: { id: SHOP_ID, status: "active" }, error: null };
          if (table === "documents") return { data: docs[eqFilters.id] ?? null, error: null };
          if (table === "pricing") {
            return {
              data: {
                bw_rate_paise: 200,
                color_rate_paise: 400,
                staple_rate_paise: 0,
                spiral_binding_rate_paise: 0,
                hardbound_rate_paise: 0,
                lamination_rate_paise: 0,
                urgent_fee_percent: 0,
                config: null,
              },
              error: null,
            };
          }
          return { data: null, error: null };
        },
        maybeSingle: async () => ({ data: null, error: null }),
        then: (resolve) => {
          if (table === "documents" && inFilter) {
            resolve({ data: inFilter.map((id) => docs[id]).filter(Boolean), error: null });
          } else {
            resolve({ data: [], error: null });
          }
        },
      };
      return b;
    },
  };

  const ordersRoute = loadTsModule("src/app/api/orders/route.ts", {
    "@/lib/supabase/admin": { getServiceRoleClient: () => supabaseMock },
    "@/lib/auth/get-authenticated-user": { getAuthenticatedUser: async () => ({ id: STUDENT_ID }) },
    "@/lib/security/origin": { verifySameOrigin: () => true },
    "@/lib/security/rate-limit": { getStandardLimiter: () => null, checkRateLimit: async () => ({ allowed: true }) },
    "@/lib/razorpay/client": {
      getShopRazorpayClient: async () => ({
        credentials: { keyId: "rzp_test_123" },
        client: {
          orders: {
            create: async (opts) => {
              razorpayCreatedAmount = opts.amount;
              return { id: "order_rzp_multi_1" };
            },
          },
        },
      }),
      isRazorpayTimeoutError: () => false,
      ShopPaymentNotActiveError: class extends Error {},
      withRazorpayTimeout: async (p) => p,
    },
  });

  const res = await ordersRoute.POST(
    new Request("http://localhost/api/orders", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        shopId: SHOP_ID,
        documentId: DOC_1,
        printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none", lamination: false },
        documents: [
          { documentId: DOC_1, printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none", lamination: false } },
          { documentId: DOC_2, printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none", lamination: false } },
          { documentId: DOC_3, printOptions: { color: "color", sides: "single", copies: 1, paperSize: "A4", binding: "none", lamination: false } },
        ],
      }),
    })
  );

  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.amountPaise, 7140);
  assert.equal(razorpayCreatedAmount, 7140);
  assert.equal(insertedOrder.amount_paise, 7140);
  assert.equal(insertedOrder.subtotal_paise, 7000);
  assert.equal(insertedOrder.platform_fee_paise, 140);
  assert.equal(insertedOrderDocs.length, 3);
});

test("Download URL security: shops cannot preview/download unpaid order documents (404)", async () => {
  const docRoute = loadTsModule("src/app/api/documents/[documentId]/download-url/route.ts", {
    "@/lib/auth/get-authenticated-user": { getAuthenticatedUser: async () => ({ id: "owner-1" }) },
    "@/lib/auth/require-shop-access": { requireShopPermission: async () => ({ ok: true }) },
    "@/lib/storage/b2": { DOWNLOAD_URL_EXPIRY_SECONDS: 300, getSignedDownloadUrl: async () => "https://b2.example/signed" },
    "@/lib/supabase/admin": {
      getServiceRoleClient: () => ({
        from(table) {
          const b = {
            select: () => b,
            eq: () => b,
            in: () => b,
            order: () => b,
            limit: () => b,
            maybeSingle: async () => {
              if (table === "documents") {
                return {
                  data: {
                    id: DOC_1,
                    original_filename: "unpaid.pdf",
                    storage_path: "b2/unpaid.pdf",
                    storage_provider: "backblaze",
                    uploaded_by: STUDENT_ID,
                    shop_id: SHOP_ID,
                    status: "ready",
                    deleted_at: null,
                  },
                  error: null,
                };
              }
              return { data: null, error: null };
            },
            then: (resolve) => resolve({ data: [], error: null }),
          };
          return b;
        },
      }),
    },
  });

  const res = await docRoute.GET(new Request(`http://localhost/api/documents/${DOC_1}/download-url`), {
    params: Promise.resolve({ documentId: DOC_1 }),
  });
  assert.equal(res.status, 404);
});

test("UI & Policy checks: multi-file UploadClient, DocumentPreviewModal, OrderDetailsPanel, and 2% fee disclosure", () => {
  const uploadSrc = fs.readFileSync(path.join(ROOT, "src/components/customer/UploadClient.tsx"), "utf8");
  const previewSrc = fs.readFileSync(path.join(ROOT, "src/components/customer/DocumentPreviewModal.tsx"), "utf8");
  const detailsSrc = fs.readFileSync(path.join(ROOT, "src/components/business/OrderDetailsPanel.tsx"), "utf8");
  const termsSrc = fs.readFileSync(path.join(ROOT, "src/app/terms/page.tsx"), "utf8");
  const policiesSrc = fs.readFileSync(path.join(ROOT, "src/app/policies/page.tsx"), "utf8");

  assert.match(uploadSrc, /multiple/);
  assert.match(uploadSrc, /DocumentPreviewModal/);
  assert.match(uploadSrc, /Add More Files/);
  assert.match(previewSrc, /Zoom in/);
  assert.match(previewSrc, /Page \{currentPage\} of \{safeTotalPages\}/);
  assert.match(detailsSrc, /extractOrderDocuments\(order\)|pOpts\.documents/);
  assert.match(termsSrc, /Platform Fee \(2%\)/);
  assert.match(policiesSrc, /Platform Fee \(2%\)/);
});

test("Combined minOrder & single order-level extras: ₹20+₹20+₹30 accepted (min ₹50), ₹10+₹10+₹20 rejected, binding/lamination charged once", async () => {
  const DOC_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
  const DOC_B = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
  const DOC_C = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3";

  const docs = {
    [DOC_A]: { id: DOC_A, original_filename: "d1.pdf", page_count: 10, shop_id: SHOP_ID, status: "ready" },
    [DOC_B]: { id: DOC_B, original_filename: "d2.pdf", page_count: 10, shop_id: SHOP_ID, status: "ready" },
    [DOC_C]: { id: DOC_C, original_filename: "d3.pdf", page_count: 15, shop_id: SHOP_ID, status: "ready" },
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4": { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4", original_filename: "s1.pdf", page_count: 5, shop_id: SHOP_ID, status: "ready" },
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5": { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5", original_filename: "s2.pdf", page_count: 5, shop_id: SHOP_ID, status: "ready" },
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa6": { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa6", original_filename: "s3.pdf", page_count: 10, shop_id: SHOP_ID, status: "ready" },
  };

  const supabaseMock = {
    from(table) {
      let eqFilters = {};
      let inFilter = null;
      const b = {
        select: () => b,
        eq: (c, v) => {
          eqFilters[c] = v;
          return b;
        },
        in: (_c, vals) => {
          inFilter = vals;
          return b;
        },
        single: async () => {
          if (table === "documents") return { data: docs[eqFilters.id] ?? null, error: null };
          if (table === "pricing") {
            return {
              data: {
                bw_rate_paise: 200,
                color_rate_paise: 400,
                staple_rate_paise: 500,
                spiral_binding_rate_paise: 0,
                hardbound_rate_paise: 0,
                lamination_rate_paise: 0,
                urgent_fee_percent: 0,
                config: { rules: { minOrder: "50" } },
              },
              error: null,
            };
          }
          return { data: null, error: null };
        },
        maybeSingle: async () => {
          if (table === "pricing") {
            return { data: { config: { rules: { minOrder: "50" } } }, error: null };
          }
          return { data: null, error: null };
        },
        then: (resolve) => {
          if (table === "documents" && inFilter) {
            resolve({ data: inFilter.map((id) => docs[id]).filter(Boolean), error: null });
          } else {
            resolve({ data: [], error: null });
          }
        },
      };
      return b;
    },
  };

  const calcMod = loadTsModule("src/lib/pricing/calculate.ts", {
    "@/lib/supabase/admin": { getServiceRoleClient: () => supabaseMock },
  });

  // ₹20 + ₹20 + ₹30 = ₹70 + ₹5 staple once = ₹75 (7500p) -> passes ₹50 minOrder -> +2% (150p) = 7650p
  const okRes = await calcMod.calculateMultiDocumentOrderPrice(SHOP_ID, [
    { documentId: DOC_A, printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "staple", lamination: false } },
    { documentId: DOC_B, printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "staple", lamination: false } },
    { documentId: DOC_C, printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "staple", lamination: false } },
  ]);
  assert.equal(okRes.subtotalPaise, 7500);
  assert.equal(okRes.platformFeePaise, 150);
  assert.equal(okRes.totalAmountPaise, 7650);

  // ₹10 + ₹10 + ₹20 = ₹40 (< ₹50 minOrder) -> rejected
  await assert.rejects(
    () =>
      calcMod.calculateMultiDocumentOrderPrice(SHOP_ID, [
        { documentId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4", printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none", lamination: false } },
        { documentId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5", printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none", lamination: false } },
        { documentId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa6", printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none", lamination: false } },
      ]),
    /Minimum order amount/i
  );
});

test("Print agent pending jobs include all multi-doc files and agent download blocks unpaid docs (404)", async () => {
  const pendingRoute = loadTsModule("src/app/api/agent/print-jobs/pending/route.ts", {
    "@/lib/auth/require-agent": { requireAgent: async () => ({ ok: true, shopId: SHOP_ID }) },
    "@/lib/supabase/admin": {
      getServiceRoleClient: () => ({
        from() {
          const b = {
            select: () => b,
            eq: () => b,
            order: async () => ({
              data: [
                {
                  id: "job-multi-1",
                  order_id: "ord-multi-1",
                  document_id: DOC_1,
                  status: "queued",
                  order: {
                    status: "printing",
                    paid_at: "2026-12-27T00:00:00Z",
                    print_options: {
                      documents: [
                        { documentId: DOC_1, originalFilename: "a.pdf", pageCount: 5, copies: 1, color: "bw" },
                        { documentId: DOC_2, originalFilename: "b.pdf", pageCount: 10, copies: 2, color: "color" },
                      ],
                    },
                  },
                },
              ],
              error: null,
            }),
          };
          return b;
        },
      }),
    },
  });

  const pendingRes = await pendingRoute.GET(new Request("http://localhost/api/agent/print-jobs/pending"));
  assert.equal(pendingRes.status, 200);
  const pendingJson = await pendingRes.json();
  assert.equal(pendingJson.jobs.length, 1);
  assert.equal(pendingJson.jobs[0].documents.length, 2);

  // Agent download blocks unpaid document
  const agentDocRoute = loadTsModule("src/app/api/agent/documents/[documentId]/download-url/route.ts", {
    "@/lib/auth/require-agent": { requireAgent: async () => ({ ok: true, shopId: SHOP_ID }) },
    "@/lib/storage/b2": { DOWNLOAD_URL_EXPIRY_SECONDS: 300, getSignedDownloadUrl: async () => "https://b2.example/signed" },
    "@/lib/supabase/admin": {
      getServiceRoleClient: () => ({
        from(table) {
          const b = {
            select: () => b,
            eq: () => b,
            order: () => b,
            limit: () => b,
            single: async () =>
              table === "documents"
                ? { data: { id: DOC_2, storage_path: "b2/b.pdf", storage_provider: "backblaze", shop_id: SHOP_ID, status: "ready", deleted_at: null }, error: null }
                : { data: null, error: null },
            then: (resolve) => resolve({ data: [], error: null }),
          };
          return b;
        },
      }),
    },
  });
  const blockedRes = await agentDocRoute.GET(new Request(`http://localhost/api/agent/documents/${DOC_2}/download-url`), {
    params: Promise.resolve({ documentId: DOC_2 }),
  });
  assert.equal(blockedRes.status, 404);
});

test("Granular 42703 fallback in POST /api/orders preserves payment_expires_at when 0041 billing columns are absent", async () => {
  const insertedAttempts = [];
  const ordersRoute = loadTsModule("src/app/api/orders/route.ts", {
    "@/lib/auth/get-authenticated-user": { getAuthenticatedUser: async () => ({ id: STUDENT_ID }) },
    "@/lib/security/origin": { verifySameOrigin: () => true },
    "@/lib/security/rate-limit": { getStandardLimiter: () => null, checkRateLimit: async () => ({ allowed: true }) },
    "@/lib/razorpay/client": {
      getShopRazorpayClient: async () => ({
        credentials: { keyId: "rzp_test_123" },
        client: { orders: { create: async () => ({ id: "rzp_ord_fallback" }) } },
      }),
      isRazorpayTimeoutError: () => false,
      ShopPaymentNotActiveError: class extends Error {},
      withRazorpayTimeout: async (p) => p,
    },
    "@/lib/supabase/admin": {
      getServiceRoleClient: () => ({
        from(table) {
          const b = {
            select: () => b,
            eq: () => b,
            insert: (payload) => {
              if (table === "orders") {
                insertedAttempts.push(payload);
                if ("subtotal_paise" in payload) {
                  return {
                    select: () => ({
                      single: async () => ({ data: null, error: { code: "42703", message: "column subtotal_paise does not exist" } }),
                    }),
                  };
                }
              }
              return {
                select: () => ({
                  single: async () => ({ data: { id: "44444444-4444-4444-8444-444444444444" }, error: null }),
                }),
              };
            },
            update: () => b,
            single: async () => {
              if (table === "shops") return { data: { id: SHOP_ID, status: "active" }, error: null };
              if (table === "documents") return { data: { id: DOC_1, page_count: 5, uploaded_by: STUDENT_ID, shop_id: SHOP_ID, status: "ready" }, error: null };
              if (table === "pricing") {
                return {
                  data: { bw_rate_paise: 200, color_rate_paise: 400, staple_rate_paise: 0, spiral_binding_rate_paise: 0, hardbound_rate_paise: 0, lamination_rate_paise: 0, urgent_fee_percent: 0, config: null },
                  error: null,
                };
              }
              return { data: null, error: null };
            },
            maybeSingle: async () => ({ data: null, error: null }),
          };
          return b;
        },
      }),
    },
  });

  const res = await ordersRoute.POST(
    new Request("http://localhost/api/orders", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        shopId: SHOP_ID,
        documentId: DOC_1,
        printOptions: { color: "bw", sides: "single", copies: 1, paperSize: "A4", binding: "none", lamination: false },
      }),
    })
  );
  assert.equal(res.status, 200);
  assert.equal(insertedAttempts.length, 2);
  assert.ok(insertedAttempts[1].payment_expires_at, "0040 payment_expires_at must be preserved when 0041 columns are missing");

  // Also verify UploadClient back-navigation hydration & PaymentClient post-confirm cleanup
  const uploadSrc = fs.readFileSync(path.join(ROOT, "src/components/customer/UploadClient.tsx"), "utf8");
  const paymentSrc = fs.readFileSync(path.join(ROOT, "src/components/customer/PaymentClient.tsx"), "utf8");
  assert.match(uploadSrc, /loadMultiOrderDocuments\(shopId\)/);
  assert.match(paymentSrc, /clearMultiOrderDocuments\(shopId\)/);
});
