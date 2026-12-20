-- Additive migration: Per-shop daily sequential order numbers (Asia/Kolkata)
-- Safe to apply without affecting existing historical orders or pickup_code values.

BEGIN;

CREATE TABLE IF NOT EXISTS public.shop_daily_order_counters (
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  order_date DATE NOT NULL,
  last_number INTEGER NOT NULL DEFAULT 0 CHECK (last_number >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (shop_id, order_date)
);

ALTER TABLE public.shop_daily_order_counters ENABLE ROW LEVEL SECURITY;

-- Override schema default privileges (0000_init.sql) so client roles have zero table privileges
REVOKE ALL ON TABLE public.shop_daily_order_counters FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.shop_daily_order_counters TO service_role;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS daily_order_date DATE,
  ADD COLUMN IF NOT EXISTS daily_order_number TEXT;

-- Guarantee per-shop per-day uniqueness for confirmed daily numbers
CREATE UNIQUE INDEX IF NOT EXISTS uq_orders_shop_daily_number
  ON public.orders (shop_id, daily_order_date, daily_order_number)
  WHERE daily_order_date IS NOT NULL AND daily_order_number IS NOT NULL;

-- Fast counter search on business queue and history views
CREATE INDEX IF NOT EXISTS idx_orders_shop_daily_date_num
  ON public.orders (shop_id, daily_order_date DESC, daily_order_number)
  WHERE daily_order_number IS NOT NULL;

-- Concurrency-safe payment confirmation + daily sequential number allocator.
-- Uses Asia/Kolkata date boundary and row-level locking on both orders and shop_daily_order_counters.
-- Idempotent: repeated calls for an already-processed order never advance the counter.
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
DECLARE
  v_order public.orders%ROWTYPE;
  v_ist_date DATE;
  v_next_seq INTEGER;
  v_daily_num TEXT;
  v_effective_ts TIMESTAMPTZ;
BEGIN
  SELECT *
  INTO v_order
  FROM public.orders
  WHERE id = p_order_id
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

  IF NULLIF(BTRIM(p_razorpay_payment_id), '') IS NULL AND NULLIF(BTRIM(v_order.razorpay_payment_id), '') IS NULL THEN
    RAISE EXCEPTION 'Verified Razorpay payment ID is required to confirm order %', p_order_id
      USING ERRCODE = '22023';
  END IF;

  v_effective_ts := COALESCE(p_paid_at, NOW());
  v_ist_date := (v_effective_ts AT TIME ZONE 'Asia/Kolkata')::DATE;

  INSERT INTO public.shop_daily_order_counters (shop_id, order_date, last_number, updated_at)
  VALUES (v_order.shop_id, v_ist_date, 1, NOW())
  ON CONFLICT (shop_id, order_date)
  DO UPDATE SET
    last_number = public.shop_daily_order_counters.last_number + 1,
    updated_at = NOW()
  RETURNING last_number INTO v_next_seq;

  v_daily_num := LPAD(v_next_seq::TEXT, GREATEST(2, LENGTH(v_next_seq::TEXT)), '0');

  UPDATE public.orders
  SET
    status = 'accepted',
    razorpay_payment_id = COALESCE(NULLIF(BTRIM(p_razorpay_payment_id), ''), razorpay_payment_id),
    paid_at = COALESCE(paid_at, v_effective_ts),
    accepted_at = COALESCE(accepted_at, v_effective_ts),
    daily_order_date = COALESCE(daily_order_date, v_ist_date),
    daily_order_number = COALESCE(daily_order_number, v_daily_num),
    updated_at = NOW()
  WHERE id = p_order_id
  RETURNING * INTO v_order;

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

-- Refresh PostgREST schema cache so the RPC and new columns are visible immediately on commit
NOTIFY pgrst, 'reload schema';

COMMIT;
