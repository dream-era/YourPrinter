# YourPrinter Production Migration Security Review & Pre-Flight Archive

**Archive Date:** 2026-12-24 (IST)  
**Scope:** Pre-release security hardening and database migration verification for pending Supabase migrations `0035` and `0036`.  
**Environment Status:** Local hardening and Supabase production migrations `0035` and `0036` confirmed applied by user (`2026-12-24`); **GitHub push and Vercel deployment remain pending.**

---

## 1. Migration Details

### 1.1 `supabase/migrations/0035_p0_security_and_refund_locks.sql`
- **Purpose:** Lock down `order_attachments` storage access, close profile role self-escalation vectors, and enforce concurrency-safe refund locking and commission ledger uniqueness.
- **Storage Security (`storage.buckets` & `storage.objects`):**
  - Ensures `order_attachments` bucket remains private (`public = false`).
  - Replaces legacy permissive policies (`"Shop staff can read order attachments"`, `"Shop staff can insert order attachments"`, `"Shop staff can delete order attachments"`) with role-scoped `TO authenticated` policies:
    - `"Authorized users can read order attachments"` (`SELECT`): restricted to the target shop owner, active shop staff (`shop_staff.active = true`), or the student owning the order.
    - `"Shop team can upload order attachments"` (`INSERT`) and `"Shop team can delete order attachments"` (`DELETE`): restricted strictly to the target shop owner and active shop staff.
- **Profile Role Protection (`public.profiles`):**
  - Replaces `"update own profile"` RLS policy (`TO authenticated`) with an explicit `WITH CHECK` clause requiring `role IS NOT DISTINCT FROM` the caller's existing `public.profiles.role`.
  - Adds `public.prevent_profile_role_self_escalation()` trigger function and `trg_prevent_profile_role_escalation` (`BEFORE UPDATE ON public.profiles`).
- **Indexes & Uniqueness:**
  - `uq_refunds_one_processing_per_order`: partial unique index on `public.refunds (order_id) WHERE status = 'processing'`.
  - `uq_commission_ledger_order_id`: unique index on `public.platform_commission_ledger (order_id)`.
- **Functions & Privileges:**
  - `public.reserve_order_refund(p_order_id uuid, p_shop_id uuid, p_requested_amount_paise integer, p_reason text, p_initiated_by uuid, p_dispute_id uuid)`: atomic `SELECT ... FOR UPDATE` row-locking reservation function (`SECURITY DEFINER`, `SET search_path = pg_catalog, public, pg_temp`).
  - Revokes `EXECUTE` from `PUBLIC`, `anon`, and `authenticated`; grants `EXECUTE` strictly to `service_role`.
  - Emits `NOTIFY pgrst, 'reload schema';` prior to `COMMIT`.

### 1.2 `supabase/migrations/0036_webhook_event_idempotency.sql`
- **Purpose:** Enforce per-shop Razorpay webhook idempotency (`x-razorpay-event-id`), lease ownership, retry recovery, and attempt-based fencing tokens.
- **Table & Lifecycle (`public.razorpay_webhook_events`):**
  - Tracks `id`, `shop_id` (FK to `public.shops(id) ON DELETE CASCADE`), `event_id`, `event_type`, `razorpay_order_id`, `razorpay_payment_id`, `status` (`'processing' | 'processed' | 'failed'`), `attempts` (`>= 1`), `locked_at`, `last_error`, `processed_at`, `created_at`, and `updated_at`.
  - Idempotent schema upgrade alters `processed_at` to nullable, ensures lifecycle/attempt columns and check constraints (`chk_razorpay_webhook_events_status`, `chk_razorpay_webhook_events_attempts`) exist, and backfills historical rows where `processed_at IS NOT NULL AND status = 'processing'` to `status = 'processed'`.
- **Indexes & Constraints:**
  - Table constraint `uq_razorpay_webhook_events_shop_event UNIQUE (shop_id, event_id)`.
  - Transactional `DO $$` verification block checking `pg_catalog.pg_index` / `pg_catalog.pg_attribute` for an active unique index on `(shop_id, event_id)` if the table already existed beforehand; aborts safely with SQLSTATE `23505` and sample duplicate identifiers (never auto-deleting webhook history) if duplicates are present, or creates `uq_razorpay_webhook_events_shop_event_idx` if missing and duplicate-free.
  - Supporting indexes: `idx_razorpay_webhook_events_shop_processed` and partial `idx_razorpay_webhook_events_inflight` (`WHERE status IN ('processing', 'failed')`).
- **Access Control & Schema Reload:**
  - Enables RLS on `public.razorpay_webhook_events` with zero client policies.
  - Revokes all privileges from `PUBLIC`, `anon`, and `authenticated`; grants `ALL` exclusively to `service_role`.
  - Emits `NOTIFY pgrst, 'reload schema';` prior to `COMMIT`.

---

## 2. Security Fixes Recorded

- **Profile Role-Escalation Trigger (`0035`):** `public.prevent_profile_role_self_escalation()` changed from `SECURITY DEFINER` to `SECURITY INVOKER` while keeping `SET search_path = pg_catalog, public, pg_temp`, ensuring `current_user` accurately reflects `'authenticated'` (blocking client-side role self-promotion with `42501`) while preserving `'service_role'` and `'postgres'` administrative role updates.
- **Database Row-Locked Refunds (`0035`):** `public.reserve_order_refund(...)` acquires `FOR UPDATE` row locks on `public.orders` (and `public.disputes` when resolving disputes), checks shop ownership, payment presence, remaining refundable balance, and atomically inserts the `'processing'` refund row.
- **Duplicate In-Flight Refund Prevention (`0035`):** Partial unique index `uq_refunds_one_processing_per_order` prevents concurrent `'processing'` refund rows on the same order.
- **Duplicate Commission Ledger Prevention (`0035`):** Unique index `uq_commission_ledger_order_id` prevents duplicate commission ledger entries for the same `order_id`.
- **Storage Policy Hardening (`0035`):** Reviewed legacy `0016` `order_attachments` policies and safely dropped/replaced them so `anon` has no access and `authenticated` access is scoped by shop team membership or student order ownership.
- **Per-Shop Webhook Uniqueness & Recovery (`0036`):** Enforces `(shop_id, event_id)` uniqueness even on pre-existing tables without auto-deleting history, and supports lease timestamps (`locked_at`), transient retry marking (`failed` -> `500`), stale-lock CAS takeover (`processing`), and attempt-based fencing (`attempts`) compatible with `POST /api/webhooks/razorpay/[shopId]`.

---

## 3. Production Pre-Flight Verification Results

The user reported the following production pre-flight checks against Supabase prior to applying `0035` and `0036`:

- **Duplicate processing refund query:** Reported **Success** (exact row counts were not captured in this session).
- **Duplicate commission ledger query:** Reported **Success** (exact row counts were not captured in this session).
- **`public.razorpay_webhook_events` table:** Verified **Exists** in production.
- **Unique index `uq_razorpay_webhook_events_shop_event`:** Verified **Exists** on `(shop_id, event_id)` in production.
- **Existing `order_attachments` storage policies:** **Three expected policies found** matching the `0016` policy definitions to be replaced by `0035`.

---

## 4. Migration & Release Execution Status

> **Status Update (`2026-12-24`):** User confirmed both `0035` and `0036` executed successfully in production Supabase.

| Item | Current Status | Notes |
|---|---|---|
| Migration `0035_p0_security_and_refund_locks.sql` | **Confirmed executed by user (`2026-12-24`)** | `SECURITY INVOKER` escalation trigger, storage RLS lockdown, `reserve_order_refund`, and unique indexes reported applied successfully. |
| Migration `0036_webhook_event_idempotency.sql` | **Confirmed executed by user (`2026-12-24`)** | Idempotent webhook table, `(shop_id, event_id)` uniqueness check, backfill, and `service_role`-only grants reported applied successfully. |
| GitHub push | **Not confirmed** | Local hardening edits remain unpushed. |
| Vercel deployment | **Not confirmed** | Blocked pending Vercel CLI authentication / Production env var validation. |

---

## 5. Verification History

Verified locally during this session:
- **Order API & Security Test Suite (`node --test tests/*.test.mjs`):** **108 passed, 0 failed, 0 skipped** (re-run cleanly after the final `0035` and `0036` SQL edits).
- **Full Application Quality Gate** *(verified cleanly after the final TypeScript/order-route code changes prior to the two `.sql` updates)*:
  - `npx tsc --noEmit`: **Passed** (exit code `0`).
  - `npm run lint`: **Passed** with `0` errors (pre-existing `unused-imports` / `unused-vars` warnings remain in unrelated files).
  - `npm run build`: **Passed** (`51/51` static pages generated, exit code `0`).
- **Production SQL Execution:** **None executed** during this review/archive process.

---

## 6. Future Release Checklist

1. [x] Confirm a current Supabase production database backup / snapshot exists.
2. [x] Execute `supabase/migrations/0035_p0_security_and_refund_locks.sql` in Supabase SQL Editor as `postgres`.
3. [ ] Verify `0035` objects in production (`prevent_profile_role_self_escalation` is `SECURITY INVOKER`, `reserve_order_refund` executable only by `service_role`, `uq_refunds_one_processing_per_order` and `uq_commission_ledger_order_id` exist, and only the three new `order_attachments` policies remain).
4. [x] Execute `supabase/migrations/0036_webhook_event_idempotency.sql` in Supabase SQL Editor as `postgres`.
5. [ ] Verify `public.razorpay_webhook_events` structure, `(shop_id, event_id)` uniqueness, RLS enabled, and `service_role`-only grants.
6. [ ] Run final local checks (`node --test tests/*.test.mjs`, `npx tsc --noEmit`, `npm run lint`, `npm run build`).
7. [ ] Commit and push verified code and migration files to GitHub.
8. [ ] Deploy updated application to Vercel and confirm deployment succeeds.
9. [ ] Run Razorpay Test Mode end-to-end verification using **two separate test shops** (ensuring strict shop isolation).
10. [ ] Verify student document upload, print option calculation, checkout/order creation, payment verification, webhook delivery/idempotency, status progression, and refund flows on the live Vercel deployment.
