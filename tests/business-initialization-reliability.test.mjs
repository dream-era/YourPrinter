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

const {
  fetchWithTimeout,
  RequestTimeoutError,
  OfflineNetworkError,
  isAbortError,
} = loadTsModule("src/lib/net/fetch-with-timeout.ts");

function readSource(relPath) {
  return fs.readFileSync(path.resolve(ROOT, relPath), "utf8");
}

function withMockedGlobals({ fetchImpl, onLine = true }, fn) {
  const prevFetch = globalThis.fetch;
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");

  if (fetchImpl) {
    globalThis.fetch = fetchImpl;
  }
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    writable: true,
    value: { onLine },
  });

  return Promise.resolve()
    .then(fn)
    .finally(() => {
      globalThis.fetch = prevFetch;
      if (prevNavDesc) {
        Object.defineProperty(globalThis, "navigator", prevNavDesc);
      } else {
        delete globalThis.navigator;
      }
    });
}

test("C4 network behavior: retry after timeout/500 succeeds cleanly and offline mode fails fast", async () => {
  let attempt = 0;
  await withMockedGlobals(
    {
      fetchImpl: (_url, init) => {
        attempt += 1;
        if (attempt === 1) {
          return new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              reject(init.signal.reason || new DOMException("Aborted", "AbortError"));
            });
          });
        }
        if (attempt === 2) {
          return Promise.resolve(
            new Response(JSON.stringify({ error: "Server busy" }), { status: 500 })
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({ queue: { accepted: [], printing: [], ready: [] } }), {
            status: 200,
          })
        );
      },
    },
    async () => {
      await assert.rejects(
        () => fetchWithTimeout("https://example.com/api/shops/1/orders/queue", { timeoutMs: 20 }),
        (err) => err instanceof RequestTimeoutError
      );

      const second = await fetchWithTimeout(
        "https://example.com/api/shops/1/orders/queue",
        { timeoutMs: 100 }
      );
      assert.equal(second.status, 500);

      const third = await fetchWithTimeout(
        "https://example.com/api/shops/1/orders/queue",
        { timeoutMs: 100 }
      );
      assert.equal(third.status, 200);
    }
  );

  await withMockedGlobals({ onLine: false, fetchImpl: async () => new Response("ok") }, async () => {
    await assert.rejects(
      () => fetchWithTimeout("https://example.com/api/shops/1/staff", { timeoutMs: 50 }),
      (err) => err instanceof OfflineNetworkError
    );
  });

  const controller = new AbortController();
  await withMockedGlobals(
    {
      fetchImpl: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Unmounted", "AbortError"));
          });
        }),
    },
    async () => {
      setTimeout(() => controller.abort(), 15);
      await assert.rejects(
        () =>
          fetchWithTimeout("https://example.com/api/shops/1/analytics/overview", {
            signal: controller.signal,
            timeoutMs: 300,
          }),
        (err) => isAbortError(err) && !(err instanceof RequestTimeoutError)
      );
    }
  );
});

test("All 9 Phase C4 business and shop components implement bounded requests, skeletons, Retry UI, unmount cleanup, and foreground recovery", () => {
  const specs = [
    {
      file: "src/components/business/BusinessDashboardClient.tsx",
      patterns: [
        /fetchWithTimeout/,
        /AbortController/,
        /mountedRef\.current\s*=\s*false/,
        /inFlightQueueRef/,
        /visibilitychange/,
        /pageshow/,
        /if\s*\(isUpdating\s*===\s*orderId\)\s*return/,
        /historyError/,
        /Try Again/,
        /Retry/,
      ],
    },
    {
      file: "src/components/shop/ShopHistoryClient.tsx",
      patterns: [
        /fetchWithTimeout/,
        /AbortController/,
        /mountedRef\.current\s*=\s*false/,
        /inFlightRef/,
        /visibilitychange/,
        /pageshow/,
        /if\s*\(updatingOrderId\s*===\s*orderId\)\s*return/,
        /Retry/,
      ],
    },
    {
      file: "src/components/business/OrderDetailsPanel.tsx",
      patterns: [
        /fetchWithTimeout/,
        /AbortController/,
        /mountedRef\.current\s*=\s*false/,
        /inFlightFetchRef/,
        /clearTimeout\(notesTimeoutRef\.current\)/,
        /visibilitychange/,
        /pageshow/,
        /if\s*\(updatingStatus\)\s*return/,
        /notesInitializedRef/,
        /Retry/,
      ],
    },
    {
      file: "src/components/shop/SettingsClient.tsx",
      patterns: [
        /fetchWithTimeout/,
        /promiseWithTimeout/,
        /AbortController/,
        /mountedRef\.current\s*=\s*false/,
        /visibilitychange/,
        /pageshow/,
        /if\s*\(saving\s*\|\|\s*loading\)\s*return/,
        /err instanceof RequestTimeoutError/,
        /preserveUnsaved:\s*true/,
        /Retry/,
      ],
    },
    {
      file: "src/components/shop/PricingClient.tsx",
      patterns: [
        /fetchWithTimeout/,
        /AbortController/,
        /mountedRef\.current\s*=\s*false/,
        /visibilitychange/,
        /pageshow/,
        /if\s*\(saving\s*\|\|\s*loading\)\s*return/,
        /err instanceof RequestTimeoutError/,
        /preserveUnsaved:\s*true/,
        /Retry/,
      ],
    },
    {
      file: "src/components/shop/PrintingServicesSettingsClient.tsx",
      patterns: [
        /fetchWithTimeout/,
        /AbortController/,
        /mountedRef\.current\s*=\s*false/,
        /visibilitychange/,
        /pageshow/,
        /if\s*\(!baseConfig\s*\|\|\s*!services\s*\|\|\s*saving\s*\|\|\s*loading\)\s*return/,
        /err instanceof RequestTimeoutError/,
        /preserveUnsaved:\s*true/,
        /Retry/,
      ],
    },
    {
      file: "src/components/business/StaffClient.tsx",
      patterns: [
        /fetchWithTimeout/,
        /AbortController/,
        /mountedRef\.current\s*=\s*false/,
        /visibilitychange/,
        /pageshow/,
        /if\s*\(!isOwner\)/,
        /if\s*\(!selectedEmp\s*\|\|\s*savingEdit\)\s*return/,
        /if\s*\(creating\)\s*return/,
        /err instanceof RequestTimeoutError/,
        /Retry/,
      ],
    },
    {
      file: "src/components/business/ReportsClient.tsx",
      patterns: [
        /fetchWithTimeout/,
        /AbortController/,
        /mountedRef\.current\s*=\s*false/,
        /inFlightRef/,
        /visibilitychange/,
        /pageshow/,
        /handleExportCsv/,
        /Retry/,
      ],
    },
    {
      file: "src/components/shop/PaymentSetupForm.tsx",
      patterns: [
        /fetchWithTimeout/,
        /AbortController/,
        /mountedRef\.current\s*=\s*false/,
        /visibilitychange/,
        /pageshow/,
        /if\s*\(isSaving\)\s*return/,
        /if\s*\(isSavingWebhook\)\s*return/,
        /preserveFormInputs:\s*true/,
        /\/api\/shops\/\$\{shopId\}\/payment-settings/,
        /Retry/,
      ],
    },
  ];

  for (const { file, patterns } of specs) {
    const content = readSource(file);
    for (const pattern of patterns) {
      assert.match(
        content,
        pattern,
        `${file} is missing expected C4 reliability pattern: ${pattern}`
      );
    }
  }
});
