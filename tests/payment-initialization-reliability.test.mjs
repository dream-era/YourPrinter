import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Module from "node:module";
import ts from "typescript";

const ROOT = process.cwd();

function readSource(relPath) {
  return fs.readFileSync(path.resolve(ROOT, relPath), "utf8");
}

/**
 * Compiles PaymentClient.tsx and its local TS dependencies with a lightweight
 * synchronous React hook + DOM harness so all initialization effects, cleanup,
 * retry buttons, and listener recovery run directly against the real component.
 */
function mountPaymentClient({
  fetchImpl,
  getUserImpl,
  onLine = true,
  searchParamsStr = "shopId=11111111-1111-1111-1111-111111111111&documentId=22222222-2222-2222-2222-222222222222&pages=3&copies=1&colorMode=bw&duplex=false&binding=none&paperSize=A4",
}) {
  const states = [];
  const refs = [];
  const effects = [];
  const cleanups = [];
  const memos = [];
  const callbacks = [];

  let stateIdx = 0;
  let refIdx = 0;
  let effectIdx = 0;
  let memoIdx = 0;
  let callbackIdx = 0;
  let mounted = true;
  let tree = null;

  const windowListeners = new Map();
  const documentListeners = new Map();
  const toastCalls = [];
  const routerCalls = [];

  const prevFetch = globalThis.fetch;
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");

  let documentHidden = false;

  globalThis.fetch = fetchImpl;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    writable: true,
    value: { onLine },
  });

  globalThis.window = {
    Razorpay: function MockRazorpay() {},
    crypto: { randomUUID: (() => { let n = 0; return () => `00000000-0000-4000-8000-00000000000${++n}`; })() },
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      windowListeners.get(type)?.delete(fn);
    },
    location: { origin: "http://localhost:3000" },
  };

  globalThis.document = {
    get visibilityState() {
      return documentHidden ? "hidden" : "visible";
    },
    addEventListener(type, fn) {
      if (!documentListeners.has(type)) documentListeners.set(type, new Set());
      documentListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      documentListeners.get(type)?.delete(fn);
    },
    querySelector: () => null,
    createElement: () => ({}),
    body: { appendChild: () => {} },
  };

  const fakeReact = {
    createElement(type, props, ...children) {
      return { type, props: props || {}, children };
    },
    Fragment: Symbol.for("react.fragment"),
    useState(initial) {
      const idx = stateIdx++;
      if (states.length <= idx) {
        states.push(typeof initial === "function" ? initial() : initial);
      }
      const setter = (val) => {
        const prev = states[idx];
        states[idx] = typeof val === "function" ? val(prev) : val;
      };
      return [states[idx], setter];
    },
    useRef(initial) {
      const idx = refIdx++;
      if (refs.length <= idx) refs.push({ current: initial });
      return refs[idx];
    },
    useMemo(factory, deps) {
      const idx = memoIdx++;
      const prev = memos[idx];
      if (!prev || !deps || deps.some((d, i) => !Object.is(d, prev.deps[i]))) {
        memos[idx] = { value: factory(), deps };
      }
      return memos[idx].value;
    },
    useCallback(fn, deps) {
      const idx = callbackIdx++;
      const prev = callbacks[idx];
      if (!prev || !deps || deps.some((d, i) => !Object.is(d, prev.deps[i]))) {
        callbacks[idx] = { value: fn, deps };
      }
      return callbacks[idx].value;
    },
    useEffect(fn, deps) {
      const idx = effectIdx++;
      effects[idx] = { fn, deps };
    },
  };

  const stableSearchParams = new URLSearchParams(searchParamsStr);
  const stableRouter = {
    replace: (url) => routerCalls.push({ method: "replace", url }),
    push: (url) => routerCalls.push({ method: "push", url }),
  };
  const fakeJsx = (type, props) => ({
    type,
    props: props || {},
    children: props?.children !== undefined ? [props.children] : [],
  });

  const mocks = {
    react: fakeReact,
    "react/jsx-runtime": { jsx: fakeJsx, jsxs: fakeJsx, Fragment: fakeReact.Fragment },
    "react/jsx-dev-runtime": { jsxDEV: fakeJsx, Fragment: fakeReact.Fragment },
    "next/navigation": {
      useRouter: () => stableRouter,
      useSearchParams: () => stableSearchParams,
    },
    "framer-motion": {
      motion: new Proxy({}, { get: (_, prop) => String(prop) }),
      AnimatePresence: ({ children }) => children,
    },
    "lucide-react": new Proxy({}, { get: (_, prop) => String(prop) }),
    sonner: {
      toast: {
        error: (msg) => toastCalls.push({ type: "error", msg }),
        success: (msg) => toastCalls.push({ type: "success", msg }),
        loading: () => {},
      },
    },
    "@/lib/supabase/client": {
      createClient: () => ({
        auth: {
          getUser:
            getUserImpl ||
            (async () => ({ data: { user: { id: "u1", email: "s@test.com", user_metadata: {} } } })),
        },
      }),
    },
    "@/components/customer/PaymentReceiptCard": () => null,
    "@/lib/receipt/generate-receipt-pdf": { buildReceiptDataFromOrder: () => ({}) },
  };

  const cache = {};
  const originalLoad = Module._load;

  function resolveTs(basePath) {
    if (fs.existsSync(basePath) && fs.statSync(basePath).isFile()) return basePath;
    if (fs.existsSync(`${basePath}.ts`)) return `${basePath}.ts`;
    if (fs.existsSync(`${basePath}.tsx`)) return `${basePath}.tsx`;
    return null;
  }

  function compile(filePath) {
    if (cache[filePath]) return cache[filePath].exports;
    const src = fs.readFileSync(filePath, "utf8");
    const { outputText } = ts.transpileModule(src, {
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
    if (Object.prototype.hasOwnProperty.call(mocks, request)) {
      return mocks[request];
    }
    if (request.startsWith("@/")) {
      const target = resolveTs(path.resolve(ROOT, "src", request.slice(2)));
      if (target) return compile(target);
    }
    if (request.startsWith(".") && parent?.filename) {
      const target = resolveTs(path.resolve(path.dirname(parent.filename), request));
      if (target) return compile(target);
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  let Component;
  try {
    Component = compile(path.resolve(ROOT, "src/components/customer/PaymentClient.tsx")).default;
  } finally {
    Module._load = originalLoad;
  }

  const prevHookDeps = [];

  function render() {
    if (!mounted) return tree;
    stateIdx = 0;
    refIdx = 0;
    effectIdx = 0;
    memoIdx = 0;
    callbackIdx = 0;
    effects.length = 0;
    tree = Component();

    for (let i = 0; i < effects.length; i++) {
      const eff = effects[i];
      if (!eff) continue;
      const prev = prevHookDeps[i];
      const changed =
        !prev || !eff.deps || eff.deps.some((d, j) => !Object.is(d, prev[j]));
      if (changed) {
        if (typeof cleanups[i] === "function") {
          cleanups[i]();
        }
        prevHookDeps[i] = eff.deps;
        cleanups[i] = eff.fn();
      }
    }
    return tree;
  }

  function findNodes(node, predicate, out = []) {
    if (!node) return out;
    if (Array.isArray(node)) {
      for (const n of node) findNodes(n, predicate, out);
      return out;
    }
    if (typeof node === "object") {
      if (predicate(node)) out.push(node);
      if (node.props?.children) findNodes(node.props.children, predicate, out);
      if (node.children) findNodes(node.children, predicate, out);
    }
    return out;
  }

  function extractText(node) {
    if (node === null || node === undefined || typeof node === "boolean") return "";
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (Array.isArray(node)) return node.map(extractText).join("");
    if (typeof node === "object") {
      return extractText(node.props?.children) + extractText(node.children);
    }
    return "";
  }

  render();

  return {
    render,
    setOnline(val) {
      globalThis.navigator.onLine = val;
    },
    setHidden(val) {
      documentHidden = val;
    },
    dispatchWindow(type) {
      for (const fn of Array.from(windowListeners.get(type) || [])) {
        fn({ type });
      }
    },
    dispatchDocument(type) {
      for (const fn of Array.from(documentListeners.get(type) || [])) {
        fn({ type });
      }
    },
    getListenerCounts() {
      return {
        windowOnline: windowListeners.get("online")?.size || 0,
        windowPageshow: windowListeners.get("pageshow")?.size || 0,
        documentVisibility: documentListeners.get("visibilitychange")?.size || 0,
      };
    },
    getText() {
      render();
      return extractText(tree);
    },
    getRetryButton() {
      render();
      return findNodes(
        tree,
        (n) => n.type === "button" && /Retry/.test(extractText(n))
      )[0];
    },
    getPayButton() {
      render();
      return findNodes(
        tree,
        (n) => n.type === "button" && (/Pay ₹|Verifying price/.test(extractText(n)))
      )[0];
    },
    getStatesSnapshot() {
      // clientRequestId (idx 12), serverAmountPaise (idx 13), isLoadingPrice (idx 15), priceError (idx 16)
      // Return exact named search via text/state inspection instead of fragile fixed indices
      return {
        allStrings: states.filter((s) => typeof s === "string"),
        allNumbers: states.filter((s) => typeof s === "number"),
        toastCalls,
        routerCalls,
      };
    },
    unmount() {
      mounted = false;
      for (const c of cleanups) {
        if (typeof c === "function") c();
      }
      globalThis.fetch = prevFetch;
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
      if (prevNavDesc) {
        Object.defineProperty(globalThis, "navigator", prevNavDesc);
      } else {
        delete globalThis.navigator;
      }
    },
  };
}

test("1. Successful initial loading displays verified amount even when optional profile/auth prefill is slow or fails", async () => {
  const fetchCalls = [];
  const app = mountPaymentClient({
    fetchImpl: async (url) => {
      fetchCalls.push(String(url));
      if (String(url).includes("/api/pricing/calculate")) {
        return new Response(JSON.stringify({ totalAmountPaise: 1500, pageCount: 3 }), { status: 200 });
      }
      if (String(url).includes("/api/profile")) {
        return new Response(JSON.stringify({ error: "profile down" }), { status: 500 });
      }
      return new Response("{}", { status: 404 });
    },
    getUserImpl: async () => {
      throw new Error("auth temporarily unreachable");
    },
  });

  try {
    await new Promise((r) => setTimeout(r, 30));
    const text = app.getText();
    assert.match(text, /₹15\.00/);
    assert.equal(app.getPayButton()?.props?.disabled, false);
    assert.equal(fetchCalls.some((u) => u.includes("/api/orders")), false);
  } finally {
    app.unmount();
  }
});

test("2. Initial request timeout sets timeout error, stops loading skeleton, and exposes Retry", async () => {
  let abortedOnTimeout = false;
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  globalThis.setTimeout = (fn, ms, ...args) =>
    origSetTimeout(fn, ms === 10_000 ? 15 : ms, ...args);

  const app = mountPaymentClient({
    fetchImpl: (url, init) => {
      if (String(url).includes("/api/pricing/calculate")) {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            abortedOnTimeout = true;
            reject(init.signal.reason || new DOMException("Timed out", "AbortError"));
          });
        });
      }
      return Promise.resolve(new Response("{}", { status: 200 }));
    },
  });

  try {
    // Initially renders loading skeleton
    assert.match(app.getText(), /Verifying order total/);
    await new Promise((r) => origSetTimeout(r, 40));

    assert.equal(abortedOnTimeout, true);
    const errText = app.getText();
    assert.match(errText, /Order price verification timed out\. Please retry\./);
    assert.ok(app.getRetryButton(), "Expected Retry button after initial timeout");
    assert.equal(app.getPayButton()?.props?.disabled, true);
  } finally {
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
    app.unmount();
  }
});

test("2b. Component unmount during pending initialization aborts active AbortController cleanly", async () => {
  let abortedOnUnmount = false;
  const app = mountPaymentClient({
    fetchImpl: (url, init) => {
      if (String(url).includes("/api/pricing/calculate")) {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            abortedOnUnmount = true;
            reject(init.signal.reason || new DOMException("Unmounted", "AbortError"));
          });
        });
      }
      return Promise.resolve(new Response("{}", { status: 200 }));
    },
  });

  try {
    assert.match(app.getText(), /Verifying order total/);
    assert.equal(abortedOnUnmount, false);
    app.unmount();
    assert.equal(abortedOnUnmount, true);
  } finally {
    app.unmount();
  }
});

test("3, 4 & 6. Network failure & HTTP 500 sanitize error, avoid credential leaks, and Retry recovers cleanly", async () => {
  let mode = "500";
  const orderCalls = [];
  let pricingCalls = 0;

  const app = mountPaymentClient({
    fetchImpl: async (url) => {
      if (String(url).includes("/api/orders")) {
        orderCalls.push(String(url));
      }
      if (String(url).includes("/api/pricing/calculate")) {
        pricingCalls += 1;
        if (mode === "500") {
          return new Response(
            JSON.stringify({ error: "FATAL postgres rzp_live_secret_123 connection error" }),
            { status: 500 }
          );
        }
        if (mode === "network") {
          throw new TypeError("Failed to fetch");
        }
        return new Response(JSON.stringify({ totalAmountPaise: 2400, pageCount: 6 }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    },
  });

  try {
    await new Promise((r) => setTimeout(r, 20));
    const errText500 = app.getText();
    assert.match(errText500, /Server is temporarily unable to verify your order total/i);
    assert.equal(errText500.includes("rzp_live_secret"), false);
    assert.equal(errText500.includes("postgres"), false);

    const requestIdsAfter500 = app.getStatesSnapshot().allStrings.filter((s) =>
      /^[0-9a-f-]{36}$/.test(s)
    );
    assert.equal(requestIdsAfter500.length, 1);

    // Trigger Retry under network error mode
    mode = "network";
    app.getRetryButton().props.onClick();
    await new Promise((r) => setTimeout(r, 20));
    assert.match(app.getText(), /Network connection interrupted/i);

    // Trigger Retry and succeed
    mode = "ok";
    app.getRetryButton().props.onClick();
    await new Promise((r) => setTimeout(r, 20));
    assert.match(app.getText(), /₹24\.00/);
    assert.equal(app.getRetryButton(), undefined);
    assert.equal(pricingCalls, 3);

    // clientRequestId preserved across retries and zero order creations occurred
    const requestIdsAfterSuccess = app.getStatesSnapshot().allStrings.filter((s) =>
      /^[0-9a-f-]{36}$/.test(s)
    );
    assert.deepEqual(requestIdsAfterSuccess, requestIdsAfter500);
    assert.equal(orderCalls.length, 0);
  } finally {
    app.unmount();
  }
});

test("5, 7, 8 & 9. Offline initialization, duplicate request suppression, online/foreground recovery, and unmount cleanup", async () => {
  let failOnce = true;
  let inFlightDelay = false;
  let pricingCalls = 0;

  const app = mountPaymentClient({
    onLine: false,
    fetchImpl: async (url) => {
      if (String(url).includes("/api/pricing/calculate")) {
        pricingCalls += 1;
        if (inFlightDelay) {
          await new Promise((r) => setTimeout(r, 40));
        }
        if (failOnce) {
          return new Response(JSON.stringify({ error: "Temporary failure" }), { status: 500 });
        }
        return new Response(JSON.stringify({ totalAmountPaise: 900, pageCount: 2 }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    },
  });

  try {
    await new Promise((r) => setTimeout(r, 20));
    // Offline fast-fail without even invoking fetch
    assert.match(app.getText(), /You appear to be offline/i);
    assert.equal(pricingCalls, 0);

    // Browser goes online -> recovery triggers automatically
    app.setOnline(true);
    inFlightDelay = true;
    app.dispatchWindow("online");
    // Simultaneous visibilitychange + pageshow must NOT spawn duplicate concurrent requests
    app.dispatchDocument("visibilitychange");
    app.dispatchWindow("pageshow");
    assert.equal(pricingCalls, 1, "Overlapping recovery triggers must be deduplicated");

    await new Promise((r) => setTimeout(r, 55));
    // First online attempt hit 500 -> foreground visibility return while hidden should do nothing
    app.setHidden(true);
    app.dispatchDocument("visibilitychange");
    assert.equal(pricingCalls, 1);

    // Foreground return when visible should retry once and recover
    inFlightDelay = false;
    failOnce = false;
    app.setHidden(false);
    app.dispatchDocument("visibilitychange");
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(pricingCalls, 2);
    assert.match(app.getText(), /₹9\.00/);

    // Once price loaded, extra foreground events must not needlessly re-fetch
    app.dispatchWindow("pageshow");
    app.dispatchWindow("online");
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(pricingCalls, 2);

    const beforeUnmount = app.getListenerCounts();
    assert.equal(beforeUnmount.windowOnline, 1);
    assert.equal(beforeUnmount.windowPageshow, 1);
    assert.equal(beforeUnmount.documentVisibility, 1);
  } finally {
    app.unmount();
  }

  const afterUnmount = app.getListenerCounts();
  assert.equal(afterUnmount.windowOnline, 0);
  assert.equal(afterUnmount.windowPageshow, 0);
  assert.equal(afterUnmount.documentVisibility, 0);
});

test("10. C5 contract & Payment-processing isolation guard", () => {
  const paymentSrc = readSource("src/components/customer/PaymentClient.tsx");

  // Required C5 initialization patterns
  assert.match(paymentSrc, /fetchWithTimeout\("\/api\/pricing\/calculate"/);
  assert.match(paymentSrc, /promiseWithTimeout\(/);
  assert.match(paymentSrc, /initAbortRef/);
  assert.match(paymentSrc, /initInFlightRef/);
  assert.match(paymentSrc, /initMountedRef/);
  assert.match(paymentSrc, /addEventListener\("online"/);
  assert.match(paymentSrc, /addEventListener\("pageshow"/);
  assert.match(paymentSrc, /addEventListener\("visibilitychange"/);
  assert.match(paymentSrc, /setClientRequestId\(\(prev\)\s*=>\s*\{/);

  // Forbidden changes: payment processing, polling, verify, reconcile, checkout script must remain present & untouched
  assert.match(paymentSrc, /const pollForConfirmation = async \(orderId: string\)/);
  assert.match(paymentSrc, /const verifyRes = await fetchWithTimeout\("\/api\/payments\/verify"/);
  assert.match(paymentSrc, /const recRes = await fetchWithTimeout\(`\/api\/orders\/\$\{data\.orderId\}\/reconcile`/);
  assert.match(paymentSrc, /script\.src = "https:\/\/checkout\.razorpay\.com\/v1\/checkout\.js"/);
  assert.match(paymentSrc, /isUnresolvedPaymentState\(paymentStateRef\.current\)/);
});
