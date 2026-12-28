import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Module from "node:module";
import ts from "typescript";

const ROOT = process.cwd();

function loadTsModule(relPath) {
  const absPath = path.resolve(ROOT, relPath);
  const source = fs.readFileSync(absPath, "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
    fileName: absPath,
  });

  const mod = new Module(absPath);
  mod.filename = absPath;
  mod.paths = Module._nodeModulePaths(path.dirname(absPath));
  mod._compile(outputText, absPath);
  return mod.exports;
}

const distanceLib = loadTsModule("src/lib/shops/distance.ts");

test("isValidCoordinatePair rejects invalid, out-of-range, and (0,0) coordinates", () => {
  assert.equal(distanceLib.isValidCoordinatePair(11.0168, 76.9558), true);
  assert.equal(distanceLib.isValidCoordinatePair(0, 0), false);
  assert.equal(distanceLib.isValidCoordinatePair(null, 76.95), false);
  assert.equal(distanceLib.isValidCoordinatePair(11.01, undefined), false);
  assert.equal(distanceLib.isValidCoordinatePair(Number.NaN, 76.95), false);
  assert.equal(distanceLib.isValidCoordinatePair(91, 76.95), false);
  assert.equal(distanceLib.isValidCoordinatePair(11.01, -181), false);
});

test("distanceBetweenMeters computes distinct Haversine distances for shops at different coordinates", () => {
  const studentLat = 11.0168;
  const studentLng = 76.9558;

  const shopNear = { latitude: 11.0190, longitude: 76.9560 }; // ~245 m away
  const shopMid = { latitude: 11.0276, longitude: 76.9558 }; // ~1.2 km away
  const shopFar = { latitude: 11.0500, longitude: 76.9900 }; // ~5.3 km away

  const dNear = distanceLib.distanceBetweenMeters(studentLat, studentLng, shopNear.latitude, shopNear.longitude);
  const dMid = distanceLib.distanceBetweenMeters(studentLat, studentLng, shopMid.latitude, shopMid.longitude);
  const dFar = distanceLib.distanceBetweenMeters(studentLat, studentLng, shopFar.latitude, shopFar.longitude);

  assert.equal(typeof dNear, "number");
  assert.equal(typeof dMid, "number");
  assert.equal(typeof dFar, "number");
  assert.ok(dNear > 200 && dNear < 300, `Expected ~245m, got ${dNear}`);
  assert.ok(dMid > 1100 && dMid < 1300, `Expected ~1200m, got ${dMid}`);
  assert.ok(dFar > dMid && dMid > dNear, "Distances must be strictly distinct and ordered");

  assert.equal(distanceLib.distanceBetweenMeters(studentLat, studentLng, 0, 0), null);
  assert.equal(distanceLib.distanceBetweenMeters(null, null, shopNear.latitude, shopNear.longitude), null);
});

test("formatDistanceAway formats meters (<1000m), kilometers (>=1000m), and unavailable states", () => {
  assert.equal(distanceLib.formatDistanceAway(250), "250 m away");
  assert.equal(distanceLib.formatDistanceAway(999), "999 m away");
  assert.equal(distanceLib.formatDistanceAway(1000), "1.0 km away");
  assert.equal(distanceLib.formatDistanceAway(1240), "1.2 km away");
  assert.equal(distanceLib.formatDistanceAway(null), "Distance unavailable");
  assert.equal(distanceLib.formatDistanceAway(undefined), "Distance unavailable");
  assert.equal(distanceLib.formatDistanceAway(-5), "Distance unavailable");
});

test("sortShopsByNearest sorts closest valid-coordinate shop first and places invalid coordinates last", () => {
  const userLat = 11.0168;
  const userLng = 76.9558;

  const shops = [
    { id: "invalid-zero", latitude: 0, longitude: 0 },
    { id: "far-shop", latitude: 11.05, longitude: 76.99 },
    { id: "near-shop", latitude: 11.0185, longitude: 76.956 },
    { id: "mid-shop", latitude: 11.0276, longitude: 76.9558 },
    { id: "missing-coords", latitude: null, longitude: null },
  ];

  const sorted = distanceLib.sortShopsByNearest(shops, userLat, userLng);
  assert.deepEqual(
    sorted.map((s) => s.id),
    ["near-shop", "mid-shop", "far-shop", "invalid-zero", "missing-coords"]
  );
});

test("nearby API route uses shared distanceBetweenMeters and sortShopsByNearest", () => {
  const routeSrc = fs.readFileSync(
    path.resolve(ROOT, "src/app/api/shops/nearby/route.ts"),
    "utf8"
  );
  assert.match(routeSrc, /from "@\/lib\/shops\/distance"/);
  assert.match(routeSrc, /distanceBetweenMeters\(lat, lng, shop\.latitude, shop\.longitude\)/);
  assert.match(routeSrc, /sortShopsByNearest\(/);
});

test("Home Dashboard CTA replaces Order Prints Now with Find Nearest Shop and never opens a random shop", () => {
  const mapScreenSrc = fs.readFileSync(
    path.resolve(ROOT, "src/components/customer/MapScreen.tsx"),
    "utf8"
  );
  assert.doesNotMatch(mapScreenSrc, /Order Prints Now/);
  assert.doesNotMatch(mapScreenSrc, /Order Prints Near Me/);
  assert.doesNotMatch(mapScreenSrc, /primaryQuickShopId/);
  assert.match(mapScreenSrc, /Find Nearest Shop/);
  assert.match(
    mapScreenSrc,
    /Discover nearby print shops and choose the one that works best for you\./
  );
  assert.match(mapScreenSrc, /\/customer\/discover\?filter=Nearest/);
  assert.match(mapScreenSrc, /\/customer\/discover\?filter=Nearest&location=denied/);
});

test("Mobile map Find Nearest Shop button is horizontally centered above fixed bottom nav with safe-area padding", () => {
  const mapScreenSrc = fs.readFileSync(
    path.resolve(ROOT, "src/components/customer/MapScreen.tsx"),
    "utf8"
  );
  assert.match(mapScreenSrc, /bottom-\[calc\(4\.75rem\+env\(safe-area-inset-bottom\)\)\]/);
  assert.match(mapScreenSrc, /flex justify-center px-4/);
  assert.match(mapScreenSrc, /formatDistanceAway\(shop\.distanceMeters\)/);
});

test("DiscoverShopsClient honors filter=Nearest, location=denied, and formatDistanceAway", () => {
  const discoverSrc = fs.readFileSync(
    path.resolve(ROOT, "src/components/customer/DiscoverShopsClient.tsx"),
    "utf8"
  );
  assert.match(discoverSrc, /params\.get\("filter"\)/);
  assert.match(discoverSrc, /params\.get\("location"\) === "denied"/);
  assert.match(discoverSrc, /formatDistanceAway\(shop\.distanceMeters\)/);
});

test("Blue dashboard card icon button is interactive, uses LocateFixed, and prevents double navigation", () => {
  const mapScreenSrc = fs.readFileSync(
    path.resolve(ROOT, "src/components/customer/MapScreen.tsx"),
    "utf8"
  );
  assert.doesNotMatch(mapScreenSrc, /<Upload\b/);
  assert.match(mapScreenSrc, /aria-label="Find nearest print shop"/);
  assert.match(mapScreenSrc, /disabled=\{isFindingNearest\}/);
  assert.match(mapScreenSrc, /<LocateFixed/);
});

test("PWA launch avoids duplicate third branded loading screen", () => {
  const splashSrc = fs.readFileSync(
    path.resolve(ROOT, "src/components/pwa/PwaLaunchSplash.tsx"),
    "utf8"
  );
  assert.match(splashSrc, /router\.prefetch\(data\.targetPath\)/);
  assert.doesNotMatch(splashSrc, /setFadingOut/);

  const customerLoadingSrc = fs.readFileSync(
    path.resolve(ROOT, "src/app/customer/loading.tsx"),
    "utf8"
  );
  assert.doesNotMatch(customerLoadingSrc, /Loading YourPrinter/);
  assert.doesNotMatch(customerLoadingSrc, />YP</);

  const shopLoadingSrc = fs.readFileSync(
    path.resolve(ROOT, "src/app/shop/loading.tsx"),
    "utf8"
  );
  assert.doesNotMatch(shopLoadingSrc, /Loading Shop Dashboard/);
  assert.doesNotMatch(shopLoadingSrc, />SHOP</);
});

test("Student-facing shop cards and map pins do not display wait/opening-time duration labels", () => {
  const files = [
    "src/components/customer/MapScreen.tsx",
    "src/components/customer/DiscoverShopsClient.tsx",
    "src/components/customer/ShopInfoCard.tsx",
    "src/components/customer/ShopMapCanvas.tsx",
    "src/components/customer/ShopDetailsClient.tsx",
  ];
  for (const relPath of files) {
    const src = fs.readFileSync(path.resolve(ROOT, relPath), "utf8");
    assert.doesNotMatch(src, /~\{shop\.estimatedWaitMins\} min/);
    assert.doesNotMatch(src, /m wait/);
    assert.doesNotMatch(src, /Ready in \{shop\.estimatedWaitMins\} min/);
  }
});
