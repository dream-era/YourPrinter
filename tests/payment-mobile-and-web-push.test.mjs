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

test("Issue 1: Payment Setup page, form, and status widget prevent horizontal overflow at 320px-430px", () => {
  const pageSrc = fs.readFileSync(path.join(ROOT, "src/app/shop/settings/payment/page.tsx"), "utf8");
  assert.match(pageSrc, /w-full min-w-0/);
  assert.match(pageSrc, /px-3 sm:px-6/);

  const formSrc = fs.readFileSync(path.join(ROOT, "src/components/shop/PaymentSetupForm.tsx"), "utf8");
  assert.match(formSrc, /grid-cols-1 sm:grid-cols-2/);
  assert.match(formSrc, /flex-col sm:flex-row sm:items-center gap-2 pt-1 min-w-0/);
  assert.match(formSrc, /w-full min-w-0 bg-white border border-slate-200 rounded-xl px-3 py-2 text-\[11px\] font-mono text-slate-800 break-all sm:truncate/);
  assert.match(formSrc, /w-full sm:w-auto min-h-\[44px\]/);
  assert.match(formSrc, /w-full min-w-0 h-12/);

  const widgetSrc = fs.readFileSync(path.join(ROOT, "src/components/shop/PaymentStatusWidget.tsx"), "utf8");
  assert.match(widgetSrc, /w-full min-w-0 border rounded-2xl/);
  assert.match(widgetSrc, /break-all/);
});

test("Issue 2a: VAPID configuration validation rejects missing/malformed keys and accepts valid P-256 keys", () => {
  const prevPub = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const prevPriv = process.env.VAPID_PRIVATE_KEY;
  const prevSub = process.env.VAPID_SUBJECT;

  try {
    delete process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
    delete process.env.VAPID_SUBJECT;

    const webPush = loadTsModule("src/lib/notifications/web-push.ts");
    assert.equal(webPush.isWebPushConfigured(), false);
    assert.equal(webPush.validateVapidConfiguration().valid, false);

    // Malformed public key
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = "not-a-valid-key";
    process.env.VAPID_PRIVATE_KEY = "also-invalid";
    assert.equal(webPush.isWebPushConfigured(), false);
    assert.equal(webPush.validateVapidConfiguration().valid, false);

    // Valid P-256 keypair + invalid subject
    const keys = generateTestVapidKeys();
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = keys.publicKey;
    process.env.VAPID_PRIVATE_KEY = keys.privateKey;
    process.env.VAPID_SUBJECT = "invalid-subject";
    assert.equal(webPush.isWebPushConfigured(), false);

    // Valid subject
    process.env.VAPID_SUBJECT = "mailto:support@yourprinter.in";
    assert.equal(webPush.validateVapidConfiguration().valid, true);
    assert.equal(webPush.isWebPushConfigured(), true);
  } finally {
    if (prevPub === undefined) delete process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
    else process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = prevPub;
    if (prevPriv === undefined) delete process.env.VAPID_PRIVATE_KEY;
    else process.env.VAPID_PRIVATE_KEY = prevPriv;
    if (prevSub === undefined) delete process.env.VAPID_SUBJECT;
    else process.env.VAPID_SUBJECT = prevSub;
  }
});

test("Issue 2b: Push subscription API enforces auth, VAPID config, ownership scoping, and never leaks secrets", async () => {
  const prevPub = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const prevPriv = process.env.VAPID_PRIVATE_KEY;
  const prevSub = process.env.VAPID_SUBJECT;

  const USER_A = "11111111-1111-4111-8111-111111111111";
  const SHOP_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const storedSubs = [];

  const mocks = {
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
      resolveNotificationActor: async () => ({ userId: USER_A, shopId: SHOP_A }),
    },
    "@/lib/supabase/admin": {
      getServiceRoleClient: () => ({
        from: () => {
          const filters = [];
          const chain = {
            select: () => chain,
            eq: (col, val) => {
              filters.push([col, val]);
              return chain;
            },
            upsert: (row) => {
              const idx = storedSubs.findIndex(
                (s) => s.user_id === row.user_id && s.endpoint === row.endpoint
              );
              const saved = { id: crypto.randomUUID(), ...row };
              if (idx >= 0) storedSubs[idx] = saved;
              else storedSubs.push(saved);
              return {
                select: () => ({
                  single: async () => ({ data: { id: saved.id, device_label: saved.device_label }, error: null }),
                }),
              };
            },
            delete: () => ({
              eq: (col1, val1) => ({
                eq: async (col2, val2) => {
                  for (let i = storedSubs.length - 1; i >= 0; i--) {
                    if (storedSubs[i][col1] === val1 && storedSubs[i][col2] === val2) {
                      storedSubs.splice(i, 1);
                    }
                  }
                  return { error: null };
                },
                then: (resolve) => {
                  for (let i = storedSubs.length - 1; i >= 0; i--) {
                    if (storedSubs[i][col1] === val1) storedSubs.splice(i, 1);
                  }
                  return Promise.resolve({ error: null }).then(resolve);
                },
              }),
            }),
            then: (resolve) => {
              const rows = storedSubs.filter((s) => filters.every(([c, v]) => s[c] === v));
              return Promise.resolve({ data: rows, error: null }).then(resolve);
            },
          };
          return chain;
        },
      }),
    },
  };

  try {
    delete process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
    const route = loadTsModule("src/app/api/push/subscriptions/route.ts", mocks);

    // 1. Missing VAPID -> GET reports configured=false, POST returns 503
    const getUnconf = await route.GET(new Request("https://your-printer5.vercel.app/api/push/subscriptions"));
    assert.equal(getUnconf.status, 200);
    const getUnconfJson = await getUnconf.json();
    assert.equal(getUnconfJson.configured, false);
    assert.equal(getUnconfJson.publicKey, null);

    const postUnconf = await route.POST(
      new Request("https://your-printer5.vercel.app/api/push/subscriptions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          endpoint: "https://fcm.googleapis.com/fcm/send/device-1",
          keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) },
        }),
      })
    );
    assert.equal(postUnconf.status, 503);

    // 2. Valid VAPID -> POST registers scoped to actor.userId, GET returns count=1 without private keys
    const keys = generateTestVapidKeys();
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = keys.publicKey;
    process.env.VAPID_PRIVATE_KEY = keys.privateKey;
    process.env.VAPID_SUBJECT = "mailto:notifications@yourprinter.app";

    const postOk = await route.POST(
      new Request("https://your-printer5.vercel.app/api/push/subscriptions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          user_id: "99999999-9999-4999-8999-999999999999", // ignored by server
          endpoint: "https://fcm.googleapis.com/fcm/send/device-1",
          keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) },
          deviceLabel: "Android Chrome",
        }),
      })
    );
    assert.equal(postOk.status, 201);
    assert.equal(storedSubs.length, 1);
    assert.equal(storedSubs[0].user_id, USER_A);

    const getOk = await route.GET(
      new Request("https://your-printer5.vercel.app/api/push/subscriptions?endpoint=" + encodeURIComponent("https://fcm.googleapis.com/fcm/send/device-1"))
    );
    const getOkText = await getOk.text();
    assert.equal(getOkText.includes(keys.privateKey), false);
    const getOkJson = JSON.parse(getOkText);
    assert.equal(getOkJson.configured, true);
    assert.equal(getOkJson.count, 1);
    assert.equal(getOkJson.subscribed, true);

    // 3. DELETE removes subscription
    const delRes = await route.DELETE(
      new Request("https://your-printer5.vercel.app/api/push/subscriptions", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ endpoint: "https://fcm.googleapis.com/fcm/send/device-1" }),
      })
    );
    assert.equal(delRes.status, 200);
    assert.equal(storedSubs.length, 0);
  } finally {
    if (prevPub === undefined) delete process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
    else process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = prevPub;
    if (prevPriv === undefined) delete process.env.VAPID_PRIVATE_KEY;
    else process.env.VAPID_PRIVATE_KEY = prevPriv;
    if (prevSub === undefined) delete process.env.VAPID_SUBJECT;
    else process.env.VAPID_SUBJECT = prevSub;
  }
});

test("Issue 2c: Background Web Push delivery sends to multiple devices and cleans up 410 expired subscriptions", async () => {
  const prevPub = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const prevPriv = process.env.VAPID_PRIVATE_KEY;
  const prevSub = process.env.VAPID_SUBJECT;
  const prevFetch = globalThis.fetch;

  const keys = generateTestVapidKeys();
  const device1 = crypto.createECDH("prime256v1");
  device1.generateKeys();
  const device2 = crypto.createECDH("prime256v1");
  device2.generateKeys();

  const subs = [
    {
      id: "sub-active",
      user_id: "user-1",
      endpoint: "https://push.example/active",
      p256dh: device1.getPublicKey().toString("base64url"),
      auth: crypto.randomBytes(16).toString("base64url"),
    },
    {
      id: "sub-expired",
      user_id: "user-1",
      endpoint: "https://push.example/expired",
      p256dh: device2.getPublicKey().toString("base64url"),
      auth: crypto.randomBytes(16).toString("base64url"),
    },
  ];
  const deletedIds = [];

  try {
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = keys.publicKey;
    process.env.VAPID_PRIVATE_KEY = keys.privateKey;
    process.env.VAPID_SUBJECT = "mailto:notifications@yourprinter.app";

    globalThis.fetch = async (url) => {
      if (String(url).includes("expired")) {
        return new Response("Gone", { status: 410 });
      }
      return new Response("", { status: 201 });
    };

    const createMod = loadTsModule("src/lib/notifications/create.ts", {
      "@/lib/supabase/admin": {
        getServiceRoleClient: () => ({
          from: (table) => {
            if (table === "push_subscriptions") {
              return {
                select: () => ({
                  eq: async () => ({ data: subs, error: null }),
                }),
                delete: () => ({
                  in: async (_col, ids) => {
                    deletedIds.push(...ids);
                    return { error: null };
                  },
                }),
              };
            }
            return {};
          },
        }),
      },
      "@/lib/notifications/email": { sendEmail: async () => {}, isSyntheticEmail: () => true },
      "@/lib/notifications/sms": { sendSms: async () => {}, toE164India: (p) => p },
    });

    await createMod.dispatchWebPushForUser({
      userId: "user-1",
      orderId: "order-1",
      type: "new_order",
      title: "New Print Order Received!",
      body: "Order #01",
    });

    assert.deepEqual(deletedIds, ["sub-expired"]);

    const panelSrc = fs.readFileSync(
      path.join(ROOT, "src/components/business/NotificationPreferencesPanel.tsx"),
      "utf8"
    );
    assert.match(panelSrc, /Background push is not configured/);
    assert.match(panelSrc, /Background push enabled/);
    assert.match(panelSrc, /isPushToggleBlocked/);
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
