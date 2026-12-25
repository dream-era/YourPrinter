-- ============================================================================
-- Migration 0038: Security Hardening (Staff PIN Lockout, Key Versioning, Audit Log)
-- Apply to STAGING first. Wait for approval before production execution.
-- ============================================================================

BEGIN;

-- 1. Staff PIN lockout tracking
ALTER TABLE public.shop_staff
  ADD COLUMN IF NOT EXISTS failed_pin_attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION public.record_staff_pin_failure(
  p_staff_id UUID,
  p_max_attempts INTEGER DEFAULT 5,
  p_lock_minutes INTEGER DEFAULT 15
)
RETURNS TABLE (
  failed_attempts INTEGER,
  locked_until TIMESTAMPTZ,
  newly_locked BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_prev_locked TIMESTAMPTZ;
  v_new_attempts INTEGER;
  v_new_locked TIMESTAMPTZ;
BEGIN
  SELECT s.locked_until INTO v_prev_locked
  FROM public.shop_staff AS s
  WHERE s.id = p_staff_id
  FOR UPDATE;

  UPDATE public.shop_staff AS s
  SET
    failed_pin_attempts = CASE
      WHEN s.locked_until IS NOT NULL AND s.locked_until > NOW() THEN s.failed_pin_attempts
      WHEN s.locked_until IS NOT NULL AND s.locked_until <= NOW() THEN 1
      ELSE s.failed_pin_attempts + 1
    END,
    locked_until = CASE
      WHEN s.locked_until IS NOT NULL AND s.locked_until > NOW() THEN s.locked_until
      WHEN (
        CASE
          WHEN s.locked_until IS NOT NULL AND s.locked_until <= NOW() THEN 1
          ELSE s.failed_pin_attempts + 1
        END
      ) >= p_max_attempts
      THEN NOW() + make_interval(mins => p_lock_minutes)
      ELSE NULL
    END
  WHERE s.id = p_staff_id
  RETURNING s.failed_pin_attempts, s.locked_until
  INTO v_new_attempts, v_new_locked;

  RETURN QUERY SELECT
    COALESCE(v_new_attempts, 0),
    v_new_locked,
    (
      v_new_locked IS NOT NULL
      AND (v_prev_locked IS NULL OR v_prev_locked <= NOW())
    );
END;
$$;

REVOKE ALL ON FUNCTION public.record_staff_pin_failure(UUID, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_staff_pin_failure(UUID, INTEGER, INTEGER) TO service_role;

-- 2. Soft-delete support for document retention (preserves orders.document_id FK)
ALTER TABLE public.documents
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

ALTER TABLE public.documents
  ALTER COLUMN storage_path DROP NOT NULL;

-- 3. Encryption key version column for ENCRYPTION_KEY rotation
ALTER TABLE public.shop_payment_settings
  ADD COLUMN IF NOT EXISTS key_version INTEGER NOT NULL DEFAULT 1;

-- 3. Structured security audit log (service_role only)
CREATE TABLE IF NOT EXISTS public.security_audit_logs (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type TEXT NOT NULL,
  actor_id   UUID,
  shop_id    UUID REFERENCES public.shops(id) ON DELETE SET NULL,
  target_id  TEXT,
  ip_address TEXT,
  metadata   JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_security_audit_logs_shop_created
  ON public.security_audit_logs (shop_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_security_audit_logs_event_created
  ON public.security_audit_logs (event_type, created_at DESC);

ALTER TABLE public.security_audit_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.security_audit_logs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.security_audit_logs TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
