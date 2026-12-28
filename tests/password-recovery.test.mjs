import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Module from "node:module";
import ts from "typescript";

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
        static json(body, init = {}) {
          return new MockNextResponse(JSON.stringify(body), {
            ...init,
            headers: { "content-type": "application/json", ...(init.headers || {}) },
          });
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

test("Phase B URL hardening: production, misconfigured Supabase URL, preview URLs, protocols, and local dev", () => {
  const originalEnv = { ...process.env };
  const originalWindow = globalThis.window;

  try {
    const mod = loadTsModule("src/lib/config/app-url.ts");

    // 1. Misconfigured Supabase backend domain in NEXT_PUBLIC_APP_URL is rejected on server
    process.env.NODE_ENV = "production";
    process.env.VERCEL_ENV = "production";
    process.env.NEXT_PUBLIC_APP_URL = "https://islykofmwdjahwkbtwcq.supabase.co";
    delete process.env.VERCEL_PROJECT_PRODUCTION_URL;
    process.env.VERCEL_URL = "your-printer5-abc-dream-era-s-projects.vercel.app";

    assert.equal(mod.isSupabaseBackendOrigin("https://islykofmwdjahwkbtwcq.supabase.co"), true);
    assert.equal(mod.isSupabaseBackendOrigin("https://demo.supabase.in"), true);
    assert.equal(mod.isEphemeralVercelOrigin("https://your-printer5-abc-dream-era-s-projects.vercel.app"), true);
    assert.equal(mod.isEphemeralVercelOrigin("https://your-printer5.vercel.app"), false);

    assert.equal(mod.getAppBaseUrl(), "https://your-printer5.vercel.app");
    assert.equal(
      mod.getPasswordResetRedirectUrl("https://your-printer5-abc-dream-era-s-projects.vercel.app"),
      "https://your-printer5.vercel.app/auth/reset-password"
    );
    assert.equal(
      mod.getAuthCallbackUrl("http://localhost:3000"),
      "https://your-printer5.vercel.app/auth/callback"
    );

    // 2. Non-https / invalid schemes & embedded credentials rejected in production
    assert.equal(mod.normalizeAppOrigin("javascript:alert(1)"), null);
    assert.equal(mod.normalizeAppOrigin("https://user:pass@your-printer5.vercel.app"), null);
    assert.equal(mod.isAllowedProductionOrigin("http://your-printer5.vercel.app"), false);
    assert.equal(mod.isAllowedProductionOrigin("https://yourprinter.in"), true);

    // 3. Browser window present during production with misconfigured env still resolves to canonical production domain
    globalThis.window = { location: { origin: "https://your-printer5-prev-dream-era-s-projects.vercel.app" } };
    assert.equal(mod.getAppBaseUrl(), "https://your-printer5.vercel.app");
    globalThis.window = { location: { origin: "https://your-printer5.vercel.app" } };
    assert.equal(mod.getAppBaseUrl(), "https://your-printer5.vercel.app");

    // 3b. Preview deployment uses its own valid preview URL while still rejecting Supabase domains
    process.env.VERCEL_ENV = "preview";
    process.env.NEXT_PUBLIC_VERCEL_ENV = "preview";
    process.env.VERCEL_URL = "your-printer5-staging-preview.vercel.app";
    globalThis.window = { location: { origin: "https://your-printer5-staging-preview.vercel.app" } };
    assert.equal(mod.getAppBaseUrl(), "https://your-printer5-staging-preview.vercel.app");
    assert.equal(
      mod.getPasswordResetRedirectUrl("https://your-printer5-staging-preview.vercel.app"),
      "https://your-printer5-staging-preview.vercel.app/auth/reset-password"
    );
    delete globalThis.window;
    assert.equal(mod.getAppBaseUrl(), "https://your-printer5-staging-preview.vercel.app");
    delete process.env.NEXT_PUBLIC_VERCEL_ENV;

    // 4. Local development preserves localhost and STILL rejects Supabase backend URLs
    delete globalThis.window;
    process.env.NODE_ENV = "development";
    process.env.VERCEL_ENV = "development";
    process.env.NEXT_PUBLIC_APP_URL = "https://islykofmwdjahwkbtwcq.supabase.co";
    delete process.env.VERCEL_URL;
    assert.equal(mod.getAppBaseUrl("http://localhost:3000"), "http://localhost:3000");
    assert.equal(mod.getPasswordResetRedirectUrl(), "http://localhost:3000/auth/reset-password");
  } finally {
    process.env = originalEnv;
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  }
});

test("Phase B recovery callback: valid PKCE/token_hash, expired/invalid tokens, timeout safety, and zero Supabase-domain redirects", async () => {
  const originalEnv = { ...process.env };
  process.env.NODE_ENV = "production";
  process.env.VERCEL_ENV = "production";
  process.env.NEXT_PUBLIC_APP_URL = "https://islykofmwdjahwkbtwcq.supabase.co";
  process.env.VERCEL_PROJECT_PRODUCTION_URL = "your-printer5.vercel.app";

  try {
    // 1. Valid recovery PKCE link lands on canonical your-printer5.vercel.app/auth/reset-password
    const validCallback = loadTsModule("src/app/auth/callback/route.ts", {
      "next/headers": { cookies: async () => ({ get: () => undefined }) },
      "@/lib/supabase/server": {
        createClient: async () => ({
          auth: {
            exchangeCodeForSession: async () => ({
              data: { user: { id: "rec-user-1", email: "user@example.com" } },
              error: null,
            }),
          },
        }),
      },
    });
    const okRes = await validCallback.GET(
      new Request("https://your-printer5-preview-dream-era-s-projects.vercel.app/auth/callback?code=valid-code&type=recovery")
    );
    assert.equal(okRes.status, 307);
    assert.equal(okRes.headers.get("location"), "https://your-printer5.vercel.app/auth/reset-password");

    // 1b. Valid token_hash recovery link also redirects cleanly to /auth/reset-password
    const validTokenHashCallback = loadTsModule("src/app/auth/callback/route.ts", {
      "next/headers": { cookies: async () => ({ get: () => undefined }) },
      "@/lib/supabase/server": {
        createClient: async () => ({
          auth: {
            verifyOtp: async () => ({
              data: { user: { id: "rec-user-2", email: "user2@example.com" } },
              error: null,
            }),
          },
        }),
      },
    });
    const tokenOkRes = await validTokenHashCallback.GET(
      new Request("https://your-printer5.vercel.app/auth/callback?token_hash=valid_tok&type=recovery")
    );
    assert.equal(tokenOkRes.status, 307);
    assert.equal(tokenOkRes.headers.get("location"), "https://your-printer5.vercel.app/auth/reset-password");

    // 1c. Untrusted redirect origins are rejected by sanitizeOAuthNextParam
    const originMod = loadTsModule("src/lib/security/origin.ts");
    assert.equal(originMod.sanitizeOAuthNextParam("https://evil.example/reset"), null);
    assert.equal(originMod.sanitizeOAuthNextParam("//evil.example/reset"), null);
    assert.equal(originMod.sanitizeOAuthNextParam("/\\evil.example/reset"), null);

    // 2. Expired / reused token returns recovery_link_expired on canonical host
    const expiredCallback = loadTsModule("src/app/auth/callback/route.ts", {
      "next/headers": { cookies: async () => ({ get: () => undefined }) },
      "@/lib/supabase/server": {
        createClient: async () => ({
          auth: {
            verifyOtp: async () => ({
              data: { user: null },
              error: { message: "Token has expired or is invalid" },
            }),
          },
        }),
      },
    });
    const expRes = await expiredCallback.GET(
      new Request("https://your-printer5.vercel.app/auth/callback?token_hash=used_tok&type=recovery")
    );
    assert.equal(expRes.status, 307);
    assert.match(
      expRes.headers.get("location"),
      /^https:\/\/your-printer5\.vercel\.app\/auth\/reset-password\?error=recovery_link_expired/
    );

    // 3. Invalid/missing code on recovery callback routes to missing_recovery_code on canonical host
    const missingCodeRes = await expiredCallback.GET(
      new Request("https://your-printer5.vercel.app/auth/callback?type=recovery&next=/auth/reset-password")
    );
    assert.equal(
      missingCodeRes.headers.get("location"),
      "https://your-printer5.vercel.app/auth/reset-password?error=missing_recovery_code"
    );

    // 4. Unexpected throw/timeout during recovery keeps user in reset-password flow instead of login
    const timeoutCallback = loadTsModule("src/app/auth/callback/route.ts", {
      "next/headers": { cookies: async () => ({ get: () => undefined }) },
      "@/lib/supabase/server": {
        createClient: async () => ({
          auth: {
            exchangeCodeForSession: async () => {
              throw new Error("exchangeCodeForSession timed out after 10000ms");
            },
          },
        }),
      },
    });
    const timeoutRes = await timeoutCallback.GET(
      new Request("https://your-printer5.vercel.app/auth/callback?code=slow-code&next=/auth/reset-password")
    );
    assert.equal(
      timeoutRes.headers.get("location"),
      "https://your-printer5.vercel.app/auth/reset-password?error=recovery_verification_timeout"
    );
  } finally {
    process.env = originalEnv;
  }
});

test("Phase B password update actions & UI components: failure handling, success flow, and bounded loading", async () => {
  const originalEnv = { ...process.env };
  process.env.NODE_ENV = "production";
  process.env.VERCEL_ENV = "production";
  process.env.NEXT_PUBLIC_APP_URL = "https://islykofmwdjahwkbtwcq.supabase.co";

  try {
    // 1. forgotPasswordAction uses https://your-printer5.vercel.app even when NEXT_PUBLIC_APP_URL is wrong
    let emailRedirectTo = null;
    const actionsFail = loadTsModule("src/features/auth/actions.ts", {
      "next/navigation": { redirect: () => {} },
      "next/cache": { revalidatePath: () => {} },
      "next/headers": {
        headers: async () => new Headers({ host: "your-printer5-preview-dream-era-s-projects.vercel.app" }),
      },
      "@/lib/supabase/server": {
        createClient: async () => ({
          auth: {
            resetPasswordForEmail: async (_email, opts) => {
              emailRedirectTo = opts.redirectTo;
              return { error: null };
            },
            updateUser: async () => ({
              error: { message: "New password should be different from the old password." },
            }),
          },
        }),
      },
    });

    const forgotRes = await actionsFail.forgotPasswordAction({ email: "student@example.com" });
    assert.equal(forgotRes.success, true);
    assert.equal(emailRedirectTo, "https://your-printer5.vercel.app/auth/reset-password");

    // 2. Password update error returns error cleanly without claiming success
    const failedUpdate = await actionsFail.resetPasswordAction({
      password: "OldPassword123!",
      confirmPassword: "OldPassword123!",
    });
    assert.equal(failedUpdate.success, undefined);
    assert.match(failedUpdate.error, /different from the old/i);

    // 2b. Successful password update and unauthorized password update
    const actionsAuth = loadTsModule("src/features/auth/actions.ts", {
      "next/navigation": { redirect: () => {} },
      "next/cache": { revalidatePath: () => {} },
      "next/headers": { headers: async () => new Headers() },
      "@/lib/supabase/server": {
        createClient: async () => ({
          auth: {
            updateUser: async ({ password }) =>
              password === "TriggerUnauth123!"
                ? { error: { message: "Auth session missing!" } }
                : { data: { user: { id: "u-1" } }, error: null },
          },
        }),
      },
    });
    const okUpdate = await actionsAuth.resetPasswordAction({
      password: "BrandNewStrongPassword123!",
      confirmPassword: "BrandNewStrongPassword123!",
    });
    assert.equal(okUpdate.success, true);

    const unauthUpdate = await actionsAuth.resetPasswordAction({
      password: "TriggerUnauth123!",
      confirmPassword: "TriggerUnauth123!",
    });
    assert.equal(unauthUpdate.success, undefined);
    assert.match(unauthUpdate.error, /session/i);

    // 3. ForgotPasswordForm & ResetPasswordForm enforce bounded async waits, Retry Verification, and no token logging
    const forgotUi = fs.readFileSync(path.join(ROOT, "src/components/auth/ForgotPasswordForm.tsx"), "utf8");
    const resetUi = fs.readFileSync(path.join(ROOT, "src/components/auth/ResetPasswordForm.tsx"), "utf8");

    assert.match(forgotUi, /Promise\.race/);
    assert.match(forgotUi, /finally\s*\{[\s\S]*setLoading\(false\)/);
    assert.match(resetUi, /withAuthTimeout/);
    assert.match(resetUi, /canRetryVerify/);
    assert.match(resetUi, /Retry Verification/);
    assert.match(resetUi, /Continue to Login/);
    assert.match(resetUi, /updateData\s*&&\s*"user" in updateData\s*&&\s*!updateData\.user/);
    assert.doesNotMatch(resetUi, /console\.(log|info|debug)\(/);
  } finally {
    process.env = originalEnv;
  }
});

test("Production redirect URL rejects ephemeral dream-era-s-projects.vercel.app and supabase.co origins", () => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevVercelEnv = process.env.VERCEL_ENV;
  const prevAppUrl = process.env.NEXT_PUBLIC_APP_URL;

  try {
    process.env.NODE_ENV = "production";
    process.env.VERCEL_ENV = "production";
    process.env.NEXT_PUBLIC_APP_URL = "https://your-printer5-abc123-dream-era-s-projects.vercel.app";

    const appUrlMod = loadTsModule("src/lib/config/app-url.ts");
    assert.equal(
      appUrlMod.getPasswordResetRedirectUrl("https://your-printer5-xyz-dream-era-s-projects.vercel.app"),
      "https://your-printer5.vercel.app/auth/reset-password"
    );
    assert.equal(
      appUrlMod.getAuthCallbackUrl("https://example.supabase.co"),
      "https://your-printer5.vercel.app/auth/callback"
    );
  } finally {
    process.env.NODE_ENV = prevNodeEnv;
    process.env.VERCEL_ENV = prevVercelEnv;
    if (prevAppUrl === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = prevAppUrl;
  }
});

test("ForgotPasswordForm validates email format, guards duplicate submit, and avoids account enumeration", () => {
  const formSrc = fs.readFileSync(
    path.join(ROOT, "src/components/auth/ForgotPasswordForm.tsx"),
    "utf8"
  );
  assert.match(formSrc, /if \(loading\) return;/);
  assert.match(formSrc, /Please enter a valid email address\./);
  assert.match(formSrc, /If an account exists for/);
});
