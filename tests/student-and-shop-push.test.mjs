import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import Module from "node:module";
import ts from "typescript";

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

function generateTestVapidKeys() {
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  const rawPriv = ecdh.getPrivateKey();
  const paddedPriv = rawPriv.length < 32 ? Buffer.concat([Buffer.alloc(32 - rawPriv.length), rawPriv]) : rawPriv;
  return {
    publicKey: ecdh.getPublicKey().toString("base64url"),
    privateKey: paddedPriv.toString("base64url"),
  };
}

test("Student & shop owner push subscriptions support multi-device registration and ProfileClient embeds PushDeviceManager", async () => {
  const prevPub = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const prevPriv = process.env.VAPID_PRIVATE_KEY;
  const prevSub = process.env.VAPID_SUBJECT;

  const STUDENT_ID = "22222222-2222-4222-8222-222222222222";
  const OWNER_ID = "11111111-1111-4111-8111-111111111111";
  const SHOP_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  let actor = { userId: STUDENT_ID, role: "student", shopId: null, authType: "supabase" };
  const subs = [];

  try {
    const keys = generateTestVapidKeys();
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = keys.publicKey;
    process.env.VAPID_PRIVATE_KEY = keys.privateKey;
    process.env.VAPID_SUBJECT = "mailto:notifications@yourprinter.app";

    const route = loadTsModule("src/app/api/push/subscriptions/route.ts", {
      "next/server": {
        NextResponse: {
          json: (body, init = {}) =>
            new Response(JSON.stringify(body), {
              status: init.status || 200,
              headers: { "content-type": "application/json", ...(init.headers || {}) },
            }),
        },
      },
      "@/lib/auth/resolve-notification-actor": {
        resolveNotificationActor: async () => actor,
      },
      "@/lib/supabase/admin": {
        getServiceRoleClient: () => ({
          from: () => {
            const filters = [];
            const chain = {
              select: () => chain,
              eq: (c, v) => {
                filters.push([c, v]);
                return chain;
              },
              upsert: (row) => {
                const idx = subs.findIndex((s) => s.user_id === row.user_id && s.endpoint === row.endpoint);
                const saved = { id: crypto.randomUUID(), ...row };
                if (idx >= 0) subs[idx] = saved;
                else subs.push(saved);
                return { select: () => ({ single: async () => ({ data: saved, error: null }) }) };
              },
              then: (resolve) =>
                Promise.resolve({
                  data: subs.filter((s) => filters.every(([c, v]) => s[c] === v)),
                  error: null,
                }).then(resolve),
            };
            return chain;
          },
        }),
      },
    });

    // Student registers device
    const sRes = await route.POST(
      new Request("https://your-printer5.vercel.app/api/push/subscriptions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          endpoint: "https://fcm.googleapis.com/fcm/send/student-dev-1",
          keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) },
          deviceLabel: "Student Android",
        }),
      })
    );
    assert.equal(sRes.status, 201);
    assert.equal(subs[0].user_id, STUDENT_ID);
    assert.equal(subs[0].shop_id, null);

    // Shop owner registers 2 devices
    actor = { userId: OWNER_ID, role: "owner", shopId: SHOP_ID, authType: "supabase" };
    for (const dev of ["owner-dev-1", "owner-dev-2"]) {
      const oRes = await route.POST(
        new Request("https://your-printer5.vercel.app/api/push/subscriptions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            endpoint: `https://fcm.googleapis.com/fcm/send/${dev}`,
            keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) },
            deviceLabel: dev,
          }),
        })
      );
      assert.equal(oRes.status, 201);
    }

    const getOwner = await route.GET(
      new Request("https://your-printer5.vercel.app/api/push/subscriptions")
    );
    const getOwnerBody = await getOwner.json();
    assert.equal(getOwnerBody.count, 2);

    const profileSrc = fs.readFileSync(
      path.join(ROOT, "src/components/customer/ProfileClient.tsx"),
      "utf8"
    );
    assert.match(profileSrc, /PushDeviceManager/);
  } finally {
    if (prevPub === undefined) delete process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
    else process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = prevPub;
    if (prevPriv === undefined) delete process.env.VAPID_PRIVATE_KEY;
    else process.env.VAPID_PRIVATE_KEY = prevPriv;
    if (prevSub === undefined) delete process.env.VAPID_SUBJECT;
    else process.env.VAPID_SUBJECT = prevSub;
  }
});

test("All 6 student lifecycle events, shop new_order, deduplication, preferences, expired cleanup, and push failure isolation", async () => {
  const prevPub = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const prevPriv = process.env.VAPID_PRIVATE_KEY;
  const prevSub = process.env.VAPID_SUBJECT;
  const prevFetch = globalThis.fetch;

  const STUDENT_ID = "22222222-2222-4222-8222-222222222222";
  const OWNER_ID = "11111111-1111-4111-8111-111111111111";
  const SHOP_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const ORDER_ID = "33333333-3333-4333-8333-333333333333";

  const keys = generateTestVapidKeys();
  const sKey = crypto.createECDH("prime256v1");
  sKey.generateKeys();
  const oKey = crypto.createECDH("prime256v1");
  oKey.generateKeys();

  const db = {
    notifications: [],
    notification_preferences: [
      { user_id: STUDENT_ID, notify_order_status: true, notify_new_order: true, push_enabled: true },
      { user_id: OWNER_ID, notify_order_status: true, notify_new_order: true, push_enabled: true },
    ],
    push_subscriptions: [
      {
        id: "sub-student-1",
        user_id: STUDENT_ID,
        endpoint: "https://push.example/student-1",
        p256dh: sKey.getPublicKey().toString("base64url"),
        auth: crypto.randomBytes(16).toString("base64url"),
      },
      {
        id: "sub-owner-expired",
        user_id: OWNER_ID,
        endpoint: "https://push.example/owner-expired",
        p256dh: oKey.getPublicKey().toString("base64url"),
        auth: crypto.randomBytes(16).toString("base64url"),
      },
      {
        id: "sub-owner-throws",
        user_id: OWNER_ID,
        endpoint: "https://push.example/owner-throws",
        p256dh: oKey.getPublicKey().toString("base64url"),
        auth: crypto.randomBytes(16).toString("base64url"),
      },
    ],
    shops: [{ id: SHOP_ID, owner_id: OWNER_ID }],
    shop_staff: [],
  };

  const pushDeliveries = [];

  try {
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = keys.publicKey;
    process.env.VAPID_PRIVATE_KEY = keys.privateKey;
    process.env.VAPID_SUBJECT = "mailto:notifications@yourprinter.app";

    globalThis.fetch = async (url) => {
      const target = String(url);
      pushDeliveries.push(target);
      if (target.includes("owner-expired")) return new Response("Gone", { status: 410 });
      if (target.includes("owner-throws")) throw new Error("Simulated push network failure");
      return new Response("", { status: 201 });
    };

    const createMod = loadTsModule("src/lib/notifications/create.ts", {
      "@/lib/supabase/admin": {
        getServiceRoleClient: () => ({
          from: (table) => {
            const filters = [];
            const chain = {
              select: () => chain,
              eq: (c, v) => {
                filters.push([c, v]);
                return chain;
              },
              maybeSingle: async () => {
                const match = (db[table] || []).find((r) => filters.every(([c, v]) => r[c] === v));
                return { data: match || null, error: null };
              },
              single: async () => {
                const match = (db[table] || []).find((r) => filters.every(([c, v]) => r[c] === v));
                return { data: match || null, error: null };
              },
              insert: async (row) => {
                db[table].push({ id: crypto.randomUUID(), ...row });
                return { error: null };
              },
              delete: () => ({
                in: async (_c, ids) => {
                  db[table] = db[table].filter((r) => !ids.includes(r.id));
                  return { error: null };
                },
              }),
              then: (resolve) =>
                Promise.resolve({
                  data: (db[table] || []).filter((r) => filters.every(([c, v]) => r[c] === v)),
                  error: null,
                }).then(resolve),
            };
            return chain;
          },
        }),
      },
      "@/lib/notifications/email": { sendEmail: async () => {}, isSyntheticEmail: () => true },
      "@/lib/notifications/sms": { sendSms: async () => {}, toE164India: (p) => p },
    });

    // 1. Payment confirmed / Order accepted -> notifies both student & shop owner
    await createMod.createNotification({
      userId: STUDENT_ID,
      orderId: ORDER_ID,
      type: "order_accepted",
      title: "Payment Confirmed & Order Accepted!",
      body: "Order #01 queued",
      data: { url: `/customer/order/${ORDER_ID}` },
    });
    // Duplicate order_accepted for same order is ignored
    await createMod.createNotification({
      userId: STUDENT_ID,
      orderId: ORDER_ID,
      type: "order_accepted",
      title: "Payment Confirmed & Order Accepted!",
      body: "Order #01 queued",
      data: { url: `/customer/order/${ORDER_ID}` },
    });

    await createMod.notifyShopTeam({
      shopId: SHOP_ID,
      orderId: ORDER_ID,
      type: "new_order",
      title: "New Print Order Received!",
      body: "New paid print order #01 received",
      data: { url: `/shop/orders?orderId=${ORDER_ID}` },
    });

    // Remaining student lifecycle statuses
    for (const type of ["order_printing", "order_ready", "order_completed", "order_cancelled"]) {
      await createMod.createNotification({
        userId: STUDENT_ID,
        orderId: ORDER_ID,
        type,
        title: `Status: ${type}`,
        data: { url: `/customer/order/${ORDER_ID}` },
      });
    }

    // Student preference disabled suppresses notifications
    db.notification_preferences[0].notify_order_status = false;
    await createMod.createNotification({
      userId: STUDENT_ID,
      orderId: "44444444-4444-4444-8444-444444444444",
      type: "order_ready",
      title: "Should be suppressed",
    });

    // Wait a tick for non-blocking push Promises to settle
    await new Promise((r) => setTimeout(r, 50));

    const studentTypes = db.notifications
      .filter((n) => n.user_id === STUDENT_ID)
      .map((n) => n.type);
    assert.deepEqual(studentTypes, [
      "order_accepted",
      "order_printing",
      "order_ready",
      "order_completed",
      "order_cancelled",
    ]);

    const ownerTypes = db.notifications
      .filter((n) => n.user_id === OWNER_ID)
      .map((n) => n.type);
    assert.deepEqual(ownerTypes, ["new_order"]);

    // Expired subscription (410) was cleaned up safely without throwing
    assert.equal(
      db.push_subscriptions.some((s) => s.id === "sub-owner-expired"),
      false
    );
    assert.ok(pushDeliveries.some((u) => u.includes("student-1")));
    assert.ok(pushDeliveries.some((u) => u.includes("owner-throws")));

    // Verify mark-paid.ts dispatches student order_accepted notification & sw.js handles notificationclick routing
    const markPaidSrc = fs.readFileSync(path.join(ROOT, "src/lib/orders/mark-paid.ts"), "utf8");
    assert.match(markPaidSrc, /type:\s*"order_accepted"/);
    assert.match(markPaidSrc, /Payment Confirmed & Order Accepted!/);

    const swSrc = fs.readFileSync(path.join(ROOT, "public/sw.js"), "utf8");
    assert.match(swSrc, /notificationclick/);
    assert.match(swSrc, /client\.navigate\(targetUrl\)/);
  } finally {
    globalThis.fetch = prevFetch;
    if (prevPub === undefined) delete process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
    else process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = prevPub;
    if (prevPriv === undefined) delete process.env.VAPID_PRIVATE_KEY;
    else process.env.VAPID_PRIVATE_KEY = prevPriv;
    if (prevSub === undefined) delete process.env.VAPID_SUBJECT;
    else process.env.VAPID_SUBJECT = prevSub;
  }
});
