import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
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

test("PWA Launch config: manifest start_url, splash asset, SW precache, and appleWebApp startupImage", () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(ROOT, "public/manifest.webmanifest"), "utf8")
  );
  assert.equal(manifest.start_url, "/pwa-launch");
  assert.equal(manifest.scope, "/");
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.background_color, "#E9F0FF");
  assert.equal(manifest.theme_color, "#2A5BE9");

  assert.ok(fs.existsSync(path.join(ROOT, "public/splash-launch.jpg")));

  const swSrc = fs.readFileSync(path.join(ROOT, "public/sw.js"), "utf8");
  assert.match(swSrc, /\/splash-launch\.jpg/);

  const layoutSrc = fs.readFileSync(path.join(ROOT, "src/app/layout.tsx"), "utf8");
  assert.match(layoutSrc, /startupImage:\s*\["\/splash-launch\.jpg"\]/);

  const splashSrc = fs.readFileSync(
    path.join(ROOT, "src/components/pwa/PwaLaunchSplash.tsx"),
    "utf8"
  );
  assert.match(splashSrc, /\/splash-launch\.jpg/);
  assert.match(splashSrc, /object-contain/);
  assert.match(splashSrc, /env\(safe-area-inset-top\)/);
  assert.match(splashSrc, /env\(safe-area-inset-bottom\)/);
  assert.match(splashSrc, /\/api\/auth\/launch-target/);

  const landingSrc = fs.readFileSync(path.join(ROOT, "src/app/page.tsx"), "utf8");
  assert.equal(landingSrc.includes("PwaLaunchSplash"), false);
});

test("GET /api/auth/launch-target resolves student, owner, staff, PIN staff, unauthenticated, and 503 safely", async () => {
  let mockUser = null;
  let mockAuthErr = null;
  let mockProfile = null;
  let mockOwnedShop = null;
  let mockStaffRow = null;
  let mockStaffTokenPayload = null;
  let mockDbError = null;

  const route = loadTsModule("src/app/api/auth/launch-target/route.ts", {
    "next/server": {
      NextResponse: {
        json: (body, init = {}) =>
          new Response(JSON.stringify(body), {
            status: init.status || 200,
            headers: { "content-type": "application/json", ...(init.headers || {}) },
          }),
      },
    },
    "@/lib/supabase/server": {
      createClient: async () => ({
        auth: {
          getUser: async () => ({ data: { user: mockUser }, error: mockAuthErr }),
        },
      }),
    },
    "@/lib/supabase/admin": {
      getServiceRoleClient: () => ({
        from: (table) => {
          const chain = {
            select: () => chain,
            eq: () => chain,
            limit: () => chain,
            maybeSingle: async () => {
              if (mockDbError) return { data: null, error: mockDbError };
              if (table === "profiles") return { data: mockProfile, error: null };
              if (table === "shops") return { data: mockOwnedShop, error: null };
              if (table === "shop_staff") return { data: mockStaffRow, error: null };
              return { data: null, error: null };
            },
          };
          return chain;
        },
      }),
    },
    "@/lib/auth/staff-jwt": {
      extractStaffTokenFromRequest: () => (mockStaffTokenPayload ? "tok" : null),
      verifyStaffToken: () => mockStaffTokenPayload,
    },
  });

  // 1. Unauthenticated -> /auth/login
  const unauthRes = await route.GET(new Request("https://your-printer5.vercel.app/api/auth/launch-target"));
  assert.equal(unauthRes.status, 200);
  assert.equal(unauthRes.headers.get("Cache-Control"), "no-store, max-age=0");
  assert.equal((await unauthRes.json()).targetPath, "/auth/login");

  // 2. Authenticated student -> /customer/shops
  mockUser = { id: "student-1", app_metadata: {} };
  mockProfile = { role: "student" };
  const stuRes = await route.GET(new Request("https://your-printer5.vercel.app/api/auth/launch-target"));
  assert.equal((await stuRes.json()).targetPath, "/customer/shops");

  // 3. Authenticated shop owner -> /shop
  mockUser = { id: "owner-1", app_metadata: {} };
  mockProfile = { role: "owner" };
  mockOwnedShop = { id: "shop-1" };
  const ownRes = await route.GET(new Request("https://your-printer5.vercel.app/api/auth/launch-target"));
  assert.equal((await ownRes.json()).targetPath, "/shop");

  // 4. Authenticated operator staff -> /shop/orders
  mockUser = { id: "staff-1", app_metadata: {} };
  mockProfile = { role: "staff" };
  mockOwnedShop = null;
  mockStaffRow = { id: "s1", role: "printer_operator", active: true };
  const staffRes = await route.GET(new Request("https://your-printer5.vercel.app/api/auth/launch-target"));
  assert.equal((await staffRes.json()).targetPath, "/shop/orders");

  // 5. PIN-authenticated staff -> /shop/orders
  mockUser = null;
  mockStaffTokenPayload = { staffId: "s1", shopId: "shop-1", role: "cashier" };
  mockStaffRow = { active: true, role: "cashier" };
  const pinRes = await route.GET(new Request("https://your-printer5.vercel.app/api/auth/launch-target"));
  assert.equal((await pinRes.json()).targetPath, "/shop/orders");

  // 6. DB timeout/error -> 503 retryable (never clears session)
  mockDbError = { message: "connection timeout", code: "57014" };
  const errRes = await route.GET(new Request("https://your-printer5.vercel.app/api/auth/launch-target"));
  assert.equal(errRes.status, 503);
});

test("HeroSection mobile hamburger menu is interactive, accessible, and locks body scroll", () => {
  const heroSrc = fs.readFileSync(
    path.join(ROOT, "src/components/landing/HeroSection.tsx"),
    "utf8"
  );
  assert.match(heroSrc, /mobileMenuOpen/);
  assert.match(heroSrc, /aria-expanded=\{mobileMenuOpen\}/);
  assert.match(heroSrc, /aria-controls="mobile-landing-menu"/);
  assert.match(heroSrc, /e\.key === "Escape"/);
  assert.match(heroSrc, /document\.body\.style\.overflow = "hidden"/);
  assert.match(heroSrc, /href="\/services"/);
  assert.match(heroSrc, /href="\/how-it-works"/);
  assert.match(heroSrc, /href="\/pricing"/);
  assert.match(heroSrc, /href="\/about"/);
  assert.match(heroSrc, /href="\/auth\/login"/);
  assert.match(heroSrc, /href="\/auth\/signup\?type=student"/);

  const swSrc = fs.readFileSync(path.join(ROOT, "public/sw.js"), "utf8");
  assert.match(swSrc, /cache\.addAll\(\["\/splash-launch\.jpg"/);
});
