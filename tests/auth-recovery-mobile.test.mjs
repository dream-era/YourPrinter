import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Module from "node:module";
import ts from "typescript";

const ROOT = process.cwd();

async function withTsModule(relPath, extraMocks = {}, fn) {
  const absPath = path.resolve(ROOT, relPath);
  const cache = {};
  const originalLoad = Module._load;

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

  function resolveTsFile(basePath) {
    if (fs.existsSync(basePath) && fs.statSync(basePath).isFile()) return basePath;
    if (fs.existsSync(`${basePath}.ts`)) return `${basePath}.ts`;
    if (fs.existsSync(`${basePath}.tsx`)) return `${basePath}.tsx`;
    if (fs.existsSync(path.join(basePath, "index.ts"))) return path.join(basePath, "index.ts");
    return null;
  }

  Module._load = function (request, parent, isMain) {
    if (extraMocks[request]) return extraMocks[request];
    if (request === "next/server") {
      class MockNextResponse extends Response {
        constructor(body, init = {}) {
          super(body, init);
          const cookieDeletes = [];
          this.cookies = {
            delete: (name) => cookieDeletes.push(name),
            _deleted: cookieDeletes,
          };
        }
        static json(body, init = {}) {
          return new MockNextResponse(JSON.stringify(body), {
            ...init,
            headers: {
              "content-type": "application/json",
              ...(init.headers || {}),
            },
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
    const loaded = compile(absPath);
    if (!fn) return loaded;
    return await fn(loaded);
  } finally {
    Module._load = originalLoad;
  }
}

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

test("1. Email/password registration succeeds without phone blocking and sets canonical callback URL", async () => {
  const originalEnv = { ...process.env };
  process.env.NODE_ENV = "production";
  process.env.VERCEL_ENV = "production";
  process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
  process.env.VERCEL_PROJECT_PRODUCTION_URL = "your-printer5.vercel.app";
  process.env.VERCEL_URL = "your-printer5-ephemeral-abc123.vercel.app";

  const signUpCalls = [];
  const profileInserts = [];

  try {
    await withTsModule(
      "src/features/auth/actions.ts",
      {
        "next/navigation": { redirect: () => {} },
        "next/cache": { revalidatePath: () => {} },
        "next/headers": {
          headers: async () => new Headers({ host: "your-printer5.vercel.app", "x-forwarded-proto": "https" }),
        },
        "@/lib/supabase/server": {
          createClient: async () => ({
            auth: {
              signUp: async (payload) => {
                signUpCalls.push(payload);
                return {
                  data: {
                    user: { id: "user-123" },
                    session: null,
                  },
                  error: null,
                };
              },
            },
          }),
        },
        "@/lib/supabase/admin": {
          getServiceRoleClient: () => ({
            from: () => ({
              insert: async (row) => {
                profileInserts.push(row);
                return { error: null };
              },
            }),
          }),
        },
      },
      async (actions) => {
        const result = await actions.registerAction({
          fullName: "Arun Student",
          email: "arun@example.com",
          password: "Password123!",
          confirmPassword: "Password123!",
          role: "student",
          termsAccepted: true,
        });

        assert.equal(result.success, true);
        assert.equal(result.requireEmailVerification, true);
        assert.equal(signUpCalls.length, 1);
        assert.equal(
          signUpCalls[0].options.emailRedirectTo,
          "https://your-printer5.vercel.app/auth/callback"
        );
        assert.equal(profileInserts.length, 1);
        assert.equal(profileInserts[0].role, "student");
        assert.equal(profileInserts[0].phone, "");
      }
    );
  } finally {
    process.env = originalEnv;
  }
});

test("2. Google OAuth callback regression: exchanges code, creates missing profile, rejects role mismatch", async () => {
  const originalEnv = { ...process.env };
  process.env.NODE_ENV = "production";
  process.env.VERCEL_ENV = "production";
  process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
  process.env.VERCEL_PROJECT_PRODUCTION_URL = "your-printer5.vercel.app";

  try {
    // Student login without existing profile -> creates student profile and redirects to /customer/shops
    let insertedProfile = null;
    const studentRes = await withTsModule(
      "src/app/auth/callback/route.ts",
      {
        "next/headers": {
          cookies: async () => ({
            get: (k) => (k === "auth_role" ? { value: "student" } : undefined),
          }),
        },
        "@/lib/supabase/server": {
          createClient: async () => ({
            auth: {
              exchangeCodeForSession: async () => ({
                data: {
                  user: {
                    id: "oauth-student-1",
                    email: "student@example.com",
                    user_metadata: { full_name: "Student OAuth", role: "student" },
                    app_metadata: {},
                  },
                },
                error: null,
              }),
              updateUser: async () => ({ error: null }),
              signOut: async () => ({ error: null }),
            },
            from: () => ({
              select: () => ({
                eq: () => ({
                  single: async () => ({ data: null, error: { code: "PGRST116" } }),
                }),
              }),
            }),
          }),
        },
        "@/lib/supabase/admin": {
          getServiceRoleClient: () => ({
            from: () => ({
              insert: async (row) => {
                insertedProfile = row;
                return { error: null };
              },
            }),
          }),
        },
      },
      async (callbackRoute) =>
        callbackRoute.GET(
          new Request("https://your-printer5.vercel.app/auth/callback?code=oauth-code-1")
        )
    );
    assert.equal(studentRes.status, 307);
    assert.equal(studentRes.headers.get("location"), "https://your-printer5.vercel.app/customer/shops");
    assert.equal(insertedProfile.role, "student");

    // Existing owner attempting student OAuth login -> signs out & returns role_mismatch
    let signedOut = false;
    const mismatchRes = await withTsModule(
      "src/app/auth/callback/route.ts",
      {
        "next/headers": {
          cookies: async () => ({
            get: (k) => (k === "auth_role" ? { value: "student" } : undefined),
          }),
        },
        "@/lib/supabase/server": {
          createClient: async () => ({
            auth: {
              exchangeCodeForSession: async () => ({
                data: {
                  user: {
                    id: "oauth-owner-1",
                    email: "owner@example.com",
                    user_metadata: { role: "owner" },
                    app_metadata: {},
                  },
                },
                error: null,
              }),
              signOut: async () => {
                signedOut = true;
                return { error: null };
              },
            },
            from: () => ({
              select: () => ({
                eq: () => ({
                  single: async () => ({ data: { id: "oauth-owner-1", role: "owner" }, error: null }),
                }),
              }),
            }),
          }),
        },
      },
      async (mismatchRoute) =>
        mismatchRoute.GET(
          new Request("https://your-printer5.vercel.app/auth/callback?code=oauth-code-2")
        )
    );
    assert.equal(signedOut, true);
    assert.equal(
      mismatchRes.headers.get("location"),
      "https://your-printer5.vercel.app/auth/login?error=role_mismatch&type=owner"
    );
  } finally {
    process.env = originalEnv;
  }
});

test("3. Phone signup removal: SignupForm & LoginForm remove Mobile OTP signup/SMS UI", () => {
  const signupSource = fs.readFileSync(path.join(ROOT, "src/components/auth/SignupForm.tsx"), "utf8");
  const loginSource = fs.readFileSync(path.join(ROOT, "src/components/auth/LoginForm.tsx"), "utf8");
  const typesSource = fs.readFileSync(path.join(ROOT, "src/features/auth/types.ts"), "utf8");

  assert.doesNotMatch(signupSource, /signInWithOtp|verifyOtp|authMode|phone-profile|"Mobile"/);
  assert.match(signupSource, /name="fullName"/);
  assert.match(signupSource, /name="email"/);
  assert.match(signupSource, /name="password"/);
  assert.match(signupSource, /name="confirmPassword"/);
  assert.match(signupSource, /Google/);

  assert.doesNotMatch(loginSource, /signInWithOtp|verifyOtp|sendOtpAction|verifyOtpAction|"Mobile"/);
  assert.match(loginSource, /"pin"/);
  assert.match(loginSource, /Google/);

  const authTypes = loadTsModule("src/features/auth/types.ts");
  const parsedBusiness = authTypes.businessRegisterSchema.safeParse({
    businessName: "Surya Print",
    ownerName: "Surya",
    email: "surya@example.com",
    password: "Password123!",
    confirmPassword: "Password123!",
    city: "Coimbatore",
    role: "owner",
    termsAccepted: true,
  });
  assert.equal(parsedBusiness.success, true);
});

test("4. Forgot password email request uses centralized canonical URL, never localhost or ephemeral VERCEL_URL in production", async () => {
  const originalEnv = { ...process.env };
  process.env.NODE_ENV = "production";
  process.env.VERCEL_ENV = "production";
  process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
  delete process.env.VERCEL_PROJECT_PRODUCTION_URL;
  process.env.VERCEL_URL = "your-printer5-git-temp-preview.vercel.app";

  try {
    const { getAppBaseUrl, getPasswordResetRedirectUrl } = loadTsModule("src/lib/config/app-url.ts");
    assert.equal(getAppBaseUrl(), "https://your-printer5.vercel.app");
    assert.equal(
      getPasswordResetRedirectUrl("http://localhost:3000"),
      "https://your-printer5.vercel.app/auth/reset-password"
    );

    // Custom domain override (e.g. https://yourprinter.in) works centrally
    process.env.NEXT_PUBLIC_APP_URL = "https://yourprinter.in/";
    assert.equal(
      getPasswordResetRedirectUrl(),
      "https://yourprinter.in/auth/reset-password"
    );

    process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
    let capturedRedirectTo = null;
    const actions = loadTsModule("src/features/auth/actions.ts", {
      "next/navigation": { redirect: () => {} },
      "next/cache": { revalidatePath: () => {} },
      "next/headers": {
        headers: async () => new Headers({ host: "your-printer5.vercel.app", "x-forwarded-proto": "https" }),
      },
      "@/lib/supabase/server": {
        createClient: async () => ({
          auth: {
            resetPasswordForEmail: async (_email, options) => {
              capturedRedirectTo = options.redirectTo;
              return { error: null };
            },
          },
        }),
      },
    });

    const res = await actions.forgotPasswordAction({ email: "student@example.com" });
    assert.equal(res.success, true);
    assert.equal(capturedRedirectTo, "https://your-printer5.vercel.app/auth/reset-password");

    const forgotSource = fs.readFileSync(
      path.join(ROOT, "src/components/auth/ForgotPasswordForm.tsx"),
      "utf8"
    );
    assert.doesNotMatch(forgotSource, /6-digit PIN/i);
    assert.match(forgotSource, /getPasswordResetRedirectUrl/);
    assert.match(forgotSource, /resetPasswordForEmail/);
  } finally {
    process.env = originalEnv;
  }
});

test("5. Recovery link callback supports PKCE code & token_hash without requiring auth_role cookie", async () => {
  const originalEnv = { ...process.env };
  process.env.NODE_ENV = "production";
  process.env.VERCEL_ENV = "production";
  process.env.NEXT_PUBLIC_APP_URL = "https://your-printer5.vercel.app";

  try {
    let exchangedCode = null;
    const callbackCodeRoute = loadTsModule("src/app/auth/callback/route.ts", {
      "next/headers": {
        cookies: async () => ({ get: () => undefined }),
      },
      "@/lib/supabase/server": {
        createClient: async () => ({
          auth: {
            exchangeCodeForSession: async (code) => {
              exchangedCode = code;
              return {
                data: { user: { id: "user-rec-1", email: "user@example.com" } },
                error: null,
              };
            },
          },
        }),
      },
    });

    const resCode = await callbackCodeRoute.GET(
      new Request(
        "https://your-printer5.vercel.app/auth/callback?code=pkce-recovery-code&next=/auth/reset-password"
      )
    );
    assert.equal(exchangedCode, "pkce-recovery-code");
    assert.equal(resCode.status, 307);
    assert.equal(
      resCode.headers.get("location"),
      "https://your-printer5.vercel.app/auth/reset-password"
    );

    let verifiedOtp = null;
    const callbackOtpRoute = loadTsModule("src/app/auth/callback/route.ts", {
      "next/headers": {
        cookies: async () => ({ get: () => undefined }),
      },
      "@/lib/supabase/server": {
        createClient: async () => ({
          auth: {
            verifyOtp: async (payload) => {
              verifiedOtp = payload;
              return {
                data: { user: { id: "user-rec-2", email: "user@example.com" } },
                error: null,
              };
            },
          },
        }),
      },
    });

    const resOtp = await callbackOtpRoute.GET(
      new Request(
        "https://your-printer5.vercel.app/auth/callback?token_hash=hash_123&type=recovery"
      )
    );
    assert.deepEqual(verifiedOtp, { token_hash: "hash_123", type: "recovery" });
    assert.equal(
      resOtp.headers.get("location"),
      "https://your-printer5.vercel.app/auth/reset-password"
    );
  } finally {
    process.env = originalEnv;
  }
});

test("6. PKCE code exchange & ResetPasswordForm recovery flow handles code/token_hash/hash without token logging or PIN", () => {
  const resetForm = fs.readFileSync(path.join(ROOT, "src/components/auth/ResetPasswordForm.tsx"), "utf8");
  const resetPage = fs.readFileSync(path.join(ROOT, "src/app/auth/reset-password/page.tsx"), "utf8");

  assert.match(resetForm, /exchangeCodeForSession\(code\)/);
  assert.match(resetForm, /verifyOtp\(\{\s*token_hash:\s*tokenHash,\s*type:\s*"recovery"/s);
  assert.match(resetForm, /setSession\(\{\s*access_token:\s*accessToken,\s*refresh_token:\s*refreshToken/s);
  assert.match(resetForm, /PASSWORD_RECOVERY/);
  assert.match(resetForm, /window\.history\.replaceState\(\{\},\s*"",\s*"\/auth\/reset-password"\)/);
  assert.doesNotMatch(resetForm, /6-digit|\bPIN\b|resetPasswordWithPinAction/i);
  assert.doesNotMatch(resetForm, /console\.(log|info|debug)/);
  assert.doesNotMatch(resetPage, /requiresPin/);
});

test("7. Successful password update validates length/match, updates user password, and LoginForm handles reset=success", async () => {
  let updatedPassword = null;
  const actions = loadTsModule("src/features/auth/actions.ts", {
    "next/navigation": { redirect: () => {} },
    "next/cache": { revalidatePath: () => {} },
    "next/headers": { headers: async () => new Headers() },
    "@/lib/supabase/server": {
      createClient: async () => ({
        auth: {
          updateUser: async ({ password }) => {
            updatedPassword = password;
            return { error: null };
          },
        },
      }),
    },
  });

  const mismatch = await actions.resetPasswordAction({
    password: "Password123!",
    confirmPassword: "DifferentPassword!",
  });
  assert.match(mismatch.error, /do not match/i);

  const ok = await actions.resetPasswordAction({
    password: "NewPassword123!",
    confirmPassword: "NewPassword123!",
  });
  assert.equal(ok.success, true);
  assert.equal(updatedPassword, "NewPassword123!");

  const resetForm = fs.readFileSync(path.join(ROOT, "src/components/auth/ResetPasswordForm.tsx"), "utf8");
  const loginForm = fs.readFileSync(path.join(ROOT, "src/components/auth/LoginForm.tsx"), "utf8");
  assert.match(resetForm, /supabase\.auth\.signOut\(\)/);
  assert.match(resetForm, /\/auth\/login\?reset=success/);
  assert.match(loginForm, /searchParams\.get\("reset"\)/);
  assert.match(loginForm, /Your password has been updated/i);
});

test("8 & 9. Expired recovery links and invalid recovery sessions are cleanly rejected before password form renders", async () => {
  const originalEnv = { ...process.env };
  process.env.NODE_ENV = "production";
  process.env.NEXT_PUBLIC_APP_URL = "https://your-printer5.vercel.app";

  try {
    const callbackRoute = loadTsModule("src/app/auth/callback/route.ts", {
      "next/headers": { cookies: async () => ({ get: () => undefined }) },
      "@/lib/supabase/server": {
        createClient: async () => ({
          auth: {
            exchangeCodeForSession: async () => ({
              data: { user: null },
              error: { message: "Email link is invalid or has expired" },
            }),
          },
        }),
      },
    });

    const expiredCallbackRes = await callbackRoute.GET(
      new Request(
        "https://your-printer5.vercel.app/auth/callback?error=access_denied&error_code=otp_expired&next=/auth/reset-password"
      )
    );
    assert.match(
      expiredCallbackRes.headers.get("location"),
      /^https:\/\/your-printer5\.vercel\.app\/auth\/reset-password\?error=access_denied/
    );

    const expiredExchangeRes = await callbackRoute.GET(
      new Request(
        "https://your-printer5.vercel.app/auth/callback?code=expired-code&next=/auth/reset-password"
      )
    );
    assert.match(
      expiredExchangeRes.headers.get("location"),
      /^https:\/\/your-printer5\.vercel\.app\/auth\/reset-password\?error=recovery_link_expired/
    );

    const resetForm = fs.readFileSync(path.join(ROOT, "src/components/auth/ResetPasswordForm.tsx"), "utf8");
    assert.match(resetForm, /errorDesc \|\| errorCode \|\| urlError/);
    assert.match(resetForm, /lower\.includes\("access_denied"\)/);
    assert.match(resetForm, /stage === "invalid"/);
    assert.match(resetForm, /stage === "ready"/);
    assert.match(resetForm, /Request New Reset Link/);
    assert.match(resetForm, /href="\/auth\/forgot-password"/);
  } finally {
    process.env = originalEnv;
  }
});

test("10. Mobile logout modal stacks above fixed bottom navigation with safe-area padding & scroll lock", () => {
  const layoutSource = fs.readFileSync(path.join(ROOT, "src/app/customer/layout.tsx"), "utf8");
  const profileSource = fs.readFileSync(path.join(ROOT, "src/components/customer/ProfileClient.tsx"), "utf8");

  // Bottom navigation uses z-50
  assert.match(layoutSource, /<nav[\s\S]*z-50/);

  // Logout modal backdrop & card must sit above z-50 with safe-area padding and scrollability
  assert.match(profileSource, /role="dialog"/);
  assert.match(profileSource, /aria-modal="true"/);
  assert.match(profileSource, /z-\[70\][\s\S]*z-\[75\]/);
  assert.match(profileSource, /max-h-\[85dvh\]\s+overflow-y-auto/);
  assert.match(profileSource, /env\(safe-area-inset-bottom\)/);
  assert.match(profileSource, /document\.body\.style\.overflow\s*=\s*"hidden"/);
  assert.match(profileSource, /aria-label="Close logout confirmation"/);
  assert.match(profileSource, /Cancel/);
  assert.match(profileSource, /Log Out/);
});

test("11. Student profile top-right settings button opens Account Settings modal", () => {
  const profileSource = fs.readFileSync(path.join(ROOT, "src/components/customer/ProfileClient.tsx"), "utf8");

  assert.match(profileSource, /aria-label="Account settings"/);
  assert.match(profileSource, /onClick=\{\(\)\s*=>\s*setShowSettingsModal\(true\)\}/);
  assert.match(profileSource, /id="student-settings-modal-title"/);
  assert.match(profileSource, /\/api\/notifications\/preferences/);
  assert.match(profileSource, /Reset Account Password/);
  assert.match(profileSource, /aria-label="Close account settings"/);
});

test("12. Customer ordering back buttons follow an acyclic path back to /customer/shops dashboard", () => {
  const uploadSrc = fs.readFileSync(path.join(ROOT, "src/components/customer/UploadClient.tsx"), "utf8");
  const optionsSrc = fs.readFileSync(path.join(ROOT, "src/components/customer/OptionsClient.tsx"), "utf8");
  const reviewSrc = fs.readFileSync(path.join(ROOT, "src/components/customer/ReviewClient.tsx"), "utf8");
  const paymentSrc = fs.readFileSync(path.join(ROOT, "src/components/customer/PaymentClient.tsx"), "utf8");
  const trackingSrc = fs.readFileSync(path.join(ROOT, "src/components/customer/OrderTrackingClient.tsx"), "utf8");

  // None of the 4 checkout steps or tracking screens may call router.back() cleanly avoiding ping-pong loops
  assert.equal(uploadSrc.includes("router.back()"), false);
  assert.equal(optionsSrc.includes("router.back()"), false);
  assert.equal(reviewSrc.includes("router.back()"), false);
  assert.equal(paymentSrc.includes("router.back()"), false);
  assert.equal(trackingSrc.includes("router.back()"), false);

  // Explicit acyclic replace chain: Payment -> Review -> Options -> Upload -> /customer/shops
  assert.match(uploadSrc, /router\.replace\("\/customer\/shops"\)/);
  assert.match(optionsSrc, /router\.replace\(shopId\s*\?\s*`\/customer\/upload\?shopId=\$\{shopId\}`\s*:\s*"\/customer\/shops"\)/);
  assert.match(reviewSrc, /router\.replace\(`\/customer\/options\?\$\{params\.toString\(\)\}`\)/);
  assert.match(paymentSrc, /router\.replace\(`\/customer\/review\?\$\{params\.toString\(\)\}`\)/);
  assert.match(trackingSrc, /router\.replace\("\/customer\/orders"\)/);
});
