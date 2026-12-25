/**
 * YourPrinter — k6 Staging Load-Testing Suite
 *
 * Scenarios:
 *   A = 25 VUs   (baseline)
 *   B = 50 VUs   (target single-shop burst)
 *   C = 100 VUs  (campus peak)
 *   D = 250 VUs  (high concurrency)
 *   E = 500 VUs  (stress ceiling)
 *
 * STRICT SAFETY:
 *   - NEVER run against production (https://your-printer5.vercel.app or yourprinter.in).
 *   - Requires a separate Vercel Preview deployment + separate Supabase staging project.
 *   - Uses Razorpay Test Mode only.
 */

import http from "k6/http";
import { check, group, sleep } from "k6";
import { Counter, Rate, Trend } from "k6/metrics";

const BASE_URL = (__ENV.BASE_URL || "").replace(/\/+$/, "");
const SHOP_ID = __ENV.STAGING_SHOP_ID || "";
const STUDENT_COOKIE = __ENV.STAGING_STUDENT_COOKIE || "";
const SHOP_STAFF_TOKEN = __ENV.STAGING_SHOP_STAFF_TOKEN || "";
const SCENARIO = (__ENV.SCENARIO || "A").toUpperCase();
const ENABLE_MUTATIONS = __ENV.ENABLE_MUTATIONS === "true";
const EXISTING_READY_DOC_ID = __ENV.STAGING_READY_DOC_ID || "";

// ── Strict Production Safety Guard ───────────────────────────────────────────
const FORBIDDEN_HOSTS = ["your-printer5.vercel.app", "yourprinter.in"];
if (!BASE_URL) {
  throw new Error("ABORT: BASE_URL env var is required (must be a Vercel Preview / staging URL).");
}
for (const host of FORBIDDEN_HOSTS) {
  if (BASE_URL.toLowerCase().includes(host)) {
    throw new Error(`ABORT: Refusing to run load tests against production host (${host}).`);
  }
}

const SCENARIO_VUS = {
  A: 25,
  B: 50,
  C: 100,
  D: 250,
  E: 500,
};

function buildScenarios() {
  if (SCENARIO === "ALL") {
    return {
      ramp_all: {
        executor: "ramping-vus",
        startVUs: 0,
        stages: [
          { duration: "1m", target: 25 },
          { duration: "1m", target: 50 },
          { duration: "1m", target: 100 },
          { duration: "1m", target: 250 },
          { duration: "1m", target: 500 },
          { duration: "30s", target: 0 },
        ],
        gracefulRampDown: "15s",
      },
    };
  }
  const vus = SCENARIO_VUS[SCENARIO] || 25;
  return {
    [`scenario_${SCENARIO}`]: {
      executor: "ramping-vus",
      startVUs: 0,
      stages: [
        { duration: "30s", target: vus },
        { duration: "2m", target: vus },
        { duration: "20s", target: 0 },
      ],
      gracefulRampDown: "15s",
    },
  };
}

export const options = {
  scenarios: buildScenarios(),
  summaryTrendStats: ["avg", "min", "med", "p(90)", "p(95)", "p(99)", "max"],
  thresholds: {
    http_req_failed: ["rate<0.02"],
    http_req_duration: ["p(95)<1500", "p(99)<3000"],
    discovery_latency: ["p(95)<800"],
    shop_profile_latency: ["p(95)<800"],
  },
};

// ── Custom Metrics ───────────────────────────────────────────────────────────
const discoveryLatency = new Trend("discovery_latency", true);
const shopProfileLatency = new Trend("shop_profile_latency", true);
const uploadInitLatency = new Trend("upload_init_latency", true);
const orderCreateLatency = new Trend("order_create_latency", true);
const orderTrackLatency = new Trend("order_track_latency", true);
const shopQueueLatency = new Trend("shop_queue_latency", true);

const uploadSuccessRate = new Rate("upload_success_rate");
const orderCreateSuccessRate = new Rate("order_create_success_rate");
const http4xxCount = new Counter("http_4xx_count");
const http5xxCount = new Counter("http_5xx_count");
const duplicateOrderErrors = new Counter("duplicate_order_errors");

function recordStatus(res) {
  if (res.status >= 400 && res.status < 500) http4xxCount.add(1);
  if (res.status >= 500) http5xxCount.add(1);
}

function uuidv4() {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export default function () {
  const studentHeaders = STUDENT_COOKIE
    ? { Cookie: STUDENT_COOKIE, "Content-Type": "application/json" }
    : { "Content-Type": "application/json" };

  // 1. Student Shop Discovery
  group("1_shop_discovery", () => {
    const res = http.get(`${BASE_URL}/api/shops/nearby?page=1&limit=20`);
    recordStatus(res);
    discoveryLatency.add(res.timings.duration);
    check(res, {
      "discovery 200": (r) => r.status === 200,
    });
  });

  sleep(0.5);

  // 2. Shop Profile Access
  if (SHOP_ID) {
    group("2_shop_profile", () => {
      const res = http.get(`${BASE_URL}/api/shops/${SHOP_ID}`);
      recordStatus(res);
      shopProfileLatency.add(res.timings.duration);
      check(res, {
        "shop profile 200": (r) => r.status === 200,
      });
    });
  }

  sleep(0.5);

  // 3. Authenticated Student Upload + Order Creation + Tracking (when staging auth + mutations enabled)
  if (ENABLE_MUTATIONS && STUDENT_COOKIE && SHOP_ID) {
    let createdOrderId = null;

    group("3_upload_init", () => {
      const res = http.post(
        `${BASE_URL}/api/documents/upload-url`,
        JSON.stringify({
          shopId: SHOP_ID,
          filename: `loadtest_${__VU}_${__ITER}.pdf`,
          mimeType: "application/pdf",
          sizeBytes: 10240,
        }),
        { headers: studentHeaders }
      );
      recordStatus(res);
      uploadInitLatency.add(res.timings.duration);
      const ok = res.status === 200 || res.status === 201;
      uploadSuccessRate.add(ok);
      check(res, { "upload-url ok": () => ok });
    });

    if (EXISTING_READY_DOC_ID) {
      group("4_order_create", () => {
        const clientRequestId = uuidv4();
        const payload = JSON.stringify({
          shopId: SHOP_ID,
          documentId: EXISTING_READY_DOC_ID,
          clientRequestId,
          printOptions: {
            color: "bw",
            sides: "single",
            copies: 1,
            paperSize: "A4",
            binding: "none",
          },
        });
        const res = http.post(`${BASE_URL}/api/orders`, payload, { headers: studentHeaders });
        recordStatus(res);
        orderCreateLatency.add(res.timings.duration);
        const ok = res.status === 200 || res.status === 201;
        orderCreateSuccessRate.add(ok);
        if (res.status === 409) duplicateOrderErrors.add(1);
        check(res, { "order create ok": () => ok });

        if (ok) {
          try {
            const body = res.json();
            createdOrderId = body?.order?.id || null;
          } catch {
            createdOrderId = null;
          }
        }
      });
    }

    if (createdOrderId) {
      group("5_order_tracking", () => {
        const res = http.get(`${BASE_URL}/api/orders/${createdOrderId}`, {
          headers: studentHeaders,
        });
        recordStatus(res);
        orderTrackLatency.add(res.timings.duration);
        check(res, { "order track 200": (r) => r.status === 200 });
      });
    }
  }

  // 4. Shop Dashboard Queue Polling (sampled ~15% of VUs to mirror shop worker ratio)
  if (SHOP_STAFF_TOKEN && SHOP_ID && __VU % 7 === 0) {
    group("6_shop_dashboard_queue", () => {
      const res = http.get(`${BASE_URL}/api/shops/${SHOP_ID}/orders/queue`, {
        headers: { Authorization: `Bearer ${SHOP_STAFF_TOKEN}` },
      });
      recordStatus(res);
      shopQueueLatency.add(res.timings.duration);
      check(res, { "shop queue 200": (r) => r.status === 200 });
    });
  }

  sleep(1);
}
