import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import Module from "node:module";
import ts from "typescript";
import AdmZip from "adm-zip";

const ROOT = process.cwd();

function loadTsModule(relPath, mocks = {}) {
  const absPath = path.join(ROOT, relPath);
  const cache = new Map();

  const compile = (file) => {
    if (cache.has(file)) return cache.get(file).exports;
    const source = fs.readFileSync(file, "utf8");
    const transpiled = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
      fileName: file,
    });

    const mod = { exports: {} };
    cache.set(file, mod);
    const localRequire = Module.createRequire(file);
    const customRequire = (spec) => {
      if (mocks[spec]) return mocks[spec];
      if (spec.startsWith("@/")) {
        const target = path.join(ROOT, "src", spec.slice(2));
        for (const ext of [".ts", ".tsx", "/index.ts"]) {
          if (fs.existsSync(target + ext)) return compile(target + ext);
        }
        if (fs.existsSync(target)) return compile(target);
      }
      if (spec.startsWith(".")) {
        const target = path.resolve(path.dirname(file), spec);
        for (const ext of [".ts", ".tsx", "/index.ts"]) {
          if (fs.existsSync(target + ext)) return compile(target + ext);
        }
      }
      return localRequire(spec);
    };

    const fn = new Function("require", "module", "exports", transpiled.outputText);
    fn(customRequire, mod, mod.exports);
    return mod.exports;
  };

  return compile(absPath);
}

test("Cross-tenant isolation: Avatar proxy, Documents download-url, and disposition headers", async () => {
  const STUDENT_1 = "11111111-1111-4111-8111-111111111111";
  const STUDENT_2 = "22222222-2222-4222-8222-222222222222";
  const OWNER_A = "33333333-3333-4333-8333-333333333333";
  const OWNER_B = "44444444-4444-4444-8444-444444444444";
  const SHOP_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const SHOP_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const DOC_1 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

  let activeUser = null;
  let staffShopId = null;
  const prevFetch = globalThis.fetch;

  try {
    globalThis.fetch = async () =>
      new Response(new Uint8Array([0xff, 0xd8, 0xff]), {
        status: 200,
        headers: { "content-type": "image/jpeg" },
      });

    const adminMock = {
      from: (table) => {
        const filters = [];
        const inFilters = [];
        const chain = {
          select: () => chain,
          eq: (c, v) => {
            filters.push([c, v]);
            return chain;
          },
          in: (c, vals) => {
            inFilters.push([c, vals]);
            return chain;
          },
          limit: () => chain,
          maybeSingle: async () => {
            if (table === "orders") {
              const sid = filters.find(([c]) => c === "student_id")?.[1];
              const sids = inFilters.find(([c]) => c === "shop_id")?.[1] || [];
              const did = filters.find(([c]) => c === "document_id")?.[1];
              const shopEq = filters.find(([c]) => c === "shop_id")?.[1];
              if ((sid === STUDENT_1 && sids.includes(SHOP_A)) || did === DOC_1) {
                return { data: { id: "ord-1", shop_id: SHOP_A, status: "accepted" }, error: null };
              }
              if (table === "razorpay_webhook_events") {
                return { data: { id: "evt-row-1", status: "processed" }, error: null };
              }
              return { data: null, error: null };
            }
            if (table === "documents") {
              return {
                data: {
                  id: DOC_1,
                  original_filename: "report.pdf",
                  storage_path: "shops/a/docs/doc1/report.pdf",
                  storage_provider: "backblaze",
                  uploaded_by: STUDENT_1,
                  shop_id: SHOP_A,
                  status: "ready",
                },
                error: null,
              };
            }
            return { data: null, error: null };
          },
          then: (resolve) => {
            let rows = [];
            if (table === "shops") {
              const oid = filters.find(([c]) => c === "owner_id")?.[1];
              if (oid === OWNER_A) rows = [{ id: SHOP_A }];
              if (oid === OWNER_B) rows = [{ id: SHOP_B }];
            }
            if (table === "orders") {
              const did = filters.find(([c]) => c === "document_id")?.[1];
              if (did === DOC_1) {
                rows = [{ id: "ord-1", shop_id: SHOP_A, status: "accepted" }];
              }
            }
            return Promise.resolve({ data: rows, error: null }).then(resolve);
          },
        };
        return chain;
      },
    };

    const avatarRoute = loadTsModule("src/app/api/profile/avatar/route.ts", {
      "next/server": {
        NextResponse: Object.assign(
          class extends Response {
            static json(b, init = {}) {
              return new Response(JSON.stringify(b), {
                status: init.status || 200,
                headers: { "content-type": "application/json", ...(init.headers || {}) },
              });
            }
          },
          {
            json: (b, init = {}) =>
              new Response(JSON.stringify(b), {
                status: init.status || 200,
                headers: { "content-type": "application/json", ...(init.headers || {}) },
              }),
          }
        ),
      },
      "@/lib/auth/get-authenticated-user": { getAuthenticatedUser: async () => activeUser },
      "@/lib/supabase/admin": { getServiceRoleClient: () => adminMock },
      "@/lib/storage/b2": {
        deleteFile: async () => {},
        getSignedDownloadUrl: async (key) => `https://b2.example/${key}`,
      },
    });

    // No token -> 401
    activeUser = null;
    assert.equal(
      (await avatarRoute.GET(new Request(`https://app.test/api/profile/avatar?uid=${STUDENT_1}`))).status,
      401
    );

    // Student 2 requesting Student 1's avatar -> 403
    activeUser = { id: STUDENT_2 };
    assert.equal(
      (await avatarRoute.GET(new Request(`https://app.test/api/profile/avatar?uid=${STUDENT_1}`))).status,
      403
    );

    // Shop B owner requesting Student 1's avatar (no shared order) -> 403
    activeUser = { id: OWNER_B };
    assert.equal(
      (await avatarRoute.GET(new Request(`https://app.test/api/profile/avatar?uid=${STUDENT_1}`))).status,
      403
    );

    // Shop A owner requesting Student 1's avatar (has order) -> 200 private
    activeUser = { id: OWNER_A };
    const okAvatar = await avatarRoute.GET(new Request(`https://app.test/api/profile/avatar?uid=${STUDENT_1}`));
    assert.equal(okAvatar.status, 200);
    assert.equal(okAvatar.headers.get("Cache-Control"), "private, max-age=300");

    // Document download-url: inline for Student 1, attachment for Shop A staff, 404 for Shop B staff
    const seenDispositions = [];
    const docRoute = loadTsModule("src/app/api/documents/[documentId]/download-url/route.ts", {
      "next/server": {
        NextResponse: {
          json: (b, init = {}) =>
            new Response(JSON.stringify(b), {
              status: init.status || 200,
              headers: { "content-type": "application/json", ...(init.headers || {}) },
            }),
        },
      },
      "@/lib/supabase/admin": { getServiceRoleClient: () => adminMock },
      "@/lib/auth/get-authenticated-user": { getAuthenticatedUser: async () => activeUser },
      "@/lib/auth/require-shop-access": {
        requireShopPermission: async (_req, shopId) =>
          staffShopId === shopId
            ? { ok: true, userId: "staff-1", role: "printer_operator" }
            : { ok: false, status: 403, error: "Forbidden" },
      },
      "@/lib/storage/b2": {
        DOWNLOAD_URL_EXPIRY_SECONDS: 300,
        getSignedDownloadUrl: async (key, _exp, opts) => {
          seenDispositions.push(opts?.disposition);
          return `https://b2.example/${key}?disp=${opts?.disposition}`;
        },
      },
    });

    activeUser = { id: STUDENT_1 };
    const stuDocRes = await docRoute.GET(
      new Request(`https://app.test/api/documents/${DOC_1}/download-url`),
      { params: Promise.resolve({ documentId: DOC_1 }) }
    );
    assert.equal(stuDocRes.status, 200);
    assert.equal(stuDocRes.headers.get("X-Content-Type-Options"), "nosniff");

    activeUser = null;
    staffShopId = SHOP_A;
    const staffARes = await docRoute.GET(
      new Request(`https://app.test/api/documents/${DOC_1}/download-url`),
      { params: Promise.resolve({ documentId: DOC_1 }) }
    );
    assert.equal(staffARes.status, 200);

    staffShopId = SHOP_B;
    const staffBRes = await docRoute.GET(
      new Request(`https://app.test/api/documents/${DOC_1}/download-url`),
      { params: Promise.resolve({ documentId: DOC_1 }) }
    );
    assert.equal(staffBRes.status, 404);
    assert.deepEqual(seenDispositions, ["inline", "attachment"]);

    // Soft-deleted document returns 410 Gone
    const deletedDocRoute = loadTsModule("src/app/api/documents/[documentId]/download-url/route.ts", {
      "next/server": {
        NextResponse: {
          json: (b, init = {}) =>
            new Response(JSON.stringify(b), {
              status: init.status || 200,
              headers: { "content-type": "application/json" },
            }),
        },
      },
      "@/lib/supabase/admin": {
        getServiceRoleClient: () => ({
          from: () => ({
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: DOC_1,
                    original_filename: "report.pdf",
                    storage_path: null,
                    storage_provider: "backblaze",
                    uploaded_by: STUDENT_1,
                    shop_id: SHOP_A,
                    status: "ready",
                    deleted_at: "2026-01-01T00:00:00Z",
                  },
                  error: null,
                }),
              }),
            }),
          }),
        }),
      },
      "@/lib/auth/get-authenticated-user": { getAuthenticatedUser: async () => ({ id: STUDENT_1 }) },
      "@/lib/auth/require-shop-access": { requireShopPermission: async () => ({ ok: false, status: 403 }) },
      "@/lib/storage/b2": { DOWNLOAD_URL_EXPIRY_SECONDS: 300, getSignedDownloadUrl: async () => "" },
    });
    const goneRes = await deletedDocRoute.GET(
      new Request(`https://app.test/api/documents/${DOC_1}/download-url`),
      { params: Promise.resolve({ documentId: DOC_1 }) }
    );
    assert.equal(goneRes.status, 410);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("Rate limit fail-closed on Redis outage, OAuth next whitelist, and ZIP decompression caps", async () => {
  const rateLimit = loadTsModule("src/lib/security/rate-limit.ts");
  const failingLimiter = {
    limit: async () => {
      throw new Error("Redis connection refused");
    },
  };
  const failClosedRes = await rateLimit.checkRateLimit(failingLimiter, "k1", { failClosed: true });
  assert.equal(failClosedRes.allowed, false);
  assert.equal(failClosedRes.unavailable, true);

  const failOpenRes = await rateLimit.checkRateLimit(failingLimiter, "k1");
  assert.equal(failOpenRes.allowed, true);

  const originMod = loadTsModule("src/lib/security/origin.ts");
  assert.equal(originMod.sanitizeOAuthNextParam("//evil.com"), null);
  assert.equal(originMod.sanitizeOAuthNextParam("/\\evil.com"), null);
  assert.equal(originMod.sanitizeOAuthNextParam("https://evil.com"), null);
  assert.equal(originMod.sanitizeOAuthNextParam("%2f%2fevil.com"), null);
  assert.equal(originMod.sanitizeOAuthNextParam("/customer/shops"), "/customer/shops");
  assert.equal(originMod.sanitizeOAuthNextParam("/shop/orders"), "/shop/orders");

  // ZIP entry count limit check (> 2000 entries aborts before extracting)
  const pageCountMod = loadTsModule("src/lib/documents/pageCount.ts");
  const hugeZip = new AdmZip();
  hugeZip.addFile("word/document.xml", Buffer.from("<w:document/>"));
  for (let i = 0; i < 2005; i++) {
    hugeZip.addFile(`word/extra_${i}.xml`, Buffer.from("a"));
  }
  await assert.rejects(
    () =>
      pageCountMod.extractPageCount(
        hugeZip.toBuffer(),
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      ),
    /too many entries/i
  );
});

test("Webhook: never 429s valid webhooks, auto-refunds cancelled/failed orders, and retention cron deletes B2 versions before DB", async () => {
  const SHOP_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const ORDER_CANCELLED = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const DOC_EXPIRED = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const secret = "whsec_test_123";
  const auditEvents = [];
  const refundedOrders = [];
  const b2DeletedKeys = [];
  const softDeletedDocs = [];

  const webhookRoute = loadTsModule("src/app/api/webhooks/razorpay/[shopId]/route.ts", {
    "next/server": {
      NextResponse: {
        json: (b, init = {}) =>
          new Response(JSON.stringify(b), {
            status: init.status || 200,
            headers: { "content-type": "application/json" },
          }),
      },
    },
    "@/lib/supabase/admin": {
      getServiceRoleClient: () => ({
        from: (table) => {
          const chain = {
            select: () => chain,
            eq: () => chain,
            is: () => chain,
            insert: () => chain,
            update: () => chain,
            single: async () => ({
              data: { id: "evt-row-1", status: "processing", attempts: 1 },
              error: null,
            }),
            then: (resolve) => Promise.resolve({ data: [{ id: "evt-row-1" }], error: null }).then(resolve),
            maybeSingle: async () => {
              if (table === "orders") {
                return {
                  data: {
                    id: ORDER_CANCELLED,
                    shop_id: SHOP_A,
                    status: "cancelled",
                    amount_paise: 2500,
                    razorpay_order_id: "order_rzp_1",
                    razorpay_payment_id: null,
                    refund_status: null,
                  },
                  error: null,
                };
              }
              if (table === "razorpay_webhook_events") {
                return { data: { id: "evt-row-1", status: "processed" }, error: null };
              }
              return { data: null, error: null };
            },
          };
          return chain;
        },
      }),
    },
    "@/lib/razorpay/client": {
      getShopPaymentCredentials: async () => ({ webhookSecret: secret }),
    },
    "@/lib/orders/mark-paid": {
      markOrderPaid: async () => {
        throw new Error("Should not mark cancelled order as paid");
      },
    },
    "@/lib/razorpay/refund": {
      executeAtomicRefund: async (params) => {
        refundedOrders.push(params.orderId);
        return { razorpayRefundId: "rfnd_auto_1", amountRefundedPaise: 2500 };
      },
    },
    "@/lib/security/audit-log": {
      recordAuditLog: async (ev) => {
        auditEvents.push(ev);
      },
    },
  });

  const payload = JSON.stringify({
    event: "payment.captured",
    payload: {
      payment: {
        entity: {
          id: "pay_late_1",
          order_id: "order_rzp_1",
          status: "captured",
          currency: "INR",
          amount: 2500,
        },
      },
    },
  });
  const sig = crypto.createHmac("sha256", secret).update(payload).digest("hex");

  const whRes = await webhookRoute.POST(
    new Request(`https://app.test/api/webhooks/razorpay/${SHOP_A}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-razorpay-signature": sig,
        "x-razorpay-event-id": "evt_late_1",
      },
      body: payload,
    }),
    { params: Promise.resolve({ shopId: SHOP_A }) }
  );
  assert.equal(whRes.status, 200);
  assert.deepEqual(refundedOrders, [ORDER_CANCELLED]);
  assert.equal(auditEvents[0]?.eventType, "payment.auto_refund");

  // Retention cron test
  const prevCron = process.env.CRON_SECRET;
  try {
    process.env.CRON_SECRET = "cron_secret_test";
    const cronRoute = loadTsModule("src/app/api/cron/cleanup-documents/route.ts", {
      "next/server": {
        NextResponse: {
          json: (b, init = {}) =>
            new Response(JSON.stringify(b), {
              status: init.status || 200,
              headers: { "content-type": "application/json" },
            }),
        },
      },
      "@/lib/storage/b2": {
        deleteAllObjectVersions: async (key) => {
          b2DeletedKeys.push(key);
          return 2;
        },
      },
      "@/lib/supabase/admin": {
        getServiceRoleClient: () => ({
          from: (table) => {
            const chain = {
              select: () => chain,
              in: () => chain,
              not: () => chain,
              or: () => chain,
              eq: (c, v) => {
                if (table === "documents" && chain._updating) {
                  softDeletedDocs.push({ id: v, payload: chain._updatePayload });
                }
                return chain;
              },
              limit: () => chain,
              update: (payload) => {
                chain._updating = true;
                chain._updatePayload = payload;
                return chain;
              },
              maybeSingle: async () =>
                table === "documents"
                  ? {
                      data: {
                        id: DOC_EXPIRED,
                        storage_path: "shops/a/docs/expired.pdf",
                        storage_provider: "backblaze",
                      },
                      error: null,
                    }
                  : { data: null, error: null },
              then: (resolve) => {
                if (table === "orders") {
                  return Promise.resolve({
                    data: [
                      {
                        id: "ord-done",
                        document_id: DOC_EXPIRED,
                        status: "completed",
                        refund_status: null,
                        completed_at: "2025-01-01T00:00:00Z",
                      },
                      {
                        id: "ord-disputed",
                        document_id: "doc-keep",
                        status: "completed",
                        refund_status: null,
                        completed_at: "2025-01-01T00:00:00Z",
                      },
                    ],
                    error: null,
                  }).then(resolve);
                }
                if (table === "disputes") {
                  return Promise.resolve({ data: [{ order_id: "ord-disputed" }], error: null }).then(resolve);
                }
                return Promise.resolve({ data: [], error: null }).then(resolve);
              },
            };
            return chain;
          },
        }),
      },
    });

    const cronRes = await cronRoute.GET(
      new Request("https://app.test/api/cron/cleanup-documents", {
        headers: { Authorization: "Bearer cron_secret_test" },
      })
    );
    assert.equal(cronRes.status, 200);
    const cronBody = await cronRes.json();
    assert.equal(cronBody.deleted, 1);
    assert.equal(cronBody.skipped, 1);
    assert.deepEqual(b2DeletedKeys, ["shops/a/docs/expired.pdf"]);
    assert.equal(softDeletedDocs.length, 1);
    assert.equal(softDeletedDocs[0].id, DOC_EXPIRED);
    assert.equal(softDeletedDocs[0].payload.storage_path, null);
    assert.ok(softDeletedDocs[0].payload.deleted_at);
  } finally {
    if (prevCron === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevCron;
  }
});
