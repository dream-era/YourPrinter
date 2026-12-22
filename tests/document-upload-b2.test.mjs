import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import Module from "node:module";
import ts from "typescript";
import AdmZip from "adm-zip";
import { PDFDocument } from "pdf-lib";

async function makeRealPdfBuffer(pages = 3) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage();
  return Buffer.from(await doc.save());
}

function makeRealDocxBuffer(wordsCount = 1200) {
  const zip = new AdmZip();
  const words = Array.from({ length: wordsCount }, (_, i) => `word${i}`).join(" ");
  zip.addFile(
    "word/document.xml",
    Buffer.from(
      `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${words}</w:t></w:r></w:p></w:body></w:document>`
    )
  );
  return zip.toBuffer();
}

function makeRealPptxBuffer(slides = 4) {
  const zip = new AdmZip();
  zip.addFile("ppt/presentation.xml", Buffer.from("<p:presentation/>"));
  for (let i = 1; i <= slides; i++) {
    zip.addFile(`ppt/slides/slide${i}.xml`, Buffer.from("<p:sld/>"));
  }
  return zip.toBuffer();
}

const ROOT = process.cwd();
const STUDENT_1_ID = "11111111-1111-4111-8111-111111111111";
const STUDENT_2_ID = "22222222-2222-4222-8222-222222222222";
const SHOP_ACTIVE_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SHOP_INACTIVE_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function createUploadHarness() {
  const db = {
    shops: [
      { id: SHOP_ACTIVE_ID, status: "active" },
      { id: SHOP_INACTIVE_ID, status: "pending" },
    ],
    documents: [],
  };

  const b2Objects = new Map();
  let currentUser = { id: STUDENT_1_ID };

  function makeBuilder(table) {
    const ops = [];
    let action = "select";
    let payload = null;

    const matchRows = () =>
      (db[table] || []).filter((r) =>
        ops.every(([op, col, val]) => {
          if (op === "eq") return r[col] === val;
          if (op === "in") return Array.isArray(val) && val.includes(r[col]);
          return true;
        })
      );

    const run = () => {
      if (action === "insert") {
        const rows = (Array.isArray(payload) ? payload : [payload]).map((r) => ({
          id: r.id || crypto.randomUUID(),
          created_at: new Date().toISOString(),
          ...r,
        }));
        db[table].push(...rows);
        return { data: rows, error: null };
      }
      if (action === "update") {
        const matched = matchRows();
        for (const r of matched) Object.assign(r, payload);
        return { data: matched.map((r) => ({ ...r })), error: null };
      }
      if (action === "delete") {
        const matched = new Set(matchRows());
        db[table] = (db[table] || []).filter((r) => !matched.has(r));
        return { data: [], error: null };
      }
      return { data: matchRows().map((r) => ({ ...r })), error: null };
    };

    const builder = {
      select() { return builder; },
      insert(v) { action = "insert"; payload = v; return builder; },
      update(v) { action = "update"; payload = v; return builder; },
      delete() { action = "delete"; return builder; },
      eq(c, v) { ops.push(["eq", c, v]); return builder; },
      in(c, v) { ops.push(["in", c, v]); return builder; },
      maybeSingle() {
        const r = run();
        return Promise.resolve({ data: r.data?.[0] ?? null, error: r.error });
      },
      single() {
        const r = run();
        if (!r.data?.length) return Promise.resolve({ data: null, error: { message: "No rows" } });
        return Promise.resolve({ data: r.data[0], error: null });
      },
      then(res, rej) {
        return Promise.resolve(run()).then(res, rej);
      },
    };
    return builder;
  }

  const fakeAdmin = { from: (t) => makeBuilder(t) };

  function loadTsModule(relPath, useRealB2 = false) {
    const absPath = path.resolve(ROOT, relPath);
    const cache = new Map();

    const compile = (filePath) => {
      if (cache.has(filePath)) return cache.get(filePath).exports;
      const mod = new Module(filePath);
      mod.filename = filePath;
      mod.paths = Module._nodeModulePaths(path.dirname(filePath));
      cache.set(filePath, mod);

      const src = fs.readFileSync(filePath, "utf8");
      const { outputText } = ts.transpileModule(src, {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          esModuleInterop: true,
        },
      });
      mod._compile(outputText, filePath);
      return mod.exports;
    };

    const mocks = {
      "server-only": {},
      "next/server": {
        NextResponse: {
          json: (body, init) => Response.json(body, init),
        },
      },
      "@/lib/supabase/admin": { getServiceRoleClient: () => fakeAdmin },
      "@/lib/auth/get-authenticated-user": {
        getAuthenticatedUser: async () => currentUser,
      },
      "@/lib/security/rate-limit": {
        checkRateLimit: async () => ({ allowed: true, remaining: 50, resetAt: Date.now() + 60000 }),
        getStandardLimiter: () => null,
      },
    };

    if (!useRealB2) {
      mocks["@/lib/storage/b2"] = {
        buildObjectKey: (shopId, docId, name) => `shops/${shopId}/docs/${docId}/${name.replace(/\s+/g, "_")}`,
        getSignedUploadUrl: async (key) => `https://s3.us-east-005.backblazeb2.com/bucket/${key}?X-Amz-Expires=900`,
        exists: async (key) => b2Objects.has(key),
        headFile: async (key) => (b2Objects.has(key) ? { ContentLength: b2Objects.get(key).length } : null),
        readFileHeaderBytes: async (key, count = 16) => {
          const buf = b2Objects.get(key);
          return buf ? new Uint8Array(buf.subarray(0, count)) : null;
        },
        readFileBuffer: async (key) => {
          const buf = b2Objects.get(key);
          if (!buf) throw new Error("Object not found in mock B2");
          return buf;
        },
        deleteFile: async (key) => {
          b2Objects.delete(key);
        },
      };
    }

    const originalLoad = Module._load;
    Module._load = function patchedLoad(request, parent, isMain) {
      if (Object.prototype.hasOwnProperty.call(mocks, request)) return mocks[request];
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

  return {
    db,
    b2Objects,
    setUser: (u) => { currentUser = u; },
    loadTsModule,
  };
}

test("B2 presigned PUT URL excludes spurious CRC32 checksum query params, trims env, and rejects 24-char bucket IDs used as B2_KEY_ID", async () => {
  process.env.B2_ENDPOINT = ' "https://s3.us-east-005.backblazeb2.com/" ';
  process.env.B2_REGION = " us-east-005 ";
  process.env.B2_BUCKET_NAME = " test-private-bucket ";
  process.env.B2_KEY_ID = "005testkeyid0000000000001";
  process.env.B2_APPLICATION_KEY = "testappsecretvalue";

  const h = createUploadHarness();
  const b2 = h.loadTsModule("src/lib/storage/b2.ts", true);

  const key = b2.buildObjectKey(SHOP_ACTIVE_ID, "doc-123", "../../My Notes?.pdf");
  assert.equal(key.startsWith(`shops/${SHOP_ACTIVE_ID}/docs/doc-123/`), true);
  assert.equal(key.includes(".."), false);

  const signedUrl = await b2.getSignedUploadUrl(key, "application/pdf");
  const parsed = new URL(signedUrl);
  assert.equal(parsed.hostname, "s3.us-east-005.backblazeb2.com");
  assert.equal(parsed.searchParams.has("x-amz-checksum-crc32"), false);
  assert.equal(parsed.searchParams.has("x-amz-sdk-checksum-algorithm"), false);
  assert.equal(parsed.searchParams.get("X-Amz-Expires"), "900");
  assert.equal(signedUrl.includes("testappsecretvalue"), false);

  // 24-character hex string (Backblaze Bucket ID pasted into B2_KEY_ID) must be rejected on server before signing
  process.env.B2_KEY_ID = "a1b2c3d4e5f60718293a4b5c";
  await assert.rejects(
    () => b2.getSignedUploadUrl(key, "application/pdf"),
    /24-character hex ID/
  );
});

test("Tests A-D & H: Valid PDF, DOCX, PPTX, PNG, JPG upload -> verify -> ready, plus consecutive uploads", async () => {
  const h = createUploadHarness();
  const uploadUrlRoute = h.loadTsModule("src/app/api/documents/upload-url/route.ts");
  const processRoute = h.loadTsModule("src/app/api/documents/[documentId]/process/route.ts");
  const pdfUtils = h.loadTsModule("src/features/documents/pdf-utils.ts");

  const pdfBuf = await makeRealPdfBuffer(3);
  const docxBuf = makeRealDocxBuffer(1100);
  const pptxBuf = makeRealPptxBuffer(4);

  const samples = [
    { name: "assignment.pdf", mime: "application/pdf", magic: pdfBuf, expectedPages: 3 },
    { name: "report.docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", magic: docxBuf, expectedPages: 3 },
    { name: "slides.pptx", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", magic: pptxBuf, expectedPages: 4 },
    { name: "scan.png", mime: "image/png", magic: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), expectedPages: 1 },
    { name: "photo.jpg", mime: "image/jpeg", magic: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]), expectedPages: 1 },
  ];

  const docIds = [];
  for (const s of samples) {
    assert.equal(pdfUtils.matchesMagicBytes(s.mime, new Uint8Array(s.magic)), true);

    const urlRes = await uploadUrlRoute.POST(
      new Request("http://localhost/api/documents/upload-url", {
        method: "POST",
        body: JSON.stringify({
          fileName: s.name,
          fileType: s.mime,
          fileSize: s.magic.length,
          shopId: SHOP_ACTIVE_ID,
          pageCount: 1, // deliberately tampered; server must ignore and compute s.expectedPages
        }),
      })
    );
    assert.equal(urlRes.status, 200);
    const { documentId, path: storagePath } = await urlRes.json();
    docIds.push(documentId);

    // Confirm DB record is still 'processing' until B2 upload & verification completes
    assert.equal(h.db.documents.find((d) => d.id === documentId).status, "processing");

    // Simulate B2 PUT landing
    h.b2Objects.set(storagePath, s.magic);

    const procRes = await processRoute.POST(
      new Request(`http://localhost/api/documents/${documentId}/process`, { method: "POST" }),
      { params: Promise.resolve({ documentId }) }
    );
    assert.equal(procRes.status, 200);
    const procJson = await procRes.json();
    assert.equal(procJson.document.status, "ready");
    assert.equal(procJson.document.page_count, s.expectedPages);
    assert.equal(procJson.document.storage_provider, "backblaze");
  }

  assert.equal(new Set(docIds).size, samples.length);
});

test("Tests E, F, G & Security: >50MB, spoofed magic bytes, retry reuse, cross-student isolation, and inactive shop", async () => {
  const h = createUploadHarness();
  const uploadUrlRoute = h.loadTsModule("src/app/api/documents/upload-url/route.ts");
  const processRoute = h.loadTsModule("src/app/api/documents/[documentId]/process/route.ts");

  // Unauthenticated blocked
  h.setUser(null);
  const unauthRes = await uploadUrlRoute.POST(
    new Request("http://localhost/api/documents/upload-url", {
      method: "POST",
      body: JSON.stringify({
        fileName: "a.pdf",
        fileType: "application/pdf",
        fileSize: 1024,
        shopId: SHOP_ACTIVE_ID,
        pageCount: 1,
      }),
    })
  );
  assert.equal(unauthRes.status, 401);

  h.setUser({ id: STUDENT_1_ID });

  // Oversized file > 50MB rejected with 413
  const oversized = await uploadUrlRoute.POST(
    new Request("http://localhost/api/documents/upload-url", {
      method: "POST",
      body: JSON.stringify({
        fileName: "huge.pdf",
        fileType: "application/pdf",
        fileSize: 51 * 1024 * 1024,
        shopId: SHOP_ACTIVE_ID,
        pageCount: 10,
      }),
    })
  );
  assert.equal(oversized.status, 413);

  // Inactive shop rejected with 404
  const inactiveShop = await uploadUrlRoute.POST(
    new Request("http://localhost/api/documents/upload-url", {
      method: "POST",
      body: JSON.stringify({
        fileName: "doc.pdf",
        fileType: "application/pdf",
        fileSize: 1024,
        shopId: SHOP_INACTIVE_ID,
        pageCount: 1,
      }),
    })
  );
  assert.equal(inactiveShop.status, 404);

  // First attempt fails before B2 PUT lands
  const firstUrl = await (
    await uploadUrlRoute.POST(
      new Request("http://localhost/api/documents/upload-url", {
        method: "POST",
        body: JSON.stringify({
          fileName: "retry.pdf",
          fileType: "application/pdf",
          fileSize: 2048,
          shopId: SHOP_ACTIVE_ID,
          pageCount: 4,
        }),
      })
    )
  ).json();
  assert.equal(h.db.documents.length, 1);

  // Verification fails with 409 retryUpload: true when object isn't in B2
  const missingProc = await processRoute.POST(
    new Request("http://localhost/x", { method: "POST" }),
    { params: Promise.resolve({ documentId: firstUrl.documentId }) }
  );
  assert.equal(missingProc.status, 409);
  assert.equal((await missingProc.json()).retryUpload, true);

  // Retrying with existingDocumentId reuses the SAME DB record and B2 path (no duplicates/orphans)
  const retryUrl = await (
    await uploadUrlRoute.POST(
      new Request("http://localhost/api/documents/upload-url", {
        method: "POST",
        body: JSON.stringify({
          fileName: "retry.pdf",
          fileType: "application/pdf",
          fileSize: 2048,
          shopId: SHOP_ACTIVE_ID,
          pageCount: 4,
          existingDocumentId: firstUrl.documentId,
        }),
      })
    )
  ).json();
  assert.equal(retryUrl.documentId, firstUrl.documentId);
  assert.equal(retryUrl.path, firstUrl.path);
  assert.equal(h.db.documents.length, 1);

  // Student 2 cannot retry or process Student 1's document
  h.setUser({ id: STUDENT_2_ID });
  const crossRetry = await uploadUrlRoute.POST(
    new Request("http://localhost/api/documents/upload-url", {
      method: "POST",
      body: JSON.stringify({
        fileName: "retry.pdf",
        fileType: "application/pdf",
        fileSize: 2048,
        shopId: SHOP_ACTIVE_ID,
        pageCount: 4,
        existingDocumentId: firstUrl.documentId,
      }),
    })
  );
  assert.equal(crossRetry.status, 403);

  const crossProc = await processRoute.POST(
    new Request("http://localhost/x", { method: "POST" }),
    { params: Promise.resolve({ documentId: firstUrl.documentId }) }
  );
  assert.equal(crossProc.status, 403);

  // Student 1 uploads spoofed MZ executable disguised as .pdf -> /process rejects 415 & deletes B2 object
  h.setUser({ id: STUDENT_1_ID });
  h.b2Objects.set(firstUrl.path, Buffer.from("MZ\x90\x00FAKE_EXE"));
  const spoofProc = await processRoute.POST(
    new Request("http://localhost/x", { method: "POST" }),
    { params: Promise.resolve({ documentId: firstUrl.documentId }) }
  );
  assert.equal(spoofProc.status, 415);
  assert.equal(h.b2Objects.has(firstUrl.path), false);
  assert.equal(h.db.documents[0].status, "failed");
});
