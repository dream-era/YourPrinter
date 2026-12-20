-- ============================================================================
-- 0024_webhook_secret_optional.sql
-- Make razorpay_webhook_secret columns optional in shop_payment_settings
-- ============================================================================

alter table public.shop_payment_settings
  alter column razorpay_webhook_secret_enc drop not null,
  alter column razorpay_webhook_secret_iv drop not null,
  alter column razorpay_webhook_secret_tag drop not null;
