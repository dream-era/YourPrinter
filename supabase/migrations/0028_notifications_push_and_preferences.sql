-- ============================================================================
-- 0028_notifications_push_and_preferences.sql
-- Additive schema for:
--   1. Idempotent DB-level guard against duplicate `new_order` notifications.
--   2. Web Push device subscriptions (`push_subscriptions`) per user/device.
--   3. Notification delivery preferences (`notification_preferences`) per user.
-- SAFE: Additive only. Does not drop tables, rewrite rows, or weaken RLS.
-- ============================================================================

-- 1. Guarantee at most one `new_order` notification per recipient user & order,
-- even under concurrent webhook/verify races.
create unique index if not exists uq_notifications_user_order_new_order
  on public.notifications (user_id, order_id)
  where type = 'new_order' and order_id is not null;

-- 2. Web Push device subscriptions (multi-device per business account or staff)
create table if not exists public.push_subscriptions (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references public.profiles(id) on delete cascade,
  shop_id      uuid references public.shops(id) on delete cascade,
  endpoint     text not null,
  p256dh       text not null,
  auth         text not null,
  user_agent   text,
  device_label text,
  last_seen_at timestamptz not null default now(),
  created_at   timestamptz not null default now(),
  unique (user_id, endpoint)
);

create index if not exists idx_push_subscriptions_user_id
  on public.push_subscriptions (user_id);

create index if not exists idx_push_subscriptions_shop_id
  on public.push_subscriptions (shop_id)
  where shop_id is not null;

alter table public.push_subscriptions enable row level security;

drop policy if exists "own push subscriptions" on public.push_subscriptions;
create policy "own push subscriptions"
  on public.push_subscriptions
  for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- 3. Per-user notification preferences
create table if not exists public.notification_preferences (
  user_id             uuid primary key references public.profiles(id) on delete cascade,
  browser_enabled     boolean not null default true,
  push_enabled        boolean not null default true,
  notify_new_order    boolean not null default true,
  notify_order_status boolean not null default true,
  sound_enabled       boolean not null default true,
  updated_at          timestamptz not null default now()
);

alter table public.notification_preferences enable row level security;

drop policy if exists "own notification preferences" on public.notification_preferences;
create policy "own notification preferences"
  on public.notification_preferences
  for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());
