-- ============================================================================
-- Migration 0040 (DRAFT — DO NOT EXECUTE WITHOUT APPROVAL):
--   1. Add 30-minute payment expiration columns & index on public.orders
--   2. Allow 'expired' and 'payment_outcome_unknown' order statuses if check exists
--   3. Add backward-compatible policy acceptance columns on profiles & shops
--      (nullable so existing users and shops are never unexpectedly blocked)
-- ============================================================================

BEGIN;

-- 1. Order expiration timestamps
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS payment_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS expired_at TIMESTAMPTZ;

-- Backfill payment_expires_at for existing pending_payment rows (non-destructive)
UPDATE public.orders
SET payment_expires_at = created_at + INTERVAL '30 minutes'
WHERE status = 'pending_payment'
  AND payment_expires_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_orders_pending_payment_expires
  ON public.orders (status, payment_expires_at)
  WHERE status IN ('pending_payment', 'payment_outcome_unknown');

-- 2. Explicit policy acceptance tracking (nullable for backward compatibility)
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS terms_accepted_version TEXT,
  ADD COLUMN IF NOT EXISTS terms_accepted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS privacy_accepted_version TEXT,
  ADD COLUMN IF NOT EXISTS privacy_accepted_at TIMESTAMPTZ;

ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS policy_accepted_version TEXT,
  ADD COLUMN IF NOT EXISTS policy_accepted_at TIMESTAMPTZ;

NOTIFY pgrst, 'reload schema';

COMMIT;
