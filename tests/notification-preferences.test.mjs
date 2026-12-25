import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Module from "node:module";
import ts from "typescript";

const ROOT = process.cwd();
const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const STAFF_PIN_USER = "33333333-3333-4333-8333-333333333333";

function createPrefsHarness({ forceReadError = null, forceUpsertError = null } = {}) {
  const rows = new Map();
  let actor = { userId: USER_A, role: "student", shopId: null, authType: "supabase" };
  let readErr = forceReadError;
  let upsertErr = forceUpsertError;

  const fakeAdminClient = {
    from(table) {
      assert.equal(table, "notification_preferences");
      const ops = [];
      let action = "select";
      let payload = null;

      const exec = () => {
        const userId = ops.find(([op, k]) => op === "eq" && k === "user_id")?.[2];
        if (action === "upsert") {
          if (upsertErr) return { data: null, error: upsertErr };
          const prev = rows.get(payload.user_id) || {};
          const merged = { ...prev, ...payload };
          rows.set(payload.user_id, merged);
          return { data: [{ ...merged }], error: null };
        }
        if (readErr) return { data: null, error: readErr };
        const found = userId ? rows.get(userId) : null;
        return { data: found ? [{ ...found }] : [], error: null };
      };

      const builder = {
        select() {
          return builder;
        },
        upsert(val) {
          action = "upsert";
          payload = val;
          return builder;
        },
        eq(k, v) {
          ops.push(["eq", k, v]);
          return builder;
        },
        maybeSingle() {
          const res = exec();
          return Promise.resolve({ data: res.data?.[0] ?? null, error: res.error });
        },
        single() {
          const res = exec();
          if (res.error) return Promise.resolve({ data: null, error: res.error });
          if (!res.data?.[0]) return Promise.resolve({ data: null, error: { message: "No row" } });
          return Promise.resolve({ data: res.data[0], error: null });
        },
      };
      return builder;
    },
  };

  function loadTs(relPath) {
    const absPath = path.resolve(ROOT, relPath);
    const cache = new Map();
    const compile = (fp) => {
      if (cache.has(fp)) return cache.get(fp).exports;
      const mod = new Module(fp);
      mod.filename = fp;
      mod.paths = Module._nodeModulePaths(path.dirname(fp));
      cache.set(fp, mod);
      const src = fs.readFileSync(fp, "utf8");
      const { outputText } = ts.transpileModule(src, {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          esModuleInterop: true,
        },
      });
      mod._compile(outputText, fp);
      return mod.exports;
    };

    const mocks = {
      "server-only": {},
      "next/server": {
        NextResponse: {
          json(body, init) {
            return Response.json(body, init);
          },
        },
      },
      "@/lib/supabase/admin": { getServiceRoleClient: () => fakeAdminClient },
      "@/lib/auth/resolve-notification-actor": {
        resolveNotificationActor: async () => actor,
      },
    };

    const origLoad = Module._load;
    Module._load = function (request, parent, isMain) {
      if (Object.prototype.hasOwnProperty.call(mocks, request)) return mocks[request];
      if (request.startsWith("@/")) {
        const base = path.resolve(ROOT, "src", request.slice(2));
        if (fs.existsSync(`${base}.ts`)) return compile(`${base}.ts`);
      }
      return origLoad.call(this, request, parent, isMain);
    };
    try {
      return compile(absPath);
    } finally {
      Module._load = origLoad;
    }
  }

  return {
    rows,
    setActor: (next) => {
      actor = next;
    },
    setReadError: (err) => {
      readErr = err;
    },
    setUpsertError: (err) => {
      upsertErr = err;
    },
    loadTs,
  };
}

test("GET /api/notifications/preferences surfaces real DB errors (PGRST205) and returns defaults only when row is absent", async () => {
  const h = createPrefsHarness();
  const route = h.loadTs("src/app/api/notifications/preferences/route.ts");

  // Unauthenticated -> 401
  h.setActor(null);
  const unauthRes = await route.GET(new Request("http://localhost/api/notifications/preferences"));
  assert.equal(unauthRes.status, 401);

  // Authentic user with no saved row yet -> 200 defaults
  h.setActor({ userId: USER_A, role: "student", shopId: null, authType: "supabase" });
  const defaultRes = await route.GET(new Request("http://localhost/api/notifications/preferences"));
  assert.equal(defaultRes.status, 200);
  const defaultJson = await defaultRes.json();
  assert.deepEqual(defaultJson.preferences, {
    browserEnabled: true,
    pushEnabled: true,
    notifyNewOrder: true,
    notifyOrderStatus: true,
    soundEnabled: true,
  });

  // Missing table / DB outage -> 500 (never silently mask as defaults)
  h.setReadError({ code: "PGRST205", message: "Could not find the table" });
  const errRes = await route.GET(new Request("http://localhost/api/notifications/preferences"));
  assert.equal(errRes.status, 500);
  const errJson = await errRes.json();
  assert.equal(errJson.error, "Failed to load notification preferences");
});

test("PUT /api/notifications/preferences validates input, isolates users, checks read/write errors, and persists across reloads", async () => {
  const h = createPrefsHarness();
  const route = h.loadTs("src/app/api/notifications/preferences/route.ts");

  // Reject empty payload
  const emptyRes = await route.PUT(
    new Request("http://localhost/api/notifications/preferences", {
      method: "PUT",
      body: JSON.stringify({}),
    })
  );
  assert.equal(emptyRes.status, 400);

  // Save USER_A toggles
  const saveRes1 = await route.PUT(
    new Request("http://localhost/api/notifications/preferences", {
      method: "PUT",
      body: JSON.stringify({ notifyOrderStatus: false, soundEnabled: false }),
    })
  );
  assert.equal(saveRes1.status, 200);
  const saveJson1 = await saveRes1.json();
  assert.equal(saveJson1.preferences.notifyOrderStatus, false);
  assert.equal(saveJson1.preferences.soundEnabled, false);
  assert.equal(saveJson1.preferences.browserEnabled, true);

  // USER_B still has untouched defaults and cannot modify USER_A
  h.setActor({ userId: USER_B, role: "student", shopId: null, authType: "supabase" });
  const bGet = await (
    await route.GET(new Request("http://localhost/api/notifications/preferences"))
  ).json();
  assert.equal(bGet.preferences.notifyOrderStatus, true);
  assert.equal(bGet.preferences.soundEnabled, true);

  await route.PUT(
    new Request("http://localhost/api/notifications/preferences", {
      method: "PUT",
      body: JSON.stringify({ browserEnabled: false }),
    })
  );

  // Re-login as USER_A: saved values persisted independently
  h.setActor({ userId: USER_A, role: "student", shopId: null, authType: "supabase" });
  const aReload = await (
    await route.GET(new Request("http://localhost/api/notifications/preferences"))
  ).json();
  assert.equal(aReload.preferences.notifyOrderStatus, false);
  assert.equal(aReload.preferences.soundEnabled, false);
  assert.equal(aReload.preferences.browserEnabled, true);

  // PIN staff actor can save and load its own preferences
  h.setActor({ userId: STAFF_PIN_USER, role: "printer_operator", shopId: "shop-1", authType: "staff_pin" });
  const staffPut = await route.PUT(
    new Request("http://localhost/api/notifications/preferences", {
      method: "PUT",
      body: JSON.stringify({ soundEnabled: false }),
    })
  );
  assert.equal(staffPut.status, 200);
  assert.equal((await staffPut.json()).preferences.soundEnabled, false);

  // DB lookup error aborts PUT with 500 instead of clobbering existing columns
  h.setActor({ userId: USER_A, role: "student", shopId: null, authType: "supabase" });
  h.setReadError({ code: "08006", message: "connection failure" });
  const readFailRes = await route.PUT(
    new Request("http://localhost/api/notifications/preferences", {
      method: "PUT",
      body: JSON.stringify({ browserEnabled: false }),
    })
  );
  assert.equal(readFailRes.status, 500);
  h.setReadError(null);

  // DB write error returns 500 and preserves previous confirmed row
  h.setUpsertError({ code: "PGRST205", message: "missing table" });
  const writeFailRes = await route.PUT(
    new Request("http://localhost/api/notifications/preferences", {
      method: "PUT",
      body: JSON.stringify({ browserEnabled: false }),
    })
  );
  assert.equal(writeFailRes.status, 500);
  h.setUpsertError(null);
  const aAfterFail = await (
    await route.GET(new Request("http://localhost/api/notifications/preferences"))
  ).json();
  assert.equal(aAfterFail.preferences.browserEnabled, true);
});

test("Client preference manager serializes concurrent toggles, confirms before success, and rolls back cleanly on DB failure", async () => {
  const h = createPrefsHarness();
  const {
    createSerializedPreferenceManager,
    fetchNotificationPreferences,
    DEFAULT_NOTIFICATION_PREFERENCES,
  } = h.loadTs("src/lib/notifications/preferences-client.ts");

  // 1. fetchNotificationPreferences fails loudly on HTTP 500
  await assert.rejects(
    () =>
      fetchNotificationPreferences(async () =>
        Response.json({ error: "DB down" }, { status: 500 })
      ),
    /DB down/
  );

  // 2. Concurrent overlapping updates execute sequentially without overwriting each other
  let serverState = { ...DEFAULT_NOTIFICATION_PREFERENCES };
  let activeInFlight = 0;
  let maxObservedConcurrent = 0;
  const events = [];

  const mgr = createSerializedPreferenceManager(DEFAULT_NOTIFICATION_PREFERENCES, async (patch) => {
    activeInFlight += 1;
    maxObservedConcurrent = Math.max(maxObservedConcurrent, activeInFlight);
    await new Promise((r) => setTimeout(r, 15));
    serverState = { ...serverState, ...patch };
    activeInFlight -= 1;
    return { ...serverState };
  });

  const p1 = mgr.enqueue({
    key: "notifyOrderStatus",
    value: false,
    onOptimistic: () => events.push("opt:status=false"),
    onSuccess: (s) => events.push(`ok:status=${s.notifyOrderStatus}`),
    onRollback: () => events.push("rb:status"),
  });
  const p2 = mgr.enqueue({
    key: "soundEnabled",
    value: false,
    onOptimistic: () => events.push("opt:sound=false"),
    onSuccess: (s) => events.push(`ok:sound=${s.soundEnabled}`),
    onRollback: () => events.push("rb:sound"),
  });
  const p3 = mgr.enqueue({
    key: "browserEnabled",
    value: false,
    onOptimistic: () => events.push("opt:browser=false"),
    onSuccess: (s) => events.push(`ok:browser=${s.browserEnabled}`),
    onRollback: () => events.push("rb:browser"),
  });

  await Promise.all([p1, p2, p3]);
  assert.equal(maxObservedConcurrent, 1);
  assert.deepEqual(events, [
    "opt:status=false",
    "ok:status=false",
    "opt:sound=false",
    "ok:sound=false",
    "opt:browser=false",
    "ok:browser=false",
  ]);
  assert.equal(mgr.getConfirmed().notifyOrderStatus, false);
  assert.equal(mgr.getConfirmed().soundEnabled, false);
  assert.equal(mgr.getConfirmed().browserEnabled, false);

  // 3. Failed save restores exact baseline without firing onSuccess
  let uiState = mgr.getConfirmed();
  let successCalled = false;
  let rollbackMsg = null;

  const failMgr = createSerializedPreferenceManager(uiState, async () => {
    await new Promise((r) => setTimeout(r, 10));
    throw new Error("Could not update notification preference.");
  });

  await assert.rejects(() =>
    failMgr.enqueue({
      key: "soundEnabled",
      value: true,
      onOptimistic: (next) => {
        uiState = next;
      },
      onSuccess: () => {
        successCalled = true;
      },
      onRollback: (restored, err) => {
        uiState = restored;
        rollbackMsg = err;
      },
    })
  );

  assert.equal(successCalled, false);
  assert.equal(rollbackMsg, "Could not update notification preference.");
  assert.equal(uiState.soundEnabled, false);
  assert.equal(failMgr.getConfirmed().soundEnabled, false);
});

test("ProfileClient & NotificationPreferencesPanel lock controls during loading/saving and deduplicate toasts", () => {
  const profileSrc = fs.readFileSync(
    path.resolve(ROOT, "src/components/customer/ProfileClient.tsx"),
    "utf8"
  );
  const panelSrc = fs.readFileSync(
    path.resolve(ROOT, "src/components/business/NotificationPreferencesPanel.tsx"),
    "utf8"
  );

  assert.ok(profileSrc.includes("createSerializedPreferenceManager"));
  assert.ok(profileSrc.includes("loadingPrefs || Boolean(prefsLoadError) || savingPrefKey !== null"));
  assert.ok(profileSrc.includes('id: "student-notif-pref"'));

  assert.ok(panelSrc.includes("createSerializedPreferenceManager"));
  assert.ok(panelSrc.includes("loading || Boolean(loadError) || savingKey !== null"));
  assert.ok(panelSrc.includes('id: "shop-notif-pref"'));
});
