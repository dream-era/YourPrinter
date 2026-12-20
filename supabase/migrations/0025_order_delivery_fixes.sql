-- ============================================================================
-- 0017_order_delivery_fixes.sql
-- Fixes backend-side gaps that can stop student orders from reaching (or
-- live-updating on) the shop dashboard. ADDITIVE ONLY - no drops, no renames.
--
-- RUN supabase/diagnostics/diagnose_order_delivery.sql (Q1, Q2) FIRST.
-- This file assumes the 0007_core_schema column names (profiles.avatar_url,
-- orders.shop_id, orders.student_id, ...). If Q1/Q2 show a legacy table with
-- different columns, reconcile that drift first instead of running this.
-- ============================================================================

-- 1. Realtime: tables created by SQL are NOT in the realtime publication by
--    default, so postgres_changes subscriptions silently receive nothing.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'orders'
    ) then
      alter publication supabase_realtime add table public.orders;
    end if;
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'notifications'
    ) then
      alter publication supabase_realtime add table public.notifications;
    end if;
  end if;
end $$;

-- Full replica identity so UPDATE events carry the whole row (status changes
-- on a shop_id-filtered subscription).
alter table public.orders replica identity full;

-- 2. Dashboard / "my orders" query indexes (newest first, per shop / student).
create index if not exists idx_orders_shop_created on public.orders (shop_id, created_at desc);
create index if not exists idx_orders_student_created on public.orders (student_id, created_at desc);

-- 3. Idempotency for double-submit / retry on checkout.
alter table public.orders add column if not exists client_request_id text;
create unique index if not exists uq_orders_student_client_request
  on public.orders (student_id, client_request_id)
  where client_request_id is not null;

-- 4. Google OAuth: sign-in creates auth.users only. Without a profiles row,
--    shop creation, RLS policies and FK references all fail. Create one for
--    every new auth user. Synthetic staff identities (created by the staff
--    invite route, which inserts its own role='staff' profile) are skipped,
--    otherwise that insert would hit a duplicate primary key.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(new.raw_user_meta_data->>'synthetic', '') = 'true'
     or coalesce(new.email, '') like '%@printq.internal' then
    return new;
  end if;

  insert into public.profiles (id, role, full_name, avatar_url)
  values (
    new.id,
    case when new.raw_user_meta_data->>'role' in ('student', 'owner')
         then new.raw_user_meta_data->>'role' else 'student' end,
    coalesce(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name'),
    coalesce(new.raw_user_meta_data->>'avatar_url', new.raw_user_meta_data->>'picture')
  )
  on conflict (id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Backfill: existing Google users who signed in before this trigger existed.
insert into public.profiles (id, role, full_name, avatar_url)
select u.id, 'student',
       coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name'),
       coalesce(u.raw_user_meta_data->>'avatar_url', u.raw_user_meta_data->>'picture')
from auth.users u
left join public.profiles p on p.id = u.id
where p.id is null
  and coalesce(u.raw_user_meta_data->>'synthetic', '') <> 'true'
  and coalesce(u.email, '') not like '%@printq.internal';

-- NOTE: everyone defaults to 'student'. Promote to 'owner' server-side when a
-- user registers a shop (see the Antigravity prompt) - never trust a role
-- sent from the browser, and never allow 'staff' to be self-assigned.
