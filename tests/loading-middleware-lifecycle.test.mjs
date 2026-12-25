import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Module from "node:module";
import ts from "typescript";
import { SignJWT } from "jose";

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
        constructor(body, init = {}) {
          super(body, init);
          const cookieMap = new Map();
          this.cookies = {
            set: (name, value) => cookieMap.set(name, { name, value }),
            getAll: () => Array.from(cookieMap.values()),
          };
        }
        static next() {
          return new MockNextResponse(null, { status: 200 });
        }
        static redirect(url, status = 307) {
          return new MockNextResponse(null, {
            status,
            headers: { location: String(url) },
          });
        }
      }
      return { NextResponse: MockNextResponse };
    }
    if (request.startsWith("@/")) {
      const target = resolveTsFile(path.resolve(ROOT, "src", request.slice(2)));
      if (target) return compile(target);
    }
    if (request.startsWith(".") && parent?.filename) {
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

function makeNextRequest(urlStr, cookiesList = []) {
  const parsed = new URL(urlStr);
  return {
    nextUrl: {
      pathname: parsed.pathname,
      search: parsed.search,
      searchParams: parsed.searchParams,
      clone() {
        return new URL(urlStr);
      },
    },
    cookies: {
      getAll: () => cookiesList,
      get: (name) => cookiesList.find((c) => c.name === name),
      set: () => {},
    },
  };
}

test("Phase C1: Global, Auth, Customer, and Shop loading/error boundaries render branded UI with retry", () => {
  const rootLoading = fs.readFileSync(path.join(ROOT, "src/app/loading.tsx"), "utf8");
  const rootError = fs.readFileSync(path.join(ROOT, "src/app/error.tsx"), "utf8");
  const globalError = fs.readFileSync(path.join(ROOT, "src/app/global-error.tsx"), "utf8");
  const authLoading = fs.readFileSync(path.join(ROOT, "src/app/auth/loading.tsx"), "utf8");
  const authError = fs.readFileSync(path.join(ROOT, "src/app/auth/error.tsx"), "utf8");
  const loginPage = fs.readFileSync(path.join(ROOT, "src/app/auth/login/page.tsx"), "utf8");
  const customerError = fs.readFileSync(path.join(ROOT, "src/app/customer/error.tsx"), "utf8");
  const shopError = fs.readFileSync(path.join(ROOT, "src/app/shop/error.tsx"), "utf8");

  assert.equal(rootLoading.includes("<div>Loading...</div>"), false);
  assert.match(rootLoading, /role="status"/);
  assert.match(rootLoading, /animate-spin/);

  assert.match(rootError, /role="alert"/);
  assert.match(rootError, /Try Again/);
  assert.match(rootError, /Reload Page/);

  assert.match(globalError, /role="alert"/);
  assert.match(globalError, /Try Again/);

  assert.match(authLoading, /role="status"/);
  assert.match(authError, /Try Again/);
  assert.doesNotMatch(loginPage, /<div>Loading\.\.\.<\/div>|"min-h-screen flex items-center justify-center">Loading\.\.\.</);
  assert.match(loginPage, /<AuthLoading \/>/);

  assert.match(customerError, /Try Again/);
  assert.match(customerError, /\/customer\/shops/);
  assert.match(shopError, /Try Again/);
  assert.match(shopError, /\/shop\/orders/);
});

test("Phase C2 route-guard & LoginForm: prevents redirect loops and bounds login operations", () => {
  const { getRouteRedirectPath } = loadTsModule("src/lib/auth/route-guard.ts");

  // Protected route fails closed when session/role check failed
  assert.equal(
    getRouteRedirectPath("/shop/orders", "owner", { sessionCheckFailed: true }),
    "/auth/login"
  );
  assert.equal(
    getRouteRedirectPath("/customer/shops", null, { sessionCheckFailed: true }),
    "/auth/login"
  );

  // /auth/login must NEVER redirect back out when an error/timeout param is present (no loop)
  assert.equal(
    getRouteRedirectPath("/auth/login", "owner", { hasAuthErrorParam: true }),
    null
  );
  assert.equal(
    getRouteRedirectPath("/auth/login", "student", { sessionCheckFailed: true }),
    null
  );

  // Normal role boundaries remain strict
  assert.equal(getRouteRedirectPath("/shop/orders", "student"), "/customer/shops");
  assert.equal(getRouteRedirectPath("/customer/shops", "owner"), "/shop/orders");
  assert.equal(getRouteRedirectPath("/auth/login", "owner"), "/shop/orders");

  const loginSrc = fs.readFileSync(path.join(ROOT, "src/components/auth/LoginForm.tsx"), "utf8");
  assert.match(loginSrc, /session_check_timeout/);
  assert.match(loginSrc, /AbortController/);
  assert.match(loginSrc, /getSafePostLoginDestination/);
});

test("Phase C2 middleware: handles expired sessions, transient DB errors without granting access, role enforcement, and zero redirect loops", async () => {
  const prevSecret = process.env.SUPABASE_JWT_SECRET;
  const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const testSecret = "super-secret-supabase-jwt-signing-key-min-32-chars";
  process.env.SUPABASE_JWT_SECRET = testSecret;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.STAFF_JWT_SECRET = "staff-jwt-secret-key-min-32-chars-for-tests";

  const validJwt = await new SignJWT({
    email: "owner@example.com",
    role: "authenticated",
    app_metadata: {},
    user_metadata: {},
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject("11111111-1111-4111-8111-111111111111")
    .setIssuer("https://example.supabase.co/auth/v1")
    .setAudience("authenticated")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode(testSecret));

  const validCookie = [
    { name: "sb-example-auth-token", value: JSON.stringify({ access_token: validJwt }) },
  ];
  const invalidCookie = [{ name: "sb-example-auth-token", value: "malformed.token.value" }];

  try {
    // 1. Expired / malformed JWT cookie on protected route -> fails closed to /auth/login
    const mwExpired = loadTsModule("src/lib/supabase/middleware.ts", {
      "@/lib/env": {
        env: { NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co", NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon" },
      },
      "@supabase/ssr": {
        createServerClient: () => ({
          auth: {
            getUser: async () => ({ data: { user: null }, error: { message: "JWT expired" } }),
          },
        }),
      },
    });
    const expRes = await mwExpired.updateSession(
      makeNextRequest("https://your-printer5.vercel.app/customer/shops", invalidCookie)
    );
    assert.equal(expRes.status, 307);
    assert.equal(
      expRes.headers.get("location"),
      "https://your-printer5.vercel.app/auth/login?redirectTo=%2Fcustomer%2Fshops"
    );

    // 2. Temporary DB/profile failure for authenticated user MUST NOT grant protected access & redirects with error=session_check_timeout
    const mwDbFail = loadTsModule("src/lib/supabase/middleware.ts", {
      "@/lib/env": {
        env: { NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co", NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon" },
      },
      "@supabase/ssr": {
        createServerClient: () => ({
          auth: { getUser: async () => ({ data: { user: null }, error: null }) },
          from: () => ({
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: null, error: { code: "XX000", message: "DB connection error" } }),
                limit: () => ({
                  maybeSingle: async () => ({ data: null, error: { code: "XX000", message: "DB connection error" } }),
                }),
              }),
            }),
          }),
        }),
      },
    });
    const failRes = await mwDbFail.updateSession(
      makeNextRequest("https://your-printer5.vercel.app/shop/orders", validCookie)
    );
    assert.equal(failRes.status, 307);
    assert.equal(
      failRes.headers.get("location"),
      "https://your-printer5.vercel.app/auth/login?redirectTo=%2Fshop%2Forders&error=session_check_timeout"
    );

    // 3. Landing on /auth/login?error=session_check_timeout renders cleanly WITHOUT bouncing back (no redirect loop)
    const loginErrRes = await mwDbFail.updateSession(
      makeNextRequest(
        "https://your-printer5.vercel.app/auth/login?redirectTo=%2Fshop%2Forders&error=session_check_timeout",
        validCookie
      )
    );
    assert.equal(loginErrRes.status, 200);

    // 4. Student, owner, and staff role enforcement preserved
    const mwStudent = loadTsModule("src/lib/supabase/middleware.ts", {
      "@/lib/env": {
        env: { NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co", NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon" },
      },
      "@supabase/ssr": {
        createServerClient: () => ({
          auth: { getUser: async () => ({ data: { user: null }, error: null }) },
          from: (table) => {
            const q = {
              select: () => q,
              eq: () => q,
              limit: () => q,
              maybeSingle: async () =>
                table === "profiles" ? { data: { role: "student" }, error: null } : { data: null, error: null },
            };
            return q;
          },
        }),
      },
    });
    const stuToShop = await mwStudent.updateSession(
      makeNextRequest("https://your-printer5.vercel.app/shop/orders", validCookie)
    );
    assert.equal(stuToShop.status, 307);
    assert.equal(stuToShop.headers.get("location"), "https://your-printer5.vercel.app/customer/shops");

    const stuOk = await mwStudent.updateSession(
      makeNextRequest("https://your-printer5.vercel.app/customer/shops", validCookie)
    );
    assert.equal(stuOk.status, 200);

    // 5. PIN-authenticated staff accesses /shop/orders cleanly
    const staffJwtMod = loadTsModule("src/lib/auth/staff-jwt.ts");
    const staffToken = staffJwtMod.signStaffToken({
      staffId: "22222222-2222-4222-8222-222222222222",
      userId: "33333333-3333-4333-8333-333333333333",
      shopId: "44444444-4444-4444-8444-444444444444",
      role: "cashier",
    });
    const staffRes = await mwStudent.updateSession(
      makeNextRequest("https://your-printer5.vercel.app/shop/orders", [
        { name: "staff_session", value: staffToken },
      ])
    );
    assert.equal(staffRes.status, 200);
  } finally {
    if (prevSecret === undefined) delete process.env.SUPABASE_JWT_SECRET;
    else process.env.SUPABASE_JWT_SECRET = prevSecret;
    if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
  }
});
