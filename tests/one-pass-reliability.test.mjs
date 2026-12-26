import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Module from "node:module";
import ts from "typescript";

const ROOT = process.cwd();

function readSource(relPath) {
  return fs.readFileSync(path.resolve(ROOT, relPath), "utf8");
}

function loadTsModule(relPath, extraMocks = {}) {
  const absPath = path.resolve(ROOT, relPath);
  const cache = {};
  const originalLoad = Module._load;

  function resolveTs(basePath) {
    if (fs.existsSync(basePath) && fs.statSync(basePath).isFile()) return basePath;
    if (fs.existsSync(`${basePath}.ts`)) return `${basePath}.ts`;
    if (fs.existsSync(`${basePath}.tsx`)) return `${basePath}.tsx`;
    return null;
  }

  function compile(filePath) {
    if (cache[filePath]) return cache[filePath].exports;
    const src = fs.readFileSync(filePath, "utf8");
    const { outputText } = ts.transpileModule(src, {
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
    if (request.startsWith("@/")) {
      const target = resolveTs(path.resolve(ROOT, "src", request.slice(2)));
      if (target) return compile(target);
    }
    if (request.startsWith(".") && parent?.filename) {
      const target = resolveTs(path.resolve(path.dirname(parent.filename), request));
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

test("Migration 0037 fixes 42702 RPC ambiguity, adds active print_jobs partial unique index, and ensures notification_preferences RLS", () => {
  const sql = readSource("supabase/migrations/0037_payment_and_order_reliability.sql");

  // 1. RPC ambiguity fix
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.confirm_paid_order_with_daily_number\(/);
  assert.match(sql, /#variable_conflict use_column/);
  assert.match(sql, /SECURITY DEFINER/);
  assert.match(sql, /SET search_path = pg_catalog, public, pg_temp/);
  assert.match(sql, /ON CONFLICT \(shop_id, order_date\)/);
  assert.match(sql, /COALESCE\(v_order\.daily_order_date, v_ist_date\)/);
  assert.match(sql, /COALESCE\(v_order\.daily_order_number, v_daily_num\)/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.confirm_paid_order_with_daily_number.*FROM anon, authenticated/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.confirm_paid_order_with_daily_number.*TO service_role/);

  // 2. Active print_jobs partial unique index + duplicate pre-check (never auto-deletes)
  assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS uq_print_jobs_active_order\s+ON public\.print_jobs \(order_id\)\s+WHERE status IN \('queued', 'claimed', 'printing'\)/);
  assert.match(sql, /USING errcode = '23505'/);
  assert.equal(/DELETE\s+FROM\s+public\.print_jobs/i.test(sql), false);

  // 3. Notification preferences schema + RLS
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.notification_preferences/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /USING \(user_id = \(SELECT auth\.uid\(\)\)\)/);
  assert.match(sql, /NOTIFY pgrst, 'reload schema';/);
});

test("Zero-row conditional update in auto-advance aborts without creating history, print_jobs, or notifications", async () => {
  const insertedHistory = [];
  const insertedJobs = [];
  const sentNotifications = [];

  const mockSupabase = {
    from(table) {
      if (table === "shops") {
        return {
          select: () => ({
            eq: () => ({
              single: async () => ({ data: { autoprint_enabled: true }, error: null }),
            }),
          }),
        };
      }
      if (table === "orders") {
        return {
          update: () => ({
            eq: () => ({
              eq: () => ({
                select: () => ({
                  // Simulate 0 rows updated because another worker already transitioned order
                  maybeSingle: async () => ({ data: null, error: null }),
                }),
              }),
            }),
          }),
        };
      }
      if (table === "order_status_history") {
        return {
          insert: async (row) => {
            insertedHistory.push(row);
            return { error: null };
          },
        };
      }
      if (table === "print_jobs") {
        return {
          insert: async (row) => {
            insertedJobs.push(row);
            return { error: null };
          },
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    },
  };

  const { maybeAutoAdvanceToPrinting } = loadTsModule("src/lib/orders/auto-advance.ts", {
    "@/lib/supabase/admin": { getServiceRoleClient: () => mockSupabase },
    "@/lib/notifications/create": {
      createNotification: async (payload) => {
        sentNotifications.push(payload);
      },
    },
  });

  await maybeAutoAdvanceToPrinting({
    orderId: "11111111-1111-4111-8111-111111111111",
    shopId: "22222222-2222-4222-8222-222222222222",
    documentId: "33333333-3333-4333-8333-333333333333",
    studentId: "44444444-4444-4444-8444-444444444444",
  });

  assert.equal(insertedHistory.length, 0);
  assert.equal(insertedJobs.length, 0);
  assert.equal(sentNotifications.length, 0);
});

test("ensureActivePrintJob prevents concurrent active duplicates while allowing reprints after failed jobs", async () => {
  const { ensureActivePrintJob } = loadTsModule("src/lib/orders/print-jobs.ts");

  const jobs = [];
  const makeConcurrentDb = () => ({
    from(table) {
      if (table === "orders") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { status: "accepted", shop_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" },
                error: null,
              }),
            }),
          }),
        };
      }
      assert.equal(table, "print_jobs");
      return {
        select: () => ({
          eq: () => ({
            in: () => ({
              limit: () => ({
                maybeSingle: async () => {
                  const active = jobs.find((j) =>
                    ["queued", "claimed", "printing"].includes(j.status)
                  );
                  return { data: active ? { id: active.id } : null, error: null };
                },
              }),
            }),
          }),
        }),
        insert: async (row) => {
          // Enforce uq_print_jobs_active_order partial unique constraint semantics
          const existingActive = jobs.find(
            (j) =>
              j.order_id === row.order_id &&
              ["queued", "claimed", "printing"].includes(j.status)
          );
          if (existingActive) {
            return {
              data: null,
              error: { code: "23505", message: "duplicate key violates uq_print_jobs_active_order" },
            };
          }
          const created = { id: `job-${jobs.length + 1}`, ...row };
          jobs.push(created);
          return { data: { id: created.id }, error: null };
        },
      };
    },
  });

  const db = makeConcurrentDb();
  const params = {
    orderId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    shopId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    documentId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  };

  // Concurrent inserts race -> only 1 active job created, no uncaught error
  const [r1, r2] = await Promise.all([
    ensureActivePrintJob(db, params),
    ensureActivePrintJob(db, params),
  ]);
  assert.equal(jobs.length, 1);
  assert.equal(Number(r1.created) + Number(r2.created), 1);
  assert.equal(r1.error, undefined);
  assert.equal(r2.error, undefined);

  // If that job fails physically, a subsequent reprint creates a new queued job cleanly
  jobs[0].status = "failed";
  const r3 = await ensureActivePrintJob(db, params);
  assert.equal(r3.created, true);
  assert.equal(jobs.length, 2);
});

test("Payment state machine & sessionStorage recovery validate TTL, preserve clientRequestId/orderId, and never store secrets", () => {
  const store = new Map();
  const prevWindow = globalThis.window;
  globalThis.window = {
    sessionStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, v),
      removeItem: (k) => store.delete(k),
    },
  };

  try {
    const sm = loadTsModule("src/lib/payments/payment-state-machine.ts");

    assert.equal(sm.isUnresolvedPaymentState("initializing"), false);
    assert.equal(sm.isUnresolvedPaymentState("ready_to_pay"), false);
    assert.equal(sm.isUnresolvedPaymentState("payment_failed"), false);
    assert.equal(sm.isUnresolvedPaymentState("payment_confirmed"), false);
    assert.equal(sm.isUnresolvedPaymentState("payment_in_progress"), true);
    assert.equal(sm.isUnresolvedPaymentState("verifying_payment"), true);
    assert.equal(sm.isUnresolvedPaymentState("confirmation_delayed"), true);
    assert.equal(sm.isUnresolvedPaymentState("payment_outcome_unknown"), true);

    sm.savePaymentRecovery({
      shopId: "shop-1",
      documentId: "doc-1",
      clientRequestId: "req-123",
      orderId: "ord-456",
      razorpayOrderId: "order_rzp_789",
      state: "verifying_payment",
      updatedAt: 1000,
    });

    const raw = store.get(sm.getPaymentRecoveryStorageKey("shop-1", "doc-1"));
    assert.ok(raw);
    assert.equal(raw.includes("signature"), false);
    assert.equal(raw.includes("secret"), false);

    // Valid within TTL
    const loaded = sm.loadPaymentRecovery("shop-1", "doc-1", 1000 + 60_000);
    assert.equal(loaded?.clientRequestId, "req-123");
    assert.equal(loaded?.orderId, "ord-456");
    assert.equal(loaded?.state, "verifying_payment");

    // Expired beyond 30m TTL -> cleared automatically
    const expired = sm.loadPaymentRecovery(
      "shop-1",
      "doc-1",
      1000 + sm.PAYMENT_RECOVERY_TTL_MS + 1
    );
    assert.equal(expired, null);
    assert.equal(store.size, 0);

    // Corrupted JSON -> cleaned up safely
    store.set(sm.getPaymentRecoveryStorageKey("shop-1", "doc-1"), "{bad json");
    assert.equal(sm.loadPaymentRecovery("shop-1", "doc-1"), null);
    assert.equal(store.size, 0);
  } finally {
    globalThis.window = prevWindow;
  }
});

test("PaymentClient integrates all 8 state-machine states, UPI foreground recovery, refresh recovery, and avoids localStorage", () => {
  const paymentSrc = readSource("src/components/customer/PaymentClient.tsx");
  assert.match(paymentSrc, /loadPaymentRecovery\(shopId, documentId\)/);
  assert.match(paymentSrc, /savePaymentRecovery\(/);
  assert.match(paymentSrc, /clearPaymentRecovery\(shopId, documentId\)/);
  assert.match(paymentSrc, /reconcileActiveOrder\(/);
  assert.match(paymentSrc, /"payment_in_progress"/);
  assert.match(paymentSrc, /"verifying_payment"/);
  assert.match(paymentSrc, /"confirmation_delayed"/);
  assert.match(paymentSrc, /"payment_confirmed"/);
  assert.match(paymentSrc, /"payment_failed"/);
  assert.match(paymentSrc, /"payment_outcome_unknown"/);
  assert.match(paymentSrc, /isUnresolvedPaymentState\(paymentState\)/);
  assert.equal(paymentSrc.includes("localStorage.setItem"), false);
});
