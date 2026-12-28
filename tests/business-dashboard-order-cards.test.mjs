import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Module from "node:module";
import ts from "typescript";

const ROOT = process.cwd();

function loadTsModule(relPath, extraMocks = {}) {
  const absPath = path.resolve(ROOT, relPath);
  const cache = new Map();

  function compile(filePath) {
    if (cache.has(filePath)) return cache.get(filePath).exports;
    const source = fs.readFileSync(filePath, "utf8");
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
        esModuleInterop: true,
      },
      fileName: filePath,
    });

    const mod = new Module(filePath);
    mod.filename = filePath;
    mod.paths = Module._nodeModulePaths(path.dirname(filePath));
    cache.set(filePath, mod);

    const localRequire = Module.createRequire(filePath);
    const customRequire = (spec) => {
      if (extraMocks[spec]) return extraMocks[spec];
      if (spec.startsWith("@/")) {
        const target = path.join(ROOT, "src", spec.slice(2));
        for (const ext of [".ts", ".tsx", "/index.ts"]) {
          if (fs.existsSync(target + ext)) return compile(target + ext);
        }
      }
      return localRequire(spec);
    };

    const fn = new Function("require", "module", "exports", outputText);
    fn(customRequire, mod, mod.exports);
    return mod.exports;
  }

  return compile(absPath);
}

const display = loadTsModule("src/lib/orders/shop-order-display.ts");

test("resolveOrderHeading renders Order #01 and never produces 'Order Order'", () => {
  const seq = display.resolveOrderHeading({
    id: "11111111-1111-4111-8111-111111111111",
    daily_order_number: "01",
    daily_order_date: "2026-12-28",
  });
  assert.equal(seq.badgeLabel, "#01");
  assert.equal(seq.fullTitle, "Order #01");
  assert.equal(seq.isSequential, true);

  const fallback = display.resolveOrderHeading({
    id: "abcdef12-3456-4789-abcd-ef1234567890",
  });
  assert.equal(fallback.badgeLabel, "#ABCDEF");
  assert.equal(fallback.fullTitle, "Order #ABCDEF");
  assert.doesNotMatch(fallback.fullTitle, /Order Order/);
});

test("extractOrderDocuments handles single PDF, multi-PDF + image, and large doc lists", () => {
  const single = display.extractOrderDocuments({
    document: {
      id: "d1",
      original_filename: "Very_Long_Semester_Project_Report_Final_Version_2026.pdf",
      page_count: 14,
      mime_type: "application/pdf",
    },
    print_options: { color: "bw", sides: "single", copies: 2 },
  });
  assert.equal(single.totalDocuments, 1);
  assert.equal(single.totalPages, 14);
  assert.equal(single.documents[0].fileTypeLabel, "PDF");
  assert.equal(single.documents[0].isImage, false);

  const multi = display.extractOrderDocuments({
    print_options: {
      documents: [
        { documentId: "d1", originalFilename: "Assignment.pdf", pageCount: 12, mimeType: "application/pdf" },
        { documentId: "d2", originalFilename: "Notes.pdf", pageCount: 8, mimeType: "application/pdf" },
        { documentId: "d3", originalFilename: "Cover.jpg", pageCount: 1, mimeType: "image/jpeg" },
        { documentId: "d4", originalFilename: "Appendix.docx", pageCount: 5, mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
      ],
    },
  });
  assert.equal(multi.totalDocuments, 4);
  assert.equal(multi.totalPages, 26);
  assert.equal(multi.documents[2].fileTypeLabel, "JPG");
  assert.equal(multi.documents[2].isImage, true);
  assert.equal(multi.documents[3].fileTypeLabel, "DOCX");
});

test("extractPrintingSpecs extracts color, sides, copies, orientation, spiral binding & spiral color", () => {
  const specs = display.extractPrintingSpecs({
    print_options: {
      paperSize: "a3",
      color: "color",
      sides: "double",
      copies: 3,
      orientation: "landscape",
      binding: "spiral",
      spiralColor: "Royal Blue",
      lamination: true,
      laminationSize: "A3",
    },
  });
  assert.equal(specs.paperSize, "A3");
  assert.equal(specs.colorLabel, "Color");
  assert.equal(specs.sidesLabel, "Double-sided");
  assert.equal(specs.copies, 3);
  assert.equal(specs.orientation, "Landscape");
  assert.equal(specs.hasSpiral, true);
  assert.equal(specs.spiralColor, "Royal Blue");
  assert.deepEqual(specs.extras, ["Lamination (A3)"]);
});

test("extractOrderPricing and isOrderPaid reflect server pricing and paid-only printing guard", () => {
  const pricing = display.extractOrderPricing({
    amount_paise: 10200,
    subtotal_paise: 10000,
    platform_fee_paise: 200,
  });
  assert.equal(pricing.subtotalPaise, 10000);
  assert.equal(pricing.platformFeePaise, 200);
  assert.equal(pricing.totalAmountPaise, 10200);

  assert.equal(display.isOrderPaid({ status: "accepted", paid_at: "2026-12-28T00:00:00Z" }), true);
  assert.equal(display.isOrderPaid({ status: "pending_payment", paid_at: null, razorpay_payment_id: null }), false);
});

test("BusinessDashboardClient and OrderDetailsPanel implement quick expand, full docs, and safe heading", () => {
  const dashboardSrc = fs.readFileSync(
    path.resolve(ROOT, "src/components/business/BusinessDashboardClient.tsx"),
    "utf8"
  );
  assert.match(dashboardSrc, /Quick Expand/);
  assert.match(dashboardSrc, /Show all \$\{documents\.length\} documents/);
  assert.match(dashboardSrc, /disabled=\{isUpdating === order\.id \|\| !isOrderPaid\(order\)\}/);

  const panelSrc = fs.readFileSync(
    path.resolve(ROOT, "src/components/business/OrderDetailsPanel.tsx"),
    "utf8"
  );
  assert.match(panelSrc, /heading\.fullTitle/);
  assert.doesNotMatch(panelSrc, /\$\{orderLabel\.label\} Order/);
  assert.match(panelSrc, /Pricing Breakdown/);
});
