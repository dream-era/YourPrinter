import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();

test("BusinessShell: mobile (<768px) shows 3 owner tabs (Home, Orders, Settings) while desktop (>=768px) preserves full navigation", () => {
  const shellSrc = fs.readFileSync(
    path.join(ROOT, "src/components/business/BusinessShell.tsx"),
    "utf8"
  );

  // Mobile bottom nav uses md:hidden (320px-767px) and defines Home, Orders, Settings for owner/manager
  assert.match(shellSrc, /className="md:hidden fixed bottom-0/);
  assert.match(shellSrc, /\{\s*name:\s*"Home",\s*href:\s*"\/shop"/);
  assert.match(shellSrc, /\{\s*name:\s*"Orders",\s*href:\s*"\/shop\/orders"/);
  assert.match(shellSrc, /\{\s*name:\s*"Settings",\s*href:\s*"\/shop\/settings"/);

  // Mobile drawer filters out /shop/staff and /shop/reports for owner
  assert.match(shellSrc, /item\.href !== "\/shop\/staff" && item\.href !== "\/shop\/reports"/);

  // Desktop sidebar (>= 768px) uses hidden md:flex and renders full desktopNav including Staff & Reports
  assert.match(shellSrc, /className="hidden md:flex w-\[224px\] lg:w-\[256px\]/);
  assert.match(shellSrc, /name:\s*"Staff Management",\s*\n\s*href:\s*"\/shop\/staff"/);
  assert.match(shellSrc, /name:\s*"Reports",\s*\n\s*href:\s*"\/shop\/reports"/);
});

test("Mobile Home (/shop/page.tsx) & Settings (/shop/settings) prioritize operations and prevent narrow-screen overflow", () => {
  const overviewSrc = fs.readFileSync(path.join(ROOT, "src/app/shop/page.tsx"), "utf8");
  assert.match(overviewSrc, /Open Orders/);
  assert.match(overviewSrc, /Completed Today/);
  assert.match(overviewSrc, /hidden md:block bg-white rounded-2xl/);
  assert.match(overviewSrc, /desktopOnly:\s*true/);

  const settingsSrc = fs.readFileSync(
    path.join(ROOT, "src/components/shop/SettingsClient.tsx"),
    "utf8"
  );
  assert.match(settingsSrc, /md:hidden grid grid-cols-2 gap-2\.5/);
  assert.match(settingsSrc, /#notifications-section/);
  assert.match(settingsSrc, /flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4/);
});
