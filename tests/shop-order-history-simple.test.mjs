import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import Module from "node:module";
import ts from "typescript";

const ROOT = process.cwd();
const SHOP_ID = "11111111-1111-4111-8111-111111111111";
const OWNER_ID = "aaaa1111-1111-4111-8111-111111111111";
const STUDENT_ID = "bbbb2222-2222-4222-8222-222222222222";

function loadTsModule(relPath, extraMocks = {}) {
  const absPath = path.resolve(ROOT, relPath);
  const cache = {};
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

  const originalLoad = Module._load;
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
      const target = path.resolve(ROOT, "src", request.slice(2));
      if (fs.existsSync(`${target}.ts`)) return compile(`${target}.ts`);
      if (fs.existsSync(path.join(target, "index.ts"))) return compile(path.join(target, "index.ts"));
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    return compile(absPath);
  } finally {
    Module._load = originalLoad;
  }
}

test("formatSimpleOrderLabel shows #01 for paid orders and Pending/Unpaid instead of raw UUID hex hashes", () => {
  const orderNumberMod = loadTsModule("src/lib/orders/order-number.ts");

  assert.deepEqual(
    orderNumberMod.formatSimpleOrderLabel({
      id: "939c0147-0000-4000-8000-000000000000",
      daily_order_number: "01",
      status: "accepted",
    }),
    { label: "#01", isSequential: true, isUnpaid: false }
  );

  // Even if legacy serializer populated hex slice into orderNumber, pending_payment must show "Pending"
  assert.deepEqual(
    orderNumberMod.formatSimpleOrderLabel({
      id: "c6fb2374-0000-4000-8000-000000000000",
      daily_order_number: null,
      orderNumber: "C6FB2374",
      status: "pending_payment",
    }),
    { label: "Pending", isSequential: false, isUnpaid: true }
  );

  assert.deepEqual(
    orderNumberMod.formatSimpleOrderLabel({
      id: "c6fb2374-0000-4000-8000-000000000000",
      daily_order_number: null,
      status: "failed",
    }),
    { label: "Unpaid", isSequential: false, isUnpaid: true }
  );
});

test("GET /api/shops/[shopId]/orders separates paid (#01, #02) vs pending_payment and today filters", async () => {
  const orders = [
    {
      id: crypto.randomUUID(),
      shop_id: SHOP_ID,
      student_id: STUDENT_ID,
      status: "accepted",
      daily_order_number: "01",
      daily_order_date: "2026-12-24",
      amount_paise: 500,
      created_at: new Date().toISOString(),
    },
    {
      id: crypto.randomUUID(),
      shop_id: SHOP_ID,
      student_id: STUDENT_ID,
      status: "completed",
      daily_order_number: "02",
      daily_order_date: "2026-12-24",
      amount_paise: 1200,
      created_at: new Date().toISOString(),
    },
    {
      id: "939c0147-1111-4111-8111-111111111111",
      shop_id: SHOP_ID,
      student_id: STUDENT_ID,
      status: "pending_payment",
      daily_order_number: null,
      daily_order_date: null,
      amount_paise: 100,
      created_at: new Date().toISOString(),
    },
  ];

  const supabaseMock = {
    from() {
      const filters = [];
      const b = {
        select() {
          return b;
        },
        eq(col, val) {
          filters.push({ op: "eq", col, val });
          return b;
        },
        not(col, op, val) {
          filters.push({ op: "neq", col, val, innerOp: op });
          return b;
        },
        in(col, val) {
          filters.push({ op: "in", col, val });
          return b;
        },
        gte(col, val) {
          filters.push({ op: "gte", col, val });
          return b;
        },
        or(expr) {
          filters.push({ op: "or", expr });
          return b;
        },
        order() {
          return b;
        },
        range(from, to) {
          const rows = orders.filter((row) =>
            filters.every((f) => {
              if (f.op === "eq") return row[f.col] === f.val;
              if (f.op === "neq") return row[f.col] !== f.val;
              if (f.op === "in") return f.val.includes(row[f.col]);
              if (f.op === "gte") return row[f.col] >= f.val;
              if (f.op === "or") {
                const parts = f.expr.split(",");
                return parts.some((p) => {
                  const [col, cmp, val] = p.split(".");
                  return cmp === "eq" && row[col] === val;
                });
              }
              return true;
            })
          );
          const sliced = rows.slice(from, to + 1);
          return Promise.resolve({ data: sliced, count: rows.length, error: null });
        },
      };
      return b;
    },
  };

  const route = loadTsModule("src/app/api/shops/[shopId]/orders/route.ts", {
    "@/lib/supabase/admin": { getServiceRoleClient: () => supabaseMock },
    "@/lib/auth/require-shop-access": {
      requireShopPermission: async () => ({ ok: true, userId: OWNER_ID, shopId: SHOP_ID }),
    },
  });

  // 1. filter=paid returns only #01 and #02 (hides pending_payment clutter)
  const paidRes = await route.GET(
    new Request(`http://localhost/api/shops/${SHOP_ID}/orders?filter=paid`),
    { params: Promise.resolve({ shopId: SHOP_ID }) }
  );
  assert.equal(paidRes.status, 200);
  const paidJson = await paidRes.json();
  assert.deepEqual(
    paidJson.orders.map((o) => o.daily_order_number),
    ["01", "02"]
  );

  // 2. filter=today also excludes pending_payment
  const todayRes = await route.GET(
    new Request(`http://localhost/api/shops/${SHOP_ID}/orders?filter=today`),
    { params: Promise.resolve({ shopId: SHOP_ID }) }
  );
  assert.equal(todayRes.status, 200);
  const todayJson = await todayRes.json();
  assert.equal(todayJson.orders.every((o) => o.status !== "pending_payment"), true);

  // 3. filter=pending_payment returns isolated unpaid/pending checkouts
  const pendRes = await route.GET(
    new Request(`http://localhost/api/shops/${SHOP_ID}/orders?filter=pending_payment`),
    { params: Promise.resolve({ shopId: SHOP_ID }) }
  );
  assert.equal(pendRes.status, 200);
  const pendJson = await pendRes.json();
  assert.equal(pendJson.orders.length, 1);
  assert.equal(pendJson.orders[0].status, "pending_payment");

  // 4. Searching "#01" or "01" matches daily_order_number "01"
  const searchRes = await route.GET(
    new Request(`http://localhost/api/shops/${SHOP_ID}/orders?filter=paid&search=${encodeURIComponent("#01")}`),
    { params: Promise.resolve({ shopId: SHOP_ID }) }
  );
  assert.equal(searchRes.status, 200);
  const searchJson = await searchRes.json();
  assert.equal(searchJson.orders.length, 1);
  assert.equal(searchJson.orders[0].daily_order_number, "01");
});

test("ShopHistoryClient & BusinessDashboardClient default to paid orders, encode # searches, and use formatSimpleOrderLabel", () => {
  const shopHistory = fs.readFileSync(path.join(ROOT, "src/components/shop/ShopHistoryClient.tsx"), "utf8");
  const dashboard = fs.readFileSync(path.join(ROOT, "src/components/business/BusinessDashboardClient.tsx"), "utf8");
  const detailsPanel = fs.readFileSync(path.join(ROOT, "src/components/business/OrderDetailsPanel.tsx"), "utf8");
  const studentList = fs.readFileSync(path.join(ROOT, "src/components/customer/OrdersListClient.tsx"), "utf8");

  assert.match(shopHistory, /useState\("paid"\)/);
  assert.match(shopHistory, /new URLSearchParams\(/);
  assert.match(shopHistory, /formatSimpleOrderLabel\(order\)/);
  assert.match(shopHistory, /formatSimpleOrderLabel\(selectedOrder\)/);
  assert.equal(shopHistory.includes("selectedOrder.id.slice(0,8).toUpperCase()"), false);

  assert.match(dashboard, /useState\("paid"\)/);
  assert.match(dashboard, /formatSimpleOrderLabel\(ord\)/);
  assert.match(detailsPanel, /formatSimpleOrderLabel\(order\)/);
  assert.match(studentList, /formatSimpleOrderLabel\(order\)/);
});
