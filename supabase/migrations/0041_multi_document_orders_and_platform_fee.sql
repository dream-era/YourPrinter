-- ============================================================================
-- Migration 0041 (DRAFT — DO NOT EXECUTE WITHOUT APPROVAL):
--   1. Multi-document order support via public.order_documents
--   2. Explicit Platform Fee billing columns on public.orders
--      (subtotal_paise, platform_fee_percentage, platform_fee_paise)
-- ============================================================================

BEGIN;

-- 1. Platform Fee columns on public.orders (nullable for backward compatibility)
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS subtotal_paise INTEGER,
  ADD COLUMN IF NOT EXISTS platform_fee_percentage NUMERIC(5,2) NOT NULL DEFAULT 2,
  ADD COLUMN IF NOT EXISTS platform_fee_paise INTEGER NOT NULL DEFAULT 0;

-- 2. Join table for multiple documents per order
CREATE TABLE IF NOT EXISTS public.order_documents (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id       UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  document_id    UUID NOT NULL REFERENCES public.documents(id) ON DELETE RESTRICT,
  position       INTEGER NOT NULL DEFAULT 0,
  page_count     INTEGER NOT NULL DEFAULT 1,
  copies         INTEGER NOT NULL DEFAULT 1,
  print_options  JSONB NOT NULL DEFAULT '{}'::jsonb,
  subtotal_paise INTEGER NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (order_id, document_id, position)
);

CREATE INDEX IF NOT EXISTS idx_order_documents_order_id
  ON public.order_documents (order_id, position);

CREATE INDEX IF NOT EXISTS idx_order_documents_document_id
  ON public.order_documents (document_id);

ALTER TABLE public.order_documents ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "students read own order documents" ON public.order_documents;
CREATE POLICY "students read own order documents"
  ON public.order_documents
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = order_documents.order_id
        AND o.student_id = (SELECT auth.uid())
    )
  );

DROP POLICY IF EXISTS "shop team reads paid order documents" ON public.order_documents;
CREATE POLICY "shop team reads paid order documents"
  ON public.order_documents
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = order_documents.order_id
        AND o.status IN ('accepted', 'printing', 'ready', 'completed')
        AND (
          EXISTS (
            SELECT 1 FROM public.shops s
            WHERE s.id = o.shop_id AND s.owner_id = (SELECT auth.uid())
          )
          OR EXISTS (
            SELECT 1 FROM public.shop_staff st
            WHERE st.shop_id = o.shop_id
              AND st.user_id = (SELECT auth.uid())
              AND st.active = TRUE
          )
        )
    )
  );

NOTIFY pgrst, 'reload schema';

COMMIT;
