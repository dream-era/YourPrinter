import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Module from "node:module";
import ts from "typescript";

const ROUTE_PATH = path.resolve(process.cwd(), "src/app/api/orders/[orderId]/chat/route.ts");

const SHOP_A_ID = "11111111-1111-4111-8111-111111111111";
const SHOP_B_ID = "22222222-2222-4222-8222-222222222222";
const ORDER_SHOP_A_ID = "33333333-3333-4333-8333-333333333333";
const MISSING_ORDER_ID = "44444444-4444-4444-8444-444444444444";

const STUDENT_A_ID = "55555555-5555-4555-8555-555555555555";
const STUDENT_B_ID = "66666666-6666-4666-8666-666666666666";
const OWNER_A_ID = "77777777-7777-4777-8777-777777777777";
const STAFF_A_USER_ID = "88888888-8888-4888-8888-888888888888";
const STAFF_A_ROW_ID = "99999999-9999-4999-8999-999999999999";
const STAFF_B_USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const STAFF_B_ROW_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const INACTIVE_STAFF_A_USER_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const INACTIVE_STAFF_A_ROW_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

function createTestHarness() {
  let currentUser = null;
  let currentStaffTokenPayload = null;
  let serviceRoleCalls = 0;
  const insertedMessages = [];

  const db = {
    orders: [
      { id: ORDER_SHOP_A_ID, shop_id: SHOP_A_ID, student_id: STUDENT_A_ID },
    ],
    shops: [
      { id: SHOP_A_ID, owner_id: OWNER_A_ID },
      { id: SHOP_B_ID, owner_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" },
    ],
    shop_staff: [
      { id: STAFF_A_ROW_ID, shop_id: SHOP_A_ID, user_id: STAFF_A_USER_ID, active: true },
      { id: STAFF_B_ROW_ID, shop_id: SHOP_B_ID, user_id: STAFF_B_USER_ID, active: true },
      { id: INACTIVE_STAFF_A_ROW_ID, shop_id: SHOP_A_ID, user_id: INACTIVE_STAFF_A_USER_ID, active: false },
    ],
  };

  function createQueryBuilder(table) {
    const filters = [];
    let pendingInsert = null;

    const executeSelect = () => {
      const rows = db[table] ?? [];
      return rows.find((row) =>
        filters.every(([field, value]) => row[field] === value)
      ) ?? null;
    };

    const builder = {
      select() {
        return builder;
      },
      eq(field, value) {
        filters.push([field, value]);
        return builder;
      },
      insert(payload) {
        pendingInsert = payload;
        return builder;
      },
      async maybeSingle() {
        return { data: executeSelect(), error: null };
      },
      async single() {
        if (pendingInsert) {
          const record = {
            id: `msg-${insertedMessages.length + 1}`,
            note: pendingInsert.note,
            created_at: "2026-12-10T15:00:00.000Z",
            changed_by: pendingInsert.changed_by,
            order_id: pendingInsert.order_id,
            from_status: pendingInsert.from_status,
            to_status: pendingInsert.to_status,
          };
          insertedMessages.push(record);
          return {
            data: {
              id: record.id,
              note: record.note,
              created_at: record.created_at,
              changed_by: record.changed_by,
            },
            error: null,
          };
        }
        return { data: executeSelect(), error: null };
      },
    };

    return builder;
  }

  const fakeSupabase = {
    from(table) {
      return createQueryBuilder(table);
    },
  };

  const routeSource = fs.readFileSync(ROUTE_PATH, "utf8");
  const { outputText } = ts.transpileModule(routeSource, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  });

  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === "server-only") return {};
    if (request === "next/server") {
      return {
        NextResponse: {
          json(body, init) {
            return Response.json(body, init);
          },
        },
      };
    }
    if (request === "@/lib/supabase/admin") {
      return {
        getServiceRoleClient() {
          serviceRoleCalls += 1;
          return fakeSupabase;
        },
      };
    }
    if (request === "@/lib/auth/get-authenticated-user") {
      return {
        async getAuthenticatedUser() {
          return currentUser;
        },
      };
    }
    if (request === "@/lib/auth/staff-jwt") {
      return {
        extractStaffTokenFromRequest(req) {
          const auth = req.headers.get("authorization");
          return auth?.startsWith("Bearer ") ? auth.slice(7).trim() : null;
        },
        verifyStaffToken(token) {
          return token && currentStaffTokenPayload ? currentStaffTokenPayload : null;
        },
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  let routeExports;
  try {
    const mod = new Module(ROUTE_PATH);
    mod.filename = ROUTE_PATH;
    mod.paths = Module._nodeModulePaths(path.dirname(ROUTE_PATH));
    mod._compile(outputText, ROUTE_PATH);
    routeExports = mod.exports;
  } finally {
    Module._load = originalLoad;
  }

  async function callPost({ orderId = ORDER_SHOP_A_ID, body = { message: "Hello shop" }, headers = {} } = {}) {
    const req = new Request(`http://localhost/api/orders/${orderId}/chat`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...headers,
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    return routeExports.POST(req, { params: Promise.resolve({ orderId }) });
  }

  return {
    callPost,
    setUser(user) {
      currentUser = user;
    },
    setStaffTokenPayload(payload) {
      currentStaffTokenPayload = payload;
    },
    getServiceRoleCalls() {
      return serviceRoleCalls;
    },
    getInsertedMessages() {
      return insertedMessages;
    },
  };
}

test("unauthenticated request is rejected with 401 before service-role access", async () => {
  const harness = createTestHarness();
  const res = await harness.callPost();
  const json = await res.json();

  assert.equal(res.status, 401);
  assert.equal(json.error, "Not authenticated");
  assert.equal(harness.getServiceRoleCalls(), 0);
  assert.equal(harness.getInsertedMessages().length, 0);
});

test("student can send chat message on their own order", async () => {
  const harness = createTestHarness();
  harness.setUser({ id: STUDENT_A_ID });

  const res = await harness.callPost({
    body: { message: "  Please bind with spiral  " },
  });
  const json = await res.json();

  assert.equal(res.status, 200);
  assert.equal(json.success, true);
  assert.equal(json.message.note, "Please bind with spiral");
  assert.equal(json.message.changed_by, STUDENT_A_ID);
  assert.equal(harness.getInsertedMessages().length, 1);
  assert.equal(harness.getInsertedMessages()[0].order_id, ORDER_SHOP_A_ID);
});

test("student cannot send chat message on another student's order (403)", async () => {
  const harness = createTestHarness();
  harness.setUser({ id: STUDENT_B_ID });

  const res = await harness.callPost();
  const json = await res.json();

  assert.equal(res.status, 403);
  assert.equal(json.error, "You do not have access to this order");
  assert.equal(harness.getInsertedMessages().length, 0);
});

test("shop owner can send chat message on their shop's order", async () => {
  const harness = createTestHarness();
  harness.setUser({ id: OWNER_A_ID });

  const res = await harness.callPost({
    body: { message: "Order is ready at counter 2" },
  });
  const json = await res.json();

  assert.equal(res.status, 200);
  assert.equal(json.success, true);
  assert.equal(json.message.changed_by, OWNER_A_ID);
  assert.equal(harness.getInsertedMessages().length, 1);
});

test("active staff authenticated via Supabase session can message their assigned shop's order", async () => {
  const harness = createTestHarness();
  harness.setUser({ id: STAFF_A_USER_ID });

  const res = await harness.callPost({
    body: { message: "Printing page 3 of 10" },
  });
  const json = await res.json();

  assert.equal(res.status, 200);
  assert.equal(json.success, true);
  assert.equal(json.message.changed_by, STAFF_A_USER_ID);
  assert.equal(harness.getInsertedMessages().length, 1);
});

test("active staff authenticated via PIN JWT can message their assigned shop's order", async () => {
  const harness = createTestHarness();
  harness.setStaffTokenPayload({
    staffId: STAFF_A_ROW_ID,
    userId: STAFF_A_USER_ID,
    shopId: SHOP_A_ID,
    role: "printer_operator",
  });

  const res = await harness.callPost({
    headers: { authorization: "Bearer valid-staff-jwt" },
    body: { message: "Started printing via PIN session" },
  });
  const json = await res.json();

  assert.equal(res.status, 200);
  assert.equal(json.success, true);
  assert.equal(json.message.changed_by, STAFF_A_USER_ID);
  assert.equal(harness.getInsertedMessages().length, 1);
});

test("staff from another shop (Supabase session) is rejected with 403", async () => {
  const harness = createTestHarness();
  harness.setUser({ id: STAFF_B_USER_ID });

  const res = await harness.callPost();
  const json = await res.json();

  assert.equal(res.status, 403);
  assert.equal(json.error, "You do not have access to this order");
  assert.equal(harness.getInsertedMessages().length, 0);
});

test("staff from another shop (PIN JWT) is rejected with 403", async () => {
  const harness = createTestHarness();
  harness.setStaffTokenPayload({
    staffId: STAFF_B_ROW_ID,
    userId: STAFF_B_USER_ID,
    shopId: SHOP_B_ID,
    role: "manager",
  });

  const res = await harness.callPost({
    headers: { authorization: "Bearer shop-b-staff-jwt" },
  });
  const json = await res.json();

  assert.equal(res.status, 403);
  assert.equal(json.error, "You do not have access to this order");
  assert.equal(harness.getInsertedMessages().length, 0);
});

test("inactive staff on assigned shop is rejected with 403", async () => {
  const harness = createTestHarness();
  harness.setUser({ id: INACTIVE_STAFF_A_USER_ID });

  const res = await harness.callPost();
  const json = await res.json();

  assert.equal(res.status, 403);
  assert.equal(harness.getInsertedMessages().length, 0);
});

test("non-existent order returns 404 before inserting", async () => {
  const harness = createTestHarness();
  harness.setUser({ id: STUDENT_A_ID });

  const res = await harness.callPost({ orderId: MISSING_ORDER_ID });
  const json = await res.json();

  assert.equal(res.status, 404);
  assert.equal(json.error, "Order not found");
  assert.equal(harness.getInsertedMessages().length, 0);
});

test("empty or oversized messages are rejected with 400 before database access", async () => {
  const harness = createTestHarness();
  harness.setUser({ id: STUDENT_A_ID });

  const emptyRes = await harness.callPost({ body: { message: "   " } });
  assert.equal(emptyRes.status, 400);

  const longRes = await harness.callPost({ body: { message: "a".repeat(1001) } });
  assert.equal(longRes.status, 400);

  assert.equal(harness.getServiceRoleCalls(), 0);
  assert.equal(harness.getInsertedMessages().length, 0);
});
