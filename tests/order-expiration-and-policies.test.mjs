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

test("Order expiration: expires after 30 min when unpaid, skips before 30 min, preserves paid & uncertain orders, and is idempotent", async () => {
  const notifications = [];
  const historyRows = [];
  let currentOrder = null;

  const supabaseMock = {
    from(table) {
      if (table === "orders") {
        let isUpdate = false;
        let updatePayload = null;
        let statusInFilter = null;
        const b = {
          select: () => b,
          update: (payload) => {
            isUpdate = true;
            updatePayload = payload;
            return b;
          },
          eq: () => b,
          in: (_col, vals) => {
            statusInFilter = vals;
            return b;
          },
          is: () => b,
          maybeSingle: async () => {
            if (isUpdate) {
              if (!currentOrder || (statusInFilter && !statusInFilter.includes(currentOrder.status)) || currentOrder.paid_at) {
                return { data: null, error: null };
              }
              currentOrder = { ...currentOrder, ...updatePayload };
              return { data: { id: currentOrder.id }, error: null };
            }
            return { data: currentOrder, error: null };
          },
        };
        return b;
      }
      if (table === "order_status_history") {
        return {
          insert: async (row) => {
            historyRows.push(row);
            return { error: null };
          },
        };
      }
      return { insert: async () => ({ error: null }) };
    },
  };

  let reconcileOutcome = { outcome: "not_paid", status: "pending_payment" };
  const expireMod = loadTsModule("src/lib/orders/expire.ts", {
    "@/lib/supabase/admin": { getServiceRoleClient: () => supabaseMock },
    "@/lib/orders/reconcile": { reconcileOrderPayment: async () => reconcileOutcome },
    "@/lib/notifications/create": {
      createNotification: async (n) => {
        notifications.push(n);
      },
    },
  });

  // 1. Before 30 minutes -> not_expired
  currentOrder = {
    id: "ord-1",
    shop_id: "shop-1",
    student_id: "stu-1",
    status: "pending_payment",
    razorpay_order_id: "rzp-1",
    paid_at: null,
    created_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    payment_expires_at: new Date(Date.now() + 20 * 60 * 1000).toISOString(),
  };
  assert.equal((await expireMod.expireStalePendingOrder("ord-1")).outcome, "not_expired");

  // 2. Past 30 minutes + reconciliation error (uncertain) -> uncertain_skipped
  currentOrder.created_at = new Date(Date.now() - 35 * 60 * 1000).toISOString();
  currentOrder.payment_expires_at = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  reconcileOutcome = { outcome: "error", status: "pending_payment", detail: "Razorpay timeout" };
  assert.equal((await expireMod.expireStalePendingOrder("ord-1")).outcome, "uncertain_skipped");
  assert.equal(currentOrder.status, "pending_payment");

  // 3. Past 30 minutes + captured payment -> recovered_paid (never expires paid order)
  reconcileOutcome = { outcome: "marked_paid", status: "accepted" };
  assert.equal((await expireMod.expireStalePendingOrder("ord-1")).outcome, "recovered_paid");

  // 4. Past 30 minutes + confirmed not_paid -> expired, history recorded, student-only notification
  reconcileOutcome = { outcome: "not_paid", status: "pending_payment" };
  const expRes = await expireMod.expireStalePendingOrder("ord-1");
  assert.equal(expRes.outcome, "expired");
  assert.equal(currentOrder.status, "expired");
  assert.equal(historyRows.length, 1);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].userId, "stu-1");
  assert.equal(notifications[0].orderId, "ord-1");

  // 5. Idempotent on repeat call
  assert.equal((await expireMod.expireStalePendingOrder("ord-1")).outcome, "already_processed");
});

test("Expired order cleanup cron: enforces CRON_SECRET, cleans up expired docs after 24h, preserves paid & sibling docs, handles B2 failures", async () => {
  const originalSecret = process.env.CRON_SECRET;
  process.env.CRON_SECRET = "test-cron-secret";

  try {
    const b2Deleted = [];
    const softDeletedIds = [];
    let failB2 = false;

    const expiredOrders = [
      {
        id: "ord-exp-clean",
        document_id: "doc-exp-1",
        status: "expired",
        paid_at: null,
        razorpay_payment_id: null,
        expired_at: new Date(Date.now() - 30 * 60 * 60 * 1000).toISOString(),
        created_at: new Date(Date.now() - 31 * 60 * 60 * 1000).toISOString(),
      },
      {
        id: "ord-exp-sibling",
        document_id: "doc-shared",
        status: "expired",
        paid_at: null,
        razorpay_payment_id: null,
        expired_at: new Date(Date.now() - 30 * 60 * 60 * 1000).toISOString(),
        created_at: new Date(Date.now() - 31 * 60 * 60 * 1000).toISOString(),
      },
    ];

    const cleanupMod = loadTsModule("src/app/api/cron/cleanup-documents/route.ts", {
      "@/lib/storage/b2": {
        deleteAllObjectVersions: async (key) => {
          if (failB2) throw new Error("B2 network failure");
          b2Deleted.push(key);
        },
      },
      "@/lib/supabase/admin": {
        getServiceRoleClient: () => ({
          from(table) {
            if (table === "orders") {
              let eqFilters = {};
              let inStatuses = null;
              let neqId = null;
              const b = {
                select: () => b,
                in: (col, vals) => {
                  if (col === "status") inStatuses = vals;
                  return b;
                },
                not: () => b,
                or: () => b,
                is: () => b,
                lte: () => b,
                eq: (col, val) => {
                  eqFilters[col] = val;
                  return b;
                },
                neq: (_col, val) => {
                  neqId = val;
                  return b;
                },
                limit: async () => {
                  if (inStatuses && inStatuses.includes("expired")) {
                    return { data: expiredOrders, error: null };
                  }
                  return { data: [], error: null };
                },
                then: (resolve) => {
                  if (eqFilters.document_id === "doc-shared" && neqId === "ord-exp-sibling") {
                    resolve({ data: [{ id: "ord-paid-sibling", status: "accepted", paid_at: "2026-12-26T00:00:00Z" }], error: null });
                  } else {
                    resolve({ data: [], error: null });
                  }
                },
              };
              return b;
            }
            if (table === "documents") {
              let targetId = null;
              let isUpdate = false;
              const b = {
                select: () => b,
                update: () => {
                  isUpdate = true;
                  return b;
                },
                eq: (_col, val) => {
                  targetId = val;
                  if (isUpdate) {
                    softDeletedIds.push(val);
                    return Promise.resolve({ error: null });
                  }
                  return b;
                },
                maybeSingle: async () => ({
                  data: { id: targetId, storage_path: `b2/${targetId}.pdf`, storage_provider: "backblaze", deleted_at: null },
                  error: null,
                }),
              };
              return b;
            }
            return { select: () => ({ in: () => ({ eq: async () => ({ data: [] }) }) }) };
          },
        }),
      },
    });

    // Unauthorized request -> 401
    const unauth = await cleanupMod.GET(new Request("http://localhost/api/cron/cleanup-documents"));
    assert.equal(unauth.status, 401);

    // Authorized pass -> deletes only doc-exp-1, skips doc-shared (protected paid sibling)
    const okRes = await cleanupMod.GET(
      new Request("http://localhost/api/cron/cleanup-documents", {
        headers: { authorization: "Bearer test-cron-secret" },
      })
    );
    assert.equal(okRes.status, 200);
    const body = await okRes.json();
    assert.equal(body.expiredCleanup.deleted, 1);
    assert.equal(body.expiredCleanup.skipped, 1);
    assert.deepEqual(b2Deleted, ["b2/doc-exp-1.pdf"]);
    assert.deepEqual(softDeletedIds, ["doc-exp-1"]);

    // B2 failure -> increments failed and does not soft-delete DB row
    failB2 = true;
    const beforeSoftCount = softDeletedIds.length;
    const failRes = await cleanupMod.GET(
      new Request("http://localhost/api/cron/cleanup-documents", {
        headers: { authorization: "Bearer test-cron-secret" },
      })
    );
    const failBody = await failRes.json();
    assert.equal(failBody.expiredCleanup.failed, 1);
    assert.equal(softDeletedIds.length, beforeSoftCount);
  } finally {
    if (originalSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = originalSecret;
  }
});

test("Policies pages, acceptance API, and registration/footer policy links", async () => {
  // 1. Legal pages exist with required coverage
  const termsSrc = fs.readFileSync(path.join(ROOT, "src/app/terms/page.tsx"), "utf8");
  const privacySrc = fs.readFileSync(path.join(ROOT, "src/app/privacy/page.tsx"), "utf8");
  const policiesSrc = fs.readFileSync(path.join(ROOT, "src/app/policies/page.tsx"), "utf8");

  assert.match(termsSrc, /30-Minute Unpaid-Order Expiration/);
  assert.match(termsSrc, /independent printing shops/i);
  assert.match(privacySrc, /Backblaze B2/);
  assert.match(privacySrc, /Upstash Redis/);
  assert.match(policiesSrc, /A\. Refund Policy/);
  assert.match(policiesSrc, /H\. Notification Policy/);

  // 2. Policy acceptance API: rejects 401, 400, 403, and records version + timestamp for authenticated user
  let activeUser = null;
  const profileUpdates = [];
  const acceptRoute = loadTsModule("src/app/api/policies/accept/route.ts", {
    "@/lib/auth/get-authenticated-user": { getAuthenticatedUser: async () => activeUser },
    "@/lib/supabase/admin": {
      getServiceRoleClient: () => ({
        from(table) {
          if (table === "profiles") {
            return {
              update: (payload) => ({
                eq: async (_c, id) => {
                  profileUpdates.push({ id, ...payload });
                  return { error: null };
                },
              }),
            };
          }
          if (table === "shops") {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: { id: "11111111-1111-4111-8111-111111111111", owner_id: "other-owner" } }),
                }),
              }),
            };
          }
          return {};
        },
      }),
    },
  });

  const unauthRes = await acceptRoute.POST(
    new Request("http://localhost/api/policies/accept", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ accepted: true }),
    })
  );
  assert.equal(unauthRes.status, 401);

  activeUser = { id: "stu-1" };
  const badRes = await acceptRoute.POST(
    new Request("http://localhost/api/policies/accept", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ accepted: false }),
    })
  );
  assert.equal(badRes.status, 400);

  const forgeShopRes = await acceptRoute.POST(
    new Request("http://localhost/api/policies/accept", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ accepted: true, shopId: "11111111-1111-4111-8111-111111111111" }),
    })
  );
  assert.equal(forgeShopRes.status, 403);

  const okRes = await acceptRoute.POST(
    new Request("http://localhost/api/policies/accept", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ accepted: true }),
    })
  );
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json();
  assert.equal(okBody.accepted, true);
  assert.ok(okBody.termsVersion);
  assert.ok(okBody.acceptedAt);
  assert.equal(profileUpdates.length, 1);

  // 3. Registration & Footer link to /terms, /privacy, /policies
  const signupSrc = fs.readFileSync(path.join(ROOT, "src/components/auth/SignupForm.tsx"), "utf8");
  const regShopSrc = fs.readFileSync(path.join(ROOT, "src/components/auth/RegisterShopClient.tsx"), "utf8");
  const footerSrc = fs.readFileSync(path.join(ROOT, "src/components/layout/Footer.tsx"), "utf8");
  for (const src of [signupSrc, regShopSrc, footerSrc]) {
    assert.match(src, /\/terms/);
    assert.match(src, /\/privacy/);
    assert.match(src, /\/policies/);
  }
});
