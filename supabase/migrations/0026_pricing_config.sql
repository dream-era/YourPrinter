-- ============================================================================
-- Migration: 0026_pricing_config.sql
-- Adds the jsonb `config` column to `public.pricing` used by
-- /api/shops/[shopId]/pricing and PricingClient.
-- ============================================================================

alter table public.pricing
  add column if not exists config jsonb not null default '{}'::jsonb;
