-- ============================================================================
-- Migration 0037: Payment Confirmation RPC Fix, Active Print-Job Deduplication,
--                 and Notification Preferences Safety
--
-- Pre-migration checks (read-only):
--   1. Duplicate active print jobs:
--      SELECT order_id, COUNT(*) FROM public.print_jobs
--      WHERE status IN ('queued', 'claimed', 'printing')
--      GROUP BY order_id HAVING COUNT(*) > 1;
--   2. Existing confirm_paid_order_with_daily_number signature:
--      (p_order_id UUID, p_razorpay_payment_id TEXT, p_paid_at TIMESTAMPTZ)
--
-- Rollback guidance:
--   - DROP INDEX IF EXISTS public.uq_print_jobs_active_order;
--   - Restore prior function definition from 0031_daily_order_numbers.sql if needed
--     (not recommended because 0031 causes SQLSTATE 42702).
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Fix SQLSTATE 42702 (ambiguous OUT parameter references) in
--    public.confirm_paid_order_with_daily_number
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.confirm_paid_order_with_daily_number(
  p_order_id UUID,
  p_razorpay_payment_id TEXT,
  p_paid_at TIMESTAMPTZ DEFAULT NOW()
)
RETURNS TABLE (
  changed BOOLEAN,
  status TEXT,
  daily_order_date DATE,
  daily_order_number TEXT,
  shop_id UUID,
  student_id UUID,
  document_id UUID,
  amount_paise INTEGER,
  print_options JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_order public.orders%ROWTYPE;
  v_ist_date DATE;
  v_next_seq INTEGER;
  v_daily_num TEXT;
  v_effective_ts TIMESTAMPTZ;
BEGIN
  SELECT o.*
  INTO v_order
  FROM public.orders AS o
  WHERE o.id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order % not found', p_order_id USING ERRCODE = 'P0002';
  END IF;

  -- Already past pending_payment: idempotent return, do NOT allocate another counter number
  IF v_order.status <> 'pending_payment' THEN
    RETURN QUERY SELECT
      FALSE,
      v_order.status::TEXT,
      v_order.daily_order_date,
      v_order.daily_order_number,
      v_order.shop_id,
      v_order.student_id,
      v_order.document_id,
      v_order.amount_paise,
      v_order.print_options;
    RETURN;
  END IF;

  IF NULLIF(BTRIM(p_razorpay_payment_id), '') IS NULL
     AND NULLIF(BTRIM(v_order.razorpay_payment_id), '') IS NULL THEN
    RAISE EXCEPTION 'Verified Razorpay payment ID is required to confirm order %', p_order_id
      USING ERRCODE = '22023';
  END IF;

  v_effective_ts := COALESCE(p_paid_at, NOW());
  v_ist_date := (v_effective_ts AT TIME ZONE 'Asia/Kolkata')::DATE;

  INSERT INTO public.shop_daily_order_counters AS c (
    shop_id,
    order_date,
    last_number,
    updated_at
  )
  VALUES (v_order.shop_id, v_ist_date, 1, NOW())
  ON CONFLICT (shop_id, order_date)
  DO UPDATE SET
    last_number = c.last_number + 1,
    updated_at = NOW()
  RETURNING c.last_number INTO v_next_seq;

  v_daily_num := LPAD(v_next_seq::TEXT, GREATEST(2, LENGTH(v_next_seq::TEXT)), '0');

  UPDATE public.orders AS o
  SET
    status = 'accepted',
    razorpay_payment_id = COALESCE(NULLIF(BTRIM(p_razorpay_payment_id), ''), v_order.razorpay_payment_id),
    paid_at = COALESCE(v_order.paid_at, v_effective_ts),
    accepted_at = COALESCE(v_order.accepted_at, v_effective_ts),
    daily_order_date = COALESCE(v_order.daily_order_date, v_ist_date),
    daily_order_number = COALESCE(v_order.daily_order_number, v_daily_num),
    updated_at = NOW()
  WHERE o.id = p_order_id
  RETURNING o.* INTO v_order;

  RETURN QUERY SELECT
    TRUE,
    v_order.status::TEXT,
    v_order.daily_order_date,
    v_order.daily_order_number,
    v_order.shop_id,
    v_order.student_id,
    v_order.document_id,
    v_order.amount_paise,
    v_order.print_options;
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_paid_order_with_daily_number(UUID, TEXT, TIMESTAMPTZ) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.confirm_paid_order_with_daily_number(UUID, TEXT, TIMESTAMPTZ) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_paid_order_with_daily_number(UUID, TEXT, TIMESTAMPTZ) TO service_role;

-- ----------------------------------------------------------------------------
-- 2. Active Print-Job Deduplication (preserves failed/completed reprints)
--    Abort safely if historical duplicate active print jobs exist.
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_dup_count INTEGER;
  v_dup_sample TEXT;
BEGIN
  WITH dup_orders AS (
    SELECT pj.order_id, COUNT(*) AS cnt
    FROM public.print_jobs AS pj
    WHERE pj.status IN ('queued', 'claimed', 'printing')
    GROUP BY pj.order_id
    HAVING COUNT(*) > 1
  )
  SELECT
    COUNT(*),
    (
      SELECT string_agg(format('(order_id=%s, active_jobs=%s)', d.order_id, d.cnt), '; ')
      FROM (SELECT * FROM dup_orders ORDER BY cnt DESC, order_id LIMIT 5) d
    )
  INTO v_dup_count, v_dup_sample
  FROM dup_orders;

  IF COALESCE(v_dup_count, 0) > 0 THEN
    RAISE EXCEPTION
      'Cannot enforce unique active print job per order: found % order(s) with multiple active print_jobs. Sample: %. Clean up duplicate active print_jobs manually before re-running migration 0037.',
      v_dup_count, v_dup_sample
      USING errcode = '23505';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_print_jobs_active_order
  ON public.print_jobs (order_id)
  WHERE status IN ('queued', 'claimed', 'printing');

-- ----------------------------------------------------------------------------
-- 3. Ensure notification_preferences exists with strict owner RLS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.notification_preferences (
  user_id             UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  browser_enabled     BOOLEAN NOT NULL DEFAULT TRUE,
  push_enabled        BOOLEAN NOT NULL DEFAULT TRUE,
  notify_new_order    BOOLEAN NOT NULL DEFAULT TRUE,
  notify_order_status BOOLEAN NOT NULL DEFAULT TRUE,
  sound_enabled       BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.notification_preferences ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "own notification preferences" ON public.notification_preferences;
CREATE POLICY "own notification preferences"
  ON public.notification_preferences
  FOR ALL
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));

NOTIFY pgrst, 'reload schema';

COMMIT;
