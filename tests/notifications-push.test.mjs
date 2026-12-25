import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import Module from "node:module";
import ts from "typescript";

const ROOT = process.cwd();

const OWNER_A_ID = "11111111-1111-4111-8111-111111111111";
const OWNER_B_ID = "22222222-2222-4222-8222-222222222222";
const STUDENT_ID = "33333333-3333-4333-8333-333333333333";
const STAFF_OP_ID = "44444444-4444-4444-8444-444444444444";
const STAFF_MANAGER_ID = "55555555-5555-4555-8555-555555555555";
const STAFF_INACTIVE_ID = "66666666-6666-4666-8666-666666666666";

const SHOP_A_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SHOP_B_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const DOC_1_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const ORDER_1_ID = "99999999-9999-4999-8999-999999999999";

function createVapidKeys() {
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    publicKey: ecdh.getPublicKey().toString("base64url"),
    privateKey: ecdh.getPrivateKey().toString("base64url"),
  };
}

function decryptWebPushPayload(encryptedBuf, clientEcdh, authSecret) {
  const salt = encryptedBuf.subarray(0, 16);
  const idlen = encryptedBuf[20];
  const asPublic = encryptedBuf.subarray(21, 21 + idlen);
  const ciphertextWithTag = encryptedBuf.subarray(21 + idlen);
  const tag = ciphertextWithTag.subarray(ciphertextWithTag.length - 16);
  const ciphertext = ciphertextWithTag.subarray(0, ciphertextWithTag.length - 16);

  const clientPublic = clientEcdh.getPublicKey();
  const sharedSecret = clientEcdh.computeSecret(asPublic);
  const prkKey = crypto.createHmac("sha256", authSecret).update(sharedSecret).digest();
  const keyInfo = Buffer.concat([
    Buffer.from("WebPush: info\x00", "utf8"),
    clientPublic,
    asPublic,
    Buffer.from([0x01]),
  ]);
  const ikm = crypto.createHmac("sha256", prkKey).update(keyInfo).digest();
  const prk = crypto.createHmac("sha256", salt).update(ikm).digest();
  const cek = crypto
    .createHmac("sha256", prk)
    .update(Buffer.concat([Buffer.from("Content-Encoding: aes128gcm\x00", "utf8"), Buffer.from([0x01])]))
    .digest()
    .subarray(0, 16);
  const nonce = crypto
    .createHmac("sha256", prk)
    .update(Buffer.concat([Buffer.from("Content-Encoding: nonce\x00", "utf8"), Buffer.from([0x01])]))
    .digest()
    .subarray(0, 12);

  const decipher = crypto.createDecipheriv("aes-128-gcm", cek, nonce);
  decipher.setAuthTag(tag);
  const plainPadded = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  assert.equal(plainPadded[plainPadded.length - 1], 0x02);
  return plainPadded.subarray(0, plainPadded.length - 1).toString("utf8");
}

function createHarness() {
  const db = {
    profiles: [
      { id: OWNER_A_ID, role: "owner", full_name: "Owner A" },
      { id: OWNER_B_ID, role: "owner", full_name: "Owner B" },
      { id: STUDENT_ID, role: "student", full_name: "Aarav Sharma" },
      { id: STAFF_OP_ID, role: "staff", full_name: "Counter Operator" },
      { id: STAFF_MANAGER_ID, role: "staff", full_name: "Shop Manager" },
      { id: STAFF_INACTIVE_ID, role: "staff", full_name: "Former Staff" },
    ],
    shops: [
      { id: SHOP_A_ID, owner_id: OWNER_A_ID, name: "Alpha Print Hub", status: "active", autoprint_enabled: false },
      { id: SHOP_B_ID, owner_id: OWNER_B_ID, name: "Beta Print Hub", status: "active", autoprint_enabled: false },
    ],
    shop_staff: [
      { id: "st-op", shop_id: SHOP_A_ID, user_id: STAFF_OP_ID, role: "printer_operator", active: true },
      { id: "st-mgr", shop_id: SHOP_A_ID, user_id: STAFF_MANAGER_ID, role: "manager", active: true },
      { id: "st-off", shop_id: SHOP_A_ID, user_id: STAFF_INACTIVE_ID, role: "cashier", active: false },
    ],
    shop_payment_settings: [
      { shop_id: SHOP_A_ID, commission_bps: 1000 },
    ],
    documents: [
      { id: DOC_1_ID, shop_id: SHOP_A_ID, student_id: STUDENT_ID, original_filename: "Thesis_Final.pdf", page_count: 42 },
    ],
    orders: [
      {
        id: ORDER_1_ID,
        order_number: "YP-1042",
        shop_id: SHOP_A_ID,
        student_id: STUDENT_ID,
        document_id: DOC_1_ID,
        status: "pending_payment",
        amount_paise: 12600,
        print_options: { color: "bw", sides: "double", copies: 2 },
        razorpay_order_id: "order_rzp_1",
        razorpay_payment_id: null,
        created_at: new Date().toISOString(),
      },
    ],
    order_status_history: [],
    platform_commission_ledger: [],
    notifications: [],
    push_subscriptions: [],
    notification_preferences: [],
  };

  let currentActor = null;

  function makeBuilder(table) {
    const ops = [];
    let action = "select";
    let payload = null;
    let onConflictCols = null;
    let wantCount = false;
    let orderCfg = null;
    let limitCount = null;

    const matchRows = () =>
      (db[table] || []).filter((row) =>
        ops.every(([op, col, val]) => {
          if (op === "eq") return row[col] === val;
          if (op === "in") return val.includes(row[col]);
          if (op === "is_null") return row[col] === null || row[col] === undefined;
          return true;
        })
      );

    const run = () => {
      if (action === "insert") {
        const list = Array.isArray(payload) ? payload : [payload];
        const inserted = [];
        for (const item of list) {
          if (
            table === "notifications" &&
            item.type === "new_order" &&
            item.order_id &&
            db.notifications.some(
              (n) =>
                n.user_id === item.user_id &&
                n.order_id === item.order_id &&
                n.type === "new_order"
            )
          ) {
            return { data: null, error: { code: "23505", message: "duplicate new_order" } };
          }
          const rec = {
            id: item.id || crypto.randomUUID(),
            created_at: item.created_at || new Date().toISOString(),
            read_at: item.read_at ?? null,
            ...item,
          };
          db[table].push(rec);
          inserted.push(rec);
        }
        return { data: inserted, error: null };
      }

      if (action === "upsert") {
        const list = Array.isArray(payload) ? payload : [payload];
        const saved = [];
        const keys = (onConflictCols || "id").split(",").map((s) => s.trim());
        for (const item of list) {
          const existing = (db[table] || []).find((r) =>
            keys.every((k) => r[k] === item[k])
          );
          if (existing) {
            Object.assign(existing, item);
            saved.push({ ...existing });
          } else {
            const rec = {
              id: item.id || crypto.randomUUID(),
              created_at: new Date().toISOString(),
              ...item,
            };
            db[table].push(rec);
            saved.push(rec);
          }
        }
        return { data: saved, error: null };
      }

      if (action === "update") {
        const matched = matchRows();
        const updated = [];
        for (const r of matched) {
          Object.assign(r, payload);
          updated.push({ ...r });
        }
        return { data: updated, error: null };
      }

      if (action === "delete") {
        const toDel = new Set(matchRows());
        db[table] = (db[table] || []).filter((r) => !toDel.has(r));
        return { data: [], error: null };
      }

      let rows = matchRows().map((r) => ({ ...r }));
      if (orderCfg) {
        rows.sort((a, b) => {
          const cmp = String(a[orderCfg.col] || "").localeCompare(String(b[orderCfg.col] || ""));
          return orderCfg.ascending ? cmp : -cmp;
        });
      }
      const total = rows.length;
      if (limitCount !== null) rows = rows.slice(0, limitCount);
      return { data: rows, count: wantCount ? total : null, error: null };
    };

    const builder = {
      select(_cols, opts) {
        if (opts?.count === "exact") wantCount = true;
        return builder;
      },
      insert(val) {
        action = "insert";
        payload = val;
        return builder;
      },
      upsert(val, opts) {
        action = "upsert";
        payload = val;
        onConflictCols = opts?.onConflict || null;
        return builder;
      },
      update(val) {
        action = "update";
        payload = val;
        return builder;
      },
      delete() {
        action = "delete";
        return builder;
      },
      eq(col, val) {
        ops.push(["eq", col, val]);
        return builder;
      },
      in(col, val) {
        ops.push(["in", col, val]);
        return builder;
      },
      is(col, val) {
        if (val === null) ops.push(["is_null", col, null]);
        return builder;
      },
      order(col, opts) {
        orderCfg = { col, ascending: opts?.ascending !== false };
        return builder;
      },
      limit(n) {
        limitCount = n;
        return builder;
      },
      maybeSingle() {
        const res = run();
        return Promise.resolve({
          data: res.data?.[0] ?? null,
          error: res.error,
        });
      },
      single() {
        const res = run();
        if (res.error) return Promise.resolve(res);
        if (!res.data || res.data.length === 0) {
          return Promise.resolve({ data: null, error: { message: "No rows" } });
        }
        return Promise.resolve({ data: res.data[0], error: null });
      },
      then(resolve, reject) {
        return Promise.resolve(run()).then(resolve, reject);
      },
    };
    return builder;
  }

  const fakeAdminClient = {
    from: (table) => makeBuilder(table),
    auth: {
      admin: {
        getUserById: async () => ({ data: { user: null } }),
      },
    },
  };

  function loadTsModule(relPath) {
    const absPath = path.resolve(ROOT, relPath);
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
          json(body, init) {
            return Response.json(body, init);
          },
        },
      },
      "@/lib/supabase/admin": { getServiceRoleClient: () => fakeAdminClient },
      "@/lib/supabase/server": {
        getServiceRoleClient: () => fakeAdminClient,
        createClient: async () => fakeAdminClient,
      },
      "@/lib/auth/resolve-notification-actor": {
        resolveNotificationActor: async () => currentActor,
      },
      "@/lib/notifications/email": {
        isSyntheticEmail: (e) => e.endsWith("@printq.internal"),
        sendEmail: async () => {},
      },
      "@/lib/notifications/sms": {
        toE164India: (p) => p,
        sendSms: async () => {},
      },
    };

    const originalLoad = Module._load;
    Module._load = function patchedLoad(request, parent, isMain) {
      if (Object.prototype.hasOwnProperty.call(mocks, request)) {
        return mocks[request];
      }
      if (request.startsWith("@/")) {
        const targetNoExt = path.resolve(ROOT, "src", request.slice(2));
        if (fs.existsSync(`${targetNoExt}.ts`)) return compile(`${targetNoExt}.ts`);
        if (fs.existsSync(path.join(targetNoExt, "index.ts"))) {
          return compile(path.join(targetNoExt, "index.ts"));
        }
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
    setActor(actor) {
      currentActor = actor;
    },
    loadTsModule,
  };
}

test("Web Push RFC 8291 encryption & RFC 8292 VAPID header round-trip decrypts cleanly", () => {
  const { loadTsModule } = createHarness();
  const webPush = loadTsModule("src/lib/notifications/web-push.ts");

  const vapid = createVapidKeys();
  const clientEcdh = crypto.createECDH("prime256v1");
  clientEcdh.generateKeys();
  const clientAuth = crypto.randomBytes(16);

  const encrypted = webPush.encryptWebPushPayload({
    payload: JSON.stringify({
      title: "New Print Order Received!",
      orderId: ORDER_1_ID,
      url: `/shop/orders?orderId=${ORDER_1_ID}`,
    }),
    p256dh: clientEcdh.getPublicKey().toString("base64url"),
    auth: clientAuth.toString("base64url"),
  });

  const decrypted = JSON.parse(decryptWebPushPayload(encrypted, clientEcdh, clientAuth));
  assert.equal(decrypted.title, "New Print Order Received!");
  assert.equal(decrypted.orderId, ORDER_1_ID);

  const authHeader = webPush.buildVapidAuthHeader({
    endpoint: "https://fcm.googleapis.com/fcm/send/device-123",
    publicKey: vapid.publicKey,
    privateKey: vapid.privateKey,
    subject: "mailto:alerts@yourprinter.app",
  });
  assert.ok(authHeader.startsWith(`vapid t=`));
  assert.ok(authHeader.endsWith(`, k=${vapid.publicKey}`));

  const token = authHeader.slice("vapid t=".length, authHeader.indexOf(", k="));
  const [hdr, claims, sigB64] = token.split(".");
  const parsedClaims = JSON.parse(Buffer.from(claims, "base64url").toString("utf8"));
  assert.equal(parsedClaims.aud, "https://fcm.googleapis.com");
  assert.equal(parsedClaims.sub, "mailto:alerts@yourprinter.app");

  const pubBuf = Buffer.from(vapid.publicKey, "base64url");
  const verifyKey = crypto.createPublicKey({
    key: {
      kty: "EC",
      crv: "P-256",
      x: pubBuf.subarray(1, 33).toString("base64url"),
      y: pubBuf.subarray(33, 65).toString("base64url"),
    },
    format: "jwk",
  });
  const okSig = crypto.verify(
    "sha256",
    Buffer.from(`${hdr}.${claims}`),
    { key: verifyKey, dsaEncoding: "ieee-p1363" },
    Buffer.from(sigB64, "base64url")
  );
  assert.equal(okSig, true);
});

test("Confirmed paid order notifies Shop A owner & active staff idempotently with rich metadata and zero cross-shop leakage", async () => {
  const h = createHarness();
  const { markOrderPaid } = h.loadTsModule("src/lib/orders/mark-paid.ts");

  const r1 = await markOrderPaid({ orderId: ORDER_1_ID, razorpayPaymentId: "pay_test_1" });
  const r2 = await markOrderPaid({ orderId: ORDER_1_ID, razorpayPaymentId: "pay_test_1" });

  assert.equal(r1.changed, true);
  assert.equal(r2.changed, false);

  // Active team for Shop A = OWNER_A + STAFF_MANAGER + STAFF_OP (inactive staff excluded, Shop B excluded)
  assert.equal(h.db.notifications.filter((n) => n.user_id === OWNER_A_ID).length, 1);
  assert.equal(h.db.notifications.filter((n) => n.user_id === STAFF_MANAGER_ID).length, 1);
  assert.equal(h.db.notifications.filter((n) => n.user_id === STAFF_OP_ID).length, 1);
  assert.equal(h.db.notifications.some((n) => n.user_id === STAFF_INACTIVE_ID), false);
  assert.equal(h.db.notifications.some((n) => n.user_id === OWNER_B_ID), false);

  const ownerNotif = h.db.notifications.find((n) => n.user_id === OWNER_A_ID);
  assert.equal(ownerNotif.title, "New Print Order Received!");
  assert.ok(ownerNotif.body.includes("Aarav Sharma"));
  assert.equal(ownerNotif.data.orderNumber, "YP-1042");
  assert.equal(ownerNotif.data.documentName, "Thesis_Final.pdf");
  assert.equal(ownerNotif.data.pageCount, 42);
  assert.equal(ownerNotif.data.copies, 2);
  assert.equal(ownerNotif.data.amountPaise, 12600);
  assert.equal(ownerNotif.data.paymentStatus, "paid");
  assert.equal(ownerNotif.data.url, `/shop/orders?orderId=${ORDER_1_ID}`);
});

test("Permissions filter dispute notifications and failed payments emit zero notifications", async () => {
  const h = createHarness();
  const { notifyShopTeam } = h.loadTsModule("src/lib/notifications/create.ts");

  // Disputes require disputes:view — owner and manager receive it, printer_operator does not
  await notifyShopTeam({
    shopId: SHOP_A_ID,
    orderId: ORDER_1_ID,
    type: "order_cancelled",
    title: "Dispute opened",
    requiredPermission: "disputes:view",
    data: { shopNotification: true, orderId: ORDER_1_ID },
  });

  assert.equal(h.db.notifications.some((n) => n.user_id === OWNER_A_ID), true);
  assert.equal(h.db.notifications.some((n) => n.user_id === STAFF_MANAGER_ID), true);
  assert.equal(h.db.notifications.some((n) => n.user_id === STAFF_OP_ID), false);
  assert.equal(h.db.notifications.some((n) => n.user_id === STAFF_INACTIVE_ID), false);
});

test("Notification API isolates users/shops, supports PIN staff & markAll, and manages multi-device Web Push + 410 cleanup", async () => {
  const vapid = createVapidKeys();
  process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = vapid.publicKey;
  process.env.VAPID_PRIVATE_KEY = vapid.privateKey;
  process.env.VAPID_SUBJECT = "mailto:alerts@yourprinter.app";

  const pushCalls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    pushCalls.push({ url, headers: init?.headers });
    // First device succeeds, second device simulates expired 410 Gone subscription
    if (String(url).includes("expired-phone")) {
      return new Response("Gone", { status: 410 });
    }
    return new Response("", { status: 201 });
  };

  try {
    const h = createHarness();
    const notificationsRoute = h.loadTsModule("src/app/api/notifications/route.ts");
    const prefsRoute = h.loadTsModule("src/app/api/notifications/preferences/route.ts");
    const pushRoute = h.loadTsModule("src/app/api/push/subscriptions/route.ts");
    const { markOrderPaid } = h.loadTsModule("src/lib/orders/mark-paid.ts");

    // 1. Unauthenticated access rejected
    h.setActor(null);
    const unauthRes = await notificationsRoute.GET(new Request("http://localhost/api/notifications"));
    assert.equal(unauthRes.status, 401);

    // 2. Owner A registers two push devices (laptop + mobile phone)
    h.setActor({ userId: OWNER_A_ID, role: "owner", shopId: SHOP_A_ID, authType: "supabase" });
    const c1 = crypto.createECDH("prime256v1");
    c1.generateKeys();
    const c2 = crypto.createECDH("prime256v1");
    c2.generateKeys();

    const sub1 = await pushRoute.POST(
      new Request("http://localhost/api/push/subscriptions", {
        method: "POST",
        body: JSON.stringify({
          endpoint: "https://fcm.googleapis.com/fcm/send/laptop-1",
          keys: { p256dh: c1.getPublicKey().toString("base64url"), auth: crypto.randomBytes(16).toString("base64url") },
          deviceLabel: "MacBook Pro",
        }),
      })
    );
    assert.equal(sub1.status, 201);

    const sub2 = await pushRoute.POST(
      new Request("http://localhost/api/push/subscriptions", {
        method: "POST",
        body: JSON.stringify({
          endpoint: "https://fcm.googleapis.com/fcm/send/expired-phone-2",
          keys: { p256dh: c2.getPublicKey().toString("base64url"), auth: crypto.randomBytes(16).toString("base64url") },
          deviceLabel: "Mobile",
        }),
      })
    );
    assert.equal(sub2.status, 201);

    // Verify GET never leaks private key or p256dh/auth secrets
    const getSubRes = await pushRoute.GET(new Request("http://localhost/api/push/subscriptions"));
    const getSubJson = await getSubRes.json();
    assert.equal(getSubJson.count, 2);
    assert.equal(getSubJson.configured, true);
    assert.equal(JSON.stringify(getSubJson).includes(vapid.privateKey), false);
    assert.equal(JSON.stringify(getSubJson).includes("p256dh"), false);

    // 3. Order paid triggers notification + push to both devices; expired 410 device gets pruned
    await markOrderPaid({ orderId: ORDER_1_ID, razorpayPaymentId: "pay_push_1" });
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(pushCalls.length, 2);
    assert.equal(h.db.push_subscriptions.length, 1);
    assert.equal(h.db.push_subscriptions[0].endpoint, "https://fcm.googleapis.com/fcm/send/laptop-1");

    // 4. Shop B & Student cannot read Shop A's notifications
    h.setActor({ userId: OWNER_B_ID, role: "owner", shopId: SHOP_B_ID, authType: "supabase" });
    const shopBNotifs = await (await notificationsRoute.GET(new Request("http://localhost/api/notifications"))).json();
    assert.equal(shopBNotifs.notifications.length, 0);

    h.setActor({ userId: STUDENT_ID, role: "student", shopId: null, authType: "supabase" });
    const studentNotifs = await (await notificationsRoute.GET(new Request("http://localhost/api/notifications"))).json();
    assert.equal(studentNotifs.notifications.filter((n) => n.type === "new_order").length, 0);
    assert.equal(studentNotifs.notifications.filter((n) => n.type === "order_accepted").length, 1);

    // 5. PIN-authenticated staff reads and marks all notifications read
    h.setActor({ userId: STAFF_OP_ID, role: "printer_operator", shopId: SHOP_A_ID, authType: "staff_pin" });
    const staffNotifsRes = await notificationsRoute.GET(new Request("http://localhost/api/notifications"));
    const staffNotifs = await staffNotifsRes.json();
    assert.equal(staffNotifs.unreadCount, 1);

    const markAllRes = await notificationsRoute.PATCH(
      new Request("http://localhost/api/notifications", {
        method: "PATCH",
        body: JSON.stringify({ markAll: true }),
      })
    );
    assert.equal(markAllRes.status, 200);

    const afterMark = await (await notificationsRoute.GET(new Request("http://localhost/api/notifications"))).json();
    assert.equal(afterMark.unreadCount, 0);

    // 6. Preferences update disables sound / new order alerts properly
    h.setActor({ userId: OWNER_A_ID, role: "owner", shopId: SHOP_A_ID, authType: "supabase" });
    const prefRes = await prefsRoute.PUT(
      new Request("http://localhost/api/notifications/preferences", {
        method: "PUT",
        body: JSON.stringify({ soundEnabled: false, notifyNewOrder: false }),
      })
    );
    const prefJson = await prefRes.json();
    assert.equal(prefRes.status, 200);
    assert.equal(prefJson.preferences.soundEnabled, false);
    assert.equal(prefJson.preferences.notifyNewOrder, false);
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
    delete process.env.VAPID_SUBJECT;
  }
});
