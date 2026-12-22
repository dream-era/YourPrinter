GOAL
Fix student -> shop order delivery in YourPrinter: a student's order must be persisted with the correct shop, the right owner must see it on /shop/orders, and status changes must reach the student. Find the ROOT CAUSE first, apply the smallest correct fix, then prove it with real evidence. Preserve the existing UI, Google OAuth (students and owners), and architecture. No rebuilds, no mock data, never disable RLS, never expose the service-role key to the browser, no destructive SQL. Never claim something is verified unless you actually ran it and show the output.

FILES I'M ADDING (copy in, don't rewrite their logic)
  supabase/diagnostics/diagnose_order_delivery.sql   (read-only)
  supabase/migrations/0017_order_delivery_fixes.sql
  src/lib/orders/mark-paid.ts
  src/lib/orders/reconcile.ts
  src/app/api/orders/[orderId]/reconcile/route.ts
  src/app/api/cron/reconcile-orders/route.ts
  vercel.json.snippet  (merge into vercel.json, don't overwrite)

BACKEND CONTRACT (authoritative; adapt the frontend to it, not the other way round)
- Order status values: pending_payment -> accepted -> printing -> ready -> completed (+ cancelled, failed). A DB CHECK + state machine enforce these.
- An order is created as pending_payment. It becomes accepted ONLY after payment is confirmed server-side (POST /api/payments/verify, the Razorpay webhook, or /api/orders/[id]/reconcile).
- The shop queue (GET /api/shops/[shopId]/orders/queue) returns only accepted | printing | ready. A pending_payment order is invisible to the shop BY DESIGN.
- shops.owner_id = auth user id of the owner; orders.shop_id = shops.id; orders.student_id = auth user id of the student.

STEP 0 - EVIDENCE BEFORE ANY CODE CHANGE
Run every query in diagnose_order_delivery.sql against the PRODUCTION Supabase project and paste me the raw output. If you cannot run SQL against the live DB, say so and list which queries I must run - do not guess. Then trace the real flow in code: PaymentClient.tsx -> POST /api/orders -> payments/verify -> /shop/orders.

STEP 1 - TEST THESE HYPOTHESES IN THIS ORDER (most likely first) AND REPORT EACH AS CONFIRMED / RULED OUT WITH EVIDENCE
H1. Orders stuck in pending_payment (Q3/Q4). Prime suspect: the "fallback mock success flow for local testing without Razorpay keys" added to PaymentClient.tsx. If it runs in production, the UI says success but nothing is confirmed, so the order never reaches the dashboard. Also check: does the success screen appear before verify returns 200? Does a verify failure get swallowed?
H2. Schema drift (Q1/Q2). The DB was previously managed by Drizzle db:push and my migrations use CREATE TABLE IF NOT EXISTS, so a legacy orders/shops/profiles table could have been kept silently with different columns. If columns are missing or named differently, write a NON-DESTRUCTIVE reconciling migration (add columns, backfill from legacy ones). Never drop or rename production data.
H3. Status vocabulary drift (Q6). Grep the whole frontend for 'ready_for_pickup' and for 'pending' used as an order status. Map labels in the UI only; send and compare backend values.
H4. Dashboard identity (Q7, Q13). How does /shop/orders resolve the shop? It must come from the verified session user (shops.owner_id = auth user), not a hardcoded/first shop or a legacy business_id. The page was refactored to getServiceRoleClient in a server component, which BYPASSES RLS, so it must filter by a shop owned by the verified session user (supabase.auth.getUser() on the server). Preferred: user-session server client + RLS, or the existing queue API with the user's token.
H5. Missing profile/role (Q8, Q7). Google sign-in creates auth.users only. Shop creation requires profiles.role = 'owner'. Migration 0017 adds a profile trigger + backfill (default role student). On shop registration, promote the verified session user to owner SERVER-SIDE (service role). Never accept a role from the browser; never allow 'staff' to be self-assigned.
H6. Realtime (Q11/Q12). orders was never added to the supabase_realtime publication (0017 fixes it). Staff PIN sessions are not Supabase sessions, so Realtime/RLS will not deliver to them: for PIN sessions poll the queue API every 10s. After ANY realtime event, re-fetch from the API; the DB is the source of truth.
H7. Payment gate (Q9). If the shop's payment status is not 'active', POST /api/orders returns 422 and no order exists. The UI must show that error, never "success".
H8. Storage. The brief says Backblaze B2; the delivered backend upload/download-url routes use Supabase Storage (bucket 'documents', documents.storage_path). Determine which is actually in use and report which routes touch which. Do NOT migrate storage. Whatever is real: private files, shop access only via server-generated signed/presigned URLs, keys never in browser code.
H9. Authorized-but-not-captured payments. If the shop's Razorpay account uses manual capture, payments stay 'authorized' and payment.captured never fires. reconcile reports authorized_not_captured; tell me to set Payment Capture to Automatic in that shop's Razorpay dashboard.

STEP 2 - ROOT-CAUSE REPORT
State the exact root cause(s), the files/lines responsible, and the evidence. If a fix would change or delete existing data, stop and ask me; otherwise continue.

STEP 3 - APPLY THE FIXES
a. Apply 0017 (after any drift reconciliation from H2). Confirm via Q11/Q12 that orders and notifications are in the publication and replica identity is full.
b. Route /api/payments/verify and /api/webhooks/razorpay/[shopId] through markOrderPaid() instead of their inline update (same behavior, now atomic, writes order_status_history, no duplicate notifications). Keep signature verification exactly as is, using the SHOP's own key secret.
c. Checkout (PaymentClient.tsx): remove the mock-success path from production builds entirely (allow it only when NODE_ENV !== 'production' AND an explicit NEXT_PUBLIC_ALLOW_MOCK_PAYMENT=true, and even then it must never mark an order paid in the DB). After Razorpay's success callback: call verify; if it fails or times out, call POST /api/orders/[id]/reconcile; then poll GET /api/orders/[id] for up to ~30s. Show "Payment received, confirming..." until status is accepted or later. Show success ONLY when the server says accepted+. Otherwise show an actionable error with a retry button.
d. Idempotency: generate one clientRequestId (uuid) per checkout attempt, send it to POST /api/orders; if (student_id, client_request_id) already exists return that order (and its Razorpay order) instead of creating another; handle unique-violation 23505. Disable the pay button while a request is in flight.
e. Shop dashboard (/shop/orders): real data only; distinct loading / empty / error states; no empty catch blocks (surface the error and log code + orderId/shopId, never secrets or tokens); paginate history; the three kanban columns are accepted | printing | ready. Realtime subscription filtered to shop_id, de-duplicated, unsubscribed on unmount, with a re-fetch on reconnect. Status buttons call PATCH /api/orders/[id]/status and only update the UI after a 2xx; show the server's error message on 409.
f. Student side: order tracking and the orders list must reflect status from GET /api/orders/[id] plus realtime on orders filtered to student_id.
g. Cron: /api/cron/settle-commissions only exports POST, but Vercel Cron sends GET. Add a GET handler that calls the same logic (the new reconcile-orders route already exports both). Merge vercel.json.snippet. Hobby plan = max one cron run per day, and a sub-daily schedule FAILS the deploy; keep the daily schedule unless I confirm Pro.
h. Add CRON_SECRET to Vercel env for all three environments if missing.

STEP 4 - TESTS WITH REAL OUTPUT (paste actual results; if something can't run, say exactly why and what I must do)
1. Student pays for an order on a shop with active test-mode Razorpay keys: row exists in orders with the right shop_id and student_id, status accepted, and it appears in that shop owner's dashboard within seconds without refresh.
2. Simulate a closed tab after payment (skip the verify call): POST /api/orders/[id]/reconcile moves it to accepted.
3. Shop isolation: owner A never sees shop B's orders (UI and direct API call with A's token).
4. Student isolation: student B cannot read student A's order or document.
5. Status path: accept/print/ready/complete from the dashboard; the student sees each change.
6. Failures: invalid shop id, shop with payment not active (422 shown in UI), failed upload, failed verify, double-click on Pay (exactly one order), network drop mid-checkout. None may show success.
7. Run npm run lint and npm run build; paste the results.
8. Repeat the full flow on the deployed Vercel URL, not just locally.

FINAL REPORT
Root cause; files changed; SQL applied; each hypothesis confirmed/ruled out; test results exactly as run; lint/build results; whether Vercel was tested; anything I must configure manually (Razorpay capture setting, CRON_SECRET, Vercel plan, B2 vs Supabase storage decision).
