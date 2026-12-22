import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Module from "node:module";
import ts from "typescript";

const ROOT = process.cwd();
const SHOP_ID = "11111111-1111-4111-8111-111111111111";
const OWNER_ID = "aaaa1111-1111-4111-8111-111111111111";
const USER_1 = "bbbb2222-2222-4222-8222-222222222222";
const USER_2 = "cccc3333-3333-4333-8333-333333333333";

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
    if (extraMocks[request]) return extraMocks[request];
    if (request === "next/server") {
      class MockNextResponse extends Response {
        static json(body, init = {}) {
          return new MockNextResponse(JSON.stringify(body), {
            ...init,
            headers: {
              "content-type": "application/json",
              ...(init.headers || {}),
            },
          });
        }
      }
      return { NextResponse: MockNextResponse };
    }
    if (request.startsWith("@/")) {
      const target = path.resolve(ROOT, "src", request.slice(2));
      if (fs.existsSync(`${target}.ts`)) return compile(`${target}.ts`);
      if (fs.existsSync(`${target}.tsx`)) return compile(`${target}.tsx`);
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

test("Shop star rating API: optional 1-5 rating without strict order requirement, updates/deletes cleanly, blocks self-rating", async () => {
  const ratings = [];
  const shops = [{ id: SHOP_ID, owner_id: OWNER_ID, status: "active" }];
  let currentUser = null;
  let simulateMissingTable = false;

  const mod = loadTsModule("src/app/api/shops/[shopId]/rating/route.ts", {
    "@/lib/auth/get-authenticated-user": {
      getAuthenticatedUser: async () => currentUser,
    },
    "@/lib/supabase/admin": {
      getServiceRoleClient: () => ({
        from: (table) => {
          let action = "select";
          let payload = null;
          const filters = [];

          const exec = () => {
            if (table === "shop_ratings" && simulateMissingTable) {
              return { data: null, error: { code: "PGRST205", message: "Could not find table shop_ratings" } };
            }
            if (table === "shops") {
              const matched = shops.filter((s) =>
                filters.every(([k, v]) => s[k] === v)
              );
              return { data: matched, error: null };
            }
            if (table === "shop_ratings") {
              if (action === "upsert") {
                const idx = ratings.findIndex(
                  (r) => r.shop_id === payload.shop_id && r.user_id === payload.user_id
                );
                if (idx >= 0) ratings[idx] = { ...ratings[idx], ...payload };
                else ratings.push({ ...payload });
                return { data: [payload], error: null };
              }
              if (action === "delete") {
                for (let i = ratings.length - 1; i >= 0; i--) {
                  if (filters.every(([k, v]) => ratings[i][k] === v)) {
                    ratings.splice(i, 1);
                  }
                }
                return { data: [], error: null };
              }
              const matched = ratings.filter((r) =>
                filters.every(([k, v]) => r[k] === v)
              );
              return { data: matched, error: null };
            }
            return { data: [], error: null };
          };

          const chain = {
            select: () => chain,
            eq: (k, v) => {
              filters.push([k, v]);
              return chain;
            },
            upsert: (row) => {
              action = "upsert";
              payload = row;
              return Promise.resolve(exec());
            },
            delete: () => {
              action = "delete";
              return chain;
            },
            maybeSingle: async () => {
              const res = exec();
              return { data: res.data?.[0] ?? null, error: res.error };
            },
            then: (resolve, reject) => Promise.resolve(exec()).then(resolve, reject),
          };
          return chain;
        },
      }),
    },
  });

  // Unauthenticated POST rejected cleanly
  const unauthPost = await mod.POST(
    new Request(`http://localhost/api/shops/${SHOP_ID}/rating`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ stars: 5 }),
    }),
    { params: Promise.resolve({ shopId: SHOP_ID }) }
  );
  assert.equal(unauthPost.status, 401);

  // Shop owner blocked from rating their own shop
  currentUser = { id: OWNER_ID };
  const ownerPost = await mod.POST(
    new Request(`http://localhost/api/shops/${SHOP_ID}/rating`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ stars: 5 }),
    }),
    { params: Promise.resolve({ shopId: SHOP_ID }) }
  );
  assert.equal(ownerPost.status, 403);

  // Invalid stars rejected
  currentUser = { id: USER_1 };
  const badStars = await mod.POST(
    new Request(`http://localhost/api/shops/${SHOP_ID}/rating`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ stars: 6 }),
    }),
    { params: Promise.resolve({ shopId: SHOP_ID }) }
  );
  assert.equal(badStars.status, 400);

  // User 1 gives 5 stars (no prior order required!)
  const r1 = await mod.POST(
    new Request(`http://localhost/api/shops/${SHOP_ID}/rating`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ stars: 5 }),
    }),
    { params: Promise.resolve({ shopId: SHOP_ID }) }
  );
  assert.equal(r1.status, 200);
  assert.deepEqual(await r1.json(), { ratingAvg: 5, ratingCount: 1, userStars: 5 });

  // User 2 gives 4 stars -> average 4.5 across 2 users
  currentUser = { id: USER_2 };
  const r2 = await mod.POST(
    new Request(`http://localhost/api/shops/${SHOP_ID}/rating`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ stars: 4 }),
    }),
    { params: Promise.resolve({ shopId: SHOP_ID }) }
  );
  assert.equal(r2.status, 200);
  assert.deepEqual(await r2.json(), { ratingAvg: 4.5, ratingCount: 2, userStars: 4 });

  // User 2 updates their rating to 3 stars (replaces without creating a duplicate row)
  const r2Update = await mod.POST(
    new Request(`http://localhost/api/shops/${SHOP_ID}/rating`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ stars: 3 }),
    }),
    { params: Promise.resolve({ shopId: SHOP_ID }) }
  );
  assert.equal(r2Update.status, 200);
  assert.deepEqual(await r2Update.json(), { ratingAvg: 4, ratingCount: 2, userStars: 3 });

  // User 2 clears their rating cleanly -> reverts to 5.0 (1 user)
  const r2Delete = await mod.DELETE(
    new Request(`http://localhost/api/shops/${SHOP_ID}/rating`, { method: "DELETE" }),
    { params: Promise.resolve({ shopId: SHOP_ID }) }
  );
  assert.equal(r2Delete.status, 200);
  assert.deepEqual(await r2Delete.json(), { ratingAvg: 5, ratingCount: 1, userStars: null });

  // Pre-0034 fallback: GET returns empty safely, POST returns 503 with migration hint
  simulateMissingTable = true;
  const preMigGet = await mod.GET(
    new Request(`http://localhost/api/shops/${SHOP_ID}/rating`),
    { params: Promise.resolve({ shopId: SHOP_ID }) }
  );
  assert.equal(preMigGet.status, 200);
  assert.deepEqual(await preMigGet.json(), { ratingAvg: null, ratingCount: 0, userStars: null });

  const preMigPost = await mod.POST(
    new Request(`http://localhost/api/shops/${SHOP_ID}/rating`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ stars: 5 }),
    }),
    { params: Promise.resolve({ shopId: SHOP_ID }) }
  );
  assert.equal(preMigPost.status, 503);
});
