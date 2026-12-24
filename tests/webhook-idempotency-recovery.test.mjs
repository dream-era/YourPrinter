import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import Module from "node:module";
import ts from "typescript";

const ROOT = process.cwd();
const ENC_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.ENCRYPTION_KEY = ENC_KEY;

const SHOP_A_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SHOP_B_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const STUDENT_ID = "44444444-4444-4444-8444-444444444444";
const DOC_A_ID = "d0ca0000-0000-4000-8000-000000000001";
const DOC_B_ID = "d0cb0000-0000-4000-8000-000000000002";
const WEBHOOK_SECRET_A = "whsec_shopA_test_111";
const WEBHOOK_SECRET_B = "whsec_shopB_test_222";

function encryptForTest(plaintext) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", Buffer.from(ENC_KEY, "hex"), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return {
    ciphertext: ciphertext.toString("base64"),
    iv: iv.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"),
  };
}

function hmacHex(secret, rawBody) {
  return crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
}

function createWebhookHarness() {
  const encKeyA = encryptForTest("shopA_secret_12345");
  const encWhA = encryptForTest(WEBHOOK_SECRET_A);
  const encKeyB = encryptForTest("shopB_secret_67890");
  const encWhB = encryptForTest(WEBHOOK_SECRET_B);

  const db = {
    profiles: [{ id: STUDENT_ID, role: "student", full_name: "Student Tester" }],
    shops: [
      { id: SHOP_A_ID, owner_id: "11111111-1111-4111-8111-111111111111", name: "Shop A", status: "active", autoprint_enabled: false },
      { id: SHOP_B_ID, owner_id: "22222222-2222-4222-8222-222222222222", name: "Shop B", status: "active", autoprint_enabled: false },
    ],
    shop_payment_settings: [
      {
        shop_id: SHOP_A_ID,
        status: "active",
        razorpay_key_id: "rzp_test_shopAkey01",
        razorpay_key_secret_enc: encKeyA.ciphertext,
        razorpay_key_secret_iv: encKeyA.iv,
        razorpay_key_secret_tag: encKeyA.authTag,
        razorpay_webhook_secret_enc: encWhA.ciphertext,
        razorpay_webhook_secret_iv: encWhA.iv,
        razorpay_webhook_secret_tag: encWhA.authTag,
        commission_bps: 1000,
      },
      {
        shop_id: SHOP_B_ID,
        status: "active",
        razorpay_key_id: "rzp_test_shopBkey02",
        razorpay_key_secret_enc: encKeyB.ciphertext,
        razorpay_key_secret_iv: encKeyB.iv,
        razorpay_key_secret_tag: encKeyB.authTag,
        razorpay_webhook_secret_enc: encWhB.ciphertext,
        razorpay_webhook_secret_iv: encWhB.iv,
        razorpay_webhook_secret_tag: encWhB.authTag,
        commission_bps: 1000,
      },
    ],
    documents: [
      { id: DOC_A_ID, shop_id: SHOP_A_ID, original_filename: "a.pdf", page_count: 5 },
      { id: DOC_B_ID, shop_id: SHOP_B_ID, original_filename: "b.pdf", page_count: 5 },
    ],
    orders: [],
    order_status_history: [],
    platform_commission_ledger: [],
    razorpay_webhook_events: [],
    notifications: [],
    push_subscriptions: [],
    notification_preferences: [],
    print_jobs: [],
    shop_staff: [],
  };

  let failOrderLookupOnce = false;
  let failMarkPaidCount = 0;
  let markPaidCalls = 0;
  let markPaidDelayMs = 0;
  let onBeforeMarkPaid = null;

  function makeBuilder(table) {
    const ops = [];
    let action = "select";
    let payload = null;

    const matchRows = () =>
      (db[table] || []).filter((row) =>
        ops.every(([op, col, val]) => {
          if (op === "eq") return row[col] === val;
          if (op === "in") return Array.isArray(val) && val.includes(row[col]);
          if (op === "is") return val === null ? row[col] == null : row[col] === val;
          return true;
        })
      );

    const run = () => {
      if (table === "orders" && action === "select" && failOrderLookupOnce) {
        failOrderLookupOnce = false;
        return { data: null, error: { code: "08006", message: "transient connection failure" } };
      }

      if (action === "insert") {
        const inputRows = Array.isArray(payload) ? payload : [payload];
        for (const r of inputRows) {
          if (table === "razorpay_webhook_events") {
            const dup = db[table].find(
              (ev) => ev.shop_id === r.shop_id && ev.event_id === r.event_id
            );
            if (dup) {
              return { data: null, error: { code: "23505", message: "duplicate key uq_razorpay_webhook_events_shop_event" } };
            }
          }
        }
        const rows = inputRows.map((r) => ({
          id: r.id || crypto.randomUUID(),
          created_at: r.created_at || new Date().toISOString(),
          ...r,
        }));
        db[table].push(...rows);
        return { data: rows, error: null };
      }

      if (action === "update") {
        const matched = matchRows();
        for (const r of matched) Object.assign(r, payload);
        return { data: matched.map((r) => ({ ...r })), error: null };
      }

      return { data: matchRows().map((r) => ({ ...r })), error: null };
    };

    const builder = {
      select() { return builder; },
      insert(val) { action = "insert"; payload = val; return builder; },
      update(val) { action = "update"; payload = val; return builder; },
      eq(col, val) { ops.push(["eq", col, val]); return builder; },
      in(col, val) { ops.push(["in", col, val]); return builder; },
      is(col, val) { ops.push(["is", col, val]); return builder; },
      order() { return builder; },
      limit() { return builder; },
      maybeSingle() {
        const res = run();
        return Promise.resolve({ data: res.data?.[0] ?? null, error: res.error });
      },
      single() {
        const res = run();
        if (res.error) return Promise.resolve({ data: null, error: res.error });
        if (!res.data?.length) return Promise.resolve({ data: null, error: { message: "No rows" } });
        return Promise.resolve({ data: res.data[0], error: null });
      },
      then(resolve, reject) {
        return Promise.resolve(run()).then(resolve, reject);
      },
    };
    return builder;
  }

  const fakeAdmin = {
    from: (t) => makeBuilder(t),
    rpc: async () => ({ data: null, error: { code: "PGRST202", message: "No RPC in mock" } }),
    auth: { admin: { getUserById: async () => ({ data: { user: null } }) } },
  };

  function loadRoute(overrideMarkOrderPaid = false) {
    const absPath = path.resolve(ROOT, "src/app/api/webhooks/razorpay/[shopId]/route.ts");
    const cache = new Map();

    const compile = (filePath) => {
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
    };

    const mocks = {
      "server-only": {},
      "next/server": {
        NextResponse: {
          json: (body, init) => Response.json(body, init),
        },
      },
      "@/lib/supabase/admin": { getServiceRoleClient: () => fakeAdmin },
      "@/lib/supabase/server": { getServiceRoleClient: () => fakeAdmin },
      "@/lib/security/rate-limit": {
        checkRateLimit: async () => ({ allowed: true, remaining: 10, resetAt: Date.now() + 60000 }),
        getStrictLimiter: () => null,
      },
      "@/lib/async/after": {
        runAfter: async (fn) => {
          await fn();
        },
      },
      "@/lib/notifications/email": { isSyntheticEmail: () => false, sendEmail: async () => {} },
      "@/lib/notifications/sms": { toE164India: (p) => p, sendSms: async () => {} },
    };

    const originalLoad = Module._load;
    Module._load = function patchedLoad(request, parent, isMain) {
      if (Object.prototype.hasOwnProperty.call(mocks, request)) return mocks[request];
      if (request.startsWith("@/")) {
        const target = path.resolve(ROOT, "src", request.slice(2));
        if (fs.existsSync(`${target}.ts`)) return compile(`${target}.ts`);
        if (fs.existsSync(path.join(target, "index.ts"))) return compile(path.join(target, "index.ts"));
      }
      return originalLoad.call(this, request, parent, isMain);
    };

    try {
      if (overrideMarkOrderPaid) {
        const realMarkPaid = compile(path.resolve(ROOT, "src/lib/orders/mark-paid.ts")).markOrderPaid;
        mocks["@/lib/orders/mark-paid"] = {
          markOrderPaid: async (args) => {
            markPaidCalls += 1;
            if (typeof onBeforeMarkPaid === "function") {
              await onBeforeMarkPaid(args, db);
            }
            if (markPaidDelayMs > 0) {
              await new Promise((r) => setTimeout(r, markPaidDelayMs));
            }
            if (failMarkPaidCount > 0) {
              failMarkPaidCount -= 1;
              throw new Error("Transient RPC timeout inside markOrderPaid");
            }
            return realMarkPaid(args);
          },
        };
      }
      return compile(absPath);
    } finally {
      Module._load = originalLoad;
    }
  }

  return {
    db,
    loadRoute,
    setFailOrderLookupOnce: (val) => {
      failOrderLookupOnce = val;
    },
    setFailMarkPaidCount: (n) => {
      failMarkPaidCount = n;
    },
    setMarkPaidDelayMs: (ms) => {
      markPaidDelayMs = ms;
    },
    setOnBeforeMarkPaid: (fn) => {
      onBeforeMarkPaid = fn;
    },
    getMarkPaidCalls: () => markPaidCalls,
    resetMarkPaidCalls: () => {
      markPaidCalls = 0;
    },
  };
}

function seedOrder(db, { id, shopId, rzpOrderId, amountPaise = 1000, status = "pending_payment", rzpPaymentId = null }) {
  db.orders.push({
    id,
    shop_id: shopId,
    student_id: STUDENT_ID,
    document_id: shopId === SHOP_A_ID ? DOC_A_ID : DOC_B_ID,
    status,
    amount_paise: amountPaise,
    razorpay_order_id: rzpOrderId,
    razorpay_payment_id: rzpPaymentId,
    print_options: { color: "bw", sides: "single", copies: 1 },
  });
}

function makeCapturedWebhookReq(shopId, secret, { eventId, rzpOrderId, rzpPaymentId, amount }) {
  const rawBody = JSON.stringify({
    event: "payment.captured",
    payload: {
      payment: {
        entity: {
          id: rzpPaymentId,
          order_id: rzpOrderId,
          status: "captured",
          currency: "INR",
          amount,
        },
      },
    },
  });
  return new Request(`http://localhost/api/webhooks/razorpay/${shopId}`, {
    method: "POST",
    headers: {
      "x-razorpay-signature": hmacHex(secret, rawBody),
      ...(eventId ? { "x-razorpay-event-id": eventId } : {}),
    },
    body: rawBody,
  });
}

test("1 & 2. Successful webhook processing marks processed post-confirmation; duplicate delivery skips markOrderPaid", async () => {
  const h = createWebhookHarness();
  const webhookRoute = h.loadRoute(true);
  const orderId = crypto.randomUUID();
  seedOrder(h.db, { id: orderId, shopId: SHOP_A_ID, rzpOrderId: "order_wh_1", amountPaise: 1500 });

  const req1 = makeCapturedWebhookReq(SHOP_A_ID, WEBHOOK_SECRET_A, {
    eventId: "evt_ok_1",
    rzpOrderId: "order_wh_1",
    rzpPaymentId: "pay_ok_1",
    amount: 1500,
  });
  const res1 = await webhookRoute.POST(req1, { params: Promise.resolve({ shopId: SHOP_A_ID }) });
  assert.equal(res1.status, 200);
  assert.equal((await res1.json()).received, true);

  assert.equal(h.db.orders[0].status, "accepted");
  assert.equal(h.db.orders[0].razorpay_payment_id, "pay_ok_1");
  assert.equal(h.db.platform_commission_ledger.length, 1);
  assert.equal(h.getMarkPaidCalls(), 1);

  const evRow = h.db.razorpay_webhook_events.find((e) => e.event_id === "evt_ok_1");
  assert.equal(evRow.status, "processed");
  assert.ok(evRow.processed_at);

  const req2 = makeCapturedWebhookReq(SHOP_A_ID, WEBHOOK_SECRET_A, {
    eventId: "evt_ok_1",
    rzpOrderId: "order_wh_1",
    rzpPaymentId: "pay_ok_1",
    amount: 1500,
  });
  const res2 = await webhookRoute.POST(req2, { params: Promise.resolve({ shopId: SHOP_A_ID }) });
  assert.equal(res2.status, 200);
  assert.equal((await res2.json()).duplicate, true);
  assert.equal(h.getMarkPaidCalls(), 1);
  assert.equal(h.db.platform_commission_ledger.length, 1);
});

test("3. Concurrent duplicate deliveries run markOrderPaid exactly once and both return HTTP 200", async () => {
  const h = createWebhookHarness();
  const webhookRoute = h.loadRoute(true);
  const orderId = crypto.randomUUID();
  seedOrder(h.db, { id: orderId, shopId: SHOP_A_ID, rzpOrderId: "order_conc_1", amountPaise: 2000 });
  h.setMarkPaidDelayMs(30);

  const [r1, r2] = await Promise.all([
    webhookRoute.POST(
      makeCapturedWebhookReq(SHOP_A_ID, WEBHOOK_SECRET_A, {
        eventId: "evt_conc_1",
        rzpOrderId: "order_conc_1",
        rzpPaymentId: "pay_conc_1",
        amount: 2000,
      }),
      { params: Promise.resolve({ shopId: SHOP_A_ID }) }
    ),
    webhookRoute.POST(
      makeCapturedWebhookReq(SHOP_A_ID, WEBHOOK_SECRET_A, {
        eventId: "evt_conc_1",
        rzpOrderId: "order_conc_1",
        rzpPaymentId: "pay_conc_1",
        amount: 2000,
      }),
      { params: Promise.resolve({ shopId: SHOP_A_ID }) }
    ),
  ]);

  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  const bodies = [await r1.json(), await r2.json()];
  assert.equal(bodies.filter((b) => b.duplicate === true).length, 1);
  assert.equal(h.getMarkPaidCalls(), 1);
  assert.equal(h.db.orders[0].status, "accepted");
  assert.equal(h.db.platform_commission_ledger.length, 1);
  assert.equal(h.db.order_status_history.length, 1);
});

test("4 & 6. Transient markOrderPaid() failure marks event failed, returns HTTP 500, and retry succeeds", async () => {
  const h = createWebhookHarness();
  const webhookRoute = h.loadRoute(true);
  const orderId = crypto.randomUUID();
  seedOrder(h.db, { id: orderId, shopId: SHOP_A_ID, rzpOrderId: "order_retry_1", amountPaise: 1200 });
  h.setFailMarkPaidCount(1);

  const resFail = await webhookRoute.POST(
    makeCapturedWebhookReq(SHOP_A_ID, WEBHOOK_SECRET_A, {
      eventId: "evt_retry_1",
      rzpOrderId: "order_retry_1",
      rzpPaymentId: "pay_retry_1",
      amount: 1200,
    }),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal(resFail.status, 500);
  assert.equal(h.db.orders[0].status, "pending_payment");

  const failedEv = h.db.razorpay_webhook_events.find((e) => e.event_id === "evt_retry_1");
  assert.equal(failedEv.status, "failed");
  assert.equal(failedEv.processed_at, null);
  assert.ok(failedEv.last_error.includes("Transient RPC timeout"));

  // Razorpay retries with the exact same event_id -> re-claims failed row and completes cleanly
  const resRetry = await webhookRoute.POST(
    makeCapturedWebhookReq(SHOP_A_ID, WEBHOOK_SECRET_A, {
      eventId: "evt_retry_1",
      rzpOrderId: "order_retry_1",
      rzpPaymentId: "pay_retry_1",
      amount: 1200,
    }),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal(resRetry.status, 200);
  assert.equal((await resRetry.json()).duplicate, undefined);
  assert.equal(h.db.orders[0].status, "accepted");
  assert.equal(h.db.platform_commission_ledger.length, 1);

  const processedEv = h.db.razorpay_webhook_events.find((e) => e.event_id === "evt_retry_1");
  assert.equal(processedEv.status, "processed");
  assert.equal(processedEv.attempts, 2);
  assert.ok(processedEv.processed_at);
});

test("5. Database failure during order lookup marks event failed, returns HTTP 500, and retry succeeds", async () => {
  const h = createWebhookHarness();
  const webhookRoute = h.loadRoute(true);
  const orderId = crypto.randomUUID();
  seedOrder(h.db, { id: orderId, shopId: SHOP_A_ID, rzpOrderId: "order_db_1", amountPaise: 900 });
  h.setFailOrderLookupOnce(true);

  const resDbErr = await webhookRoute.POST(
    makeCapturedWebhookReq(SHOP_A_ID, WEBHOOK_SECRET_A, {
      eventId: "evt_db_1",
      rzpOrderId: "order_db_1",
      rzpPaymentId: "pay_db_1",
      amount: 900,
    }),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal(resDbErr.status, 500);
  assert.equal(h.db.orders[0].status, "pending_payment");
  assert.equal(h.db.razorpay_webhook_events[0].status, "failed");

  const resOk = await webhookRoute.POST(
    makeCapturedWebhookReq(SHOP_A_ID, WEBHOOK_SECRET_A, {
      eventId: "evt_db_1",
      rzpOrderId: "order_db_1",
      rzpPaymentId: "pay_db_1",
      amount: 900,
    }),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal(resOk.status, 200);
  assert.equal(h.db.orders[0].status, "accepted");
  assert.equal(h.db.razorpay_webhook_events[0].status, "processed");
});

test("7. Recovery from an event stuck in 'processing' after worker crash vs active fresh lock (503)", async () => {
  const h = createWebhookHarness();
  const webhookRoute = h.loadRoute(true);
  const staleOrderId = crypto.randomUUID();
  seedOrder(h.db, { id: staleOrderId, shopId: SHOP_A_ID, rzpOrderId: "order_stale_1", amountPaise: 1100 });

  // Simulate a crashed worker that locked the event 2 minutes ago
  h.db.razorpay_webhook_events.push({
    id: crypto.randomUUID(),
    shop_id: SHOP_A_ID,
    event_id: "evt_stale_1",
    event_type: "payment.captured",
    status: "processing",
    attempts: 1,
    locked_at: new Date(Date.now() - 120_000).toISOString(),
    processed_at: null,
  });

  const staleRecoveryRes = await webhookRoute.POST(
    makeCapturedWebhookReq(SHOP_A_ID, WEBHOOK_SECRET_A, {
      eventId: "evt_stale_1",
      rzpOrderId: "order_stale_1",
      rzpPaymentId: "pay_stale_1",
      amount: 1100,
    }),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal(staleRecoveryRes.status, 200);
  assert.equal(h.db.orders[0].status, "accepted");
  const recoveredEv = h.db.razorpay_webhook_events.find((e) => e.event_id === "evt_stale_1");
  assert.equal(recoveredEv.status, "processed");
  assert.equal(recoveredEv.attempts, 2);

  // Fresh active lock from another worker returns 503 (triggers retry if sibling dies, never false 200)
  h.db.razorpay_webhook_events.push({
    id: crypto.randomUUID(),
    shop_id: SHOP_A_ID,
    event_id: "evt_fresh_lock",
    event_type: "payment.captured",
    status: "processing",
    attempts: 1,
    locked_at: new Date().toISOString(),
    processed_at: null,
  });
  const activeLockRes = await webhookRoute.POST(
    makeCapturedWebhookReq(SHOP_A_ID, WEBHOOK_SECRET_A, {
      eventId: "evt_fresh_lock",
      rzpOrderId: "order_stale_1",
      rzpPaymentId: "pay_stale_1",
      amount: 1100,
    }),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal(activeLockRes.status, 503);
});

test("8. Cross-shop event isolation: shared event_id on Shop A cannot block or mutate Shop B", async () => {
  const h = createWebhookHarness();
  const webhookRoute = h.loadRoute(true);
  const orderAId = crypto.randomUUID();
  const orderBId = crypto.randomUUID();
  seedOrder(h.db, { id: orderAId, shopId: SHOP_A_ID, rzpOrderId: "order_iso_A", amountPaise: 1000 });
  seedOrder(h.db, { id: orderBId, shopId: SHOP_B_ID, rzpOrderId: "order_iso_B", amountPaise: 1800 });

  // Shop A processes eventId "evt_shared_01"
  const resA = await webhookRoute.POST(
    makeCapturedWebhookReq(SHOP_A_ID, WEBHOOK_SECRET_A, {
      eventId: "evt_shared_01",
      rzpOrderId: "order_iso_A",
      rzpPaymentId: "pay_iso_A",
      amount: 1000,
    }),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal(resA.status, 200);

  // Shop B receives its own independent event with same event_id -> must NOT collide as duplicate
  const resB = await webhookRoute.POST(
    makeCapturedWebhookReq(SHOP_B_ID, WEBHOOK_SECRET_B, {
      eventId: "evt_shared_01",
      rzpOrderId: "order_iso_B",
      rzpPaymentId: "pay_iso_B",
      amount: 1800,
    }),
    { params: Promise.resolve({ shopId: SHOP_B_ID }) }
  );
  assert.equal(resB.status, 200);
  assert.equal((await resB.json()).duplicate, undefined);
  assert.equal(h.db.orders.find((o) => o.id === orderAId).status, "accepted");
  assert.equal(h.db.orders.find((o) => o.id === orderBId).status, "accepted");
});

test("9. Already-paid order receiving another payment event remains idempotent and protects existing payment ID", async () => {
  const h = createWebhookHarness();
  const webhookRoute = h.loadRoute(true);
  const orderId = crypto.randomUUID();
  seedOrder(h.db, {
    id: orderId,
    shopId: SHOP_A_ID,
    rzpOrderId: "order_paid_1",
    amountPaise: 1400,
    status: "accepted",
    rzpPaymentId: "pay_original_1",
  });

  // Same payment ID with brand-new event_id -> markOrderPaid is a safe no-op
  const resSame = await webhookRoute.POST(
    makeCapturedWebhookReq(SHOP_A_ID, WEBHOOK_SECRET_A, {
      eventId: "evt_paid_again_1",
      rzpOrderId: "order_paid_1",
      rzpPaymentId: "pay_original_1",
      amount: 1400,
    }),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal(resSame.status, 200);
  assert.equal(h.db.orders[0].razorpay_payment_id, "pay_original_1");
  assert.equal(h.db.platform_commission_ledger.length, 0);

  // Conflicting payment ID on already-paid order -> ignored safely without overwriting payment ID
  const resConflict = await webhookRoute.POST(
    makeCapturedWebhookReq(SHOP_A_ID, WEBHOOK_SECRET_A, {
      eventId: "evt_paid_conflict_2",
      rzpOrderId: "order_paid_1",
      rzpPaymentId: "pay_conflicting_99",
      amount: 1400,
    }),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal(resConflict.status, 200);
  assert.equal(h.db.orders[0].razorpay_payment_id, "pay_original_1");
});

test("10. Fencing token: old worker cannot mark a newer processed or active event as failed (0 rows affected)", async () => {
  const h = createWebhookHarness();
  const webhookRoute = h.loadRoute(true);
  const orderId = crypto.randomUUID();
  seedOrder(h.db, { id: orderId, shopId: SHOP_A_ID, rzpOrderId: "order_fence_fail_1", amountPaise: 1200 });

  // Scenario A: Newer worker already superseded lease (attempts=2) and finished processed; old worker then fails.
  h.setFailMarkPaidCount(1);
  h.setOnBeforeMarkPaid((_args, db) => {
    const row = db.razorpay_webhook_events.find((e) => e.event_id === "evt_fence_fail_1");
    row.status = "processed";
    row.attempts = 2;
    row.processed_at = new Date().toISOString();
  });

  const staleFailOnProcessed = await webhookRoute.POST(
    makeCapturedWebhookReq(SHOP_A_ID, WEBHOOK_SECRET_A, {
      eventId: "evt_fence_fail_1",
      rzpOrderId: "order_fence_fail_1",
      rzpPaymentId: "pay_fence_fail_1",
      amount: 1200,
    }),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  // Zero rows updated on fail mark; reads newer state -> already processed -> 200 duplicate without clobbering status!
  assert.equal(staleFailOnProcessed.status, 200);
  assert.equal((await staleFailOnProcessed.json()).duplicate, true);
  const preservedProcessed = h.db.razorpay_webhook_events.find((e) => e.event_id === "evt_fence_fail_1");
  assert.equal(preservedProcessed.status, "processed");
  assert.equal(preservedProcessed.attempts, 2);

  // Scenario B: Newer worker superseded lease (attempts=2, still processing); old worker fails -> 503, attempts=2 untouched.
  seedOrder(h.db, { id: crypto.randomUUID(), shopId: SHOP_A_ID, rzpOrderId: "order_fence_fail_2", amountPaise: 1200 });
  h.setFailMarkPaidCount(1);
  h.setOnBeforeMarkPaid((_args, db) => {
    const row = db.razorpay_webhook_events.find((e) => e.event_id === "evt_fence_fail_2");
    row.status = "processing";
    row.attempts = 2;
    row.locked_at = new Date().toISOString();
  });

  const staleFailOnActive = await webhookRoute.POST(
    makeCapturedWebhookReq(SHOP_A_ID, WEBHOOK_SECRET_A, {
      eventId: "evt_fence_fail_2",
      rzpOrderId: "order_fence_fail_2",
      rzpPaymentId: "pay_fence_fail_2",
      amount: 1200,
    }),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal(staleFailOnActive.status, 503);
  const untouchedActive = h.db.razorpay_webhook_events.find((e) => e.event_id === "evt_fence_fail_2");
  assert.equal(untouchedActive.status, "processing");
  assert.equal(untouchedActive.attempts, 2);
});

test("11. Fencing token: old worker finishing late cannot finalize a lost lease, while new worker finalizes cleanly", async () => {
  const h = createWebhookHarness();
  const webhookRoute = h.loadRoute(true);
  const orderId = crypto.randomUUID();
  seedOrder(h.db, { id: orderId, shopId: SHOP_A_ID, rzpOrderId: "order_fence_fin_1", amountPaise: 1500 });

  // Old worker (attempts=1) loses its lease while running markOrderPaid to a newer worker (attempts=2, status='failed' or 'processing')
  h.setOnBeforeMarkPaid((_args, db) => {
    const row = db.razorpay_webhook_events.find((e) => e.event_id === "evt_fence_fin_1");
    row.status = "processing";
    row.attempts = 2;
    row.locked_at = new Date().toISOString();
  });

  const oldWorkerLateRes = await webhookRoute.POST(
    makeCapturedWebhookReq(SHOP_A_ID, WEBHOOK_SECRET_A, {
      eventId: "evt_fence_fin_1",
      rzpOrderId: "order_fence_fin_1",
      rzpPaymentId: "pay_fence_fin_1",
      amount: 1500,
    }),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  // Zero rows updated at finalization -> current status is 'processing' (attempts=2) -> returns retryable 503, not 200!
  assert.equal(oldWorkerLateRes.status, 503);
  const stillLockedByNewer = h.db.razorpay_webhook_events.find((e) => e.event_id === "evt_fence_fin_1");
  assert.equal(stillLockedByNewer.status, "processing");
  assert.equal(stillLockedByNewer.attempts, 2);
  assert.equal(stillLockedByNewer.processed_at, null);

  // Simulate newer worker's lease becoming stale and retry claiming attempts=3 -> new worker finalizes its own lease -> 200!
  h.setOnBeforeMarkPaid(null);
  stillLockedByNewer.locked_at = new Date(Date.now() - 120_000).toISOString();
  const newWorkerRes = await webhookRoute.POST(
    makeCapturedWebhookReq(SHOP_A_ID, WEBHOOK_SECRET_A, {
      eventId: "evt_fence_fin_1",
      rzpOrderId: "order_fence_fin_1",
      rzpPaymentId: "pay_fence_fin_1",
      amount: 1500,
    }),
    { params: Promise.resolve({ shopId: SHOP_A_ID }) }
  );
  assert.equal(newWorkerRes.status, 200);
  const finalized = h.db.razorpay_webhook_events.find((e) => e.event_id === "evt_fence_fin_1");
  assert.equal(finalized.status, "processed");
  assert.equal(finalized.attempts, 3);
  assert.ok(finalized.processed_at);
});

test("12. Migration 0036 SQL backfill & idempotency verification", () => {
  const migrationSql = fs.readFileSync(
    path.join(ROOT, "supabase/migrations/0036_webhook_event_idempotency.sql"),
    "utf8"
  );

  // Verify SQL contains idempotent schema DDL, historical backfill, RLS & service_role-only grants
  assert.match(migrationSql, /create table if not exists public\.razorpay_webhook_events/i);
  assert.match(migrationSql, /add column if not exists status text not null default 'processing'/i);
  assert.match(
    migrationSql,
    /update public\.razorpay_webhook_events\s+set status = 'processed'[\s\S]*where processed_at is not null\s+and status = 'processing'/i
  );
  assert.match(migrationSql, /enable row level security/i);
  assert.match(migrationSql, /revoke all on table public\.razorpay_webhook_events from public, anon, authenticated/i);
  assert.match(migrationSql, /grant all on table public\.razorpay_webhook_events to service_role/i);

  // Simulate pre-status upgrade + repeated migration execution
  const rows = [
    { event_id: "hist_done", status: "processing", processed_at: "2026-12-20T10:00:00.000Z" }, // added status='processing' default on historical processed row
    { event_id: "unfinished_proc", status: "processing", processed_at: null },
    { event_id: "unfinished_fail", status: "failed", processed_at: null },
  ];

  const applyBackfillOnce = () => {
    for (const r of rows) {
      if (r.processed_at !== null && r.status === "processing") {
        r.status = "processed";
      }
    }
  };

  applyBackfillOnce();
  assert.equal(rows[0].status, "processed");
  assert.equal(rows[1].status, "processing");
  assert.equal(rows[2].status, "failed");

  // Re-running migration backfill leaves processed, processing, and failed states completely intact
  applyBackfillOnce();
  assert.equal(rows[0].status, "processed");
  assert.equal(rows[1].status, "processing");
  assert.equal(rows[2].status, "failed");
});
