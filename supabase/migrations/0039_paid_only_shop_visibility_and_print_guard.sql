-- ============================================================================
-- Migration 0039 (DRAFT — DO NOT EXECUTE WITHOUT APPROVAL):
--   1. Enforce paid/accepted order status before inserting into public.print_jobs
--   2. Exclude unpaid/pending_payment orders from shop_dashboard_overview()
-- ============================================================================

BEGIN;

-- 1. Database-level safeguard: prevent creating print jobs for unpaid orders
CREATE OR REPLACE FUNCTION public.prevent_unpaid_print_job()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_status TEXT;
BEGIN
  SELECT o.status
  INTO v_status
  FROM public.orders AS o
  WHERE o.id = NEW.order_id;

  IF v_status IS NULL OR v_status NOT IN ('accepted', 'printing') THEN
    RAISE EXCEPTION
      'Cannot create print job for unpaid or non-printable order % (status=%)',
      NEW.order_id,
      COALESCE(v_status, 'missing')
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_unpaid_print_job ON public.print_jobs;
CREATE TRIGGER trg_prevent_unpaid_print_job
  BEFORE INSERT ON public.print_jobs
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_unpaid_print_job();

-- 2. Exclude unpaid/pending_payment orders from shop dashboard overview counts
CREATE OR REPLACE FUNCTION public.shop_dashboard_overview(p_shop_id uuid)
RETURNS TABLE (
  orders_today bigint,
  revenue_today_paise bigint,
  pending_count bigint,
  accepted_count bigint,
  printing_count bigint,
  ready_count bigint,
  completed_today_count bigint,
  cancelled_today_count bigint
)
LANGUAGE sql
STABLE
AS $$
  SELECT
    count(*) FILTER (
      WHERE created_at >= date_trunc('day', now())
        AND status IN ('accepted', 'printing', 'ready', 'completed')
    ) AS orders_today,
    coalesce(sum(amount_paise) FILTER (
      WHERE created_at >= date_trunc('day', now())
        AND status IN ('accepted', 'printing', 'ready', 'completed')
    ), 0) AS revenue_today_paise,
    0::bigint AS pending_count,
    count(*) FILTER (WHERE status = 'accepted') AS accepted_count,
    count(*) FILTER (WHERE status = 'printing') AS printing_count,
    count(*) FILTER (WHERE status = 'ready') AS ready_count,
    count(*) FILTER (WHERE status = 'completed' AND completed_at >= date_trunc('day', now())) AS completed_today_count,
    count(*) FILTER (WHERE status = 'cancelled' AND paid_at IS NOT NULL AND cancelled_at >= date_trunc('day', now())) AS cancelled_today_count
  FROM public.orders
  WHERE shop_id = p_shop_id;
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;
