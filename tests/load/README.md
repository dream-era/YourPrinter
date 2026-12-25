# YourPrinter Staging Load-Test Suite (k6)

> **STRICT SAFETY RULE:** Never run these scripts against `https://your-printer5.vercel.app` or `yourprinter.in`. The script aborts automatically if `BASE_URL` targets production.

## Prerequisites (Staging Environment)

1. **Separate Supabase Staging Project**
   - Apply all migrations including `0037_payment_and_order_reliability.sql`.
   - Seed a test shop (`STAGING_SHOP_ID`), a Razorpay **Test Mode** `shop_payment_settings` row, a pricing row, a test student account, a pre-uploaded ready document (`STAGING_READY_DOC_ID`), and an active shop staff token (`STAGING_SHOP_STAFF_TOKEN`).
2. **Vercel Preview Deployment**
   - Deploy the branch to a separate Vercel Preview URL pointing to the **staging** Supabase project, staging B2 bucket, and Upstash staging Redis.
3. **Install k6**
   - macOS: `brew install k6`

## Running Scenarios A–E

### Read-Only Discovery & Queue Baseline (No Order Mutations)
```bash
BASE_URL="https://<your-vercel-preview>.vercel.app" \
STAGING_SHOP_ID="<staging-shop-uuid>" \
SCENARIO=A \
k6 run tests/load/k6-staging-suite.js
```
Replace `SCENARIO=A` with `B` (50 VUs), `C` (100 VUs), `D` (250 VUs), `E` (500 VUs), or `ALL` (staged ramp 25 → 500 VUs).

### Full Authenticated Mutation Run (Upload Init + Order Creation + Tracking + Shop Queue)
```bash
BASE_URL="https://<your-vercel-preview>.vercel.app" \
STAGING_SHOP_ID="<staging-shop-uuid>" \
STAGING_STUDENT_COOKIE="<sb-access-token-cookie>" \
STAGING_READY_DOC_ID="<ready-doc-uuid>" \
STAGING_SHOP_STAFF_TOKEN="<staff-jwt>" \
ENABLE_MUTATIONS=true \
SCENARIO=B \
k6 run --out json=tests/load/results-B.json tests/load/k6-staging-suite.js
```

## Metrics Captured
- `http_reqs` (RPS), `http_req_duration` (`avg`, `med` / p50, `p(95)`, `p(99)`), `http_4xx_count`, `http_5xx_count`
- Per-endpoint trends: `discovery_latency`, `shop_profile_latency`, `upload_init_latency`, `order_create_latency`, `order_track_latency`, `shop_queue_latency`
- Reliability rates: `upload_success_rate`, `order_create_success_rate`, `duplicate_order_errors`
- During each run, record Supabase Dashboard -> **Database** (active connections, CPU %, query latency) and **Realtime** (concurrent connections, messages/sec) alongside Vercel Function Logs (memory/OOM/timeouts).
