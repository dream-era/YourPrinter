import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import Module from "node:module";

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

test("Feature 1: Consistent daily order numbers across tracking, lists, receipts, and notifications (no UUID leaks)", () => {
  const orderNumberMod = loadTsModule("src/lib/orders/order-number.ts");
  const receiptPdfMod = loadTsModule("src/lib/receipt/generate-receipt-pdf.ts");

  const paidOrder = {
    id: "325c33bd-1111-4111-8111-111111111111",
    daily_order_number: "01",
    status: "completed",
    amount_paise: 1500,
    shop: { name: "ben10", address: "Coimbatore" },
    document: { original_filename: "notes.pdf", page_count: 5 },
    print_options: { color: "bw", sides: "single", copies: 1 },
  };
  assert.equal(orderNumberMod.formatSimpleOrderLabel(paidOrder).label, "#01");
  assert.equal(receiptPdfMod.buildReceiptDataFromOrder(paidOrder).dailyOrderNumber, "01");

  const pendingOrder = {
    id: "ddfa581e-2222-4222-8222-222222222222",
    daily_order_number: null,
    status: "pending_payment",
    amount_paise: 1000,
  };
  assert.equal(orderNumberMod.formatSimpleOrderLabel(pendingOrder).label, "Pending");
  assert.equal(receiptPdfMod.buildReceiptDataFromOrder(pendingOrder).dailyOrderNumber, "Pending");

  const legacyPaidOrder = {
    id: "2fa171d7-3333-4333-8333-333333333333",
    daily_order_number: null,
    status: "completed",
    amount_paise: 2000,
  };
  const legacyLabel = orderNumberMod.formatSimpleOrderLabel(legacyPaidOrder).label;
  assert.equal(legacyLabel, "Order");
  assert.equal(legacyLabel.includes("2FA171D7"), false);

  // Verify UI & API source files do not display order.id.slice(0, 8) as customer-facing order number
  const customerFacingFiles = [
    "src/components/customer/OrderTrackingClient.tsx",
    "src/components/customer/OrdersListClient.tsx",
    "src/components/customer/PaymentReceiptCard.tsx",
    "src/lib/receipt/generate-receipt-pdf.ts",
    "src/components/business/BusinessDashboardClient.tsx",
    "src/components/business/OrderDetailsPanel.tsx",
    "src/components/shop/ShopHistoryClient.tsx",
    "src/app/shop/page.tsx",
    "src/app/customer/orders/page.tsx",
    "src/app/api/orders/[orderId]/dispute/route.ts",
    "src/app/api/payments/verify/route.ts",
  ];

  for (const rel of customerFacingFiles) {
    const content = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.equal(
      content.includes("slice(0, 8).toUpperCase()"),
      false,
      `${rel} must not expose raw UUID slice(0, 8) as customer-facing order number`
    );
  }
});

test("Feature 2: Valid PWA manifest, icons, safe service worker, and install prompt provider", () => {
  const manifestPath = path.join(ROOT, "public/manifest.webmanifest");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

  assert.equal(manifest.name, "YourPrinter");
  assert.equal(manifest.short_name, "YourPrinter");
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.start_url, "/pwa-launch");
  assert.equal(manifest.scope, "/");
  assert.equal(manifest.theme_color, "#2A5BE9");
  assert.ok(manifest.background_color);

  const sizes = new Set(manifest.icons.map((i) => i.sizes));
  assert.ok(sizes.has("192x192"));
  assert.ok(sizes.has("512x512"));
  assert.ok(manifest.icons.some((i) => i.purpose === "maskable"));

  for (const icon of manifest.icons) {
    assert.ok(
      fs.existsSync(path.join(ROOT, "public", icon.src.replace(/^\//, ""))),
      `Missing icon file: ${icon.src}`
    );
  }

  const swSource = fs.readFileSync(path.join(ROOT, "public/sw.js"), "utf8");
  assert.match(swSource, /url\.pathname\.startsWith\("\/api\/"\)/);
  assert.match(swSource, /url\.pathname\.startsWith\("\/auth\/"\)/);
  assert.match(swSource, /url\.pathname\.startsWith\("\/customer\/"\)/);
  assert.match(swSource, /url\.pathname\.startsWith\("\/shop\/"\)/);
  assert.match(swSource, /request\.headers\.has\("authorization"\)/);

  const pwaProviderSrc = fs.readFileSync(path.join(ROOT, "src/components/pwa/PwaProvider.tsx"), "utf8");
  assert.match(pwaProviderSrc, /serviceWorker\.register\("\/sw\.js"/);
  assert.match(pwaProviderSrc, /beforeinstallprompt/);
  assert.match(pwaProviderSrc, /display-mode: standalone/);
  assert.match(pwaProviderSrc, /appinstalled/);

  const layoutSrc = fs.readFileSync(path.join(ROOT, "src/app/layout.tsx"), "utf8");
  assert.match(layoutSrc, /<PwaProvider>/);
  assert.match(layoutSrc, /manifest:\s*"\/manifest\.webmanifest"/);
});

test("Feature 3: Mobile shop dashboard features, duplicate action guards, and staff permission isolation", async () => {
  const dashSrc = fs.readFileSync(
    path.join(ROOT, "src/components/business/BusinessDashboardClient.tsx"),
    "utf8"
  );
  assert.match(dashSrc, /setMobileStage/);
  assert.match(dashSrc, /newOrderBannerCount/);
  assert.match(dashSrc, /notifiedOrderIdsRef/);
  assert.match(dashSrc, /addEventListener\("online"/);
  assert.match(dashSrc, /disabled=\{isUpdating === order\.id/);
  assert.match(dashSrc, /Spiral \(/);

  const panelSrc = fs.readFileSync(
    path.join(ROOT, "src/components/business/OrderDetailsPanel.tsx"),
    "utf8"
  );
  assert.match(panelSrc, /disabled=\{updatingStatus\}/);
  assert.match(panelSrc, /\/api\/documents\/\$\{docId\}\/download-url/);
  assert.match(panelSrc, /env\(safe-area-inset-bottom\)/);

  // Verify backend download-url route enforces shop permission for staff & blocks cross-shop staff
  const SHOP_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const SHOP_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const DOC_A = "11111111-1111-4111-8111-111111111111";

  let activeShopScope = SHOP_B;
  const downloadRoute = loadTsModule("src/app/api/documents/[documentId]/download-url/route.ts", {
    "next/server": {
      NextResponse: {
        json: (body, init = {}) =>
          new Response(JSON.stringify(body), {
            status: init.status || 200,
            headers: { "content-type": "application/json" },
          }),
      },
    },
    "@/lib/supabase/admin": {
      getServiceRoleClient: () => ({
        from: (table) => ({
          select: () => ({
            eq: () => {
              if (table === "orders") {
                return Promise.resolve({
                  data: [{ id: "ord-a", shop_id: SHOP_A, status: "accepted", print_options: {} }],
                  error: null,
                });
              }
              return {
                maybeSingle: async () => ({
                  data: {
                    id: DOC_A,
                    storage_path: "shops/a/doc.pdf",
                    storage_provider: "backblaze",
                    uploaded_by: "99999999-9999-4999-8999-999999999999",
                    shop_id: SHOP_A,
                    status: "ready",
                  },
                  error: null,
                }),
              };
            },
          }),
        }),
      }),
    },
    "@/lib/auth/get-authenticated-user": {
      getAuthenticatedUser: async () => null,
    },
    "@/lib/auth/require-shop-access": {
      requireShopPermission: async (_req, shopId) => {
        if (activeShopScope !== shopId) {
          return { ok: false, status: 403, error: "Forbidden" };
        }
        return { ok: true, userId: "staff-1", role: "printer_operator" };
      },
    },
    "@/lib/storage/b2": {
      DOWNLOAD_URL_EXPIRY_SECONDS: 300,
      getSignedDownloadUrl: async (storagePath) =>
        `https://s3.us-west-000.backblazeb2.com/signed/${storagePath}?X-Amz-Signature=ok`,
    },
  });

  // Cross-shop staff (Shop B) cannot access Shop A document
  const deniedRes = await downloadRoute.GET(
    new Request(`https://your-printer5.vercel.app/api/documents/${DOC_A}/download-url`),
    { params: Promise.resolve({ documentId: DOC_A }) }
  );
  assert.equal(deniedRes.status, 404);

  // Authorized Shop A staff gets short-lived signed URL
  activeShopScope = SHOP_A;
  const allowedRes = await downloadRoute.GET(
    new Request(`https://your-printer5.vercel.app/api/documents/${DOC_A}/download-url`),
    { params: Promise.resolve({ documentId: DOC_A }) }
  );
  assert.equal(allowedRes.status, 200);
  const allowedBody = await allowedRes.json();
  assert.match(allowedBody.url, /^https:\/\/.*backblazeb2\.com\/signed\//);
  assert.equal(allowedBody.expiresInSeconds, 300);
});
