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
  promiseWithTimeout,
  RequestTimeoutError,
  OfflineNetworkError,
  isAbortError,
  getNetworkErrorMessage,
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

test("fetchWithTimeout resolves normally within timeout and returns HTTP status", async () => {
  let receivedSignal = null;
  await withMockedGlobals(
    {
      fetchImpl: async (_url, init) => {
        receivedSignal = init?.signal;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    },
    async () => {
      const res = await fetchWithTimeout("https://example.com/api/test", {
        timeoutMs: 250,
      });
      assert.equal(res.status, 200);
      assert.equal(receivedSignal?.aborted, false);
      const body = await res.json();
      assert.equal(body.ok, true);
    }
  );
});

test("fetchWithTimeout aborts slow request and throws RequestTimeoutError", async () => {
  let abortedOnTimeout = false;
  await withMockedGlobals(
    {
      fetchImpl: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            abortedOnTimeout = true;
            reject(init.signal.reason || new DOMException("Aborted", "AbortError"));
          });
        }),
    },
    async () => {
      await assert.rejects(
        () =>
          fetchWithTimeout("https://example.com/slow", {
            timeoutMs: 25,
            timeoutMessage: "Custom timeout message",
          }),
        (err) => {
          assert.ok(err instanceof RequestTimeoutError);
          assert.equal(err.message, "Custom timeout message");
          assert.equal(err.timeoutMs, 25);
          return true;
        }
      );
      assert.equal(abortedOnTimeout, true);
    }
  );
});

test("fetchWithTimeout fails fast with OfflineNetworkError when navigator.onLine is false", async () => {
  let fetchCalled = false;
  await withMockedGlobals(
    {
      onLine: false,
      fetchImpl: async () => {
        fetchCalled = true;
        return new Response("ok");
      },
    },
    async () => {
      await assert.rejects(
        () => fetchWithTimeout("https://example.com/offline", { timeoutMs: 250 }),
        (err) => {
          assert.ok(err instanceof OfflineNetworkError);
          return true;
        }
      );
      assert.equal(fetchCalled, false);
    }
  );
});

test("fetchWithTimeout preserves external unmount abort as AbortError instead of RequestTimeoutError", async () => {
  const externalController = new AbortController();
  await withMockedGlobals(
    {
      fetchImpl: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("The operation was aborted", "AbortError"));
          });
        }),
    },
    async () => {
      setTimeout(() => externalController.abort(), 15);
      await assert.rejects(
        () =>
          fetchWithTimeout("https://example.com/abort", {
            signal: externalController.signal,
            timeoutMs: 500,
          }),
        (err) => {
          assert.equal(isAbortError(err), true);
          assert.equal(err instanceof RequestTimeoutError, false);
          return true;
        }
      );
    }
  );
});

test("fetchWithTimeout preserves HTTP 500 responses and maps network errors cleanly", async () => {
  await withMockedGlobals(
    {
      fetchImpl: async () =>
        new Response(JSON.stringify({ error: "Upstream failure" }), {
          status: 500,
        }),
    },
    async () => {
      const res = await fetchWithTimeout("https://example.com/500", {
        timeoutMs: 200,
      });
      assert.equal(res.ok, false);
      assert.equal(res.status, 500);
    }
  );

  assert.match(
    getNetworkErrorMessage(new TypeError("Failed to fetch"), "Fallback"),
    /network connection interrupted/i
  );
  assert.match(
    getNetworkErrorMessage(new RequestTimeoutError("Timed out", 100), "Fallback"),
    /Timed out/
  );
});

test("promiseWithTimeout bounds slow promises cleanly", async () => {
  await withMockedGlobals({ onLine: true }, async () => {
    const quick = await promiseWithTimeout(Promise.resolve("ok"), 100);
    assert.equal(quick, "ok");

    await assert.rejects(
      () =>
        promiseWithTimeout(
          new Promise(() => {}),
          20,
          "Session lookup timed out"
        ),
      (err) => {
        assert.ok(err instanceof RequestTimeoutError);
        assert.equal(err.message, "Session lookup timed out");
        return true;
      }
    );
  });
});

test("Phase C3 customer components implement bounded requests, retry UI, unmount cleanup, and mobile recovery", () => {
  const checks = [
    {
      file: "src/components/customer/OrderTrackingClient.tsx",
      patterns: [
        /fetchWithTimeout/,
        /AbortController/,
        /mountedRef\.current\s*=\s*false/,
        /inFlightFetchRef/,
        /visibilitychange/,
        /pageshow/,
        /removeEventListener\("visibilitychange"/,
        /removeEventListener\("pageshow"/,
        /Retry/,
        /router\.replace\("\/customer\/orders"\)/,
      ],
    },
    {
      file: "src/components/customer/OptionsClient.tsx",
      patterns: [
        /fetchWithTimeout/,
        /AbortController/,
        /mountedRef\.current\s*=\s*false/,
        /inFlightShopRef/,
        /shopLoadError/,
        /visibilitychange/,
        /pageshow/,
        /Retry/,
      ],
    },
    {
      file: "src/components/customer/ReviewClient.tsx",
      patterns: [
        /fetchWithTimeout/,
        /AbortController/,
        /mountedRef\.current\s*=\s*false/,
        /inFlightRef/,
        /visibilitychange/,
        /pageshow/,
        /Retry/,
      ],
    },
    {
      file: "src/components/customer/ProfileClient.tsx",
      patterns: [
        /fetchWithTimeout/,
        /promiseWithTimeout/,
        /mountedRef\.current\s*=\s*false/,
        /fetchingUserRef/,
        /loadingPrefsRef/,
        /profileLoadError/,
        /visibilitychange/,
        /pageshow/,
        /Retry/,
      ],
    },
    {
      file: "src/components/chat/OrderChat.tsx",
      patterns: [
        /fetchWithTimeout/,
        /promiseWithTimeout/,
        /AbortController/,
        /mountedRef\.current\s*=\s*false/,
        /inFlightLoadRef/,
        /loadError/,
        /visibilitychange/,
        /pageshow/,
        /Retry/,
      ],
    },
  ];

  for (const { file, patterns } of checks) {
    const content = readSource(file);
    for (const pattern of patterns) {
      assert.match(
        content,
        pattern,
        `${file} is missing expected C3 reliability pattern: ${pattern}`
      );
    }
  }
});
